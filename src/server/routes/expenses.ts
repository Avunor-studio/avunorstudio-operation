import { desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { CurrencyCode, ExpenseDTO } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { clients, expenses, projects } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { getClientIp, isUuid, requirePermission } from '../middleware/auth.js';

const MAX_RECEIPT_BYTES = 10 * 1024 * 1024; // 10 MB

const currencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createExpenseSchema = z.object({
  projectId: z.string().uuid().nullable().optional(),
  clientId: z.string().uuid().nullable().optional(),
  category: z.string().trim().min(1).max(100),
  vendor: z.string().trim().max(160).nullable().optional(),
  description: z.string().trim().min(1).max(500),
  amountPaise: z.number().int().min(0),
  taxPaise: z.number().int().min(0).default(0),
  currency: currencySchema.default('INR'),
  expenseDate: isoDateSchema,
  isReimbursable: z.boolean().default(false),
  notes: z.string().trim().max(2000).nullable().optional(),
});

const updateExpenseSchema = createExpenseSchema.partial();

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') return value;
  return 'INR';
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function sanitizeFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'receipt';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'receipt';
}

async function hydrateExpenses(
  db: Database,
  rows: (typeof expenses.$inferSelect)[],
): Promise<ExpenseDTO[]> {
  if (rows.length === 0) return [];

  const projectIds = Array.from(
    new Set(rows.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
  );
  const clientIds = Array.from(
    new Set(rows.map((r) => r.clientId).filter((v): v is string => Boolean(v))),
  );

  const projectMap = new Map<string, string>();
  if (projectIds.length > 0) {
    const projectRows = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(inArray(projects.id, projectIds));
    for (const p of projectRows) projectMap.set(p.id, p.name);
  }

  const clientMap = new Map<string, string>();
  if (clientIds.length > 0) {
    const clientRows = await db
      .select({ id: clients.id, name: clients.name })
      .from(clients)
      .where(inArray(clients.id, clientIds));
    for (const c of clientRows) clientMap.set(c.id, c.name);
  }

  return rows.map((row) => ({
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectId ? (projectMap.get(row.projectId) ?? null) : null,
    clientId: row.clientId,
    clientName: row.clientId ? (clientMap.get(row.clientId) ?? null) : null,
    category: row.category,
    vendor: row.vendor,
    description: row.description,
    amountPaise: Number(row.amountPaise),
    taxPaise: Number(row.taxPaise),
    currency: toCurrency(row.currency),
    expenseDate: row.expenseDate,
    isReimbursable: row.isReimbursable,
    receiptR2Key: row.receiptR2Key,
    notes: row.notes,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export const expensesRoutes = new Hono<AppEnv>();

expensesRoutes.get('/', requirePermission('expenses.view'), async (c) => {
  const db = c.get('db');
  const rows = await db
    .select()
    .from(expenses)
    .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt));

  return c.json({ expenses: await hydrateExpenses(db, rows) });
});

expensesRoutes.post('/', requirePermission('expenses.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createExpenseSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  const [created] = await db
    .insert(expenses)
    .values({
      projectId: body.projectId ?? null,
      clientId: body.clientId ?? null,
      category: body.category,
      vendor: emptyToNull(body.vendor) ?? null,
      description: body.description,
      amountPaise: body.amountPaise,
      taxPaise: body.taxPaise,
      currency: body.currency,
      expenseDate: body.expenseDate,
      isReimbursable: body.isReimbursable,
      notes: emptyToNull(body.notes) ?? null,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create expense' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'expense.created',
    entityType: 'expense',
    entityId: created.id,
    summary: `Recorded expense "${created.description}" (${created.expenseDate})`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateExpenses(db, [created]);
  return c.json({ expense: hydrated }, 201);
});

expensesRoutes.patch('/:id', requirePermission('expenses.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid expense ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateExpenseSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [existing] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Expense not found' }, 404);
  }

  const body = parsed.data;
  const [updated] = await db
    .update(expenses)
    .set({
      ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      ...(body.clientId !== undefined ? { clientId: body.clientId } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.vendor !== undefined ? { vendor: emptyToNull(body.vendor) ?? null } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.amountPaise !== undefined ? { amountPaise: body.amountPaise } : {}),
      ...(body.taxPaise !== undefined ? { taxPaise: body.taxPaise } : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.expenseDate !== undefined ? { expenseDate: body.expenseDate } : {}),
      ...(body.isReimbursable !== undefined ? { isReimbursable: body.isReimbursable } : {}),
      ...(body.notes !== undefined ? { notes: emptyToNull(body.notes) ?? null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(expenses.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update expense' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'expense.updated',
    entityType: 'expense',
    entityId: updated.id,
    summary: `Updated expense "${updated.description}"`,
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateExpenses(db, [updated]);
  return c.json({ expense: hydrated });
});

expensesRoutes.delete('/:id', requirePermission('expenses.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid expense ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Expense not found' }, 404);
  }

  if (existing.receiptR2Key) {
    await c.env.STUDIO_FILES.delete(existing.receiptR2Key);
  }

  await db.delete(expenses).where(eq(expenses.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'expense.deleted',
    entityType: 'expense',
    entityId: id,
    summary: `Deleted expense "${existing.description}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true, id });
});

expensesRoutes.post('/:id/receipt', requirePermission('expenses.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid expense ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(expenses)
    .where(eq(expenses.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Expense not found' }, 404);
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: 'Expected multipart form-data body' }, 400);
  }

  const fileEntry = formData.get('file');
  if (!(fileEntry instanceof File)) {
    return c.json({ error: 'Missing "file" field in form data' }, 400);
  }

  if (fileEntry.size === 0) {
    return c.json({ error: 'Uploaded file is empty' }, 400);
  }

  if (fileEntry.size > MAX_RECEIPT_BYTES) {
    return c.json({ error: 'Receipt file must be 10 MB or smaller' }, 413);
  }

  const safeName = sanitizeFilename(fileEntry.name);
  const key = `receipts/${id}/${safeName}`;
  const bytes = new Uint8Array(await fileEntry.arrayBuffer());

  await c.env.STUDIO_FILES.put(key, bytes, {
    httpMetadata: {
      contentType: fileEntry.type || 'application/octet-stream',
    },
  });

  if (existing.receiptR2Key && existing.receiptR2Key !== key) {
    await c.env.STUDIO_FILES.delete(existing.receiptR2Key);
  }

  const [updated] = await db
    .update(expenses)
    .set({
      receiptR2Key: key,
      updatedAt: new Date(),
    })
    .where(eq(expenses.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to attach receipt' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'expense.receipt_uploaded',
    entityType: 'expense',
    entityId: id,
    summary: `Uploaded receipt "${safeName}" for expense "${existing.description}"`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateExpenses(db, [updated]);
  return c.json({ expense: hydrated, receiptR2Key: key });
});

expensesRoutes.get('/:id/receipt', requirePermission('expenses.view'), async (c) => {
  const db = c.get('db');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid expense ID' }, 400);
  }

  const [existing] = await db
    .select({ receiptR2Key: expenses.receiptR2Key })
    .from(expenses)
    .where(eq(expenses.id, id))
    .limit(1);

  if (!existing || !existing.receiptR2Key) {
    return c.json({ error: 'Receipt not found' }, 404);
  }

  const obj = await c.env.STUDIO_FILES.get(existing.receiptR2Key);
  if (!obj) {
    return c.json({ error: 'Receipt file missing in storage' }, 404);
  }

  const filename = existing.receiptR2Key.split('/').pop() ?? 'receipt';
  const headers = new Headers();
  headers.set('Content-Type', obj.httpMetadata?.contentType ?? 'application/octet-stream');
  headers.set('Content-Disposition', `inline; filename="${filename}"`);
  headers.set('Cache-Control', 'private, max-age=300');

  return new Response(obj.body, { status: 200, headers });
});
