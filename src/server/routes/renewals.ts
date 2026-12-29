import { asc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { hasPermission } from '../../shared/permissions.js';
import type {
  CurrencyCode,
  RenewalCategory,
  RenewalDTO,
  RenewalStatus,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { clients, projects, renewalsAssets } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { getClientIp, isUuid, requirePermission } from '../middleware/auth.js';

const renewalCategorySchema = z.enum([
  'domain',
  'hosting',
  'ssl',
  'saas',
  'email',
  'license',
  'other',
]);
const renewalStatusSchema = z.enum(['active', 'expiring_soon', 'expired', 'cancelled']);
const currencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createRenewalSchema = z.object({
  clientId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  category: renewalCategorySchema.default('domain'),
  provider: z.string().trim().max(160).nullable().optional(),
  identifier: z.string().trim().max(240).nullable().optional(),
  costPaise: z.number().int().min(0).default(0),
  chargePaise: z.number().int().min(0).nullable().optional(),
  currency: currencySchema.default('INR'),
  billingCycleMonths: z.number().int().min(1).max(120).default(12),
  renewsAt: isoDateSchema,
  autoRenew: z.boolean().default(false),
  ownerResponsible: z.enum(['studio', 'client']).default('studio'),
  status: renewalStatusSchema.default('active'),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const updateRenewalSchema = createRenewalSchema.partial();

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') return value;
  return 'INR';
}

function toCategory(value: string): RenewalCategory {
  if (
    value === 'domain' ||
    value === 'hosting' ||
    value === 'ssl' ||
    value === 'saas' ||
    value === 'email' ||
    value === 'license' ||
    value === 'other'
  ) {
    return value;
  }
  return 'other';
}

function toStatus(value: string): RenewalStatus {
  if (
    value === 'active' ||
    value === 'expiring_soon' ||
    value === 'expired' ||
    value === 'cancelled'
  ) {
    return value;
  }
  return 'active';
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function addMonthsToIsoDate(dateStr: string, months: number): string {
  const parts = dateStr.split('-');
  const year = Number(parts[0] ?? 2026);
  const month = Number(parts[1] ?? 1);
  const day = Number(parts[2] ?? 1);

  const totalMonths = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonthIndex = ((totalMonths % 12) + 12) % 12;
  const daysInNextMonth = new Date(Date.UTC(nextYear, nextMonthIndex + 1, 0)).getUTCDate();
  const nextDay = Math.min(day, daysInNextMonth);

  const yyyy = String(nextYear).padStart(4, '0');
  const mm = String(nextMonthIndex + 1).padStart(2, '0');
  const dd = String(nextDay).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

async function hydrateRenewals(
  db: Database,
  rows: (typeof renewalsAssets.$inferSelect)[],
): Promise<RenewalDTO[]> {
  if (rows.length === 0) return [];

  const clientIds = Array.from(
    new Set(rows.map((r) => r.clientId).filter((v): v is string => Boolean(v))),
  );
  const projectIds = Array.from(
    new Set(rows.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
  );

  const clientMap = new Map<string, string>();
  if (clientIds.length > 0) {
    const clientRows = await db
      .select({ id: clients.id, name: clients.name })
      .from(clients)
      .where(inArray(clients.id, clientIds));
    for (const c of clientRows) clientMap.set(c.id, c.name);
  }

  const projectMap = new Map<string, string>();
  if (projectIds.length > 0) {
    const projectRows = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(inArray(projects.id, projectIds));
    for (const p of projectRows) projectMap.set(p.id, p.name);
  }

  return rows.map((row) => ({
    id: row.id,
    clientId: row.clientId,
    clientName: row.clientId ? (clientMap.get(row.clientId) ?? null) : null,
    projectId: row.projectId,
    projectName: row.projectId ? (projectMap.get(row.projectId) ?? null) : null,
    name: row.name,
    category: toCategory(row.category),
    provider: row.provider,
    identifier: row.identifier,
    costPaise: Number(row.costPaise),
    chargePaise: row.chargePaise !== null ? Number(row.chargePaise) : null,
    currency: toCurrency(row.currency),
    billingCycleMonths: row.billingCycleMonths,
    renewsAt: row.renewsAt,
    autoRenew: row.autoRenew,
    ownerResponsible: row.ownerResponsible === 'client' ? 'client' : 'studio',
    status: toStatus(row.status),
    notes: row.notes,
    lastAlertedAt: row.lastAlertedAt ? row.lastAlertedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export const renewalsRoutes = new Hono<AppEnv>();

renewalsRoutes.get('/', requirePermission('renewals.view'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const viewAllProjects = hasPermission(auth.permissions, 'projects.view_all');

  let rows: (typeof renewalsAssets.$inferSelect)[];
  if (viewAllProjects) {
    rows = await db.select().from(renewalsAssets).orderBy(asc(renewalsAssets.renewsAt));
  } else {
    if (auth.assignedProjectIds.length === 0) {
      return c.json({ renewals: [] });
    }
    rows = await db
      .select()
      .from(renewalsAssets)
      .where(inArray(renewalsAssets.projectId, auth.assignedProjectIds))
      .orderBy(asc(renewalsAssets.renewsAt));
  }

  return c.json({ renewals: await hydrateRenewals(db, rows) });
});

renewalsRoutes.post('/', requirePermission('renewals.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createRenewalSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  const [created] = await db
    .insert(renewalsAssets)
    .values({
      clientId: body.clientId ?? null,
      projectId: body.projectId ?? null,
      name: body.name,
      category: body.category,
      provider: emptyToNull(body.provider) ?? null,
      identifier: emptyToNull(body.identifier) ?? null,
      costPaise: body.costPaise,
      chargePaise: body.chargePaise ?? null,
      currency: body.currency,
      billingCycleMonths: body.billingCycleMonths,
      renewsAt: body.renewsAt,
      autoRenew: body.autoRenew,
      ownerResponsible: body.ownerResponsible,
      status: body.status,
      notes: emptyToNull(body.notes) ?? null,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create renewal' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'renewal.created',
    entityType: 'renewal',
    entityId: created.id,
    summary: `Created renewal "${created.name}" (${created.renewsAt})`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateRenewals(db, [created]);
  return c.json({ renewal: hydrated }, 201);
});

renewalsRoutes.patch('/:id', requirePermission('renewals.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid renewal ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateRenewalSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [existing] = await db
    .select()
    .from(renewalsAssets)
    .where(eq(renewalsAssets.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Renewal not found' }, 404);
  }

  const body = parsed.data;
  const [updated] = await db
    .update(renewalsAssets)
    .set({
      ...(body.clientId !== undefined ? { clientId: body.clientId } : {}),
      ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.provider !== undefined ? { provider: emptyToNull(body.provider) ?? null } : {}),
      ...(body.identifier !== undefined
        ? { identifier: emptyToNull(body.identifier) ?? null }
        : {}),
      ...(body.costPaise !== undefined ? { costPaise: body.costPaise } : {}),
      ...(body.chargePaise !== undefined ? { chargePaise: body.chargePaise } : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.billingCycleMonths !== undefined
        ? { billingCycleMonths: body.billingCycleMonths }
        : {}),
      ...(body.renewsAt !== undefined ? { renewsAt: body.renewsAt } : {}),
      ...(body.autoRenew !== undefined ? { autoRenew: body.autoRenew } : {}),
      ...(body.ownerResponsible !== undefined ? { ownerResponsible: body.ownerResponsible } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.notes !== undefined ? { notes: emptyToNull(body.notes) ?? null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(renewalsAssets.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update renewal' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'renewal.updated',
    entityType: 'renewal',
    entityId: updated.id,
    summary: `Updated renewal "${updated.name}"`,
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateRenewals(db, [updated]);
  return c.json({ renewal: hydrated });
});

renewalsRoutes.post('/:id/mark-renewed', requirePermission('renewals.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid renewal ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(renewalsAssets)
    .where(eq(renewalsAssets.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Renewal not found' }, 404);
  }

  const nextRenewsAt = addMonthsToIsoDate(existing.renewsAt, existing.billingCycleMonths);
  const [updated] = await db
    .update(renewalsAssets)
    .set({
      renewsAt: nextRenewsAt,
      status: 'active',
      lastAlertedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(renewalsAssets.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to mark renewal as renewed' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'renewal.renewed',
    entityType: 'renewal',
    entityId: updated.id,
    summary: `Marked renewal "${updated.name}" renewed (${existing.renewsAt} -> ${nextRenewsAt})`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateRenewals(db, [updated]);
  return c.json({ renewal: hydrated });
});

renewalsRoutes.delete('/:id', requirePermission('renewals.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid renewal ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(renewalsAssets)
    .where(eq(renewalsAssets.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Renewal not found' }, 404);
  }

  await db.delete(renewalsAssets).where(eq(renewalsAssets.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'renewal.deleted',
    entityType: 'renewal',
    entityId: id,
    summary: `Deleted renewal "${existing.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true, id });
});
