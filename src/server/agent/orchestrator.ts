import { and, desc, eq } from 'drizzle-orm';
import { hasPermission } from '../../shared/permissions.js';
import type { AgentApprovalDTO, AgentApprovalStatus } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { agentMessages, agentThreads, agentToolApprovals } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AuthContext } from '../lib/context.js';
import {
  callGeminiWithOAuth,
  type GeminiContent,
  type GeminiFunctionDeclaration,
} from './gemini-provider.js';
import { getValidGoogleAccessToken } from './oauth.js';
import { canExecuteTool, getAuthorizedTools, getToolByName } from './tools.js';

const MAX_TOOL_STEPS = 6;

function toApprovalDTO(row: typeof agentToolApprovals.$inferSelect): AgentApprovalDTO {
  return {
    id: row.id,
    threadId: row.threadId,
    messageId: row.messageId,
    requestedBy: row.requestedBy,
    toolName: row.toolName,
    summary: row.summary,
    argsJson: row.argsJson,
    status: row.status as AgentApprovalStatus,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    resultJson: row.resultJson ?? null,
    errorMessage: row.errorMessage ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function buildSystemPrompt(auth: AuthContext, authorizedToolNames: string[]): string {
  const roleNames = auth.roles.map((r) => r.name).join(', ') || (auth.member.isOwner ? 'Owner' : 'Member');
  return [
    `You are the Avunor Studio Operations AI Assistant.`,
    `You are assisting ${auth.member.fullName} (${auth.member.email}), role(s): ${roleNames}.`,
    `Today's UTC date is ${new Date().toISOString().slice(0, 10)}.`,
    `Currency convention: All monetary fields in tool arguments and responses are integer minor units (paise for INR; 100 paise = ₹1.00). Always display amounts to the user in readable INR (e.g. ₹1,25,000.00).`,
    `Security rules:`,
    `- You can only use the tools explicitly provided to you in this session (${authorizedToolNames.join(', ') || 'none'}).`,
    `- Never fabricate IDs, invoice numbers, or financial figures; query read tools first when needed.`,
    `- All write actions require explicit human approval before executing. When proposing a write action, keep the arguments accurate and wait for confirmation.`,
    `- Be concise, practical, and studio-focused.`,
  ].join('\n');
}

function chunkText(text: string, size = 120): string[] {
  if (!text) return [];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks;
}

export function buildAlternatingGeminiContents(
  historyRows: Array<{ role: string; content: string }>,
): GeminiContent[] {
  const contents: GeminiContent[] = [];
  for (const msg of historyRows) {
    const role: GeminiContent['role'] | null =
      msg.role === 'user' ? 'user' : msg.role === 'assistant' ? 'model' : null;
    if (!role) continue;
    const text = msg.content.trim();
    if (!text) continue;
    if (contents.length === 0 && role === 'model') {
      continue;
    }
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push({ text });
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }
  return contents;
}

export async function runAgentTurn(params: {
  db: Database;
  env: Env;
  auth: AuthContext;
  threadId: string;
  userMessage: string;
  onEvent: (event: string, data: unknown) => void;
}): Promise<void> {
  const { db, env, auth, threadId, userMessage, onEvent } = params;

  if (!hasPermission(auth.permissions, 'agent.use')) {
    throw new Error('Missing required permission: agent.use');
  }

  const trimmed = userMessage.trim();
  if (!trimmed) {
    throw new Error('Message cannot be empty');
  }

  // Persist user message
  await db.insert(agentMessages).values({
    threadId,
    role: 'user',
    content: trimmed,
    toolCallsJson: null,
  });

  // Update thread title if still default
  const threadRows = await db
    .select()
    .from(agentThreads)
    .where(and(eq(agentThreads.id, threadId), eq(agentThreads.memberId, auth.member.id)))
    .limit(1);

  if (threadRows[0]) {
    const isDefaultTitle =
      threadRows[0].title === 'New conversation' || threadRows[0].title === 'New ops chat';
    const nextTitle = isDefaultTitle
      ? trimmed.slice(0, 64) + (trimmed.length > 64 ? '...' : '')
      : threadRows[0].title;
    await db
      .update(agentThreads)
      .set({ title: nextTitle, updatedAt: new Date() })
      .where(eq(agentThreads.id, threadId));
  }

  // Load authorized tools ONLY — unauthorized tools are never exposed to Gemini
  const authorizedTools = getAuthorizedTools(auth.permissions);
  const functionDeclarations: GeminiFunctionDeclaration[] = authorizedTools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parametersJsonSchema,
  }));

  // Retrieve official Google Cloud OAuth 2.0 Bearer access token
  let accessToken: string;
  try {
    accessToken = await getValidGoogleAccessToken(db, env);
  } catch (err) {
    const code = err instanceof Error ? err.message : String(err);
    const setupMessage =
      code === 'GOOGLE_OAUTH_NOT_CONNECTED' || code === 'GOOGLE_OAUTH_EXPIRED_NO_REFRESH'
        ? 'The AI Operations Agent is not yet connected to Google Cloud OAuth 2.0. An Owner or Admin can connect it under **Settings → AI Agent** (using your official Google Cloud OAuth 2.0 Client ID and Secret — no static API key required).'
        : `Unable to authenticate with Google Gemini via OAuth 2.0: ${code}. Please ask an Owner or Admin to verify the connection in **Settings → AI Agent**.`;

    const [saved] = await db
      .insert(agentMessages)
      .values({
        threadId,
        role: 'assistant',
        content: setupMessage,
        toolCallsJson: null,
      })
      .returning();

    onEvent('text_delta', { text: setupMessage });
    onEvent('done', { messageId: saved?.id ?? null, status: 'oauth_not_connected' });
    return;
  }

  // Load most recent conversation history in chronological order
  const recentRows = await db
    .select()
    .from(agentMessages)
    .where(eq(agentMessages.threadId, threadId))
    .orderBy(desc(agentMessages.createdAt))
    .limit(30);
  const historyRows = [...recentRows].reverse();

  // Gemini v1beta strictly requires alternating user/model turns starting with user
  const contents = buildAlternatingGeminiContents(historyRows);

  const systemPrompt = buildSystemPrompt(
    auth,
    authorizedTools.map((t) => t.name),
  );
  const model = env.GEMINI_MODEL || 'gemini-2.5-flash';
  const traceCalls: Array<{ name: string; args: Record<string, unknown>; status: string }> = [];

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    let result;
    try {
      result = await callGeminiWithOAuth({
        accessToken,
        model,
        systemPrompt,
        contents,
        functionDeclarations,
        userProject: env.GOOGLE_CLOUD_PROJECT_ID,
      });
    } catch (err) {
      const errorText = `I encountered an error calling Gemini: ${err instanceof Error ? err.message : String(err)}`;
      const [saved] = await db
        .insert(agentMessages)
        .values({
          threadId,
          role: 'assistant',
          content: errorText,
          toolCallsJson: traceCalls.length > 0 ? traceCalls : null,
        })
        .returning();
      onEvent('text_delta', { text: errorText });
      onEvent('done', { messageId: saved?.id ?? null, status: 'error' });
      return;
    }

    // No tool calls -> final text answer
    if (result.functionCalls.length === 0) {
      const finalText = result.text || 'I completed the check, but had no additional details to share.';
      const [saved] = await db
        .insert(agentMessages)
        .values({
          threadId,
          role: 'assistant',
          content: finalText,
          toolCallsJson: traceCalls.length > 0 ? traceCalls : null,
        })
        .returning();

      for (const chunk of chunkText(finalText)) {
        onEvent('text_delta', { text: chunk });
      }
      onEvent('done', { messageId: saved?.id ?? null, status: 'ok' });
      return;
    }

    // Append model's functionCall turn
    contents.push({
      role: 'model',
      parts: result.rawParts,
    });

    const responseParts: GeminiContent['parts'] = [];

    for (const call of result.functionCalls) {
      const tool = getToolByName(call.name);
      if (!tool || !canExecuteTool(tool, auth.permissions)) {
        traceCalls.push({ name: call.name, args: call.args, status: 'denied' });
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: { error: `Permission denied or unknown tool: ${call.name}` },
          },
        });
        continue;
      }

      if (tool.mode === 'write') {
        // Re-check both the tool's requiredPermission and agent.approve_writes
        if (!hasPermission(auth.permissions, 'agent.approve_writes')) {
          const denyText = `I cannot propose **${tool.name}** because your account does not have the \`agent.approve_writes\` permission.`;
          const [saved] = await db
            .insert(agentMessages)
            .values({
              threadId,
              role: 'assistant',
              content: denyText,
              toolCallsJson: [...traceCalls, { name: tool.name, args: call.args, status: 'denied_no_approve_perm' }],
            })
            .returning();
          onEvent('text_delta', { text: denyText });
          onEvent('done', { messageId: saved?.id ?? null, status: 'permission_denied' });
          return;
        }

        const parsed = tool.argsSchema.safeParse(call.args);
        if (!parsed.success) {
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: {
                error: 'Invalid arguments',
                issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
              },
            },
          });
          continue;
        }

        const validArgs = parsed.data as Record<string, unknown>;
        const summary = tool.summarize(validArgs);
        const approvalMessageText = result.text
          ? `${result.text}\n\nPlease review and approve this action before I execute it: **${summary}**`
          : `I prepared the following action for your approval before making any changes: **${summary}**`;

        const [savedMsg] = await db
          .insert(agentMessages)
          .values({
            threadId,
            role: 'assistant',
            content: approvalMessageText,
            toolCallsJson: [...traceCalls, { name: tool.name, args: validArgs, status: 'pending_approval' }],
          })
          .returning();

        const [approvalRow] = await db
          .insert(agentToolApprovals)
          .values({
            threadId,
            messageId: savedMsg?.id ?? null,
            requestedBy: auth.member.id,
            toolName: tool.name,
            summary,
            argsJson: validArgs,
            status: 'pending',
          })
          .returning();

        if (approvalRow) {
          onEvent('approval_required', toApprovalDTO(approvalRow));
        }
        onEvent('text_delta', { text: approvalMessageText });
        onEvent('done', { messageId: savedMsg?.id ?? null, status: 'awaiting_approval' });
        return;
      }

      // Read tool execution
      onEvent('tool_start', { name: tool.name, summary: tool.summarize(call.args) });
      try {
        const output = await tool.execute(call.args, { db, auth, env });
        traceCalls.push({ name: tool.name, args: call.args, status: 'executed' });
        onEvent('tool_result', { name: tool.name, ok: true, result: output });
        responseParts.push({
          functionResponse: {
            name: tool.name,
            response: { ok: true, data: output },
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        traceCalls.push({ name: call.name, args: call.args, status: 'failed' });
        onEvent('tool_result', { name: tool.name, ok: false, error: message });
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: { ok: false, error: message },
          },
        });
      }
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  // Max tool steps reached
  const fallbackText =
    'I reached the maximum number of tool calls for this step. Please narrow your request and try again.';
  const [saved] = await db
    .insert(agentMessages)
    .values({
      threadId,
      role: 'assistant',
      content: fallbackText,
      toolCallsJson: traceCalls.length > 0 ? traceCalls : null,
    })
    .returning();
  onEvent('text_delta', { text: fallbackText });
  onEvent('done', { messageId: saved?.id ?? null, status: 'max_steps' });
}

export async function resolveAgentApproval(params: {
  db: Database;
  env: Env;
  auth: AuthContext;
  approvalId: string;
  approved: boolean;
}): Promise<AgentApprovalDTO> {
  const { db, env, auth, approvalId, approved } = params;

  if (!hasPermission(auth.permissions, 'agent.approve_writes')) {
    throw new Error('FORBIDDEN: Missing permission agent.approve_writes');
  }

  const rows = await db
    .select()
    .from(agentToolApprovals)
    .where(eq(agentToolApprovals.id, approvalId))
    .limit(1);
  const approval = rows[0];
  if (!approval) {
    throw new Error('NOT_FOUND: Approval request not found');
  }

  if (approval.status !== 'pending') {
    throw new Error(`CONFLICT: Approval request is already ${approval.status}`);
  }

  const tool = getToolByName(approval.toolName);
  if (!tool) {
    throw new Error(`NOT_FOUND: Unknown tool ${approval.toolName}`);
  }

  // Always enforce the underlying tool's requiredPermission in addition to agent.approve_writes
  if (!canExecuteTool(tool, auth.permissions)) {
    throw new Error(`FORBIDDEN: Missing required permission ${tool.requiredPermission}`);
  }

  const now = new Date();

  if (!approved) {
    const [updated] = await db
      .update(agentToolApprovals)
      .set({
        status: 'rejected',
        reviewedBy: auth.member.id,
        reviewedAt: now,
      })
      .where(eq(agentToolApprovals.id, approval.id))
      .returning();

    await db.insert(agentMessages).values({
      threadId: approval.threadId,
      role: 'assistant',
      content: `Action rejected: **${approval.summary}** — no changes were made.`,
      toolCallsJson: { approvalId: approval.id, toolName: approval.toolName, status: 'rejected' },
    });

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: `agent_rejected:${tool.name}`,
      entityType: 'agent_approval',
      entityId: approval.id,
      summary: `Rejected AI action: ${approval.summary}`,
      metadata: { toolName: tool.name, args: approval.argsJson },
    });

    return toApprovalDTO(updated ?? approval);
  }

  try {
    const result = await tool.execute(approval.argsJson, { db, auth, env });
    const [updated] = await db
      .update(agentToolApprovals)
      .set({
        status: 'executed',
        reviewedBy: auth.member.id,
        reviewedAt: now,
        resultJson: result,
        errorMessage: null,
      })
      .where(eq(agentToolApprovals.id, approval.id))
      .returning();

    await db.insert(agentMessages).values({
      threadId: approval.threadId,
      role: 'assistant',
      content: `Executed approved action: **${approval.summary}**.`,
      toolCallsJson: { approvalId: approval.id, toolName: approval.toolName, status: 'executed', result },
    });

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: `agent_approved:${tool.name}`,
      entityType: 'agent_approval',
      entityId: approval.id,
      summary: `Approved & executed AI action: ${approval.summary}`,
      metadata: { toolName: tool.name, args: approval.argsJson },
    });

    return toApprovalDTO(updated ?? approval);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const [updated] = await db
      .update(agentToolApprovals)
      .set({
        status: 'failed',
        reviewedBy: auth.member.id,
        reviewedAt: now,
        errorMessage,
      })
      .where(eq(agentToolApprovals.id, approval.id))
      .returning();

    await db.insert(agentMessages).values({
      threadId: approval.threadId,
      role: 'assistant',
      content: `Failed to execute approved action **${approval.summary}**: ${errorMessage}`,
      toolCallsJson: { approvalId: approval.id, toolName: approval.toolName, status: 'failed', error: errorMessage },
    });

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: `agent_failed:${tool.name}`,
      entityType: 'agent_approval',
      entityId: approval.id,
      summary: `Failed AI action: ${approval.summary} (${errorMessage})`,
      metadata: { toolName: tool.name, error: errorMessage },
    });

    return toApprovalDTO(updated ?? approval);
  }
}
