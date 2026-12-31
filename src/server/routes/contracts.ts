import { desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type {
  AiProvider,
  ClientDTO,
  ContractDTO,
  ContractStatus,
  CurrencyCode,
  StudioSettingsDTO,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { clients, contracts, projects, studioSettings } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { generateShareToken } from '../lib/crypto.js';
import { getClientIp, isUuid, requirePermission } from '../middleware/auth.js';
import { getNextDocumentNumber } from '../services/gst.js';
import { loadStudioLogo, renderContractPdf } from '../services/pdf.js';

const currencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createContractSchema = z.object({
  clientId: z.string().uuid(),
  projectId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(240),
  bodyMarkdown: z.string().min(1).max(100000),
  valuePaise: z.number().int().min(0).nullable().optional(),
  currency: currencySchema.default('INR'),
  effectiveDate: isoDateSchema.nullable().optional(),
  expiresAt: isoDateSchema.nullable().optional(),
});

const updateContractSchema = createContractSchema.partial();

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') return value;
  return 'INR';
}

function toContractStatus(value: string): ContractStatus {
  if (
    value === 'draft' ||
    value === 'sent' ||
    value === 'viewed' ||
    value === 'signed' ||
    value === 'expired' ||
    value === 'void'
  ) {
    return value;
  }
  return 'draft';
}

function mapStudioSettings(row: typeof studioSettings.$inferSelect): StudioSettingsDTO {
  return {
    id: row.id,
    studioName: row.studioName,
    legalName: row.legalName,
    email: row.email,
    phone: row.phone,
    website: row.website,
    address: row.address,
    gstin: row.gstin,
    pan: row.pan,
    stateCode: row.stateCode,
    defaultCurrency: toCurrency(row.defaultCurrency),
    defaultTaxRateBps: row.defaultTaxRateBps,
    invoicePrefix: row.invoicePrefix,
    quotePrefix: row.quotePrefix,
    contractPrefix: row.contractPrefix,
    defaultPaymentTerms: row.defaultPaymentTerms,
    defaultNotes: row.defaultNotes,
    bankAccountName: row.bankAccountName,
    bankName: row.bankName,
    bankAccountNumber: row.bankAccountNumber,
    bankIfsc: row.bankIfsc,
    upiId: row.upiId,
    logoR2Key: row.logoR2Key,
    renewalAlertDays: row.renewalAlertDays,
    invoiceReminderDays: row.invoiceReminderDays,
    whatsappAlertsEnabled: row.whatsappAlertsEnabled,
    emailAlertsEnabled: row.emailAlertsEnabled,
    whatsappRecipient: row.whatsappRecipient,
    alertEmailRecipient: row.alertEmailRecipient,
    aiProvider: (row.aiProvider === 'google' ? 'google' : 'openai') as AiProvider,
    aiModel: row.aiModel,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapClientDto(row: typeof clients.$inferSelect): ClientDTO {
  return {
    id: row.id,
    name: row.name,
    companyName: row.companyName,
    email: row.email,
    phone: row.phone,
    whatsapp: row.whatsapp,
    billingAddress: row.billingAddress,
    gstin: row.gstin,
    pan: row.pan,
    stateCode: row.stateCode,
    currency: toCurrency(row.currency),
    notes: row.notes,
    isArchived: row.isArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function hydrateContracts(
  db: Database,
  rows: (typeof contracts.$inferSelect)[],
): Promise<ContractDTO[]> {
  if (rows.length === 0) return [];

  const clientIds = Array.from(new Set(rows.map((r) => r.clientId)));
  const projectIds = Array.from(
    new Set(rows.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
  );

  const clientRows = await db
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(inArray(clients.id, clientIds));
  const clientMap = new Map<string, string>(clientRows.map((c) => [c.id, c.name]));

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
    contractNumber: row.contractNumber,
    clientId: row.clientId,
    clientName: clientMap.get(row.clientId) ?? undefined,
    projectId: row.projectId,
    projectName: row.projectId ? (projectMap.get(row.projectId) ?? null) : null,
    title: row.title,
    bodyMarkdown: row.bodyMarkdown,
    status: toContractStatus(row.status),
    valuePaise: row.valuePaise !== null ? Number(row.valuePaise) : null,
    currency: toCurrency(row.currency),
    effectiveDate: row.effectiveDate,
    expiresAt: row.expiresAt,
    shareToken: row.shareToken,
    signedByName: row.signedByName,
    signedByEmail: row.signedByEmail,
    signedAt: row.signedAt ? row.signedAt.toISOString() : null,
    signatureIp: row.signatureIp,
    pdfR2Key: row.pdfR2Key,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export const contractsRoutes = new Hono<AppEnv>();

contractsRoutes.get('/', requirePermission('contracts.view'), async (c) => {
  const db = c.get('db');
  const rows = await db
    .select()
    .from(contracts)
    .orderBy(desc(contracts.createdAt));

  return c.json({ contracts: await hydrateContracts(db, rows) });
});

contractsRoutes.get('/:id', requirePermission('contracts.view'), async (c) => {
  const db = c.get('db');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid contract ID' }, 400);
  }

  const [row] = await db
    .select()
    .from(contracts)
    .where(eq(contracts.id, id))
    .limit(1);

  if (!row) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  const [hydrated] = await hydrateContracts(db, [row]);
  return c.json({ contract: hydrated });
});

contractsRoutes.post('/', requirePermission('contracts.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createContractSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  const [clientRow] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, body.clientId))
    .limit(1);

  if (!clientRow) {
    return c.json({ error: 'Client not found' }, 404);
  }

  const [settingsRow] = await db
    .select({ contractPrefix: studioSettings.contractPrefix })
    .from(studioSettings)
    .limit(1);

  const prefix = settingsRow?.contractPrefix ?? 'CTR';
  const contractNumber = await getNextDocumentNumber(db, 'contract', prefix);
  const shareToken = generateShareToken(32);

  const [created] = await db
    .insert(contracts)
    .values({
      contractNumber,
      clientId: body.clientId,
      projectId: body.projectId ?? null,
      title: body.title,
      bodyMarkdown: body.bodyMarkdown,
      status: 'draft',
      valuePaise: body.valuePaise ?? null,
      currency: body.currency,
      effectiveDate: body.effectiveDate ?? null,
      expiresAt: body.expiresAt ?? null,
      shareToken,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create contract' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'contract.created',
    entityType: 'contract',
    entityId: created.id,
    summary: `Created contract ${created.contractNumber}: "${created.title}"`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateContracts(db, [created]);
  return c.json({ contract: hydrated }, 201);
});

contractsRoutes.patch('/:id', requirePermission('contracts.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid contract ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateContractSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [existing] = await db
    .select()
    .from(contracts)
    .where(eq(contracts.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  if (existing.status === 'signed') {
    return c.json({ error: 'Signed contracts cannot be modified' }, 409);
  }

  const body = parsed.data;
  const [updated] = await db
    .update(contracts)
    .set({
      ...(body.clientId !== undefined ? { clientId: body.clientId } : {}),
      ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.bodyMarkdown !== undefined ? { bodyMarkdown: body.bodyMarkdown } : {}),
      ...(body.valuePaise !== undefined ? { valuePaise: body.valuePaise } : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.effectiveDate !== undefined ? { effectiveDate: body.effectiveDate } : {}),
      ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}),
      pdfR2Key: null,
      updatedAt: new Date(),
    })
    .where(eq(contracts.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update contract' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'contract.updated',
    entityType: 'contract',
    entityId: updated.id,
    summary: `Updated contract ${updated.contractNumber}`,
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateContracts(db, [updated]);
  return c.json({ contract: hydrated });
});

contractsRoutes.post('/:id/send', requirePermission('contracts.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid contract ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(contracts)
    .where(eq(contracts.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  if (existing.status === 'void' || existing.status === 'signed') {
    return c.json({ error: `Cannot send a ${existing.status} contract` }, 409);
  }

  const [updated] = await db
    .update(contracts)
    .set({
      status: 'sent',
      pdfR2Key: null,
      updatedAt: new Date(),
    })
    .where(eq(contracts.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to mark contract as sent' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'contract.sent',
    entityType: 'contract',
    entityId: updated.id,
    summary: `Marked contract ${updated.contractNumber} as sent`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateContracts(db, [updated]);
  return c.json({ contract: hydrated });
});

contractsRoutes.post('/:id/void', requirePermission('contracts.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid contract ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(contracts)
    .where(eq(contracts.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  const [updated] = await db
    .update(contracts)
    .set({
      status: 'void',
      pdfR2Key: null,
      updatedAt: new Date(),
    })
    .where(eq(contracts.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to void contract' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'contract.voided',
    entityType: 'contract',
    entityId: updated.id,
    summary: `Voided contract ${updated.contractNumber}`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateContracts(db, [updated]);
  return c.json({ contract: hydrated });
});

contractsRoutes.get('/:id/pdf', requirePermission('contracts.view'), async (c) => {
  const db = c.get('db');
  const id = c.req.param('id');
  const refresh = c.req.query('refresh') === '1';
  const download = c.req.query('download') === '1';
  const disposition = download ? 'attachment' : 'inline';

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid contract ID' }, 400);
  }

  const [contractRow] = await db
    .select()
    .from(contracts)
    .where(eq(contracts.id, id))
    .limit(1);

  if (!contractRow) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  const filename = `${contractRow.contractNumber.replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;

  if (contractRow.pdfR2Key && !refresh) {
    const cached = await c.env.STUDIO_FILES.get(contractRow.pdfR2Key);
    if (cached) {
      return new Response(cached.body, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${disposition}; filename="${filename}"`,
          'Cache-Control': 'private, max-age=300',
        },
      });
    }
  }

  const [studioRow] = await db.select().from(studioSettings).limit(1);
  const [clientRow] = await db
    .select()
    .from(clients)
    .where(eq(clients.id, contractRow.clientId))
    .limit(1);

  if (!studioRow || !clientRow) {
    return c.json({ error: 'Missing studio settings or client record' }, 500);
  }

  const [contractDto] = await hydrateContracts(db, [contractRow]);
  if (!contractDto) {
    return c.json({ error: 'Failed to prepare contract DTO' }, 500);
  }

  const logo = await loadStudioLogo(c.env, studioRow.logoR2Key);
  const pdfBytes = await renderContractPdf(
    contractDto,
    mapStudioSettings(studioRow),
    mapClientDto(clientRow),
    logo,
  );

  const key = `contracts/${contractRow.id}/${contractRow.contractNumber.replace(/[^A-Za-z0-9._-]/g, '-')}-${Date.now()}.pdf`;
  await c.env.STUDIO_FILES.put(key, pdfBytes, {
    httpMetadata: {
      contentType: 'application/pdf',
    },
  });

  await db
    .update(contracts)
    .set({ pdfR2Key: key, updatedAt: new Date() })
    .where(eq(contracts.id, contractRow.id));

  return new Response(new Uint8Array(pdfBytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${disposition}; filename="${filename}"`,
      'Cache-Control': 'private, max-age=300',
    },
  });
});
