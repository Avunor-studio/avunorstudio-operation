import type { Database } from '../db/client.js';
import { auditLogs } from '../db/schema.js';

export interface AuditLogInput {
  actorMemberId?: string | null;
  actorEmail?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

export async function writeAuditLog(db: Database, input: AuditLogInput): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorMemberId: input.actorMemberId ?? null,
      actorEmail: input.actorEmail ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      summary: input.summary,
      metadataJson: input.metadata ?? null,
      ipAddress: input.ipAddress ?? null,
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        message: 'audit_log_write_failed',
        action: input.action,
        entityType: input.entityType,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
