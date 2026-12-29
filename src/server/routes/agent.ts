import { and, asc, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type {
  AgentApprovalDTO,
  AgentApprovalStatus,
  AgentMessageDTO,
  AgentThreadDTO,
} from '../../shared/types.js';
import { resolveAgentApproval, runAgentTurn } from '../agent/orchestrator.js';
import { agentMessages, agentThreads, agentToolApprovals } from '../db/schema.js';
import type { AppEnv } from '../lib/context.js';
import { isUuid, requirePermission } from '../middleware/auth.js';

const createThreadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
});

const sendMessageSchema = z.object({
  message: z.string().trim().min(1).max(4000),
});

const resolveApprovalSchema = z.object({
  approved: z.boolean(),
});

function toThreadDTO(row: typeof agentThreads.$inferSelect): AgentThreadDTO {
  return {
    id: row.id,
    memberId: row.memberId,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessageDTO(row: typeof agentMessages.$inferSelect): AgentMessageDTO {
  return {
    id: row.id,
    threadId: row.threadId,
    role: row.role as AgentMessageDTO['role'],
    content: row.content,
    toolCallsJson: row.toolCallsJson ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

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

const agentRoute = new Hono<AppEnv>();

// All agent routes require `agent.use`
agentRoute.use('*', requirePermission('agent.use'));

// GET /api/agent/threads
agentRoute.get('/threads', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  const rows = await db
    .select()
    .from(agentThreads)
    .where(eq(agentThreads.memberId, auth.member.id))
    .orderBy(desc(agentThreads.updatedAt))
    .limit(50);

  return c.json({ threads: rows.map(toThreadDTO) });
});

// POST /api/agent/threads
agentRoute.post('/threads', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let title = 'New conversation';
  try {
    const raw = await c.req.json();
    const parsed = createThreadSchema.safeParse(raw);
    if (parsed.success && parsed.data.title) {
      title = parsed.data.title;
    }
  } catch {
    // Allow empty POST body
  }

  const [created] = await db
    .insert(agentThreads)
    .values({
      memberId: auth.member.id,
      title,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create thread' }, 500);
  }

  return c.json({ thread: toThreadDTO(created) }, 201);
});

// GET /api/agent/threads/:id
agentRoute.get('/threads/:id', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid thread ID' }, 400);
  }

  const threadRows = await db
    .select()
    .from(agentThreads)
    .where(and(eq(agentThreads.id, id), eq(agentThreads.memberId, auth.member.id)))
    .limit(1);
  const thread = threadRows[0];
  if (!thread) {
    return c.json({ error: 'Thread not found' }, 404);
  }

  const messages = await db
    .select()
    .from(agentMessages)
    .where(eq(agentMessages.threadId, id))
    .orderBy(asc(agentMessages.createdAt));

  const approvals = await db
    .select()
    .from(agentToolApprovals)
    .where(eq(agentToolApprovals.threadId, id))
    .orderBy(desc(agentToolApprovals.createdAt));

  return c.json({
    thread: toThreadDTO(thread),
    messages: messages.map(toMessageDTO),
    approvals: approvals.map(toApprovalDTO),
  });
});

// POST /api/agent/threads/:id/messages (SSE stream)
agentRoute.post('/threads/:id/messages', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid thread ID' }, 400);
  }

  const threadRows = await db
    .select()
    .from(agentThreads)
    .where(and(eq(agentThreads.id, id), eq(agentThreads.memberId, auth.member.id)))
    .limit(1);
  if (!threadRows[0]) {
    return c.json({ error: 'Thread not found' }, 404);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = sendMessageSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown): void => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          // Stream may be closed by client
        }
      };

      try {
        await runAgentTurn({
          db,
          env: c.env,
          auth,
          threadId: id,
          userMessage: parsed.data.message,
          onEvent: send,
        });
      } catch (err) {
        send('error', {
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
});

// GET /api/agent/approvals
agentRoute.get('/approvals', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  const rows = await db
    .select()
    .from(agentToolApprovals)
    .where(
      and(
        eq(agentToolApprovals.requestedBy, auth.member.id),
        eq(agentToolApprovals.status, 'pending'),
      ),
    )
    .orderBy(desc(agentToolApprovals.createdAt))
    .limit(50);

  return c.json({ approvals: rows.map(toApprovalDTO) });
});

// POST /api/agent/approvals/:id/resolve
agentRoute.post('/approvals/:id/resolve', requirePermission('agent.approve_writes'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid approval ID' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = resolveApprovalSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  try {
    const approval = await resolveAgentApproval({
      db,
      env: c.env,
      auth,
      approvalId: id,
      approved: parsed.data.approved,
    });
    return c.json({ approval });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('NOT_FOUND:')) {
      return c.json({ error: msg.replace('NOT_FOUND: ', '') }, 404);
    }
    if (msg.startsWith('FORBIDDEN:')) {
      return c.json({ error: msg.replace('FORBIDDEN: ', '') }, 403);
    }
    if (msg.startsWith('CONFLICT:')) {
      return c.json({ error: msg.replace('CONFLICT: ', '') }, 409);
    }
    return c.json({ error: msg }, 500);
  }
});

export default agentRoute;
