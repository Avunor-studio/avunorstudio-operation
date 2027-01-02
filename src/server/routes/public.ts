import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type {
  AiProvider,
  ClientDTO,
  ContractDTO,
  ContractStatus,
  CurrencyCode,
  DocumentDTO,
  DocumentStatus,
  DocumentType,
  PaymentMethod,
  PublicContractDTO,
  PublicInvoiceDTO,
  StudioSettingsDTO,
} from '../../shared/types.js';
import {
  clients,
  contracts,
  documentItems,
  documents,
  outreachLeads,
  outreachMessages,
  outreachSuppressions,
  payments,
  studioSettings,
} from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { buildUpiUri } from '../services/gst.js';
import { loadStudioLogo, renderContractPdf, renderDocumentPdf } from '../services/pdf.js';
import { encodeQrMatrix, qrMatrixToSvg } from '../services/qr.js';
import { and, inArray } from 'drizzle-orm';

const signContractSchema = z.object({
  signerName: z.string().trim().min(2).max(160),
  signerEmail: z.string().trim().email().max(200),
  accepted: z.literal(true),
});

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
    notes: null, // Never expose internal notes on public routes
    isArchived: row.isArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDocumentDTO(row: typeof documents.$inferSelect): DocumentDTO {
  return {
    id: row.id,
    type: row.type as DocumentType,
    docNumber: row.docNumber,
    status: row.status as DocumentStatus,
    clientId: row.clientId,
    projectId: row.projectId,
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
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toContractDTO(row: typeof contracts.$inferSelect): ContractDTO {
  return {
    id: row.id,
    contractNumber: row.contractNumber,
    clientId: row.clientId,
    projectId: row.projectId,
    title: row.title,
    bodyMarkdown: row.bodyMarkdown,
    status: row.status as ContractStatus,
    valuePaise: row.valuePaise,
    currency: row.currency as CurrencyCode,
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
  };
}

const publicRoute = new Hono<AppEnv>();

// GET /api/public/logo
publicRoute.get('/logo', async (c) => {
  const db = c.get('db');
  const [settingsRow] = await db
    .select({ logoR2Key: studioSettings.logoR2Key })
    .from(studioSettings)
    .limit(1);

  if (!settingsRow?.logoR2Key) {
    return c.json({ error: 'Logo not found' }, 404);
  }

  const obj = await c.env.STUDIO_FILES.get(settingsRow.logoR2Key);
  if (!obj) {
    return c.json({ error: 'Logo not found' }, 404);
  }

  const rawType = obj.httpMetadata?.contentType?.toLowerCase();
  const contentType =
    rawType === 'image/jpeg' || rawType === 'image/jpg' || /\.jpe?g$/i.test(settingsRow.logoR2Key)
      ? 'image/jpeg'
      : 'image/png';

  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=300',
    },
  });
});

// GET /api/public/invoice/:token
publicRoute.get('/invoice/:token', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.json({ error: 'Invalid share token' }, 404);
  }

  const rows = await db
    .select({ doc: documents, client: clients })
    .from(documents)
    .innerJoin(clients, eq(documents.clientId, clients.id))
    .where(eq(documents.shareToken, token))
    .limit(1);

  const found = rows[0];
  if (!found) {
    return c.json({ error: 'Invoice or quote not found' }, 404);
  }

  let status = found.doc.status as DocumentStatus;
  if (!found.doc.viewedAt || status === 'sent') {
    const nextStatus: DocumentStatus = status === 'sent' ? 'viewed' : status;
    await db
      .update(documents)
      .set({
        viewedAt: found.doc.viewedAt ?? new Date(),
        status: nextStatus,
      })
      .where(eq(documents.id, found.doc.id));
    status = nextStatus;
  }

  const itemRows = await db
    .select()
    .from(documentItems)
    .where(eq(documentItems.documentId, found.doc.id))
    .orderBy(asc(documentItems.sortOrder));

  const paymentRows = await db
    .select()
    .from(payments)
    .where(eq(payments.documentId, found.doc.id))
    .orderBy(asc(payments.paidAt));

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const studio = toStudioSettingsDTO(settingsRows[0]);
  const balanceDuePaise = Math.max(0, found.doc.totalPaise - found.doc.amountPaidPaise);
  const currency = found.doc.currency as CurrencyCode;

  let upiUri: string | null = null;
  let upiQrSvg: string | null = null;
  if (
    studio.upiId &&
    currency === 'INR' &&
    balanceDuePaise > 0 &&
    status !== 'void' &&
    status !== 'rejected'
  ) {
    upiUri = buildUpiUri({
      upiId: studio.upiId,
      payeeName: studio.legalName || studio.studioName || 'Avunor Studio',
      amountPaise: balanceDuePaise,
      note: found.doc.docNumber,
      currency: 'INR',
    });
    upiQrSvg = qrMatrixToSvg(encodeQrMatrix(upiUri), 220, 4);
  }

  const payload: PublicInvoiceDTO & { upiUri: string | null; upiQrSvg: string | null } = {
    docNumber: found.doc.docNumber,
    type: found.doc.type as DocumentType,
    status,
    title: found.doc.title,
    currency,
    issueDate: found.doc.issueDate,
    dueDate: found.doc.dueDate,
    isInterstate: found.doc.isInterstate,
    subtotalPaise: found.doc.subtotalPaise,
    discountPaise: found.doc.discountPaise,
    cgstPaise: found.doc.cgstPaise,
    sgstPaise: found.doc.sgstPaise,
    igstPaise: found.doc.igstPaise,
    taxTotalPaise: found.doc.taxTotalPaise,
    totalPaise: found.doc.totalPaise,
    amountPaidPaise: found.doc.amountPaidPaise,
    balanceDuePaise,
    notes: found.doc.notes,
    terms: found.doc.terms,
    studio: {
      studioName: studio.studioName,
      legalName: studio.legalName,
      email: studio.email,
      phone: studio.phone,
      address: studio.address,
      gstin: studio.gstin,
      bankAccountName: studio.bankAccountName,
      bankName: studio.bankName,
      bankAccountNumber: studio.bankAccountNumber,
      bankIfsc: studio.bankIfsc,
      upiId: studio.upiId,
    },
    client: {
      name: found.client.name,
      companyName: found.client.companyName,
      billingAddress: found.client.billingAddress,
      gstin: found.client.gstin,
    },
    items: itemRows.map((i) => ({
      description: i.description,
      hsnSac: i.hsnSac,
      quantity: Number(i.quantity),
      unit: i.unit,
      unitPricePaise: i.unitPricePaise,
      taxRateBps: i.taxRateBps,
      lineSubtotalPaise: i.lineSubtotalPaise,
      lineTaxPaise: i.lineTaxPaise,
      lineTotalPaise: i.lineTotalPaise,
    })),
    payments: paymentRows.map((p) => ({
      amountPaise: p.amountPaise,
      method: p.method as PaymentMethod,
      reference: p.reference,
      paidAt: p.paidAt,
    })),
    upiUri,
    upiQrSvg,
  };

  return c.json(payload);
});

// GET /api/public/invoice/:token/pdf
publicRoute.get('/invoice/:token/pdf', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.json({ error: 'Invalid share token' }, 404);
  }

  const rows = await db
    .select({ doc: documents, client: clients })
    .from(documents)
    .innerJoin(clients, eq(documents.clientId, clients.id))
    .where(eq(documents.shareToken, token))
    .limit(1);

  const found = rows[0];
  if (!found) {
    return c.json({ error: 'Invoice or quote not found' }, 404);
  }

  const filename = `${found.doc.docNumber.replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;
  const download = c.req.query('download') === '1';
  const refresh = c.req.query('refresh') === '1';
  const disposition = download ? 'attachment' : 'inline';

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
    .where(eq(documentItems.documentId, found.doc.id))
    .orderBy(asc(documentItems.sortOrder));

  const paymentRows = await db
    .select()
    .from(payments)
    .where(eq(payments.documentId, found.doc.id))
    .orderBy(asc(payments.paidAt));

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const studio = toStudioSettingsDTO(settingsRows[0]);
  const logo = await loadStudioLogo(c.env, studio.logoR2Key);

  const pdfBytes = await renderDocumentPdf(
    toDocumentDTO(found.doc),
    itemRows.map((i) => ({
      id: i.id,
      documentId: i.documentId,
      description: i.description,
      hsnSac: i.hsnSac,
      quantity: Number(i.quantity),
      unit: i.unit,
      unitPricePaise: i.unitPricePaise,
      taxRateBps: i.taxRateBps,
      lineSubtotalPaise: i.lineSubtotalPaise,
      lineTaxPaise: i.lineTaxPaise,
      lineTotalPaise: i.lineTotalPaise,
      sortOrder: i.sortOrder,
    })),
    paymentRows.map((p) => ({
      id: p.id,
      documentId: p.documentId,
      amountPaise: p.amountPaise,
      method: p.method as PaymentMethod,
      reference: p.reference,
      paidAt: p.paidAt,
      notes: null,
      recordedBy: null,
      createdAt: p.createdAt.toISOString(),
    })),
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

// GET /api/public/contract/:token
publicRoute.get('/contract/:token', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.json({ error: 'Invalid share token' }, 404);
  }

  const rows = await db
    .select({ contract: contracts, client: clients })
    .from(contracts)
    .innerJoin(clients, eq(contracts.clientId, clients.id))
    .where(eq(contracts.shareToken, token))
    .limit(1);

  const found = rows[0];
  if (!found) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  let status = found.contract.status as ContractStatus;
  if (status === 'sent') {
    await db
      .update(contracts)
      .set({ status: 'viewed', updatedAt: new Date() })
      .where(eq(contracts.id, found.contract.id));
    status = 'viewed';
  }

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const studio = toStudioSettingsDTO(settingsRows[0]);

  const payload: PublicContractDTO = {
    contractNumber: found.contract.contractNumber,
    title: found.contract.title,
    bodyMarkdown: found.contract.bodyMarkdown,
    status,
    valuePaise: found.contract.valuePaise,
    currency: found.contract.currency as CurrencyCode,
    effectiveDate: found.contract.effectiveDate,
    expiresAt: found.contract.expiresAt,
    signedByName: found.contract.signedByName,
    signedAt: found.contract.signedAt ? found.contract.signedAt.toISOString() : null,
    studio: {
      studioName: studio.studioName,
      legalName: studio.legalName,
      email: studio.email,
      address: studio.address,
      gstin: studio.gstin,
    },
    client: {
      name: found.client.name,
      companyName: found.client.companyName,
      billingAddress: found.client.billingAddress,
      gstin: found.client.gstin,
    },
  };

  return c.json(payload);
});

// POST /api/public/contract/:token/sign
publicRoute.post('/contract/:token/sign', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.json({ error: 'Invalid share token' }, 404);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = signContractSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Please provide your full name, valid email, and accept the agreement.', issues: parsed.error.issues }, 400);
  }

  const rows = await db
    .select({ contract: contracts, client: clients })
    .from(contracts)
    .innerJoin(clients, eq(contracts.clientId, clients.id))
    .where(eq(contracts.shareToken, token))
    .limit(1);

  const found = rows[0];
  if (!found) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  if (found.contract.status === 'signed' || found.contract.signedAt) {
    return c.json({ error: 'This contract has already been signed' }, 409);
  }
  if (found.contract.status === 'void' || found.contract.status === 'expired') {
    return c.json({ error: `This contract is ${found.contract.status} and cannot be signed` }, 400);
  }

  const signerIp =
    c.req.header('CF-Connecting-IP') ||
    c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
    null;
  const signedAt = new Date();

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const studio = toStudioSettingsDTO(settingsRows[0]);

  const signedDto: ContractDTO = {
    ...toContractDTO(found.contract),
    status: 'signed',
    signedByName: parsed.data.signerName,
    signedByEmail: parsed.data.signerEmail,
    signedAt: signedAt.toISOString(),
    signatureIp: signerIp,
  };

  // Generate immutable signed PDF certificate and persist to R2
  const logo = await loadStudioLogo(c.env, studio.logoR2Key);
  const signedPdfBytes = await renderContractPdf(signedDto, studio, toClientDTO(found.client), logo);
  const r2Key = `contracts/${found.contract.id}/signed-${Date.now()}.pdf`;
  await c.env.STUDIO_FILES.put(r2Key, signedPdfBytes, {
    httpMetadata: { contentType: 'application/pdf' },
  });

  await db
    .update(contracts)
    .set({
      status: 'signed',
      signedByName: parsed.data.signerName,
      signedByEmail: parsed.data.signerEmail,
      signedAt,
      signatureIp: signerIp,
      pdfR2Key: r2Key,
      updatedAt: signedAt,
    })
    .where(eq(contracts.id, found.contract.id));

  await writeAuditLog(db, {
    actorEmail: parsed.data.signerEmail,
    action: 'contract.signed',
    entityType: 'contract',
    entityId: found.contract.id,
    summary: `Contract ${found.contract.contractNumber} digitally signed by ${parsed.data.signerName}`,
    metadata: {
      signerName: parsed.data.signerName,
      signerEmail: parsed.data.signerEmail,
      pdfR2Key: r2Key,
    },
    ipAddress: signerIp,
  });

  const payload: PublicContractDTO = {
    contractNumber: signedDto.contractNumber,
    title: signedDto.title,
    bodyMarkdown: signedDto.bodyMarkdown,
    status: 'signed',
    valuePaise: signedDto.valuePaise,
    currency: signedDto.currency,
    effectiveDate: signedDto.effectiveDate,
    expiresAt: signedDto.expiresAt,
    signedByName: signedDto.signedByName,
    signedAt: signedDto.signedAt,
    studio: {
      studioName: studio.studioName,
      legalName: studio.legalName,
      email: studio.email,
      address: studio.address,
      gstin: studio.gstin,
    },
    client: {
      name: found.client.name,
      companyName: found.client.companyName,
      billingAddress: found.client.billingAddress,
      gstin: found.client.gstin,
    },
  };

  return c.json(payload);
});

// GET /api/public/contract/:token/pdf
publicRoute.get('/contract/:token/pdf', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.json({ error: 'Invalid share token' }, 404);
  }

  const rows = await db
    .select({ contract: contracts, client: clients })
    .from(contracts)
    .innerJoin(clients, eq(contracts.clientId, clients.id))
    .where(eq(contracts.shareToken, token))
    .limit(1);

  const found = rows[0];
  if (!found) {
    return c.json({ error: 'Contract not found' }, 404);
  }

  const filename = `${found.contract.contractNumber.replace(/[^A-Za-z0-9._-]/g, '-')}.pdf`;
  const download = c.req.query('download') === '1';
  const refresh = c.req.query('refresh') === '1';
  const disposition = download ? 'attachment' : 'inline';

  if (found.contract.pdfR2Key && !refresh) {
    const cached = await c.env.STUDIO_FILES.get(found.contract.pdfR2Key);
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

  const settingsRows = await db.select().from(studioSettings).limit(1);
  const studio = toStudioSettingsDTO(settingsRows[0]);
  const logo = await loadStudioLogo(c.env, studio.logoR2Key);
  const pdfBytes = await renderContractPdf(
    toContractDTO(found.contract),
    studio,
    toClientDTO(found.client),
    logo,
  );

  return new Response(new Uint8Array(pdfBytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${disposition}; filename="${filename}"`,
      'Cache-Control': 'private, max-age=300',
    },
  });
});

function escapeHtmlBasic(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderUnsubscribeHtml(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtmlBasic(title)} — Avunor Studio</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #fafafa; color: #18181b; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 440px; width: 100%; background: #ffffff; border: 1px solid #e4e4e7; border-radius: 12px; padding: 32px; box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
    h1 { margin: 0 0 10px; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 14px; line-height: 1.6; color: #52525b; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtmlBasic(title)}</h1>
    <p>${escapeHtmlBasic(message)}</p>
  </div>
</body>
</html>`;
}

async function processOutreachUnsubscribe(
  db: AppEnv['Variables']['db'],
  token: string,
): Promise<{ found: boolean; email: string | null }> {
  const cleanToken = token.trim();
  if (!cleanToken) return { found: false, email: null };

  const [msg] = await db
    .select({
      id: outreachMessages.id,
      leadId: outreachMessages.leadId,
    })
    .from(outreachMessages)
    .where(eq(outreachMessages.unsubscribeToken, cleanToken))
    .limit(1);

  if (!msg) return { found: false, email: null };

  const [lead] = await db
    .select({
      id: outreachLeads.id,
      email: outreachLeads.email,
    })
    .from(outreachLeads)
    .where(eq(outreachLeads.id, msg.leadId))
    .limit(1);

  const email = lead?.email?.trim().toLowerCase() || null;

  if (email) {
    await db
      .insert(outreachSuppressions)
      .values({
        email,
        reason: 'unsubscribed',
        notes: 'Unsubscribed via email link',
      })
      .onConflictDoNothing({ target: outreachSuppressions.email });
  }

  await db
    .update(outreachLeads)
    .set({ stage: 'suppressed', updatedAt: new Date() })
    .where(eq(outreachLeads.id, msg.leadId));

  await db
    .update(outreachMessages)
    .set({
      status: 'cancelled',
      errorMessage: 'Cancelled automatically (unsubscribed)',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(outreachMessages.leadId, msg.leadId),
        eq(outreachMessages.channel, 'email'),
        inArray(outreachMessages.status, ['draft', 'approved', 'scheduled']),
      ),
    );

  return { found: true, email };
}

// GET /api/public/outreach/unsubscribe/:token
publicRoute.get('/outreach/unsubscribe/:token', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  const result = await processOutreachUnsubscribe(db, token);

  if (!result.found) {
    return c.html(
      renderUnsubscribeHtml(
        'Link expired or invalid',
        'This unsubscribe link is no longer valid or has already expired. If you still wish to opt out, simply reply to the email.',
      ),
      404,
    );
  }

  const label = result.email
    ? `${result.email} has been unsubscribed from future outreach from Avunor Studio.`
    : 'You have been unsubscribed from future outreach from Avunor Studio.';

  return c.html(renderUnsubscribeHtml('You are unsubscribed', label), 200);
});

// POST /api/public/outreach/unsubscribe/:token (RFC 8058 One-Click List-Unsubscribe-Post)
publicRoute.post('/outreach/unsubscribe/:token', async (c) => {
  const db = c.get('db');
  const token = c.req.param('token');
  const result = await processOutreachUnsubscribe(db, token);

  if (!result.found) {
    return c.json({ ok: false, error: 'Unsubscribe link expired or invalid' }, 404);
  }

  return c.json({ ok: true }, 200);
});

// POST /api/public/outreach/webhook/resend
publicRoute.post('/outreach/webhook/resend', async (c) => {
  const db = c.get('db');

  let payload: unknown;
  try {
    payload = await c.req.json();
  } catch {
    return c.json({ received: true }, 200);
  }

  if (payload && typeof payload === 'object') {
    const evt = payload as {
      type?: unknown;
      data?: { to?: unknown };
    };
    const eventType = typeof evt.type === 'string' ? evt.type : '';
    if (eventType === 'email.bounced' || eventType === 'email.complained') {
      const reason = eventType === 'email.complained' ? 'complained' : 'bounced';
      const rawTo = evt.data?.to;
      const recipients = Array.isArray(rawTo)
        ? rawTo.filter((v): v is string => typeof v === 'string')
        : typeof rawTo === 'string'
          ? [rawTo]
          : [];

      for (const recipient of recipients) {
        const email = recipient.trim().toLowerCase();
        if (!email || !email.includes('@')) continue;

        await db
          .insert(outreachSuppressions)
          .values({
            email,
            reason,
            notes: `Auto-suppressed via Resend webhook (${eventType})`,
          })
          .onConflictDoNothing({ target: outreachSuppressions.email });

        const matchingLeads = await db
          .select({ id: outreachLeads.id })
          .from(outreachLeads)
          .where(eq(outreachLeads.email, email));

        if (matchingLeads.length > 0) {
          const leadIds = matchingLeads.map((l) => l.id);
          await db
            .update(outreachLeads)
            .set({ stage: 'suppressed', updatedAt: new Date() })
            .where(inArray(outreachLeads.id, leadIds));

          await db
            .update(outreachMessages)
            .set({
              status: 'cancelled',
              errorMessage: `Cancelled automatically (${reason})`,
              updatedAt: new Date(),
            })
            .where(
              and(
                inArray(outreachMessages.leadId, leadIds),
                eq(outreachMessages.channel, 'email'),
                inArray(outreachMessages.status, ['draft', 'approved', 'scheduled']),
              ),
            );
        }
      }
    }
  }

  return c.json({ received: true }, 200);
});

export default publicRoute;
