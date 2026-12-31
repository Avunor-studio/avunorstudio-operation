import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { hasPermission } from '../../shared/permissions.js';
import type {
  AiProvider,
  ClientDTO,
  CurrencyCode,
  DocumentDTO,
  DocumentItemDTO,
  DocumentStatus,
  DocumentType,
  PaymentDTO,
  PaymentMethod,
  StudioSettingsDTO,
} from '../../shared/types.js';
import {
  clients,
  documentItems,
  documents,
  payments,
  projects,
  studioSettings,
  teamMembers,
} from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { generateShareToken } from '../lib/crypto.js';
import { isUuid, requireAnyPermission, requirePermission } from '../middleware/auth.js';
import { calculateDocumentTotals, getNextDocumentNumber } from '../services/gst.js';
import { loadStudioLogo, renderDocumentPdf } from '../services/pdf.js';

const itemInputSchema = z.object({
  description: z.string().min(1).max(400),
  hsnSac: z.string().max(30).nullable().optional(),
  quantity: z.number().positive(),
  unit: z.string().max(40).optional(),
  unitPricePaise: z.number().int().min(0),
  taxRateBps: z.number().int().min(0).max(5000),
});

const createDocumentSchema = z.object({
  type: z.enum(['quote', 'invoice']),
  clientId: z.string().uuid(),
  projectId: z.string().uuid().nullable().optional(),
  title: z.string().max(240).nullable().optional(),
  currency: z.enum(['INR', 'USD', 'EUR', 'GBP']).optional(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  isInterstate: z.boolean().optional(),
  discountPaise: z.number().int().min(0).optional(),
  notes: z.string().max(2000).nullable().optional(),
  terms: z.string().max(2000).nullable().optional(),
  status: z.enum(['draft', 'sent']).optional(),
  items: z.array(itemInputSchema).min(1),
});

const updateDocumentSchema = z.object({
  projectId: z.string().uuid().nullable().optional(),
  title: z.string().max(240).nullable().optional(),
  currency: z.enum(['INR', 'USD', 'EUR', 'GBP']).optional(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  isInterstate: z.boolean().optional(),
  discountPaise: z.number().int().min(0).optional(),
  notes: z.string().max(2000).nullable().optional(),
  terms: z.string().max(2000).nullable().optional(),
  status: z
    .enum(['draft', 'sent', 'viewed', 'accepted', 'partially_paid', 'paid', 'overdue', 'void', 'rejected'])
    .optional(),
  items: z.array(itemInputSchema).min(1).optional(),
});

const recordPaymentSchema = z.object({
  amountPaise: z.number().int().positive(),
  method: z.enum(['bank_transfer', 'upi', 'card', 'cash', 'cheque', 'other']),
  reference: z.string().max(160).nullable().optional(),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

function toItemDTO(row: typeof documentItems.$inferSelect): DocumentItemDTO {
  return {
    id: row.id,
    documentId: row.documentId,
    description: row.description,
    hsnSac: row.hsnSac,
    quantity: Number(row.quantity),
    unit: row.unit,
    unitPricePaise: row.unitPricePaise,
    taxRateBps: row.taxRateBps,
    lineSubtotalPaise: row.lineSubtotalPaise,
    lineTaxPaise: row.lineTaxPaise,
    lineTotalPaise: row.lineTotalPaise,
    sortOrder: row.sortOrder,
  };
}

function toPaymentDTO(
  row: typeof payments.$inferSelect,
  recordedByName?: string | null,
): PaymentDTO {
  return {
    id: row.id,
    documentId: row.documentId,
    amountPaise: row.amountPaise,
    method: row.method as PaymentMethod,
    reference: row.reference,
    paidAt: row.paidAt,
    notes: row.notes,
    recordedBy: row.recordedBy,
    recordedByName: recordedByName ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toDocumentDTO(
  row: typeof documents.$inferSelect,
  extra?: {
    clientName?: string | null;
    projectName?: string | null;
    items?: DocumentItemDTO[];
    payments?: PaymentDTO[];
  },
): DocumentDTO {
  return {
    id: row.id,
    type: row.type as DocumentType,
    docNumber: row.docNumber,
    status: row.status as DocumentStatus,
    clientId: row.clientId,
    clientName: extra?.clientName ?? undefined,
    projectId: row.projectId,
    projectName: extra?.projectName ?? null,
    convertedFromQuoteId: row.convertedFromQuoteId,
    title: row.title,
    currency: row.currency as CurrencyCode,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    validUntil: row.validUntil,
    isInterstate: row.isInterstate,
    subtotalPaise: row.subtotalPaise,
    discountPaise: row.discountPaise,
    cgstPaise: row.cgstPaise,
    sgstPaise: row.sgstPaise,
    igstPaise: row.igstPaise,
    taxTotalPaise: row.taxTotalPaise,
    totalPaise: row.totalPaise,
    amountPaidPaise: row.amountPaidPaise,
    balanceDuePaise: Math.max(0, row.totalPaise - row.amountPaidPaise),
    notes: row.notes,
    terms: row.terms,
    shareToken: row.shareToken,
    pdfR2Key: row.pdfR2Key,
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    viewedAt: row.viewedAt ? row.viewedAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    items: extra?.items,
    payments: extra?.payments,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toClientDTO(row: typeof clients.$inferSelect): ClientDTO {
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
    currency: row.currency as CurrencyCode,
    notes: row.notes,
    isArchived: row.isArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStudioSettingsDTO(row: typeof studioSettings.$inferSelect | undefined): StudioSettingsDTO {
  return {
    id: row?.id ?? '',
    studioName: row?.studioName ?? 'Avunor Studio',
    legalName: row?.legalName ?? null,
    email: row?.email ?? null,
    phone: row?.phone ?? null,
    website: row?.website ?? null,
    address: row?.address ?? null,
    gstin: row?.gstin ?? null,
    pan: row?.pan ?? null,
    stateCode: row?.stateCode ?? null,
    defaultCurrency: (row?.defaultCurrency as CurrencyCode) ?? 'INR',
    defaultTaxRateBps: row?.defaultTaxRateBps ?? 1800,
    invoicePrefix: row?.invoicePrefix ?? 'INV',
    quotePrefix: row?.quotePrefix ?? 'QT',
    contractPrefix: row?.contractPrefix ?? 'CTR',
    defaultPaymentTerms: row?.defaultPaymentTerms ?? null,
    defaultNotes: row?.defaultNotes ?? null,
    bankAccountName: row?.bankAccountName ?? null,
    bankName: row?.bankName ?? null,
    bankAccountNumber: row?.bankAccountNumber ?? null,
    bankIfsc: row?.bankIfsc ?? null,
    upiId: row?.upiId ?? null,
    logoR2Key: row?.logoR2Key ?? null,
    renewalAlertDays: row?.renewalAlertDays ?? [30, 14, 7, 1],
    invoiceReminderDays: row?.invoiceReminderDays ?? [7, 0, -3, -7],
    whatsappAlertsEnabled: row?.whatsappAlertsEnabled ?? false,
    emailAlertsEnabled: row?.emailAlertsEnabled ?? true,
    whatsappRecipient: row?.whatsappRecipient ?? null,
    alertEmailRecipient: row?.alertEmailRecipient ?? null,
    aiProvider: (row?.aiProvider === 'google' ? 'google' : 'openai') as AiProvider,
    aiModel: row?.aiModel ?? null,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : new Date().toISOString(),
  };
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

const documentsRoute = new Hono<AppEnv>();

// GET /api/documents
documentsRoute.get('/', requireAnyPermission(['quotes.view', 'invoices.view']), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const typeParam = c.req.query('type');
  const statusParam = c.req.query('status');
  const clientIdParam = c.req.query('clientId');
  const projectIdParam = c.req.query('projectId');

  const canViewQuotes = hasPermission(auth.permissions, 'quotes.view');
  const canViewInvoices = hasPermission(auth.permissions, 'invoices.view');

  const conditions = [];
  if (typeParam === 'quote') {
    if (!canViewQuotes) return c.json({ error: 'Forbidden: missing quotes.view permission' }, 403);
    conditions.push(eq(documents.type, 'quote'));
  } else if (typeParam === 'invoice') {
    if (!canViewInvoices) return c.json({ error: 'Forbidden: missing invoices.view permission' }, 403);
    conditions.push(eq(documents.type, 'invoice'));
  } else if (canViewQuotes && !canViewInvoices) {
    conditions.push(eq(documents.type, 'quote'));
  } else if (canViewInvoices && !canViewQuotes) {
    conditions.push(eq(documents.type, 'invoice'));
  }

  if (statusParam) conditions.push(eq(documents.status, statusParam));
  if (clientIdParam) conditions.push(eq(documents.clientId, clientIdParam));
  if (projectIdParam) conditions.push(eq(documents.projectId, projectIdParam));

  const rows = await db
    .select({
      doc: documents,
      clientName: clients.name,
      projectName: projects.name,
    })
    .from(documents)
    .leftJoin(clients, eq(documents.clientId, clients.id))
    .leftJoin(projects, eq(documents.projectId, projects.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(documents.issueDate), desc(documents.createdAt));

  return c.json({
    documents: rows.map((r) =>
      toDocumentDTO(r.doc, {
        clientName: r.clientName,
        projectName: r.projectName,
      }),
    ),
  });
});

// GET /api/documents/:id
documentsRoute.get('/:id', requireAnyPermission(['quotes.view', 'invoices.view']), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid document ID' }, 400);

  const rows = await db
    .select({
      doc: documents,
      clientName: clients.name,
      projectName: projects.name,
    })
    .from(documents)
    .leftJoin(clients, eq(documents.clientId, clients.id))
    .leftJoin(projects, eq(documents.projectId, projects.id))
    .where(eq(documents.id, id))
    .limit(1);

  const found = rows[0];
  if (!found) return c.json({ error: 'Document not found' }, 404);

  const requiredPerm = found.doc.type === 'quote' ? 'quotes.view' : 'invoices.view';
  if (!hasPermission(auth.permissions, requiredPerm)) {
    return c.json({ error: `Forbidden: missing ${requiredPerm} permission` }, 403);
  }

  const itemRows = await db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, id))
    .orderBy(asc(documentItems.sortOrder));

  const paymentRows = await db
    .select({
      payment: payments,
      recordedByName: teamMembers.fullName,
    })
    .from(payments)
    .leftJoin(teamMembers, eq(payments.recordedBy, teamMembers.id))
    .where(eq(payments.documentId, id))
    .orderBy(desc(payments.paidAt), desc(payments.createdAt));

  return c.json({
    document: toDocumentDTO(found.doc, {
      clientName: found.clientName,
      projectName: found.projectName,
      items: itemRows.map(toItemDTO),
      payments: paymentRows.map((p) => toPaymentDTO(p.payment, p.recordedByName)),
    }),
  });
});

// POST /api/documents
documentsRoute.post('/', requireAnyPermission(['quotes.manage', 'invoices.manage']), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createDocumentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  const requiredPerm = input.type === 'quote' ? 'quotes.manage' : 'invoices.manage';
  if (!hasPermission(auth.permissions, requiredPerm)) {
    return c.json({ error: `Forbidden: missing ${requiredPerm} permission` }, 403);
  }

  const clientRows = await db.select().from(clients).where(eq(clients.id, input.clientId)).limit(1);
  if (!clientRows[0]) {
    return c.json({ error: 'Client not found' }, 404);
  }

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const settings = settingsRows[0];
  const prefix = input.type === 'quote' ? settings?.quotePrefix ?? 'QT' : settings?.invoicePrefix ?? 'INV';
  const issueDate = input.issueDate ?? todayIsoDate();
  const isInterstate =
    input.isInterstate ??
    Boolean(
      settings?.stateCode &&
        clientRows[0].stateCode &&
        settings.stateCode.trim() !== clientRows[0].stateCode.trim(),
    );

  const totals = calculateDocumentTotals({
    items: input.items,
    discountPaise: input.discountPaise ?? 0,
    isInterstate,
  });

  const docNumber = await getNextDocumentNumber(db, input.type, prefix, new Date(`${issueDate}T00:00:00Z`));
  const shareToken = generateShareToken(32);
  const initialStatus = input.status ?? 'draft';

  const [created] = await db
    .insert(documents)
    .values({
      type: input.type,
      docNumber,
      status: initialStatus,
      clientId: input.clientId,
      projectId: input.projectId ?? null,
      title: input.title?.trim() ?? null,
      currency: input.currency ?? clientRows[0].currency ?? settings?.defaultCurrency ?? 'INR',
      issueDate,
      dueDate: input.dueDate ?? null,
      validUntil: input.validUntil ?? null,
      isInterstate,
      subtotalPaise: totals.subtotalPaise,
      discountPaise: totals.discountPaise,
      cgstPaise: totals.cgstPaise,
      sgstPaise: totals.sgstPaise,
      igstPaise: totals.igstPaise,
      taxTotalPaise: totals.taxTotalPaise,
      totalPaise: totals.totalPaise,
      amountPaidPaise: 0,
      notes: input.notes ?? settings?.defaultNotes ?? null,
      terms: input.terms ?? settings?.defaultPaymentTerms ?? null,
      shareToken,
      sentAt: initialStatus === 'sent' ? new Date() : null,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create document' }, 500);
  }

  const insertedItems = await db
    .insert(documentItems)
    .values(
      totals.items.map((line) => ({
        documentId: created.id,
        description: line.description,
        hsnSac: line.hsnSac,
        quantity: String(line.quantity),
        unit: line.unit,
        unitPricePaise: line.unitPricePaise,
        taxRateBps: line.taxRateBps,
        lineSubtotalPaise: line.lineSubtotalPaise,
        lineTaxPaise: line.lineTaxPaise,
        lineTotalPaise: line.lineTotalPaise,
        sortOrder: line.sortOrder,
      })),
    )
    .returning();

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: `${input.type}.created`,
    entityType: 'document',
    entityId: created.id,
    summary: `Created ${input.type} ${created.docNumber} for ${clientRows[0].name}`,
    metadata: { docNumber: created.docNumber, totalPaise: created.totalPaise },
  });

  return c.json(
    {
      document: toDocumentDTO(created, {
        clientName: clientRows[0].name,
        items: insertedItems.map(toItemDTO),
        payments: [],
      }),
    },
    201,
  );
});

// PATCH /api/documents/:id
documentsRoute.patch('/:id', requireAnyPermission(['quotes.manage', 'invoices.manage']), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid document ID' }, 400);

  const existingRows = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  const existing = existingRows[0];
  if (!existing) return c.json({ error: 'Document not found' }, 404);

  const requiredPerm = existing.type === 'quote' ? 'quotes.manage' : 'invoices.manage';
  if (!hasPermission(auth.permissions, requiredPerm)) {
    return c.json({ error: `Forbidden: missing ${requiredPerm} permission` }, 403);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateDocumentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  const nextIsInterstate = input.isInterstate ?? existing.isInterstate;
  const nextDiscount = input.discountPaise ?? existing.discountPaise;

  let totalsUpdate: Partial<typeof documents.$inferInsert> = {};
  if (input.items || input.isInterstate !== undefined || input.discountPaise !== undefined) {
    const sourceItems = input.items
      ? input.items
      : (
          await db
            .select()
            .from(documentItems)
            .where(eq(documentItems.documentId, id))
            .orderBy(asc(documentItems.sortOrder))
        ).map((row) => ({
          description: row.description,
          hsnSac: row.hsnSac,
          quantity: Number(row.quantity),
          unit: row.unit,
          unitPricePaise: row.unitPricePaise,
          taxRateBps: row.taxRateBps,
        }));

    const totals = calculateDocumentTotals({
      items: sourceItems,
      discountPaise: nextDiscount,
      isInterstate: nextIsInterstate,
    });

    totalsUpdate = {
      isInterstate: nextIsInterstate,
      subtotalPaise: totals.subtotalPaise,
      discountPaise: totals.discountPaise,
      cgstPaise: totals.cgstPaise,
      sgstPaise: totals.sgstPaise,
      igstPaise: totals.igstPaise,
      taxTotalPaise: totals.taxTotalPaise,
      totalPaise: totals.totalPaise,
    };

    if (input.items) {
      await db.delete(documentItems).where(eq(documentItems.documentId, id));
      await db.insert(documentItems).values(
        totals.items.map((line) => ({
          documentId: id,
          description: line.description,
          hsnSac: line.hsnSac,
          quantity: String(line.quantity),
          unit: line.unit,
          unitPricePaise: line.unitPricePaise,
          taxRateBps: line.taxRateBps,
          lineSubtotalPaise: line.lineSubtotalPaise,
          lineTaxPaise: line.lineTaxPaise,
          lineTotalPaise: line.lineTotalPaise,
          sortOrder: line.sortOrder,
        })),
      );
    }
  }

  const nextStatus = input.status ?? existing.status;
  const [updated] = await db
    .update(documents)
    .set({
      projectId: input.projectId !== undefined ? input.projectId : existing.projectId,
      title: input.title !== undefined ? input.title : existing.title,
      currency: input.currency ?? existing.currency,
      issueDate: input.issueDate ?? existing.issueDate,
      dueDate: input.dueDate !== undefined ? input.dueDate : existing.dueDate,
      validUntil: input.validUntil !== undefined ? input.validUntil : existing.validUntil,
      notes: input.notes !== undefined ? input.notes : existing.notes,
      terms: input.terms !== undefined ? input.terms : existing.terms,
      status: nextStatus,
      sentAt: nextStatus === 'sent' && !existing.sentAt ? new Date() : existing.sentAt,
      pdfR2Key: null, // Invalidate cached PDF on any modification
      updatedAt: new Date(),
      ...totalsUpdate,
    })
    .where(eq(documents.id, id))
    .returning();

  const updatedItems = await db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, id))
    .orderBy(asc(documentItems.sortOrder));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: `${existing.type}.updated`,
    entityType: 'document',
    entityId: id,
    summary: `Updated ${existing.type} ${existing.docNumber}`,
    metadata: { status: nextStatus },
  });

  return c.json({
    document: updated
      ? toDocumentDTO(updated, { items: updatedItems.map(toItemDTO) })
      : null,
  });
});

// DELETE /api/documents/:id
documentsRoute.delete('/:id', requireAnyPermission(['quotes.manage', 'invoices.manage']), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid document ID' }, 400);

  const existingRows = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  const existing = existingRows[0];
  if (!existing) return c.json({ error: 'Document not found' }, 404);

  const requiredPerm = existing.type === 'quote' ? 'quotes.manage' : 'invoices.manage';
  if (!hasPermission(auth.permissions, requiredPerm)) {
    return c.json({ error: `Forbidden: missing ${requiredPerm} permission` }, 403);
  }

  if (existing.status === 'draft') {
    await db.delete(documents).where(eq(documents.id, id));
    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: `${existing.type}.deleted`,
      entityType: 'document',
      entityId: id,
      summary: `Deleted draft ${existing.type} ${existing.docNumber}`,
    });
    return c.json({ ok: true, action: 'deleted' });
  }

  if (existing.type === 'invoice' && existing.status !== 'void') {
    const [voided] = await db
      .update(documents)
      .set({ status: 'void', pdfR2Key: null, updatedAt: new Date() })
      .where(eq(documents.id, id))
      .returning();
    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'invoice.voided',
      entityType: 'document',
      entityId: id,
      summary: `Voided invoice ${existing.docNumber}`,
    });
    return c.json({ ok: true, action: 'voided', document: voided ? toDocumentDTO(voided) : null });
  }

  return c.json({ error: `Cannot delete ${existing.type} with status "${existing.status}"` }, 400);
});

// POST /api/documents/:id/convert (quote -> invoice)
documentsRoute.post(
  '/:id/convert',
  requirePermission('quotes.manage'),
  requirePermission('invoices.manage'),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const id = c.req.param('id');
    if (!isUuid(id)) return c.json({ error: 'Invalid document ID' }, 400);

    const quoteRows = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
    const quote = quoteRows[0];
    if (!quote) return c.json({ error: 'Quote not found' }, 404);
    if (quote.type !== 'quote') {
      return c.json({ error: 'Only quotes can be converted to invoices' }, 400);
    }

    const quoteItems = await db
      .select()
      .from(documentItems)
      .where(eq(documentItems.documentId, id))
      .orderBy(asc(documentItems.sortOrder));

    const settingsRows = await db.select().from(studioSettings).limit(1);
    const invoicePrefix = settingsRows[0]?.invoicePrefix ?? 'INV';
    const issueDate = todayIsoDate();
    const docNumber = await getNextDocumentNumber(db, 'invoice', invoicePrefix, new Date(`${issueDate}T00:00:00Z`));
    const shareToken = generateShareToken(32);

    const [invoice] = await db
      .insert(documents)
      .values({
        type: 'invoice',
        docNumber,
        status: 'draft',
        clientId: quote.clientId,
        projectId: quote.projectId,
        convertedFromQuoteId: quote.id,
        title: quote.title,
        currency: quote.currency,
        issueDate,
        dueDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
        isInterstate: quote.isInterstate,
        subtotalPaise: quote.subtotalPaise,
        discountPaise: quote.discountPaise,
        cgstPaise: quote.cgstPaise,
        sgstPaise: quote.sgstPaise,
        igstPaise: quote.igstPaise,
        taxTotalPaise: quote.taxTotalPaise,
        totalPaise: quote.totalPaise,
        amountPaidPaise: 0,
        notes: quote.notes,
        terms: quote.terms,
        shareToken,
        createdBy: auth.member.id,
      })
      .returning();

    if (!invoice) return c.json({ error: 'Failed to create invoice' }, 500);

    const copiedItems =
      quoteItems.length > 0
        ? await db
            .insert(documentItems)
            .values(
              quoteItems.map((line) => ({
                documentId: invoice.id,
                description: line.description,
                hsnSac: line.hsnSac,
                quantity: line.quantity,
                unit: line.unit,
                unitPricePaise: line.unitPricePaise,
                taxRateBps: line.taxRateBps,
                lineSubtotalPaise: line.lineSubtotalPaise,
                lineTaxPaise: line.lineTaxPaise,
                lineTotalPaise: line.lineTotalPaise,
                sortOrder: line.sortOrder,
              })),
            )
            .returning()
        : [];

    await db
      .update(documents)
      .set({ status: 'accepted', updatedAt: new Date() })
      .where(eq(documents.id, quote.id));

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'quote.converted',
      entityType: 'document',
      entityId: invoice.id,
      summary: `Converted quote ${quote.docNumber} to invoice ${invoice.docNumber}`,
      metadata: { quoteId: quote.id, invoiceId: invoice.id, invoiceNumber: invoice.docNumber },
    });

    return c.json(
      {
        invoice: toDocumentDTO(invoice, {
          items: copiedItems.map(toItemDTO),
          payments: [],
        }),
      },
      201,
    );
  },
);

// POST /api/documents/:id/payments
documentsRoute.post('/:id/payments', requirePermission('payments.record'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid document ID' }, 400);

  const docRows = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  const doc = docRows[0];
  if (!doc) return c.json({ error: 'Document not found' }, 404);
  if (doc.type !== 'invoice') {
    return c.json({ error: 'Payments can only be recorded against invoices' }, 400);
  }
  if (doc.status === 'void') {
    return c.json({ error: 'Cannot record payment against a void invoice' }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = recordPaymentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  const [payment] = await db
    .insert(payments)
    .values({
      documentId: id,
      amountPaise: input.amountPaise,
      method: input.method,
      reference: input.reference?.trim() ?? null,
      paidAt: input.paidAt ?? todayIsoDate(),
      notes: input.notes?.trim() ?? null,
      recordedBy: auth.member.id,
    })
    .returning();

  const sumRows = await db
    .select({ total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)` })
    .from(payments)
    .where(eq(payments.documentId, id));

  const amountPaidPaise = Number(sumRows[0]?.total ?? 0);
  const isFullyPaid = amountPaidPaise >= doc.totalPaise;
  const nextStatus: DocumentStatus = isFullyPaid ? 'paid' : 'partially_paid';

  const [updatedDoc] = await db
    .update(documents)
    .set({
      amountPaidPaise,
      status: nextStatus,
      paidAt: isFullyPaid ? new Date() : doc.paidAt,
      pdfR2Key: null,
      updatedAt: new Date(),
    })
    .where(eq(documents.id, id))
    .returning();

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'payment.recorded',
    entityType: 'document',
    entityId: id,
    summary: `Recorded payment of ${input.amountPaise} paise on ${doc.docNumber} (${nextStatus})`,
    metadata: { paymentId: payment?.id, amountPaise: input.amountPaise, method: input.method },
  });

  return c.json(
    {
      payment: payment ? toPaymentDTO(payment, auth.member.fullName) : null,
      document: updatedDoc ? toDocumentDTO(updatedDoc) : null,
    },
    201,
  );
});

// GET /api/documents/:id/pdf
documentsRoute.get('/:id/pdf', requireAnyPermission(['quotes.view', 'invoices.view']), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid document ID' }, 400);

  const rows = await db
    .select({ doc: documents, client: clients })
    .from(documents)
    .innerJoin(clients, eq(documents.clientId, clients.id))
    .where(eq(documents.id, id))
    .limit(1);

  const found = rows[0];
  if (!found) return c.json({ error: 'Document not found' }, 404);

  const requiredPerm = found.doc.type === 'quote' ? 'quotes.view' : 'invoices.view';
  if (!hasPermission(auth.permissions, requiredPerm)) {
    return c.json({ error: `Forbidden: missing ${requiredPerm} permission` }, 403);
  }

  const filename = `${found.doc.docNumber.replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;
  const download = c.req.query('download') === '1';
  const refresh = c.req.query('refresh') === '1';
  const disposition = download ? 'attachment' : 'inline';

  // Serve cached PDF from R2 if present
  if (found.doc.pdfR2Key && !refresh) {
    const cached = await c.env.STUDIO_FILES.get(found.doc.pdfR2Key);
    if (cached) {
      return new Response(cached.body, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${disposition}; filename="${filename}"`,
          'Cache-Control': 'private, max-age=300',
        },
      });
    }
  }

  const itemRows = await db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, id))
    .orderBy(asc(documentItems.sortOrder));

  const paymentRows = await db
    .select()
    .from(payments)
    .where(eq(payments.documentId, id))
    .orderBy(asc(payments.paidAt));

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const studio = toStudioSettingsDTO(settingsRows[0]);
  const logo = await loadStudioLogo(c.env, studio.logoR2Key);
  const docDto = toDocumentDTO(found.doc);
  const pdfBytes = await renderDocumentPdf(
    docDto,
    itemRows.map(toItemDTO),
    paymentRows.map((p) => toPaymentDTO(p)),
    studio,
    toClientDTO(found.client),
    logo,
  );

  const r2Key = `documents/${found.doc.id}/${Date.now()}.pdf`;
  await c.env.STUDIO_FILES.put(r2Key, pdfBytes, {
    httpMetadata: { contentType: 'application/pdf' },
  });
  await db
    .update(documents)
    .set({ pdfR2Key: r2Key })
    .where(eq(documents.id, found.doc.id));

  return new Response(new Uint8Array(pdfBytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${disposition}; filename="${filename}"`,
      'Cache-Control': 'private, max-age=300',
    },
  });
});

export default documentsRoute;
