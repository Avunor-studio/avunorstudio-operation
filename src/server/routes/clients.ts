import { asc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { hasPermission } from '../../shared/permissions.js';
import type { ClientDTO, CurrencyCode } from '../../shared/types.js';
import { clients, contracts, documents, projects } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { getClientIp, isUuid, requirePermission } from '../middleware/auth.js';

const currencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP']);

const createClientSchema = z.object({
  name: z.string().trim().min(1).max(160),
  companyName: z.string().trim().max(200).nullable().optional(),
  email: z.string().trim().email().max(255).nullable().optional().or(z.literal('')),
  phone: z.string().trim().max(40).nullable().optional(),
  whatsapp: z.string().trim().max(40).nullable().optional(),
  billingAddress: z.string().trim().max(1000).nullable().optional(),
  gstin: z.string().trim().max(20).nullable().optional(),
  pan: z.string().trim().max(20).nullable().optional(),
  stateCode: z.string().trim().max(10).nullable().optional(),
  currency: currencySchema.default('INR'),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const updateClientSchema = createClientSchema.partial().extend({
  isArchived: z.boolean().optional(),
});

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') {
    return value;
  }
  return 'INR';
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function mapClientRow(
  row: typeof clients.$inferSelect,
  options: {
    canViewContacts: boolean;
    canViewInvoices: boolean;
    projectCount: number;
    totalBilledPaise: number;
    outstandingPaise: number;
  },
): ClientDTO {
  return {
    id: row.id,
    name: row.name,
    companyName: row.companyName,
    email: options.canViewContacts ? row.email : null,
    phone: options.canViewContacts ? row.phone : null,
    whatsapp: options.canViewContacts ? row.whatsapp : null,
    billingAddress: options.canViewContacts ? row.billingAddress : null,
    gstin: row.gstin,
    pan: row.pan,
    stateCode: row.stateCode,
    currency: toCurrency(row.currency),
    notes: row.notes,
    isArchived: row.isArchived,
    projectCount: options.projectCount,
    ...(options.canViewInvoices
      ? {
          totalBilledPaise: options.totalBilledPaise,
          outstandingPaise: options.outstandingPaise,
        }
      : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const clientsRoutes = new Hono<AppEnv>();

clientsRoutes.get('/', requirePermission('clients.view'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const includeArchived = c.req.query('includeArchived') === 'true';

  const canViewContacts = hasPermission(auth.permissions, 'clients.view_contacts');
  const canViewInvoices = hasPermission(auth.permissions, 'invoices.view');

  const clientRows = includeArchived
    ? await db.select().from(clients).orderBy(asc(clients.name))
    : await db
        .select()
        .from(clients)
        .where(eq(clients.isArchived, false))
        .orderBy(asc(clients.name));

  const projectCountRows = await db
    .select({
      clientId: projects.clientId,
      count: sql<number>`count(*)::int`,
    })
    .from(projects)
    .groupBy(projects.clientId);

  const projectCounts = new Map<string, number>();
  for (const row of projectCountRows) {
    projectCounts.set(row.clientId, Number(row.count));
  }

  const billedMap = new Map<string, number>();
  const outstandingMap = new Map<string, number>();

  if (canViewInvoices) {
    const invoiceAggRows = await db
      .select({
        clientId: documents.clientId,
        totalBilled: sql<number>`coalesce(sum(${documents.totalPaise}), 0)::bigint`,
        outstanding: sql<number>`coalesce(sum(greatest(${documents.totalPaise} - ${documents.amountPaidPaise}, 0)), 0)::bigint`,
      })
      .from(documents)
      .where(sql`${documents.type} = 'invoice' and ${documents.status} not in ('draft', 'void')`)
      .groupBy(documents.clientId);

    for (const row of invoiceAggRows) {
      billedMap.set(row.clientId, Number(row.totalBilled));
      outstandingMap.set(row.clientId, Number(row.outstanding));
    }
  }

  return c.json({
    clients: clientRows.map((row) =>
      mapClientRow(row, {
        canViewContacts,
        canViewInvoices,
        projectCount: projectCounts.get(row.id) ?? 0,
        totalBilledPaise: billedMap.get(row.id) ?? 0,
        outstandingPaise: outstandingMap.get(row.id) ?? 0,
      }),
    ),
  });
});

clientsRoutes.get('/:id', requirePermission('clients.view'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid client ID' }, 400);
  }

  const canViewContacts = hasPermission(auth.permissions, 'clients.view_contacts');
  const canViewInvoices = hasPermission(auth.permissions, 'invoices.view');

  const [clientRow] = await db
    .select()
    .from(clients)
    .where(eq(clients.id, id))
    .limit(1);

  if (!clientRow) {
    return c.json({ error: 'Client not found' }, 404);
  }

  const [projectAgg] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projects)
    .where(eq(projects.clientId, id));

  let totalBilledPaise = 0;
  let outstandingPaise = 0;

  if (canViewInvoices) {
    const [invAgg] = await db
      .select({
        totalBilled: sql<number>`coalesce(sum(${documents.totalPaise}), 0)::bigint`,
        outstanding: sql<number>`coalesce(sum(greatest(${documents.totalPaise} - ${documents.amountPaidPaise}, 0)), 0)::bigint`,
      })
      .from(documents)
      .where(
        sql`${documents.clientId} = ${id} and ${documents.type} = 'invoice' and ${documents.status} not in ('draft', 'void')`,
      );
    totalBilledPaise = Number(invAgg?.totalBilled ?? 0);
    outstandingPaise = Number(invAgg?.outstanding ?? 0);
  }

  return c.json({
    client: mapClientRow(clientRow, {
      canViewContacts,
      canViewInvoices,
      projectCount: Number(projectAgg?.count ?? 0),
      totalBilledPaise,
      outstandingPaise,
    }),
  });
});

clientsRoutes.post('/', requirePermission('clients.create'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createClientSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  const [created] = await db
    .insert(clients)
    .values({
      name: body.name,
      companyName: emptyToNull(body.companyName) ?? null,
      email: emptyToNull(body.email) ?? null,
      phone: emptyToNull(body.phone) ?? null,
      whatsapp: emptyToNull(body.whatsapp) ?? null,
      billingAddress: emptyToNull(body.billingAddress) ?? null,
      gstin: emptyToNull(body.gstin)?.toUpperCase() ?? null,
      pan: emptyToNull(body.pan)?.toUpperCase() ?? null,
      stateCode: emptyToNull(body.stateCode) ?? null,
      currency: body.currency,
      notes: emptyToNull(body.notes) ?? null,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create client' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'client.created',
    entityType: 'client',
    entityId: created.id,
    summary: `Created client "${created.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json(
    {
      client: mapClientRow(created, {
        canViewContacts: hasPermission(auth.permissions, 'clients.view_contacts'),
        canViewInvoices: hasPermission(auth.permissions, 'invoices.view'),
        projectCount: 0,
        totalBilledPaise: 0,
        outstandingPaise: 0,
      }),
    },
    201,
  );
});

clientsRoutes.patch('/:id', requirePermission('clients.edit'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid client ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateClientSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [existing] = await db
    .select()
    .from(clients)
    .where(eq(clients.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Client not found' }, 404);
  }

  const body = parsed.data;
  const [updated] = await db
    .update(clients)
    .set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.companyName !== undefined ? { companyName: emptyToNull(body.companyName) ?? null } : {}),
      ...(body.email !== undefined ? { email: emptyToNull(body.email) ?? null } : {}),
      ...(body.phone !== undefined ? { phone: emptyToNull(body.phone) ?? null } : {}),
      ...(body.whatsapp !== undefined ? { whatsapp: emptyToNull(body.whatsapp) ?? null } : {}),
      ...(body.billingAddress !== undefined
        ? { billingAddress: emptyToNull(body.billingAddress) ?? null }
        : {}),
      ...(body.gstin !== undefined ? { gstin: emptyToNull(body.gstin)?.toUpperCase() ?? null } : {}),
      ...(body.pan !== undefined ? { pan: emptyToNull(body.pan)?.toUpperCase() ?? null } : {}),
      ...(body.stateCode !== undefined ? { stateCode: emptyToNull(body.stateCode) ?? null } : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.notes !== undefined ? { notes: emptyToNull(body.notes) ?? null } : {}),
      ...(body.isArchived !== undefined ? { isArchived: body.isArchived } : {}),
      updatedAt: new Date(),
    })
    .where(eq(clients.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update client' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'client.updated',
    entityType: 'client',
    entityId: updated.id,
    summary: `Updated client "${updated.name}"`,
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  const canViewContacts = hasPermission(auth.permissions, 'clients.view_contacts');
  const canViewInvoices = hasPermission(auth.permissions, 'invoices.view');

  const [projectAgg] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projects)
    .where(eq(projects.clientId, id));

  let totalBilledPaise = 0;
  let outstandingPaise = 0;
  if (canViewInvoices) {
    const [invAgg] = await db
      .select({
        totalBilled: sql<number>`coalesce(sum(${documents.totalPaise}), 0)::bigint`,
        outstanding: sql<number>`coalesce(sum(greatest(${documents.totalPaise} - ${documents.amountPaidPaise}, 0)), 0)::bigint`,
      })
      .from(documents)
      .where(
        sql`${documents.clientId} = ${id} and ${documents.type} = 'invoice' and ${documents.status} not in ('draft', 'void')`,
      );
    totalBilledPaise = Number(invAgg?.totalBilled ?? 0);
    outstandingPaise = Number(invAgg?.outstanding ?? 0);
  }

  return c.json({
    client: mapClientRow(updated, {
      canViewContacts,
      canViewInvoices,
      projectCount: Number(projectAgg?.count ?? 0),
      totalBilledPaise,
      outstandingPaise,
    }),
  });
});

clientsRoutes.delete('/:id', requirePermission('clients.delete'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid client ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(clients)
    .where(eq(clients.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Client not found' }, 404);
  }

  const [docCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(documents)
    .where(eq(documents.clientId, id));

  const [contractCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(contracts)
    .where(eq(contracts.clientId, id));

  const hasLinkedDocs = Number(docCount?.count ?? 0) > 0 || Number(contractCount?.count ?? 0) > 0;

  if (hasLinkedDocs) {
    await db
      .update(clients)
      .set({ isArchived: true, updatedAt: new Date() })
      .where(eq(clients.id, id));

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'client.archived',
      entityType: 'client',
      entityId: id,
      summary: `Archived client "${existing.name}" (linked documents exist)`,
      ipAddress: getClientIp(c),
    });

    return c.json({ archived: true, deleted: false, id });
  }

  await db.delete(clients).where(eq(clients.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'client.deleted',
    entityType: 'client',
    entityId: id,
    summary: `Deleted client "${existing.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true, archived: false, id });
});
