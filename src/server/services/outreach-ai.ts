import { eq } from 'drizzle-orm';
import type {
  OutreachChannel,
  OutreachMessageDTO,
  OutreachMessageStatus,
  OutreachReplyIntent,
  OutreachSkillStep,
} from '../../shared/types.js';
import { callGeminiWithOAuth } from '../agent/gemini-provider.js';
import { getValidGoogleAccessToken } from '../agent/oauth.js';
import { DEFAULT_OPENAI_MODEL, getValidOpenAIAccessToken } from '../agent/openai-oauth.js';
import { callOpenAIWithOAuth } from '../agent/openai-provider.js';
import type { Database } from '../db/client.js';
import {
  outreachCampaigns,
  outreachLeads,
  outreachMessages,
  outreachSkills,
  studioSettings,
} from '../db/schema.js';
import { generateShareToken } from '../lib/crypto.js';
import { mapOutreachLeadRow } from './outreach-audit.js';
import { mapOutreachSkillRow } from './outreach-skills.js';

const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

export interface MessageRowExtras {
  leadCompanyName?: string | null;
  leadEmail?: string | null;
  campaignName?: string | null;
}

function normalizeMessageChannel(value: string): Exclude<OutreachChannel, 'multi'> {
  if (
    value === 'instagram_dm' ||
    value === 'linkedin_dm' ||
    value === 'whatsapp_script'
  ) {
    return value;
  }
  return 'email';
}

function normalizeMessageStatus(value: string): OutreachMessageStatus {
  if (
    value === 'approved' ||
    value === 'scheduled' ||
    value === 'sending' ||
    value === 'sent' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'skipped'
  ) {
    return value;
  }
  return 'draft';
}

export function mapOutreachMessageRow(
  row: typeof outreachMessages.$inferSelect,
  extras?: MessageRowExtras,
): OutreachMessageDTO {
  return {
    id: row.id,
    leadId: row.leadId,
    ...(extras?.leadCompanyName !== undefined ? { leadCompanyName: extras.leadCompanyName } : {}),
    ...(extras?.leadEmail !== undefined ? { leadEmail: extras.leadEmail } : {}),
    campaignId: row.campaignId,
    ...(extras?.campaignName !== undefined ? { campaignName: extras.campaignName } : {}),
    skillId: row.skillId,
    stepNumber: row.stepNumber,
    channel: normalizeMessageChannel(row.channel),
    subject: row.subject,
    bodyText: row.bodyText,
    bodyHtml: row.bodyHtml,
    status: normalizeMessageStatus(row.status),
    scheduledFor: row.scheduledFor ? row.scheduledFor.toISOString() : null,
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    provider: row.provider,
    providerMessageId: row.providerMessageId,
    unsubscribeToken: row.unsubscribeToken,
    errorMessage: row.errorMessage,
    createdBy: row.createdBy,
    approvedBy: row.approvedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Invokes the studio's active OAuth LLM (Gemini or ChatGPT) for a single-turn text completion.
 * Automatically falls back to the other connected provider, or returns null when neither is available.
 */
export async function callActiveStudioLlm(
  db: Database,
  env: Env,
  systemInstruction: string,
  userPrompt: string,
): Promise<{ text: string; provider: 'gemini' | 'openai' } | null> {
  const [settings] = await db
    .select({
      aiProvider: studioSettings.aiProvider,
      aiModel: studioSettings.aiModel,
    })
    .from(studioSettings)
    .limit(1);

  const preferred: 'gemini' | 'openai' = settings?.aiProvider === 'openai' ? 'openai' : 'gemini';
  const fallback: 'gemini' | 'openai' = preferred === 'openai' ? 'gemini' : 'openai';
  const configuredModel = settings?.aiModel?.trim() || null;

  const tryCall = async (
    provider: 'gemini' | 'openai',
  ): Promise<{ text: string; provider: 'gemini' | 'openai' } | null> => {
    try {
      if (provider === 'openai') {
        const accessToken = await getValidOpenAIAccessToken(db, env);
        const model =
          provider === preferred && configuredModel
            ? configuredModel
            : env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
        const result = await callOpenAIWithOAuth({
          accessToken,
          model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
          tools: [],
        });
        return result.text.trim() ? { text: result.text.trim(), provider: 'openai' } : null;
      }

      const accessToken = await getValidGoogleAccessToken(db, env);
      const model =
        provider === preferred && configuredModel
          ? configuredModel
          : env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
      const result = await callGeminiWithOAuth({
        accessToken,
        model,
        systemPrompt: systemInstruction,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        functionDeclarations: [],
        userProject: env.GOOGLE_CLOUD_PROJECT_ID,
      });
      return result.text.trim() ? { text: result.text.trim(), provider: 'gemini' } : null;
    } catch {
      return null;
    }
  };

  const primary = await tryCall(preferred);
  if (primary) return primary;
  return tryCall(fallback);
}

function extractJsonPayload(raw: string): unknown | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? raw).trim();
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    // Try slicing between outermost brackets/braces
    const objStart = candidate.indexOf('{');
    const arrStart = candidate.indexOf('[');
    let start = -1;
    let end = -1;
    if (arrStart >= 0 && (objStart < 0 || arrStart < objStart)) {
      start = arrStart;
      end = candidate.lastIndexOf(']');
    } else if (objStart >= 0) {
      start = objStart;
      end = candidate.lastIndexOf('}');
    }
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as unknown;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function firstNameOf(contactName: string | null | undefined, companyName: string): string {
  const clean = contactName?.trim();
  if (!clean) return `${companyName} team`;
  return clean.split(/\s+/)[0] || clean;
}

function replacePlaceholders(template: string, companyName: string): string {
  return template.replace(/\{\{\s*companyName\s*\}\}/g, companyName);
}

interface GeneratedStepDraft {
  stepNumber: number;
  channel: Exclude<OutreachChannel, 'multi'>;
  subject: string | null;
  bodyText: string;
}

function buildFallbackSequence(params: {
  companyName: string;
  contactName: string | null;
  segment: string;
  city: string | null;
  issues: string[];
  studioName: string;
  steps: OutreachSkillStep[];
}): GeneratedStepDraft[] {
  const greetingName = firstNameOf(params.contactName, params.companyName);
  const topIssue =
    params.issues[0] ?? 'a few mobile conversion and above-the-fold clarity tweaks';
  const secondIssue = params.issues[1] ?? null;
  const issueLine = secondIssue
    ? `${topIssue.toLowerCase()} and ${secondIssue.toLowerCase()}`
    : topIssue.toLowerCase();
  const locationHint = params.city ? ` in ${params.city}` : '';
  const isGlobal = params.segment === 'global_saas' || params.segment === 'global_founder';

  return params.steps.map((step) => {
    const subjectBase = step.subjectHint
      ? replacePlaceholders(step.subjectHint, params.companyName)
      : step.stepNumber === 1
        ? `quick idea for ${params.companyName}`
        : `Re: quick idea for ${params.companyName}`;

    if (step.channel === 'instagram_dm') {
      return {
        stepNumber: step.stepNumber,
        channel: step.channel,
        subject: null,
        bodyText: `Hey ${greetingName} — really like what you're building with ${params.companyName}. Spotted one quick fix around ${topIssue.toLowerCase()} that could help turn profile visitors into booked inquiries. Mind if I send a 3-bullet idea?`,
      };
    }

    if (step.channel === 'linkedin_dm') {
      return {
        stepNumber: step.stepNumber,
        channel: step.channel,
        subject: null,
        bodyText: `Hi ${greetingName}, came across ${params.companyName} and noticed a quick opportunity around ${topIssue.toLowerCase()}. We put together short annotated teardowns at ${params.studioName} — happy to send a 2-minute note if helpful.`,
      };
    }

    if (step.channel === 'whatsapp_script') {
      return {
        stepNumber: step.stepNumber,
        channel: step.channel,
        subject: null,
        bodyText: `Hi ${greetingName}! Following up as promised from ${params.studioName}.\n\nTop 2 quick wins for ${params.companyName}:\n1) Fix ${topIssue.toLowerCase()}\n2) Add a clearer mobile booking/inquiry CTA\n\nWant me to share a rough scope + quote right here, or jump on a quick 10-min call?`,
      };
    }

    // Email steps
    if (step.stepNumber === 1) {
      return {
        stepNumber: step.stepNumber,
        channel: 'email',
        subject: subjectBase,
        bodyText: isGlobal
          ? `Hi ${greetingName},\n\nI just took a quick look at ${params.companyName} and noticed ${issueLine}.\n\nSmall gaps like that quietly cost demo and signup intent from high-value visitors. At ${params.studioName}, we redesign and ship sharper conversion flows in focused sprints.\n\nWant me to send over a 60-second teardown with 3 concrete fixes? No strings attached.\n\nBest,\n${params.studioName}`
          : `Hi ${greetingName},\n\nI was looking at ${params.companyName}${locationHint} and noticed ${issueLine}.\n\nMost local visitors check on mobile first — fixing that usually brings more direct calls and bookings without spending extra on ads.\n\nWant me to send a quick 60-second video teardown with 3 simple ideas?\n\nBest,\n${params.studioName}`,
      };
    }

    if (step.stepNumber === 2) {
      return {
        stepNumber: step.stepNumber,
        channel: 'email',
        subject: subjectBase,
        bodyText: isGlobal
          ? `Hi ${greetingName},\n\nQuick nudge in case this got buried.\n\nInstead of a slow multi-month agency retainer, we run focused 10-day hero + pricing/demo refreshes designed to lift conversion and build instant buyer trust.\n\nIs tightening the site on your roadmap this quarter?\n\nBest,\n${params.studioName}`
          : `Hi ${greetingName},\n\nJust floating this back up — one quick win for ${params.companyName} would be a clean mobile CTA strip (booking / WhatsApp / call) right at the top.\n\nOpen to seeing a quick visual concept?\n\nBest,\n${params.studioName}`,
      };
    }

    return {
      stepNumber: step.stepNumber,
      channel: 'email',
      subject: subjectBase,
      bodyText: `Hi ${greetingName},\n\nAssuming the timing isn't right — I won't clutter your inbox further.\n\nIf a website or conversion refresh for ${params.companyName} comes up later, just reply "teardown" anytime and I'll send the checklist over.\n\nBest,\n${params.studioName}`,
    };
  });
}

function parseGeneratedSteps(
  rawText: string,
  expectedSteps: OutreachSkillStep[],
): GeneratedStepDraft[] | null {
  const parsed = extractJsonPayload(rawText);
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { messages?: unknown }).messages)
      ? (parsed as { messages: unknown[] }).messages
      : null;

  if (!items || items.length === 0) return null;

  const byStep = new Map<number, { subject: string | null; bodyText: string }>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const stepNum = typeof obj.stepNumber === 'number' ? obj.stepNumber : Number(obj.stepNumber);
    const bodyText = typeof obj.bodyText === 'string' ? obj.bodyText.trim() : '';
    const subject =
      typeof obj.subject === 'string' && obj.subject.trim() ? obj.subject.trim() : null;
    if (Number.isFinite(stepNum) && bodyText.length >= 10) {
      byStep.set(stepNum, { subject, bodyText });
    }
  }

  if (byStep.size === 0) return null;

  const drafts: GeneratedStepDraft[] = [];
  for (const step of expectedSteps) {
    const match = byStep.get(step.stepNumber);
    if (!match) return null; // ensure full coverage or trigger clean fallback
    drafts.push({
      stepNumber: step.stepNumber,
      channel: step.channel,
      subject: step.channel === 'email' ? (match.subject ?? step.subjectHint ?? 'Quick idea') : null,
      bodyText: match.bodyText,
    });
  }

  return drafts;
}

export async function generateOutreachSequenceForLead(
  db: Database,
  env: Env,
  params: {
    leadId: string;
    skillId: string;
    campaignId?: string | null;
    createdBy: string | null;
  },
): Promise<{
  messages: OutreachMessageDTO[];
  usedProvider: 'gemini' | 'openai' | 'template';
}> {
  const [leadRow] = await db
    .select()
    .from(outreachLeads)
    .where(eq(outreachLeads.id, params.leadId))
    .limit(1);
  if (!leadRow) throw new Error('Outreach lead not found');

  const [skillRow] = await db
    .select()
    .from(outreachSkills)
    .where(eq(outreachSkills.id, params.skillId))
    .limit(1);
  if (!skillRow) throw new Error('Outreach skill not found');

  const [settings] = await db.select().from(studioSettings).limit(1);
  const studioName = settings?.studioName?.trim() || 'Avunor Studio';

  const effectiveCampaignId = params.campaignId ?? leadRow.campaignId ?? null;
  const campaignRow = effectiveCampaignId
    ? (
        await db
          .select()
          .from(outreachCampaigns)
          .where(eq(outreachCampaigns.id, effectiveCampaignId))
          .limit(1)
      )[0] ?? null
    : null;

  const lead = mapOutreachLeadRow(leadRow);
  const skill = mapOutreachSkillRow(skillRow);
  const steps: OutreachSkillStep[] =
    skill.sequenceSteps.length > 0
      ? skill.sequenceSteps
      : [
          {
            stepNumber: 1,
            dayOffset: 0,
            channel: 'email',
            goal: 'Send a concise, audit-backed introduction.',
            instructions: 'Reference one concrete observation and end with a low-friction question.',
          },
        ];

  const userPrompt = [
    `Generate a personalized outreach sequence as strict JSON.`,
    `Studio identity: ${studioName}${settings?.website ? ` (${settings.website})` : ''}.`,
    `Lead profile:`,
    JSON.stringify(
      {
        companyName: lead.companyName,
        contactName: lead.contactName,
        contactTitle: lead.contactTitle,
        segment: lead.segment,
        city: lead.city,
        country: lead.country,
        websiteUrl: lead.websiteUrl,
        auditSummary: lead.auditSummary,
        notes: lead.notes,
      },
      null,
      2,
    ),
    skill.portfolioLinks.length > 0
      ? `Approved portfolio links (optional, max 1 in follow-up): ${skill.portfolioLinks.join(', ')}`
      : `Approved portfolio links: none (do not invent URLs).`,
    `Required sequence steps:`,
    JSON.stringify(steps, null, 2),
    `Output strictly a JSON object with shape:`,
    `{ "messages": [ { "stepNumber": 1, "channel": "email", "subject": "...", "bodyText": "..." } ] }`,
    `Rules: For non-email channels, set "subject": null. Do not wrap in commentary outside JSON.`,
  ].join('\n\n');

  const llmResult = await callActiveStudioLlm(db, env, skill.systemPrompt, userPrompt);
  const parsedDrafts = llmResult ? parseGeneratedSteps(llmResult.text, steps) : null;

  const usedProvider: 'gemini' | 'openai' | 'template' =
    llmResult && parsedDrafts ? llmResult.provider : 'template';

  const drafts =
    parsedDrafts ??
    buildFallbackSequence({
      companyName: lead.companyName,
      contactName: lead.contactName,
      segment: lead.segment,
      city: lead.city,
      issues: lead.auditSummary?.issues ?? [],
      studioName,
      steps,
    });

  const nowMs = Date.now();
  const isAutoSendActive =
    campaignRow?.sendMode === 'auto_send' && campaignRow.status === 'active';

  const rowsToInsert: Array<typeof outreachMessages.$inferInsert> = drafts.map((draft) => {
    const stepMeta = steps.find((s) => s.stepNumber === draft.stepNumber);
    const dayOffset = Math.max(0, stepMeta?.dayOffset ?? 0);
    const scheduledFor = new Date(nowMs + dayOffset * 86_400_000);
    const isEmail = draft.channel === 'email';

    return {
      leadId: lead.id,
      campaignId: effectiveCampaignId,
      skillId: skill.id,
      stepNumber: draft.stepNumber,
      channel: draft.channel,
      subject: isEmail ? draft.subject : null,
      bodyText: draft.bodyText,
      bodyHtml: null,
      status: isEmail && isAutoSendActive ? 'scheduled' : 'draft',
      scheduledFor,
      provider: isEmail ? 'resend' : 'manual',
      unsubscribeToken: isEmail ? generateShareToken(24) : null,
      createdBy: params.createdBy,
    };
  });

  const inserted = await db.insert(outreachMessages).values(rowsToInsert).returning();

  if (leadRow.stage === 'new' || leadRow.stage === 'audited') {
    await db
      .update(outreachLeads)
      .set({
        stage: 'drafted',
        ...(effectiveCampaignId && !leadRow.campaignId ? { campaignId: effectiveCampaignId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(outreachLeads.id, lead.id));
  }

  return {
    messages: inserted.map((row) =>
      mapOutreachMessageRow(row, {
        leadCompanyName: lead.companyName,
        leadEmail: lead.email,
        campaignName: campaignRow?.name ?? null,
      }),
    ),
    usedProvider,
  };
}

export interface ReplyClassificationResult {
  intent: OutreachReplyIntent;
  summary: string;
  suggestedReply: string;
  suggestedQuoteTitle: string;
  suggestedQuoteItems: Array<{
    description: string;
    amountMajor: number;
    currency: 'INR' | 'USD';
  }>;
  usedProvider: 'gemini' | 'openai' | 'template';
}

function isIndiaOrLocal(country: string | null, segment: string): boolean {
  const lowerCountry = country?.trim().toLowerCase() ?? '';
  if (lowerCountry.includes('india') || lowerCountry === 'in') return true;
  if (!lowerCountry && segment === 'local_business') return true;
  return false;
}

function fallbackClassifyReply(params: {
  companyName: string;
  contactName: string | null;
  segment: string;
  country: string | null;
  replyText: string;
  studioName: string;
}): Omit<ReplyClassificationResult, 'usedProvider'> {
  const lower = params.replyText.toLowerCase();
  const greetingName = firstNameOf(params.contactName, params.companyName);
  const useInr = isIndiaOrLocal(params.country, params.segment);
  const currency: 'INR' | 'USD' = useInr ? 'INR' : 'USD';

  const quoteItems = useInr
    ? [
        {
          description: `Website Redesign & Mobile Conversion Setup — ${params.companyName}`,
          amountMajor: 35000,
          currency: 'INR' as const,
        },
        {
          description: 'SEO Metadata, Google Maps/Schema Hygiene & WhatsApp CTA Integration',
          amountMajor: 10000,
          currency: 'INR' as const,
        },
      ]
    : [
        {
          description: `High-Conversion Landing Page & Positioning Redesign — ${params.companyName}`,
          amountMajor: 2800,
          currency: 'USD' as const,
        },
        {
          description: 'Frontend Build, Speed Optimization & Analytics/CTA Instrumentation',
          amountMajor: 1400,
          currency: 'USD' as const,
        },
      ];

  let intent: OutreachReplyIntent = 'interested';
  let summary = 'Prospect replied positively and appears open to reviewing next steps.';
  let suggestedReply = `Hi ${greetingName},\n\nGlad to hear from you! I'll put together a crisp teardown for ${params.companyName} and share it over.\n\nIf it's easier to walk through live, would tomorrow or Thursday work for a quick 15-minute call?\n\nBest,\n${params.studioName}`;

  if (
    /\b(unsubscribe|remove me|stop emailing|opt out|do not contact|don't email|take me off)\b/.test(
      lower,
    )
  ) {
    intent = 'unsubscribe';
    summary = 'Prospect requested removal from future outreach.';
    suggestedReply = `Hi ${greetingName},\n\nUnderstood — I've removed you from our outreach list right away. Apologies for the interruption, and wishing you all the best with ${params.companyName}.\n\nBest,\n${params.studioName}`;
  } else if (/\b(price|pricing|cost|quote|budget|rate|how much|fee|package)\b/.test(lower)) {
    intent = 'pricing';
    summary = 'Prospect asked about pricing, packages, or quote range.';
    const range = useInr ? '₹35,000–₹65,000' : '$2,800–$5,500';
    suggestedReply = `Hi ${greetingName},\n\nThanks for asking! Most focused redesign sprints for teams like ${params.companyName} fall in the ${range} range depending on page count and booking/CMS needs.\n\nI can send a tailored 1-page quote with exact milestones — want to share any must-have pages or timeline goals first?\n\nBest,\n${params.studioName}`;
  } else if (
    /\b(not now|later|next month|next quarter|busy|bad timing|circle back|check back|q[1-4])\b/.test(
      lower,
    )
  ) {
    intent = 'later';
    summary = 'Prospect indicated timing is not right and suggested revisiting later.';
    suggestedReply = `Hi ${greetingName},\n\nTotally understand — appreciate the quick heads-up. I'll make a note to check back in a few weeks.\n\nIf anything comes up sooner for ${params.companyName}, just reply here anytime.\n\nBest,\n${params.studioName}`;
  } else if (
    /\b(already have|no thanks|not interested|agency|in-house|too expensive|expensive|skeptical|busy)\b/.test(
      lower,
    )
  ) {
    intent = 'objection';
    summary = 'Prospect raised an objection or mentioned an existing setup/vendor.';
    suggestedReply = `Hi ${greetingName},\n\nMakes complete sense — thanks for being direct. If you ever want a fresh second pair of eyes on conversion flow alongside your current setup, I'm happy to send a no-strings 3-bullet note.\n\nBest,\n${params.studioName}`;
  }

  return {
    intent,
    summary,
    suggestedReply,
    suggestedQuoteTitle: `${params.companyName} — Web & Conversion Sprint (${currency})`,
    suggestedQuoteItems:
      intent === 'interested' || intent === 'pricing' ? quoteItems : [],
  };
}

function isReplyIntent(value: unknown): value is OutreachReplyIntent {
  return (
    value === 'interested' ||
    value === 'pricing' ||
    value === 'objection' ||
    value === 'later' ||
    value === 'unsubscribe'
  );
}

export async function classifyAndDraftReply(
  db: Database,
  env: Env,
  params: { leadId: string; replyText: string },
): Promise<ReplyClassificationResult> {
  const [leadRow] = await db
    .select()
    .from(outreachLeads)
    .where(eq(outreachLeads.id, params.leadId))
    .limit(1);
  if (!leadRow) throw new Error('Outreach lead not found');

  const [closerSkill] = await db
    .select()
    .from(outreachSkills)
    .where(eq(outreachSkills.slug, 'reply-to-quote-closer'))
    .limit(1);

  const [settings] = await db.select().from(studioSettings).limit(1);
  const studioName = settings?.studioName?.trim() || 'Avunor Studio';
  const useInr = isIndiaOrLocal(leadRow.country, leadRow.segment);
  const preferredCurrency: 'INR' | 'USD' = useInr ? 'INR' : 'USD';

  const systemPrompt =
    closerSkill?.systemPrompt ||
    'Classify prospect reply intent (interested | pricing | objection | later | unsubscribe), draft a concise human reply, and recommend quote line items.';

  const userPrompt = [
    `Studio: ${studioName}`,
    `Preferred quote currency: ${preferredCurrency}`,
    `Lead profile: ${JSON.stringify({
      companyName: leadRow.companyName,
      contactName: leadRow.contactName,
      segment: leadRow.segment,
      country: leadRow.country,
      auditIssues: leadRow.auditSummaryJson?.issues ?? [],
    })}`,
    `Latest reply from prospect:\n"""${params.replyText.trim()}"""`,
    `Return strictly JSON with shape:`,
    JSON.stringify({
      intent: 'interested',
      summary: '1-sentence summary of the reply',
      suggestedReply: 'Crisp reply under 100 words',
      suggestedQuoteTitle: 'Short quote title',
      suggestedQuoteItems: [
        {
          description: 'Deliverable description',
          amountMajor: useInr ? 35000 : 2800,
          currency: preferredCurrency,
        },
      ],
    }),
  ].join('\n\n');

  const llmResult = await callActiveStudioLlm(db, env, systemPrompt, userPrompt);
  if (llmResult) {
    const parsed = extractJsonPayload(llmResult.text);
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      if (isReplyIntent(obj.intent) && typeof obj.suggestedReply === 'string') {
        const items: ReplyClassificationResult['suggestedQuoteItems'] = [];
        if (Array.isArray(obj.suggestedQuoteItems)) {
          for (const rawItem of obj.suggestedQuoteItems) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            const rec = rawItem as Record<string, unknown>;
            const description = typeof rec.description === 'string' ? rec.description.trim() : '';
            const amountMajor =
              typeof rec.amountMajor === 'number' && Number.isFinite(rec.amountMajor)
                ? Math.max(0, Math.round(rec.amountMajor))
                : 0;
            const currency: 'INR' | 'USD' = rec.currency === 'USD' ? 'USD' : rec.currency === 'INR' ? 'INR' : preferredCurrency;
            if (description && amountMajor > 0) {
              items.push({ description, amountMajor, currency });
            }
          }
        }
        return {
          intent: obj.intent,
          summary:
            typeof obj.summary === 'string' && obj.summary.trim()
              ? obj.summary.trim()
              : `Classified as ${obj.intent}`,
          suggestedReply: obj.suggestedReply.trim(),
          suggestedQuoteTitle:
            typeof obj.suggestedQuoteTitle === 'string' && obj.suggestedQuoteTitle.trim()
              ? obj.suggestedQuoteTitle.trim()
              : `${leadRow.companyName} — Studio Proposal`,
          suggestedQuoteItems: items,
          usedProvider: llmResult.provider,
        };
      }
    }
  }

  return {
    ...fallbackClassifyReply({
      companyName: leadRow.companyName,
      contactName: leadRow.contactName,
      segment: leadRow.segment,
      country: leadRow.country,
      replyText: params.replyText,
      studioName,
    }),
    usedProvider: 'template',
  };
}
