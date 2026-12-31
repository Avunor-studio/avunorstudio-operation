import { and, desc, eq } from 'drizzle-orm';
import { hasPermission } from '../../shared/permissions.js';
import type { AgentApprovalDTO, AgentApprovalStatus, AiProvider } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { agentMessages, agentThreads, agentToolApprovals, studioSettings } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AuthContext } from '../lib/context.js';
import {
  callGeminiWithOAuth,
  type GeminiContent,
  type GeminiFunctionDeclaration,
} from './gemini-provider.js';
import { getValidGoogleAccessToken } from './oauth.js';
import { DEFAULT_OPENAI_MODEL, getValidOpenAIAccessToken } from './openai-oauth.js';
import {
  callOpenAIWithOAuth,
  type OpenAIMessage,
  type OpenAIToolDefinition,
} from './openai-provider.js';
import { canExecuteTool, getAuthorizedTools, getToolByName } from './tools.js';

const MAX_TOOL_STEPS = 6;
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

type ProviderTraceCall = { name: string; args: Record<string, unknown>; status: string };

interface ResolvedProviderConnection {
  provider: AiProvider;
  accessToken: string;
  model: string;
}

const NOT_CONNECTED_ERROR_CODES = new Set([
  'OPENAI_OAUTH_NOT_CONNECTED',
  'OPENAI_OAUTH_EXPIRED_NO_REFRESH',
  'GOOGLE_OAUTH_NOT_CONNECTED',
  'GOOGLE_OAUTH_EXPIRED_NO_REFRESH',
]);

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

export function buildOpenAIMessages(
  systemPrompt: string,
  historyRows: Array<{ role: string; content: string }>,
): OpenAIMessage[] {
  const messages: OpenAIMessage[] = [{ role: 'system', content: systemPrompt }];
  for (const msg of historyRows) {
    const text = msg.content.trim();
    if (!text) continue;
    if (msg.role === 'user') {
      messages.push({ role: 'user', content: text });
    } else if (msg.role === 'assistant') {
      messages.push({ role: 'assistant', content: text });
    }
  }
  return messages;
}

function getDefaultModelForProvider(provider: AiProvider, env: Env): string {
  if (provider === 'openai') {
    return env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
  }
  return env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

async function resolveProviderConnection(
  db: Database,
  env: Env,
): Promise<{ connection: ResolvedProviderConnection } | { setupMessage: string }> {
  const [settingsRow] = await db
    .select({
      aiProvider: studioSettings.aiProvider,
      aiModel: studioSettings.aiModel,
    })
    .from(studioSettings)
    .limit(1);

  const preferred: AiProvider = settingsRow?.aiProvider === 'google' ? 'google' : 'openai';
  const fallback: AiProvider = preferred === 'openai' ? 'google' : 'openai';
  const configuredModel = settingsRow?.aiModel?.trim() || null;

  const tryProvider = async (
    provider: AiProvider,
  ): Promise<{ ok: true; connection: ResolvedProviderConnection } | { ok: false; code: string }> => {
    try {
      const accessToken =
        provider === 'openai'
          ? await getValidOpenAIAccessToken(db, env)
          : await getValidGoogleAccessToken(db, env);
      const model =
        provider === preferred && configuredModel
          ? configuredModel
          : getDefaultModelForProvider(provider, env);
      return { ok: true, connection: { provider, accessToken, model } };
    } catch (err) {
      return { ok: false, code: err instanceof Error ? err.message : String(err) };
    }
  };

  const primaryAttempt = await tryProvider(preferred);
  if (primaryAttempt.ok) {
    return { connection: primaryAttempt.connection };
  }

  const fallbackAttempt = await tryProvider(fallback);
  if (fallbackAttempt.ok) {
    return { connection: fallbackAttempt.connection };
  }

  const primaryNotConnected = NOT_CONNECTED_ERROR_CODES.has(primaryAttempt.code);
  const fallbackNotConnected = NOT_CONNECTED_ERROR_CODES.has(fallbackAttempt.code);

  if (primaryNotConnected && fallbackNotConnected) {
    return {
      setupMessage:
        'The AI Operations Agent is not yet connected. An Owner can go to **Settings → AI Agent (OAuth)** to connect **ChatGPT (OpenAI OAuth)** or **Gemini (Google OAuth)**.',
    };
  }

  const primaryLabel = preferred === 'openai' ? 'ChatGPT (OpenAI OAuth)' : 'Gemini (Google OAuth)';
  const fallbackLabel = fallback === 'openai' ? 'ChatGPT (OpenAI OAuth)' : 'Gemini (Google OAuth)';
  const primaryError = !primaryNotConnected ? `${primaryLabel}: ${primaryAttempt.code}` : null;
  const fallbackError = !fallbackNotConnected ? `${fallbackLabel}: ${fallbackAttempt.code}` : null;
  const detail = [primaryError, fallbackError].filter((item): item is string => Boolean(item)).join(' | ');

  return {
    setupMessage: `Unable to authenticate with the AI provider via OAuth 2.0 (${detail}). Please ask an Owner to verify the connection in **Settings → AI Agent (OAuth)**.`,
  };
}

type ToolCallOutcome =
  | { kind: 'halt' }
  | { kind: 'continue'; response: Record<string, unknown> };

async function processAgentToolCall(params: {
  db: Database;
  env: Env;
  auth: AuthContext;
  threadId: string;
  assistantText: string;
  callName: string;
  callArgs: Record<string, unknown>;
  traceCalls: ProviderTraceCall[];
  onEvent: (event: string, data: unknown) => void;
}): Promise<ToolCallOutcome> {
  const { db, env, auth, threadId, assistantText, callName, callArgs, traceCalls, onEvent } = params;

  const tool = getToolByName(callName);
  if (!tool || !canExecuteTool(tool, auth.permissions)) {
    traceCalls.push({ name: callName, args: callArgs, status: 'denied' });
    return {
      kind: 'continue',
      response: { error: `Permission denied or unknown tool: ${callName}` },
    };
  }

  if (tool.mode === 'write') {
    if (!hasPermission(auth.permissions, 'agent.approve_writes')) {
      const denyText = `I cannot propose **${tool.name}** because your account does not have the \`agent.approve_writes\` permission.`;
      const [saved] = await db
        .insert(agentMessages)
        .values({
          threadId,
          role: 'assistant',
          content: denyText,
          toolCallsJson: [
            ...traceCalls,
            { name: tool.name, args: callArgs, status: 'denied_no_approve_perm' },
          ],
        })
        .returning();
      onEvent('text_delta', { text: denyText });
      onEvent('done', { messageId: saved?.id ?? null, status: 'permission_denied' });
      return { kind: 'halt' };
    }

    const parsed = tool.argsSchema.safeParse(callArgs);
    if (!parsed.success) {
      return {
        kind: 'continue',
        response: {
          error: 'Invalid arguments',
          issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        },
      };
    }

    const validArgs = parsed.data as Record<string, unknown>;
    const summary = tool.summarize(validArgs);
    const approvalMessageText = assistantText
      ? `${assistantText}\n\nPlease review and approve this action before I execute it: **${summary}**`
      : `I prepared the following action for your approval before making any changes: **${summary}**`;

    const [savedMsg] = await db
      .insert(agentMessages)
      .values({
        threadId,
        role: 'assistant',
        content: approvalMessageText,
        toolCallsJson: [
          ...traceCalls,
          { name: tool.name, args: validArgs, status: 'pending_approval' },
        ],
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
    return { kind: 'halt' };
  }

  onEvent('tool_start', { name: tool.name, summary: tool.summarize(callArgs) });
  try {
    const output = await tool.execute(callArgs, { db, auth, env });
    traceCalls.push({ name: tool.name, args: callArgs, status: 'executed' });
    onEvent('tool_result', { name: tool.name, ok: true, result: output });
    return {
      kind: 'continue',
      response: { ok: true, data: output },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    traceCalls.push({ name: tool.name, args: callArgs, status: 'failed' });
    onEvent('tool_result', { name: tool.name, ok: false, error: message });
    return {
      kind: 'continue',
      response: { ok: false, error: message },
    };
  }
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

  // Load authorized tools ONLY — unauthorized tools are never exposed to the LLM
  const authorizedTools = getAuthorizedTools(auth.permissions);

  // Resolve preferred AI provider with automatic fallback to the other connected provider
  const resolved = await resolveProviderConnection(db, env);
  if ('setupMessage' in resolved) {
    const [saved] = await db
      .insert(agentMessages)
      .values({
        threadId,
        role: 'assistant',
        content: resolved.setupMessage,
        toolCallsJson: null,
      })
      .returning();

    onEvent('text_delta', { text: resolved.setupMessage });
    onEvent('done', { messageId: saved?.id ?? null, status: 'oauth_not_connected' });
    return;
  }

  const { provider, accessToken, model } = resolved.connection;

  // Load most recent conversation history in chronological order
  const recentRows = await db
    .select()
    .from(agentMessages)
    .where(eq(agentMessages.threadId, threadId))
    .orderBy(desc(agentMessages.createdAt))
    .limit(30);
  const historyRows = [...recentRows].reverse();

  const systemPrompt = buildSystemPrompt(
    auth,
    authorizedTools.map((t) => t.name),
  );
  const traceCalls: ProviderTraceCall[] = [];

  if (provider === 'openai') {
    const openAITools: OpenAIToolDefinition[] = authorizedTools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parametersJsonSchema,
      },
    }));
    const messages = buildOpenAIMessages(systemPrompt, historyRows);

    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      let result;
      try {
        result = await callOpenAIWithOAuth({
          accessToken,
          model,
          messages,
          tools: openAITools,
        });
      } catch (err) {
        const errorText = `I encountered an error calling ChatGPT (OpenAI): ${err instanceof Error ? err.message : String(err)}`;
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

      if (result.toolCalls.length === 0) {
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

      messages.push({
        role: 'assistant',
        content: result.text || null,
        tool_calls: result.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.args),
          },
        })),
      });

      for (const call of result.toolCalls) {
        const outcome = await processAgentToolCall({
          db,
          env,
          auth,
          threadId,
          assistantText: result.text,
          callName: call.name,
          callArgs: call.args,
          traceCalls,
          onEvent,
        });
        if (outcome.kind === 'halt') {
          return;
        }
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(outcome.response),
        });
      }
    }
  } else {
    const functionDeclarations: GeminiFunctionDeclaration[] = authorizedTools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parametersJsonSchema,
    }));
    // Gemini v1beta strictly requires alternating user/model turns starting with user
    const contents = buildAlternatingGeminiContents(historyRows);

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

      contents.push({
        role: 'model',
        parts: result.rawParts,
      });

      const responseParts: GeminiContent['parts'] = [];
      for (const call of result.functionCalls) {
        const outcome = await processAgentToolCall({
          db,
          env,
          auth,
          threadId,
          assistantText: result.text,
          callName: call.name,
          callArgs: call.args,
          traceCalls,
          onEvent,
        });
        if (outcome.kind === 'halt') {
          return;
        }
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: outcome.response,
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }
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
