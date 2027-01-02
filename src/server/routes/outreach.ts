import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { hasPermission } from '../../shared/permissions.js';
import type {
  CurrencyCode,
  OutreachDiscoveryRunDTO,
  OutreachLeadDTO,
  OutreachLeadStage,
  OutreachOverviewDTO,
  OutreachSegment,
  OutreachSkillStep,
  OutreachSuppressionDTO,
} from '../../shared/types.js';
import { mapOutreachCampaignRow, sendDueOutreachMessages } from '../cron/send-outreach.js';
import type { Database } from '../db/client.js';
import {
  clients,
  documentItems,
  documents,
  outreachCampaigns,
  outreachDiscoveryRuns,
  outreachLeads,
  outreachMessages,
  outreachSkills,
  outreachSuppressions,
  studioSettings,
} from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { generateShareToken } from '../lib/crypto.js';
import { getClientIp, isUuid, requirePermission } from '../middleware/auth.js';
import { calculateDocumentTotals, getNextDocumentNumber } from '../services/gst.js';
import {
  classifyAndDraftReply,
  generateOutreachSequenceForLead,
  mapOutreachMessageRow,
} from '../services/outreach-ai.js';
import {
  assertSafeProspectUrl,
  auditAndPersistLead,
  mapOutreachLeadRow,
} from '../services/outreach-audit.js';
import {
  discoverProspects,
  importOutreachLeads,
  parseOutreachCsv,
} from '../services/outreach-discovery.js';
import { formatLeadsAsSellbirdCsv, pushLeadsToSellbird } from '../services/outreach-sellbird.js';
import {
  ensureDefaultOutreachSkills,
  mapOutreachSkillRow,
} from '../services/outreach-skills.js';

const outreachSegmentSchema = z.enum(['local_business', 'global_saas', 'global_founder', 'custom']);
const outreachChannelSchema = z.enum([
  'email',
  'instagram_dm',
  'linkedin_dm',
  'whatsapp_script',
  'multi',
]);
const outreachMessageChannelSchema = z.enum([
  'email',
  'instagram_dm',
  'linkedin_dm',
  'whatsapp_script',
]);
const outreachLeadStageSchema = z.enum([
  'new',
  'audited',
  'drafted',
  'queued',
  'contacted',
  'replied',
  'interested',
  'converted',
  'not_interested',
  'suppressed',
]);
const outreachCampaignStatusSchema = z.enum(['draft', 'active', 'paused', 'completed']);
const outreachSendModeSchema = z.enum(['approval_required', 'auto_send']);
const outreachMessageStatusSchema = z.enum([
  'draft',
  'approved',
  'scheduled',
  'sending',
  'sent',
  'failed',
  'cancelled',
  'skipped',
]);

const skillStepSchema = z.object({
  stepNumber: z.number().int().min(1).max(20),
  dayOffset: z.number().int().min(0).max(90),
  channel: outreachMessageChannelSchema,
  goal: z.string().trim().min(1).max(400),
  instructions: z.string().trim().min(1).max(2000),
  subjectHint: z.string().trim().max(200).optional(),
});

const createSkillSchema = z.object({
  slug: z.string().trim().min(2).max(100).optional(),
  name: z.string().trim().min(1).max(160),
  segment: outreachSegmentSchema.default('local_business'),
  channel: outreachChannelSchema.default('multi'),
  description: z.string().trim().max(1000).nullable().optional(),
  systemPrompt: z.string().trim().min(1).max(12000),
  sequenceSteps: z.array(skillStepSchema).min(1).max(15),
  portfolioLinks: z.array(z.string().trim().url().max(500)).max(20).optional(),
  isActive: z.boolean().optional(),
});

const updateSkillSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  segment: outreachSegmentSchema.optional(),
  channel: outreachChannelSchema.optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  systemPrompt: z.string().trim().min(1).max(12000).optional(),
  sequenceSteps: z.array(skillStepSchema).min(1).max(15).optional(),
  portfolioLinks: z.array(z.string().trim().url().max(500)).max(20).optional(),
  isActive: z.boolean().optional(),
});

const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(160),
  skillId: z.string().uuid().nullable().optional(),
  segment: outreachSegmentSchema.default('local_business'),
  status: outreachCampaignStatusSchema.default('draft'),
  sendMode: outreachSendModeSchema.default('approval_required'),
  fromName: z.string().trim().max(160).nullable().optional(),
  fromEmail: z.string().trim().email().max(200).nullable().optional(),
  replyToEmail: z.string().trim().email().max(200).nullable().optional(),
  dailyLimit: z.number().int().min(1).max(100).optional(),
  sendWindowStartHour: z.number().int().min(0).max(23).optional(),
  sendWindowEndHour: z.number().int().min(0).max(23).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
});

const updateCampaignSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  skillId: z.string().uuid().nullable().optional(),
  segment: outreachSegmentSchema.optional(),
  status: outreachCampaignStatusSchema.optional(),
  sendMode: outreachSendModeSchema.optional(),
  fromName: z.string().trim().max(160).nullable().optional(),
  fromEmail: z.string().trim().email().max(200).nullable().optional(),
  replyToEmail: z.string().trim().email().max(200).nullable().optional(),
  dailyLimit: z.number().int().optional(),
  sendWindowStartHour: z.number().int().optional(),
  sendWindowEndHour: z.number().int().optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
});

const createLeadSchema = z.object({
  campaignId: z.string().uuid().nullable().optional(),
  companyName: z.string().trim().min(1).max(200),
  contactName: z.string().trim().max(160).nullable().optional(),
  contactTitle: z.string().trim().max(160).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
  phone: z.string().trim().max(60).nullable().optional(),
  websiteUrl: z.string().trim().max(500).nullable().optional(),
  instagramHandle: z.string().trim().max(120).nullable().optional(),
  linkedinUrl: z.string().trim().max(500).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  country: z.string().trim().max(120).nullable().optional(),
  segment: outreachSegmentSchema.default('local_business'),
  source: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
});

const updateLeadSchema = z.object({
  campaignId: z.string().uuid().nullable().optional(),
  companyName: z.string().trim().min(1).max(200).optional(),
  contactName: z.string().trim().max(160).nullable().optional(),
  contactTitle: z.string().trim().max(160).nullable().optional(),
  email: z.string().trim().email().max(200).nullable().optional(),
  phone: z.string().trim().max(60).nullable().optional(),
  websiteUrl: z.string().trim().max(500).nullable().optional(),
  instagramHandle: z.string().trim().max(120).nullable().optional(),
  linkedinUrl: z.string().trim().max(500).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  country: z.string().trim().max(120).nullable().optional(),
  segment: outreachSegmentSchema.optional(),
  stage: outreachLeadStageSchema.optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  aiScore: z.number().int().min(0).max(100).optional(),
});

const importCsvSchema = z.object({
  csvText: z.string().min(1).max(500_000),
  defaultSegment: outreachSegmentSchema.optional(),
  campaignId: z.string().uuid().nullable().optional(),
});

const discoverSchema = z.object({
  query: z.string().trim().min(2).max(200),
  location: z.string().trim().max(160).optional(),
  segment: outreachSegmentSchema.optional(),
  limit: z.number().int().min(1).max(25).optional(),
  campaignId: z.string().uuid().nullable().optional(),
});

const pushSellbirdSchema = z.object({
  leadIds: z.array(z.string().uuid()).min(1).max(200),
});

const generateLeadSchema = z.object({
  skillId: z.string().uuid(),
  campaignId: z.string().uuid().nullable().optional(),
});

const replyLeadSchema = z.object({
  replyText: z.string().trim().min(1).max(10000),
  runAiClassifier: z.boolean().optional(),
});

const convertQuoteItemSchema = z.object({
  description: z.string().trim().min(1).max(400),
  amountMajor: z.number().positive(),
  currency: z.enum(['INR', 'USD']).optional(),
});

const convertLeadSchema = z.object({
  createDraftQuote: z.boolean().optional(),
  quoteTitle: z.string().trim().max(240).optional(),
  quoteItems: z.array(convertQuoteItemSchema).max(30).optional(),
});

const updateMessageSchema = z.object({
  subject: z.string().trim().max(240).nullable().optional(),
  bodyText: z.string().trim().min(1).max(20000).optional(),
  status: outreachMessageStatusSchema.optional(),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
});

const dripRunSchema = z.object({
  campaignId: z.string().uuid().optional(),
  ignoreWindow: z.boolean().optional(),
});

const createSuppressionSchema = z.object({
  email: z.string().trim().email().max(200).nullable().optional(),
  domain: z.string().trim().max(200).nullable().optional(),
  reason: z.string().trim().min(1).max(80).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

const STOP_STAGES = new Set<string>([
  'replied',
  'interested',
  'converted',
  'not_interested',
  'suppressed',
]);

const ALL_STAGES: readonly OutreachLeadStage[] = [
  'new',
  'audited',
  'drafted',
  'queued',
  'contacted',
  'replied',
  'interested',
  'converted',
  'not_interested',
  'suppressed',
];

function extractDomain(emailOrDomain: string | null | undefined): string | null {
  if (!emailOrDomain) return null;
  const trimmed = emailOrDomain.trim().toLowerCase();
  if (!trimmed) return null;
  const atIdx = trimmed.lastIndexOf('@');
  const candidate = atIdx >= 0 ? trimmed.slice(atIdx + 1) : trimmed;
  const cleaned = candidate.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  return cleaned.includes('.') ? cleaned : null;
}

function slugify(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || `skill-${Date.now()}`;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function isIndiaLead(country: string | null, segment: string): boolean {
  const lower = country?.trim().toLowerCase() ?? '';
  if (lower.includes('india') || lower === 'in') return true;
  if (!lower && segment === 'local_business') return true;
  return false;
}

function mapSuppressionRow(row: typeof outreachSuppressions.$inferSelect): OutreachSuppressionDTO {
  return {
    id: row.id,
    email: row.email,
    domain: row.domain,
    reason: row.reason,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapDiscoveryRunRow(row: typeof outreachDiscoveryRuns.$inferSelect): OutreachDiscoveryRunDTO {
  const segment: OutreachSegment =
    row.segment === 'global_saas' ||
    row.segment === 'global_founder' ||
    row.segment === 'custom'
      ? row.segment
      : 'local_business';
  return {
    id: row.id,
    query: row.query,
    location: row.location,
    segment,
    source: row.source,
    resultsFound: row.resultsFound,
    leadsImported: row.leadsImported,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadMessageExtras(
  db: Database,
  msg: { leadId: string; campaignId: string | null },
): Promise<{
  leadCompanyName: string | null;
  leadEmail: string | null;
  campaignName: string | null;
}> {
  const [[lead], campaignRows] = await Promise.all([
    db
      .select({ companyName: outreachLeads.companyName, email: outreachLeads.email })
      .from(outreachLeads)
      .where(eq(outreachLeads.id, msg.leadId))
      .limit(1),
    msg.campaignId
      ? db
          .select({ name: outreachCampaigns.name })
          .from(outreachCampaigns)
          .where(eq(outreachCampaigns.id, msg.campaignId))
          .limit(1)
      : Promise.resolve([]),
  ]);

  return {
    leadCompanyName: lead?.companyName ?? null,
    leadEmail: lead?.email ?? null,
    campaignName: campaignRows[0]?.name ?? null,
  };
}

async function loadCampaignExtras(
  db: Database,
  campaign: { id: string; skillId: string | null },
): Promise<{
  skillName: string | null;
  leadCount: number;
  sentCount: number;
  repliedCount: number;
}> {
  const [skillRows, leadRows, sentRows] = await Promise.all([
    campaign.skillId
      ? db
          .select({ name: outreachSkills.name })
          .from(outreachSkills)
          .where(eq(outreachSkills.id, campaign.skillId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({ stage: outreachLeads.stage, count: sql<number>`count(*)` })
      .from(outreachLeads)
      .where(eq(outreachLeads.campaignId, campaign.id))
      .groupBy(outreachLeads.stage),
    db
      .select({ count: sql<number>`count(*)` })
      .from(outreachMessages)
      .where(and(eq(outreachMessages.campaignId, campaign.id), eq(outreachMessages.status, 'sent'))),
  ]);

  let leadCount = 0;
  let repliedCount = 0;
  for (const row of leadRows) {
    const n = Number(row.count);
    leadCount += n;
    if (row.stage === 'replied' || row.stage === 'interested' || row.stage === 'converted') {
      repliedCount += n;
    }
  }

  return {
    skillName: skillRows[0]?.name ?? null,
    leadCount,
    sentCount: Number(sentRows[0]?.count ?? 0),
    repliedCount,
  };
}

export async function cancelUnsentEmailMessagesForLead(
  db: Database,
  leadId: string,
  reason: string,
): Promise<number> {
  const cancelled = await db
    .update(outreachMessages)
    .set({
      status: 'cancelled',
      errorMessage: reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(outreachMessages.leadId, leadId),
        eq(outreachMessages.channel, 'email'),
        inArray(outreachMessages.status, ['draft', 'approved', 'scheduled']),
      ),
    )
    .returning({ id: outreachMessages.id });

  return cancelled.length;
}

export async function suppressMatchingLeadsAndCancel(
  db: Database,
  params: { email?: string | null; domain?: string | null; reason: string; notes?: string | null },
): Promise<{
  suppression: typeof outreachSuppressions.$inferSelect | null;
  suppressedLeadsCount: number;
  cancelledMessagesCount: number;
}> {
  const normalizedEmail = params.email?.trim().toLowerCase() || null;
  const normalizedDomain = extractDomain(params.domain);

  let suppression: typeof outreachSuppressions.$inferSelect | null = null;
  if (normalizedEmail) {
    const [inserted] = await db
      .insert(outreachSuppressions)
      .values({
        email: normalizedEmail,
        domain: normalizedDomain,
        reason: params.reason,
        notes: params.notes ?? null,
      })
      .onConflictDoNothing({ target: outreachSuppressions.email })
      .returning();
    if (inserted) {
      suppression = inserted;
    } else {
      const [existing] = await db
        .select()
        .from(outreachSuppressions)
        .where(eq(outreachSuppressions.email, normalizedEmail))
        .limit(1);
      suppression = existing ?? null;
    }
  } else if (normalizedDomain) {
    const [existing] = await db
      .select()
      .from(outreachSuppressions)
      .where(eq(outreachSuppressions.domain, normalizedDomain))
      .limit(1);
    if (existing) {
      suppression = existing;
    } else {
      const [inserted] = await db
        .insert(outreachSuppressions)
        .values({
          email: null,
          domain: normalizedDomain,
          reason: params.reason,
          notes: params.notes ?? null,
        })
        .returning();
      suppression = inserted ?? null;
    }
  }

  const candidateLeads = await db
    .select({ id: outreachLeads.id, email: outreachLeads.email, websiteUrl: outreachLeads.websiteUrl })
    .from(outreachLeads);

  const matchingLeadIds: string[] = [];
  for (const lead of candidateLeads) {
    const leadEmail = lead.email?.trim().toLowerCase() ?? null;
    const leadEmailDomain = extractDomain(leadEmail);
    const leadWebDomain = extractDomain(lead.websiteUrl);
    const matchesEmail = Boolean(normalizedEmail && leadEmail === normalizedEmail);
    const matchesDomain = Boolean(
      normalizedDomain &&
        ((leadEmailDomain &&
          (leadEmailDomain === normalizedDomain || leadEmailDomain.endsWith(`.${normalizedDomain}`))) ||
          (leadWebDomain &&
            (leadWebDomain === normalizedDomain || leadWebDomain.endsWith(`.${normalizedDomain}`)))),
    );
    if (matchesEmail || matchesDomain) {
      matchingLeadIds.push(lead.id);
    }
  }

  let cancelledMessagesCount = 0;
  if (matchingLeadIds.length > 0) {
    await db
      .update(outreachLeads)
      .set({ stage: 'suppressed', updatedAt: new Date() })
      .where(inArray(outreachLeads.id, matchingLeadIds));

    const cancelled = await db
      .update(outreachMessages)
      .set({
        status: 'cancelled',
        errorMessage: `Cancelled automatically (${params.reason})`,
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(outreachMessages.leadId, matchingLeadIds),
          eq(outreachMessages.channel, 'email'),
          inArray(outreachMessages.status, ['draft', 'approved', 'scheduled']),
        ),
      )
      .returning({ id: outreachMessages.id });
    cancelledMessagesCount = cancelled.length;
  }

  return {
    suppression,
    suppressedLeadsCount: matchingLeadIds.length,
    cancelledMessagesCount,
  };
}

export async function convertOutreachLeadToClient(
  db: Database,
  params: {
    leadId: string;
    actorMemberId: string;
    createDraftQuote?: boolean;
    canCreateQuote: boolean;
    quoteTitle?: string;
    quoteItems?: Array<{
      description: string;
      amountMajor: number;
      currency?: 'INR' | 'USD';
    }>;
  },
): Promise<{
  lead: OutreachLeadDTO;
  clientId: string;
  documentId: string | null;
}> {
  const [leadRow] = await db
    .select()
    .from(outreachLeads)
    .where(eq(outreachLeads.id, params.leadId))
    .limit(1);

  if (!leadRow) {
    throw new Error('Outreach lead not found');
  }

  const explicitCurrency = params.quoteItems?.find((item) => item.currency)?.currency;
  const useInr = explicitCurrency ? explicitCurrency === 'INR' : isIndiaLead(leadRow.country, leadRow.segment);
  const currency: CurrencyCode = useInr ? 'INR' : 'USD';

  const noteLines = [
    `Converted from Outreach lead (${leadRow.source}).`,
    leadRow.websiteUrl ? `Website: ${leadRow.websiteUrl}` : null,
    leadRow.city || leadRow.country
      ? `Location: ${[leadRow.city, leadRow.country].filter(Boolean).join(', ')}`
      : null,
    leadRow.notes ? `Lead notes: ${leadRow.notes}` : null,
  ].filter(Boolean);

  let clientId = leadRow.convertedClientId;
  if (!clientId) {
    const [createdClient] = await db
      .insert(clients)
      .values({
        name: leadRow.contactName?.trim() || leadRow.companyName,
        companyName: leadRow.companyName,
        email: leadRow.email?.trim() || null,
        phone: leadRow.phone?.trim() || null,
        whatsapp: useInr ? leadRow.phone?.trim() || null : null,
        currency,
        notes: noteLines.join('\n'),
        createdBy: params.actorMemberId,
      })
      .returning({ id: clients.id });

    if (!createdClient) {
      throw new Error('Failed to create client record from lead');
    }
    clientId = createdClient.id;
  }

  const [updatedLead] = await db
    .update(outreachLeads)
    .set({
      convertedClientId: clientId,
      stage: 'converted',
      updatedAt: new Date(),
    })
    .where(eq(outreachLeads.id, leadRow.id))
    .returning();

  await cancelUnsentEmailMessagesForLead(
    db,
    leadRow.id,
    'Cancelled automatically (lead converted to client)',
  );

  let documentId: string | null = null;
  if (params.createDraftQuote && params.canCreateQuote) {
    const [settings] = await db.select().from(studioSettings).limit(1);
    const quotePrefix = settings?.quotePrefix ?? 'QT';
    const taxRateBps = currency === 'INR' ? (settings?.defaultTaxRateBps ?? 1800) : 0;
    const issueDate = new Date().toISOString().slice(0, 10);

    const quoteItemsInput =
      params.quoteItems && params.quoteItems.length > 0
        ? params.quoteItems.map((item) => ({
            description: item.description.trim(),
            hsnSac: currency === 'INR' ? '998314' : null,
            quantity: 1,
            unit: 'project',
            unitPricePaise: Math.round(item.amountMajor * 100),
            taxRateBps,
          }))
        : [
            {
              description: `${leadRow.companyName} — Website Redesign & Conversion Setup`,
              hsnSac: currency === 'INR' ? '998314' : null,
              quantity: 1,
              unit: 'project',
              unitPricePaise: currency === 'INR' ? 3500000 : 280000,
              taxRateBps,
            },
          ];

    const totals = calculateDocumentTotals({
      items: quoteItemsInput,
      discountPaise: 0,
      isInterstate: false,
    });

    const docNumber = await getNextDocumentNumber(
      db,
      'quote',
      quotePrefix,
      new Date(`${issueDate}T00:00:00Z`),
    );

    const validUntil = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const [createdDoc] = await db
      .insert(documents)
      .values({
        type: 'quote',
        docNumber,
        status: 'draft',
        clientId,
        title: params.quoteTitle?.trim() || `${leadRow.companyName} — Studio Proposal`,
        currency,
        issueDate,
        validUntil,
        isInterstate: false,
        subtotalPaise: totals.subtotalPaise,
        discountPaise: totals.discountPaise,
        cgstPaise: totals.cgstPaise,
        sgstPaise: totals.sgstPaise,
        igstPaise: totals.igstPaise,
        taxTotalPaise: totals.taxTotalPaise,
        totalPaise: totals.totalPaise,
        amountPaidPaise: 0,
        notes: settings?.defaultNotes ?? null,
        terms: settings?.defaultPaymentTerms ?? null,
        shareToken: generateShareToken(32),
        createdBy: params.actorMemberId,
      })
      .returning({ id: documents.id });

    if (createdDoc) {
      documentId = createdDoc.id;
      await db.insert(documentItems).values(
        totals.items.map((line) => ({
          documentId: createdDoc.id,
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

  return {
    lead: mapOutreachLeadRow(updatedLead ?? leadRow),
    clientId,
    documentId,
  };
}

export const outreachRoutes = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// Overview & Runtime Config
// ---------------------------------------------------------------------------
outreachRoutes.get('/overview', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  await ensureDefaultOutreachSkills(db);

  const now = new Date();
  const startOfUtcDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );

  const [leadRows, msgRows, suppressionCountRow, activeCampaignRow, activeSkillRow] =
    await Promise.all([
      db
        .select({
          stage: outreachLeads.stage,
          hasAudit: sql<boolean>`${outreachLeads.auditSummaryJson} is not null`,
        })
        .from(outreachLeads),
      db
        .select({
          status: outreachMessages.status,
          sentAt: outreachMessages.sentAt,
        })
        .from(outreachMessages),
      db.select({ count: sql<number>`count(*)` }).from(outreachSuppressions),
      db
        .select({ count: sql<number>`count(*)` })
        .from(outreachCampaigns)
        .where(eq(outreachCampaigns.status, 'active')),
      db
        .select({ count: sql<number>`count(*)` })
        .from(outreachSkills)
        .where(eq(outreachSkills.isActive, true)),
    ]);

  const stageCounts: Record<OutreachLeadStage, number> = {
    new: 0,
    audited: 0,
    drafted: 0,
    queued: 0,
    contacted: 0,
    replied: 0,
    interested: 0,
    converted: 0,
    not_interested: 0,
    suppressed: 0,
  };

  let auditedLeads = 0;
  for (const row of leadRows) {
    if (ALL_STAGES.includes(row.stage as OutreachLeadStage)) {
      stageCounts[row.stage as OutreachLeadStage]++;
    }
    if (row.hasAudit) auditedLeads++;
  }

  let queuedMessages = 0;
  let pendingApprovalMessages = 0;
  let sentToday = 0;
  let totalSent = 0;
  for (const msg of msgRows) {
    if (msg.status === 'draft') pendingApprovalMessages++;
    if (msg.status === 'approved' || msg.status === 'scheduled') queuedMessages++;
    if (msg.status === 'sent') {
      totalSent++;
      if (msg.sentAt && msg.sentAt >= startOfUtcDay) {
        sentToday++;
      }
    }
  }

  const overview: OutreachOverviewDTO = {
    totalLeads: leadRows.length,
    auditedLeads,
    queuedMessages,
    pendingApprovalMessages,
    sentToday,
    totalSent,
    repliedLeads: stageCounts.replied + stageCounts.interested + stageCounts.converted,
    interestedLeads: stageCounts.interested,
    convertedClients: stageCounts.converted,
    suppressedCount: Number(suppressionCountRow[0]?.count ?? 0),
    activeCampaigns: Number(activeCampaignRow[0]?.count ?? 0),
    activeSkills: Number(activeSkillRow[0]?.count ?? 0),
    stageCounts,
  };

  const outreachFromEmail = c.env.OUTREACH_FROM_EMAIL?.trim() || null;
  const fallbackFromEmail = c.env.EMAIL_FROM?.trim() || 'outreach@avunor.studio';
  const outreachDomain = extractDomain(outreachFromEmail);
  const fallbackDomain = extractDomain(fallbackFromEmail);
  const usingSecondaryDomain = Boolean(
    outreachFromEmail && (!fallbackDomain || outreachDomain !== fallbackDomain),
  );
  const baseUrl = (c.env.APP_URL?.trim() || 'http://localhost:5173').replace(/\/+$/, '');

  return c.json({
    overview,
    config: {
      resendConfigured: Boolean(c.env.RESEND_API_KEY?.trim()),
      outreachFromEmail,
      fallbackFromEmail,
      usingSecondaryDomain,
      googlePlacesConfigured: Boolean(c.env.GOOGLE_PLACES_API_KEY?.trim()),
      serperConfigured: Boolean(c.env.SERPER_API_KEY?.trim()),
      sellbirdConfigured: Boolean(c.env.SELLBIRD_API_KEY?.trim()),
      mcpUrl: `${baseUrl}/api/mcp`,
    },
  });
});

// ---------------------------------------------------------------------------
// Outreach Skills
// ---------------------------------------------------------------------------
outreachRoutes.get('/skills', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  await ensureDefaultOutreachSkills(db);
  const rows = await db
    .select()
    .from(outreachSkills)
    .orderBy(desc(outreachSkills.isSystem), desc(outreachSkills.updatedAt));
  return c.json({ skills: rows.map(mapOutreachSkillRow) });
});

outreachRoutes.post('/skills', requirePermission('outreach.skills'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createSkillSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const baseSlug = slugify(parsed.data.slug ?? parsed.data.name);
  const [existingSlug] = await db
    .select({ id: outreachSkills.id })
    .from(outreachSkills)
    .where(eq(outreachSkills.slug, baseSlug))
    .limit(1);
  const uniqueSlug = existingSlug ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

  const [created] = await db
    .insert(outreachSkills)
    .values({
      slug: uniqueSlug,
      name: parsed.data.name,
      segment: parsed.data.segment,
      channel: parsed.data.channel,
      description: parsed.data.description ?? null,
      systemPrompt: parsed.data.systemPrompt,
      sequenceStepsJson: parsed.data.sequenceSteps as OutreachSkillStep[],
      portfolioLinksJson: parsed.data.portfolioLinks ?? [],
      isSystem: false,
      isActive: parsed.data.isActive ?? true,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) return c.json({ error: 'Failed to create skill' }, 500);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.skill_created',
    entityType: 'outreach_skill',
    entityId: created.id,
    summary: `Created outreach skill "${created.name}"`,
    metadata: { slug: created.slug, segment: created.segment },
    ipAddress: getClientIp(c),
  });

  return c.json({ skill: mapOutreachSkillRow(created) }, 201);
});

outreachRoutes.patch('/skills/:id', requirePermission('outreach.skills'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid skill ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachSkills)
    .where(eq(outreachSkills.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Skill not found' }, 404);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateSkillSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  const [updated] = await db
    .update(outreachSkills)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.segment !== undefined ? { segment: input.segment } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.systemPrompt !== undefined ? { systemPrompt: input.systemPrompt } : {}),
      ...(input.sequenceSteps !== undefined
        ? { sequenceStepsJson: input.sequenceSteps as OutreachSkillStep[] }
        : {}),
      ...(input.portfolioLinks !== undefined ? { portfolioLinksJson: input.portfolioLinks } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      updatedAt: new Date(),
    })
    .where(eq(outreachSkills.id, id))
    .returning();

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.skill_updated',
    entityType: 'outreach_skill',
    entityId: id,
    summary: `Updated outreach skill "${updated?.name ?? existing.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ skill: mapOutreachSkillRow(updated ?? existing) });
});

outreachRoutes.delete('/skills/:id', requirePermission('outreach.skills'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid skill ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachSkills)
    .where(eq(outreachSkills.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Skill not found' }, 404);

  if (existing.isSystem) {
    return c.json({ error: 'System skills cannot be deleted; deactivate or edit instead' }, 400);
  }

  await db.delete(outreachSkills).where(eq(outreachSkills.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.skill_deleted',
    entityType: 'outreach_skill',
    entityId: id,
    summary: `Deleted outreach skill "${existing.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true });
});

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------
outreachRoutes.get('/campaigns', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  const [rows, leadStats, sentStats] = await Promise.all([
    db
      .select({
        campaign: outreachCampaigns,
        skillName: outreachSkills.name,
      })
      .from(outreachCampaigns)
      .leftJoin(outreachSkills, eq(outreachCampaigns.skillId, outreachSkills.id))
      .orderBy(desc(outreachCampaigns.updatedAt)),
    db
      .select({
        campaignId: outreachLeads.campaignId,
        stage: outreachLeads.stage,
        count: sql<number>`count(*)`,
      })
      .from(outreachLeads)
      .groupBy(outreachLeads.campaignId, outreachLeads.stage),
    db
      .select({
        campaignId: outreachMessages.campaignId,
        status: outreachMessages.status,
        count: sql<number>`count(*)`,
      })
      .from(outreachMessages)
      .groupBy(outreachMessages.campaignId, outreachMessages.status),
  ]);

  const leadCountMap = new Map<string, number>();
  const repliedCountMap = new Map<string, number>();
  for (const row of leadStats) {
    if (!row.campaignId) continue;
    const n = Number(row.count);
    leadCountMap.set(row.campaignId, (leadCountMap.get(row.campaignId) ?? 0) + n);
    if (row.stage === 'replied' || row.stage === 'interested' || row.stage === 'converted') {
      repliedCountMap.set(row.campaignId, (repliedCountMap.get(row.campaignId) ?? 0) + n);
    }
  }

  const sentCountMap = new Map<string, number>();
  for (const row of sentStats) {
    if (!row.campaignId || row.status !== 'sent') continue;
    sentCountMap.set(row.campaignId, (sentCountMap.get(row.campaignId) ?? 0) + Number(row.count));
  }

  return c.json({
    campaigns: rows.map((row) =>
      mapOutreachCampaignRow(row.campaign, {
        skillName: row.skillName ?? null,
        leadCount: leadCountMap.get(row.campaign.id) ?? 0,
        sentCount: sentCountMap.get(row.campaign.id) ?? 0,
        repliedCount: repliedCountMap.get(row.campaign.id) ?? 0,
      }),
    ),
  });
});

outreachRoutes.post('/campaigns', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createCampaignSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  if (
    (input.sendMode === 'auto_send' || input.status === 'active') &&
    !hasPermission(auth.permissions, 'outreach.send')
  ) {
    return c.json(
      { error: 'Forbidden: outreach.send permission is required to activate or auto-send campaigns' },
      403,
    );
  }

  const [created] = await db
    .insert(outreachCampaigns)
    .values({
      name: input.name,
      skillId: input.skillId ?? null,
      segment: input.segment,
      status: input.status,
      sendMode: input.sendMode,
      fromName: input.fromName ?? null,
      fromEmail: input.fromEmail ?? null,
      replyToEmail: input.replyToEmail ?? null,
      dailyLimit: clampInt(input.dailyLimit ?? 25, 1, 100),
      sendWindowStartHour: clampInt(input.sendWindowStartHour ?? 9, 0, 23),
      sendWindowEndHour: clampInt(input.sendWindowEndHour ?? 19, 0, 23),
      timezone: input.timezone ?? 'Asia/Kolkata',
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) return c.json({ error: 'Failed to create campaign' }, 500);

  let skillName: string | null = null;
  if (created.skillId) {
    const [skill] = await db
      .select({ name: outreachSkills.name })
      .from(outreachSkills)
      .where(eq(outreachSkills.id, created.skillId))
      .limit(1);
    skillName = skill?.name ?? null;
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.campaign_created',
    entityType: 'outreach_campaign',
    entityId: created.id,
    summary: `Created outreach campaign "${created.name}" (${created.sendMode}, ${created.status})`,
    ipAddress: getClientIp(c),
  });

  return c.json(
    {
      campaign: mapOutreachCampaignRow(created, {
        skillName,
        leadCount: 0,
        sentCount: 0,
        repliedCount: 0,
      }),
    },
    201,
  );
});

outreachRoutes.patch('/campaigns/:id', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid campaign ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachCampaigns)
    .where(eq(outreachCampaigns.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Campaign not found' }, 404);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateCampaignSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  const activating = input.status === 'active' && existing.status !== 'active';
  const enablingAutoSend = input.sendMode === 'auto_send' && existing.sendMode !== 'auto_send';
  if ((activating || enablingAutoSend) && !hasPermission(auth.permissions, 'outreach.send')) {
    return c.json(
      { error: 'Forbidden: outreach.send permission is required to activate or enable auto-send' },
      403,
    );
  }

  const [updated] = await db
    .update(outreachCampaigns)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.skillId !== undefined ? { skillId: input.skillId } : {}),
      ...(input.segment !== undefined ? { segment: input.segment } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.sendMode !== undefined ? { sendMode: input.sendMode } : {}),
      ...(input.fromName !== undefined ? { fromName: input.fromName } : {}),
      ...(input.fromEmail !== undefined ? { fromEmail: input.fromEmail } : {}),
      ...(input.replyToEmail !== undefined ? { replyToEmail: input.replyToEmail } : {}),
      ...(input.dailyLimit !== undefined ? { dailyLimit: clampInt(input.dailyLimit, 1, 100) } : {}),
      ...(input.sendWindowStartHour !== undefined
        ? { sendWindowStartHour: clampInt(input.sendWindowStartHour, 0, 23) }
        : {}),
      ...(input.sendWindowEndHour !== undefined
        ? { sendWindowEndHour: clampInt(input.sendWindowEndHour, 0, 23) }
        : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      updatedAt: new Date(),
    })
    .where(eq(outreachCampaigns.id, id))
    .returning();

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.campaign_updated',
    entityType: 'outreach_campaign',
    entityId: id,
    summary: `Updated outreach campaign "${updated?.name ?? existing.name}"`,
    metadata: { status: updated?.status, sendMode: updated?.sendMode },
    ipAddress: getClientIp(c),
  });

  const finalCampaign = updated ?? existing;
  const extras = await loadCampaignExtras(db, finalCampaign);
  return c.json({ campaign: mapOutreachCampaignRow(finalCampaign, extras) });
});

outreachRoutes.delete('/campaigns/:id', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid campaign ID' }, 400);

  const [existing] = await db
    .select({ id: outreachCampaigns.id, name: outreachCampaigns.name })
    .from(outreachCampaigns)
    .where(eq(outreachCampaigns.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Campaign not found' }, 404);

  await db.delete(outreachCampaigns).where(eq(outreachCampaigns.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.campaign_deleted',
    entityType: 'outreach_campaign',
    entityId: id,
    summary: `Deleted outreach campaign "${existing.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true });
});

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------
outreachRoutes.get('/leads', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  const segment = c.req.query('segment')?.trim();
  const stage = c.req.query('stage')?.trim();
  const campaignId = c.req.query('campaignId')?.trim();
  const search = c.req.query('search')?.trim().toLowerCase();

  const conditions: SQL[] = [];
  if (segment) conditions.push(eq(outreachLeads.segment, segment));
  if (stage) conditions.push(eq(outreachLeads.stage, stage));
  if (campaignId && isUuid(campaignId)) {
    conditions.push(eq(outreachLeads.campaignId, campaignId));
  }

  const [rows, msgCounts] = await Promise.all([
    db
      .select({
        lead: outreachLeads,
        campaignName: outreachCampaigns.name,
      })
      .from(outreachLeads)
      .leftJoin(outreachCampaigns, eq(outreachLeads.campaignId, outreachCampaigns.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(outreachLeads.updatedAt))
      .limit(500),
    db
      .select({
        leadId: outreachMessages.leadId,
        count: sql<number>`count(*)`,
      })
      .from(outreachMessages)
      .groupBy(outreachMessages.leadId),
  ]);

  const msgCountMap = new Map<string, number>();
  for (const row of msgCounts) {
    msgCountMap.set(row.leadId, Number(row.count));
  }

  const filtered = search
    ? rows.filter((r) => {
        const l = r.lead;
        return (
          l.companyName.toLowerCase().includes(search) ||
          (l.contactName?.toLowerCase().includes(search) ?? false) ||
          (l.email?.toLowerCase().includes(search) ?? false) ||
          (l.websiteUrl?.toLowerCase().includes(search) ?? false) ||
          (l.city?.toLowerCase().includes(search) ?? false)
        );
      })
    : rows;

  return c.json({
    leads: filtered.map((r) =>
      mapOutreachLeadRow(r.lead, {
        campaignName: r.campaignName ?? null,
        messageCount: msgCountMap.get(r.lead.id) ?? 0,
      }),
    ),
  });
});

outreachRoutes.post('/leads/import-csv', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = importCsvSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const defaultSegment = parsed.data.defaultSegment ?? 'local_business';
  const parsedLeads = parseOutreachCsv(parsed.data.csvText, defaultSegment);
  if (parsedLeads.length === 0) {
    return c.json({ error: 'No valid lead rows found in CSV' }, 400);
  }

  const result = await importOutreachLeads(db, {
    leads: parsedLeads,
    campaignId: parsed.data.campaignId ?? null,
    source: 'csv',
    createdBy: auth.member.id,
    query: `CSV import (${parsedLeads.length} rows)`,
    segment: defaultSegment,
  });

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.csv_imported',
    entityType: 'outreach_discovery_run',
    entityId: result.runId,
    summary: `Imported ${result.imported.length} lead(s) from CSV (${result.skippedDuplicates} duplicates, ${result.skippedSuppressed} suppressed)`,
    ipAddress: getClientIp(c),
  });

  return c.json(result);
});

outreachRoutes.post('/leads/discover', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = discoverSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const result = await discoverProspects(db, c.env, {
    query: parsed.data.query,
    location: parsed.data.location,
    segment: parsed.data.segment ?? 'local_business',
    limit: parsed.data.limit,
    campaignId: parsed.data.campaignId ?? null,
    createdBy: auth.member.id,
  });

  if (result.imported.length > 0) {
    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'outreach.leads_discovered',
      entityType: 'outreach_lead',
      summary: `Discovered and imported ${result.imported.length} lead(s) for "${parsed.data.query}"`,
      metadata: { query: parsed.data.query, location: parsed.data.location ?? null },
      ipAddress: getClientIp(c),
    });
  }

  return c.json(result);
});

outreachRoutes.get('/leads/export-sellbird', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  const segment = c.req.query('segment')?.trim();
  const stage = c.req.query('stage')?.trim();

  const conditions: SQL[] = [];
  if (segment) conditions.push(eq(outreachLeads.segment, segment));
  if (stage) conditions.push(eq(outreachLeads.stage, stage));

  const rows = await db
    .select()
    .from(outreachLeads)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(outreachLeads.updatedAt))
    .limit(1000);

  const csv = formatLeadsAsSellbirdCsv(rows.map((r) => mapOutreachLeadRow(r)));

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="avunor-sellbird-leads.csv"',
      'Cache-Control': 'no-store',
    },
  });
});

outreachRoutes.post('/leads/push-sellbird', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = pushSellbirdSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const result = await pushLeadsToSellbird(db, c.env, parsed.data.leadIds);
  return c.json(result);
});

outreachRoutes.post('/leads', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createLeadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  const normalizedEmail = input.email?.trim().toLowerCase() || null;

  let safeWebsiteUrl: string | null = null;
  if (input.websiteUrl?.trim()) {
    try {
      safeWebsiteUrl = assertSafeProspectUrl(input.websiteUrl).toString();
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Invalid website URL' },
        400,
      );
    }
  }

  if (normalizedEmail) {
    const emailDomain = extractDomain(normalizedEmail);
    const matches = await db
      .select({ id: outreachSuppressions.id })
      .from(outreachSuppressions)
      .where(
        emailDomain
          ? or(
              eq(outreachSuppressions.email, normalizedEmail),
              eq(outreachSuppressions.domain, emailDomain),
            )
          : eq(outreachSuppressions.email, normalizedEmail),
      )
      .limit(1);

    if (matches.length > 0) {
      return c.json({ error: 'This email or domain is on the suppression (DNC) list' }, 409);
    }
  }

  const [created] = await db
    .insert(outreachLeads)
    .values({
      campaignId: input.campaignId ?? null,
      companyName: input.companyName,
      contactName: input.contactName ?? null,
      contactTitle: input.contactTitle ?? null,
      email: normalizedEmail,
      phone: input.phone ?? null,
      websiteUrl: safeWebsiteUrl,
      instagramHandle: input.instagramHandle ?? null,
      linkedinUrl: input.linkedinUrl ?? null,
      city: input.city ?? null,
      country: input.country ?? null,
      segment: input.segment,
      source: input.source?.trim() || 'manual',
      stage: 'new',
      notes: input.notes ?? null,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) return c.json({ error: 'Failed to create lead' }, 500);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.lead_created',
    entityType: 'outreach_lead',
    entityId: created.id,
    summary: `Added outreach lead "${created.companyName}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ lead: mapOutreachLeadRow(created, { messageCount: 0 }) }, 201);
});

outreachRoutes.patch('/leads/:id', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid lead ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachLeads)
    .where(eq(outreachLeads.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Lead not found' }, 404);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateLeadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  let safeWebsiteUrl: string | null | undefined = undefined;
  if (input.websiteUrl !== undefined) {
    if (!input.websiteUrl?.trim()) {
      safeWebsiteUrl = null;
    } else {
      try {
        safeWebsiteUrl = assertSafeProspectUrl(input.websiteUrl).toString();
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : 'Invalid website URL' },
          400,
        );
      }
    }
  }

  const [updated] = await db
    .update(outreachLeads)
    .set({
      ...(input.campaignId !== undefined ? { campaignId: input.campaignId } : {}),
      ...(input.companyName !== undefined ? { companyName: input.companyName } : {}),
      ...(input.contactName !== undefined ? { contactName: input.contactName } : {}),
      ...(input.contactTitle !== undefined ? { contactTitle: input.contactTitle } : {}),
      ...(input.email !== undefined
        ? { email: input.email ? input.email.trim().toLowerCase() : null }
        : {}),
      ...(input.phone !== undefined ? { phone: input.phone } : {}),
      ...(safeWebsiteUrl !== undefined ? { websiteUrl: safeWebsiteUrl } : {}),
      ...(input.instagramHandle !== undefined ? { instagramHandle: input.instagramHandle } : {}),
      ...(input.linkedinUrl !== undefined ? { linkedinUrl: input.linkedinUrl } : {}),
      ...(input.city !== undefined ? { city: input.city } : {}),
      ...(input.country !== undefined ? { country: input.country } : {}),
      ...(input.segment !== undefined ? { segment: input.segment } : {}),
      ...(input.stage !== undefined ? { stage: input.stage } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(input.aiScore !== undefined ? { aiScore: input.aiScore } : {}),
      updatedAt: new Date(),
    })
    .where(eq(outreachLeads.id, id))
    .returning();

  if (input.stage && STOP_STAGES.has(input.stage) && input.stage !== existing.stage) {
    await cancelUnsentEmailMessagesForLead(
      db,
      id,
      `Cancelled automatically (lead stage changed to ${input.stage})`,
    );
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.lead_updated',
    entityType: 'outreach_lead',
    entityId: id,
    summary: `Updated outreach lead "${updated?.companyName ?? existing.companyName}"`,
    metadata: input.stage ? { stage: input.stage } : undefined,
    ipAddress: getClientIp(c),
  });

  return c.json({ lead: mapOutreachLeadRow(updated ?? existing) });
});

outreachRoutes.delete('/leads/:id', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid lead ID' }, 400);

  const [existing] = await db
    .select({ id: outreachLeads.id, companyName: outreachLeads.companyName })
    .from(outreachLeads)
    .where(eq(outreachLeads.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Lead not found' }, 404);

  await db.delete(outreachLeads).where(eq(outreachLeads.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.lead_deleted',
    entityType: 'outreach_lead',
    entityId: id,
    summary: `Deleted outreach lead "${existing.companyName}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true });
});

outreachRoutes.post('/leads/:id/audit', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid lead ID' }, 400);

  try {
    const lead = await auditAndPersistLead(db, id);
    return c.json({ lead });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes('not found') ? 404 : 400;
    return c.json({ error: message }, status);
  }
});

outreachRoutes.post('/leads/:id/generate', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid lead ID' }, 400);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = generateLeadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  try {
    const result = await generateOutreachSequenceForLead(db, c.env, {
      leadId: id,
      skillId: parsed.data.skillId,
      campaignId: parsed.data.campaignId ?? null,
      createdBy: auth.member.id,
    });
    return c.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes('not found') ? 404 : 400;
    return c.json({ error: message }, status);
  }
});

outreachRoutes.post('/leads/:id/reply', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid lead ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachLeads)
    .where(eq(outreachLeads.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Lead not found' }, 404);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = replyLeadSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const shouldClassify = parsed.data.runAiClassifier ?? true;
  const analysis = shouldClassify
    ? await classifyAndDraftReply(db, c.env, {
        leadId: id,
        replyText: parsed.data.replyText,
      })
    : null;

  const isUnsub = analysis?.intent === 'unsubscribe';
  const nextStage: OutreachLeadStage = isUnsub
    ? 'suppressed'
    : analysis?.intent === 'interested' || analysis?.intent === 'pricing'
      ? 'interested'
      : 'replied';

  const cancelledCount = await cancelUnsentEmailMessagesForLead(
    db,
    id,
    isUnsub
      ? 'Cancelled automatically (prospect unsubscribed in reply)'
      : 'Cancelled automatically (prospect replied)',
  );

  if (isUnsub && existing.email) {
    await suppressMatchingLeadsAndCancel(db, {
      email: existing.email,
      reason: 'unsubscribed',
      notes: 'Auto-suppressed from inbound reply classifier',
    });
  }

  const [updated] = await db
    .update(outreachLeads)
    .set({
      lastReplyText: parsed.data.replyText,
      lastReplyIntent: analysis?.intent ?? existing.lastReplyIntent,
      stage: nextStage,
      updatedAt: new Date(),
    })
    .where(eq(outreachLeads.id, id))
    .returning();

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.lead_replied',
    entityType: 'outreach_lead',
    entityId: id,
    summary: `Recorded reply from "${existing.companyName}" (stage: ${nextStage}, cancelled ${cancelledCount} pending email(s))`,
    metadata: { intent: analysis?.intent ?? null, cancelledCount },
    ipAddress: getClientIp(c),
  });

  return c.json({
    lead: mapOutreachLeadRow(updated ?? existing),
    cancelledCount,
    analysis,
  });
});

outreachRoutes.post(
  '/leads/:id/convert',
  requirePermission('outreach.manage'),
  requirePermission('clients.create'),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const id = c.req.param('id');
    if (!isUuid(id)) return c.json({ error: 'Invalid lead ID' }, 400);

    let body: unknown = {};
    try {
      const text = await c.req.text();
      body = text.trim() ? JSON.parse(text) : {};
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = convertLeadSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
    }

    const canCreateQuote = auth.member.isOwner || hasPermission(auth.permissions, 'quotes.manage');

    try {
      const result = await convertOutreachLeadToClient(db, {
        leadId: id,
        actorMemberId: auth.member.id,
        createDraftQuote: parsed.data.createDraftQuote,
        canCreateQuote,
        quoteTitle: parsed.data.quoteTitle,
        quoteItems: parsed.data.quoteItems,
      });

      await writeAuditLog(db, {
        actorMemberId: auth.member.id,
        actorEmail: auth.member.email,
        action: 'outreach.lead_converted',
        entityType: 'outreach_lead',
        entityId: id,
        summary: `Converted lead "${result.lead.companyName}" to client${result.documentId ? ' with draft quote' : ''}`,
        metadata: { clientId: result.clientId, documentId: result.documentId },
        ipAddress: getClientIp(c),
      });

      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes('not found') ? 404 : 400;
      return c.json({ error: message }, status);
    }
  },
);

// ---------------------------------------------------------------------------
// Messages & Drip Runner
// ---------------------------------------------------------------------------
outreachRoutes.get('/messages', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  const channel = c.req.query('channel')?.trim();
  const status = c.req.query('status')?.trim();
  const campaignId = c.req.query('campaignId')?.trim();
  const leadId = c.req.query('leadId')?.trim();

  const conditions: SQL[] = [];
  if (channel) conditions.push(eq(outreachMessages.channel, channel));
  if (status) conditions.push(eq(outreachMessages.status, status));
  if (campaignId && isUuid(campaignId)) {
    conditions.push(eq(outreachMessages.campaignId, campaignId));
  }
  if (leadId && isUuid(leadId)) {
    conditions.push(eq(outreachMessages.leadId, leadId));
  }

  const rows = await db
    .select({
      msg: outreachMessages,
      leadCompanyName: outreachLeads.companyName,
      leadEmail: outreachLeads.email,
      campaignName: outreachCampaigns.name,
    })
    .from(outreachMessages)
    .leftJoin(outreachLeads, eq(outreachMessages.leadId, outreachLeads.id))
    .leftJoin(outreachCampaigns, eq(outreachMessages.campaignId, outreachCampaigns.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(outreachMessages.updatedAt))
    .limit(500);

  return c.json({
    messages: rows.map((r) =>
      mapOutreachMessageRow(r.msg, {
        leadCompanyName: r.leadCompanyName ?? null,
        leadEmail: r.leadEmail ?? null,
        campaignName: r.campaignName ?? null,
      }),
    ),
  });
});

outreachRoutes.patch('/messages/:id', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid message ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachMessages)
    .where(eq(outreachMessages.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Message not found' }, 404);

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateMessageSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const input = parsed.data;
  if (
    existing.channel === 'email' &&
    (input.status === 'approved' || input.status === 'scheduled') &&
    !hasPermission(auth.permissions, 'outreach.send')
  ) {
    return c.json(
      { error: 'Forbidden: outreach.send permission is required to approve or schedule emails' },
      403,
    );
  }

  const [updated] = await db
    .update(outreachMessages)
    .set({
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.bodyText !== undefined ? { bodyText: input.bodyText } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.status === 'approved' ? { approvedBy: auth.member.id } : {}),
      ...(input.scheduledFor !== undefined
        ? { scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : null }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(outreachMessages.id, id))
    .returning();

  const finalMessage = updated ?? existing;
  const extras = await loadMessageExtras(db, finalMessage);
  return c.json({ message: mapOutreachMessageRow(finalMessage, extras) });
});

outreachRoutes.post('/messages/:id/approve', requirePermission('outreach.send'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid message ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachMessages)
    .where(eq(outreachMessages.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Message not found' }, 404);

  const [updated] = await db
    .update(outreachMessages)
    .set({
      status: 'approved',
      approvedBy: auth.member.id,
      updatedAt: new Date(),
    })
    .where(eq(outreachMessages.id, id))
    .returning();

  await db
    .update(outreachLeads)
    .set({ stage: 'queued', updatedAt: new Date() })
    .where(
      and(
        eq(outreachLeads.id, existing.leadId),
        inArray(outreachLeads.stage, ['new', 'audited', 'drafted']),
      ),
    );

  const finalMessage = updated ?? existing;
  const extras = await loadMessageExtras(db, finalMessage);
  return c.json({ message: mapOutreachMessageRow(finalMessage, extras) });
});

outreachRoutes.post('/messages/:id/mark-sent', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid message ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachMessages)
    .where(eq(outreachMessages.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Message not found' }, 404);

  const now = new Date();
  const [updated] = await db
    .update(outreachMessages)
    .set({
      status: 'sent',
      sentAt: now,
      provider: existing.channel === 'email' ? (existing.provider ?? 'manual') : 'manual',
      updatedAt: now,
    })
    .where(eq(outreachMessages.id, id))
    .returning();

  await db
    .update(outreachLeads)
    .set({ stage: 'contacted', updatedAt: now })
    .where(
      and(
        eq(outreachLeads.id, existing.leadId),
        inArray(outreachLeads.stage, ['new', 'audited', 'drafted', 'queued']),
      ),
    );

  const finalMessage = updated ?? existing;
  const extras = await loadMessageExtras(db, finalMessage);
  return c.json({ message: mapOutreachMessageRow(finalMessage, extras) });
});

outreachRoutes.delete('/messages/:id', requirePermission('outreach.manage'), async (c) => {
  const db = c.get('db');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid message ID' }, 400);

  const [existing] = await db
    .select({ id: outreachMessages.id })
    .from(outreachMessages)
    .where(eq(outreachMessages.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Message not found' }, 404);

  await db.delete(outreachMessages).where(eq(outreachMessages.id, id));
  return c.json({ deleted: true });
});

outreachRoutes.post('/drip/run', requirePermission('outreach.send'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown = {};
  try {
    const text = await c.req.text();
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = dripRunSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const result = await sendDueOutreachMessages(db, c.env, {
    campaignId: parsed.data.campaignId,
    ignoreWindow: parsed.data.ignoreWindow ?? true,
  });

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.drip_executed',
    entityType: 'outreach_message',
    summary: `Ran outreach drip: scanned ${result.scanned}, sent ${result.sent}, failed ${result.failed}`,
    metadata: {
      scanned: result.scanned,
      sent: result.sent,
      failed: result.failed,
      skippedSuppressed: result.skippedSuppressed,
      skippedReplied: result.skippedReplied,
      skippedCap: result.skippedCap,
      skippedWindow: result.skippedWindow,
    },
    ipAddress: getClientIp(c),
  });

  return c.json({ result });
});

// ---------------------------------------------------------------------------
// Suppressions (DNC)
// ---------------------------------------------------------------------------
outreachRoutes.get('/suppressions', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  const rows = await db
    .select()
    .from(outreachSuppressions)
    .orderBy(desc(outreachSuppressions.createdAt))
    .limit(500);
  return c.json({ suppressions: rows.map(mapSuppressionRow) });
});

outreachRoutes.post('/suppressions', requirePermission('outreach.send'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createSuppressionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  if (!parsed.data.email?.trim() && !parsed.data.domain?.trim()) {
    return c.json({ error: 'Provide either an email address or a domain to suppress' }, 400);
  }

  const result = await suppressMatchingLeadsAndCancel(db, {
    email: parsed.data.email,
    domain: parsed.data.domain,
    reason: parsed.data.reason ?? 'manual',
    notes: parsed.data.notes ?? null,
  });

  if (!result.suppression) {
    return c.json({ error: 'Failed to create suppression entry' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.suppression_added',
    entityType: 'outreach_suppression',
    entityId: result.suppression.id,
    summary: `Suppressed ${result.suppression.email ?? result.suppression.domain} (${result.cancelledMessagesCount} email(s) cancelled)`,
    ipAddress: getClientIp(c),
  });

  return c.json({ suppression: mapSuppressionRow(result.suppression) }, 201);
});

outreachRoutes.delete('/suppressions/:id', requirePermission('outreach.send'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'Invalid suppression ID' }, 400);

  const [existing] = await db
    .select()
    .from(outreachSuppressions)
    .where(eq(outreachSuppressions.id, id))
    .limit(1);
  if (!existing) return c.json({ error: 'Suppression entry not found' }, 404);

  await db.delete(outreachSuppressions).where(eq(outreachSuppressions.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'outreach.suppression_removed',
    entityType: 'outreach_suppression',
    entityId: id,
    summary: `Removed suppression for ${existing.email ?? existing.domain}`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true });
});

// ---------------------------------------------------------------------------
// Discovery Runs
// ---------------------------------------------------------------------------
outreachRoutes.get('/discovery-runs', requirePermission('outreach.view'), async (c) => {
  const db = c.get('db');
  const rows = await db
    .select()
    .from(outreachDiscoveryRuns)
    .orderBy(desc(outreachDiscoveryRuns.createdAt))
    .limit(20);
  return c.json({ runs: rows.map(mapDiscoveryRunRow) });
});
