import { desc } from 'drizzle-orm';
import { Hono } from 'hono';
import { auditLogs } from '../db/schema.js';
import type { AppEnv } from '../lib/context.js';
import { requirePermission } from '../middleware/auth.js';

export const auditRoutes = new Hono<AppEnv>();

auditRoutes.get('/', requirePermission('audit.view'), async (c) => {
  const db = c.get('db');
  const rows = await db
    .select()
    .from(auditLogs)
    .orderBy(desc(auditLogs.createdAt))
    .limit(100);

  return c.json({
    logs: rows.map((row) => ({
      id: row.id,
      actorMemberId: row.actorMemberId,
      actorEmail: row.actorEmail,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      summary: row.summary,
      metadataJson: row.metadataJson,
      ipAddress: row.ipAddress,
      createdAt: row.createdAt.toISOString(),
    })),
  });
});
