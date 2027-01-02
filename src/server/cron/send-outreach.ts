import { and, asc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type {
  OutreachCampaignDTO,
  OutreachCampaignStatus,
  OutreachSegment,
  OutreachSendMode,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import {
  outreachCampaigns,
  outreachLeads,
  outreachMessages,
  outreachSuppressions,
  studioSettings,
} from '../db/schema.js';
import { generateShareToken } from '../lib/crypto.js';

const STOP_ON_REPLY_STAGES = new Set([
  'replied',
  'interested',
  'converted',
  'not_interested',
  'suppressed',
]);

export interface CampaignRowExtras {
  skillName?: string | null;
  leadCount?: number;
  sentCount?: number;
  repliedCount?: number;
}

function normalizeSegment(value: string): OutreachSegment {
  if (
    value === 'local_business' ||
    value === 'global_saas' ||
    value === 'global_founder' ||
    value === 'custom'
  ) {
    return value;
  }
  return 'local_business';
}

function normalizeCampaignStatus(value: string): OutreachCampaignStatus {
  if (value === 'active' || value === 'paused' || value === 'completed') {
    return value;
  }
  return 'draft';
}

function normalizeSendMode(value: string): OutreachSendMode {
  return value === 'auto_send' ? 'auto_send' : 'approval_required';
}

export function mapOutreachCampaignRow(
  row: typeof outreachCampaigns.$inferSelect,
  extras?: CampaignRowExtras,
): OutreachCampaignDTO {
  return {
    id: row.id,
    name: row.name,
    skillId: row.skillId,
    ...(extras?.skillName !== undefined ? { skillName: extras.skillName } : {}),
    segment: normalizeSegment(row.segment),
    status: normalizeCampaignStatus(row.status),
    sendMode: normalizeSendMode(row.sendMode),
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    replyToEmail: row.replyToEmail,
    dailyLimit: row.dailyLimit,
    sendWindowStartHour: row.sendWindowStartHour,
    sendWindowEndHour: row.sendWindowEndHour,
    timezone: row.timezone,
    ...(extras?.leadCount !== undefined ? { leadCount: extras.leadCount } : {}),
    ...(extras?.sentCount !== undefined ? { sentCount: extras.sentCount } : {}),
    ...(extras?.repliedCount !== undefined ? { repliedCount: extras.repliedCount } : {}),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Pure suppression check: matches exact email (case-insensitive) or domain/subdomain.
 */
export function isEmailSuppressed(
  email: string,
  suppressions: Array<{ email: string | null; domain: string | null }>,
): boolean {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) return false;
  const atIdx = cleanEmail.lastIndexOf('@');
  const emailDomain = atIdx >= 0 ? cleanEmail.slice(atIdx + 1) : '';

  for (const row of suppressions) {
    if (row.email && row.email.trim().toLowerCase() === cleanEmail) {
      return true;
    }
    if (row.domain && emailDomain) {
      const blocked = row.domain.trim().toLowerCase().replace(/^www\./, '').replace(/^@/, '');
      if (blocked && (emailDomain === blocked || emailDomain.endsWith(`.${blocked}`))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Pure send-window check using Intl.DateTimeFormat (falls back to Asia/Kolkata if invalid).
 */
export function isWithinSendWindow(
  now: Date,
  startHour: number,
  endHour: number,
  timezone: string,
): boolean {
  let tz = timezone?.trim() || 'Asia/Kolkata';
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      hour12: false,
    });
  } catch {
    tz = 'Asia/Kolkata';
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      hour12: false,
    });
  }

  const rawHour = formatter.format(now);
  const parsed = Number.parseInt(rawHour, 10);
  const hour = Number.isFinite(parsed) ? parsed % 24 : 0;

  if (startHour === endHour) return true;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  // Overnight window (e.g. 22 -> 6)
  return hour >= startHour || hour < endHour;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Renders a plain, personal-style editorial HTML email with a subtle unsubscribe footer.
 */
export function buildOutreachEmailHtml(
  bodyText: string,
  unsubscribeUrl: string,
  studioName: string,
): string {
  const paragraphs = bodyText
    .trim()
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 14px;line-height:1.6;">${escapeHtml(block).replace(/\n/g, '<br />')}</p>`)
    .join('\n');

  const safeStudio = escapeHtml(studioName);
  const safeUnsub = escapeHtml(unsubscribeUrl);

  return [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;color:#18181b;max-width:600px;margin:0;padding:8px 0;">`,
    paragraphs,
    `<hr style="border:none;border-top:1px solid #e4e4e7;margin:28px 0 12px;" />`,
    `<p style="margin:0;font-size:12px;color:#71717a;line-height:1.5;">`,
    `Sent by ${safeStudio}. If you prefer not to hear from us, `,
    `<a href="${safeUnsub}" style="color:#52525b;text-decoration:underline;">unsubscribe in one click</a>.`,
    `</p>`,
    `</div>`,
  ].join('\n');
}

function formatFromHeader(fromName: string | null | undefined, fromEmail: string): string {
  const trimmedEmail = fromEmail.trim();
  if (trimmedEmail.includes('<') && trimmedEmail.includes('>')) {
    return trimmedEmail;
  }
  const cleanName = fromName?.trim();
  if (!cleanName) return trimmedEmail;
  return `${cleanName.replace(/[<>"]/g, '')} <${trimmedEmail}>`;
}

export interface SendOutreachResult {
  scanned: number;
  sent: number;
  skippedSuppressed: number;
  skippedReplied: number;
  skippedCap: number;
  skippedWindow: number;
  failed: number;
  details: string[];
}

export async function sendDueOutreachMessages(
  db: Database,
  env: Env,
  options?: { ignoreWindow?: boolean; campaignId?: string },
): Promise<SendOutreachResult> {
  const result: SendOutreachResult = {
    scanned: 0,
    sent: 0,
    skippedSuppressed: 0,
    skippedReplied: 0,
    skippedCap: 0,
    skippedWindow: 0,
    failed: 0,
    details: [],
  };

  const now = new Date();
  const startOfUtcDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
  );

  const [campaignRows, suppressionRows, settingsRows, sentTodayRows] = await Promise.all([
    options?.campaignId
      ? db
          .select()
          .from(outreachCampaigns)
          .where(eq(outreachCampaigns.id, options.campaignId))
      : db.select().from(outreachCampaigns),
    db
      .select({
        email: outreachSuppressions.email,
        domain: outreachSuppressions.domain,
      })
      .from(outreachSuppressions),
    db.select().from(studioSettings).limit(1),
    db
      .select({
        campaignId: outreachMessages.campaignId,
      })
      .from(outreachMessages)
      .where(
        and(
          eq(outreachMessages.status, 'sent'),
          eq(outreachMessages.channel, 'email'),
          gte(outreachMessages.sentAt, startOfUtcDay),
        ),
      ),
  ]);

  const settings = settingsRows[0];
  const studioName = settings?.studioName?.trim() || 'Avunor Studio';
  const baseUrl = (env.APP_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
  const apiKey = env.RESEND_API_KEY?.trim() || '';

  const campaignsById = new Map<string, typeof outreachCampaigns.$inferSelect>();
  for (const camp of campaignRows) {
    campaignsById.set(camp.id, camp);
  }

  const sentCountByCampaign = new Map<string, number>();
  for (const row of sentTodayRows) {
    if (!row.campaignId) continue;
    sentCountByCampaign.set(row.campaignId, (sentCountByCampaign.get(row.campaignId) ?? 0) + 1);
  }

  const whereClauses = [
    eq(outreachMessages.channel, 'email'),
    inArray(outreachMessages.status, ['approved', 'scheduled']),
    or(isNull(outreachMessages.scheduledFor), lte(outreachMessages.scheduledFor, now)),
  ];
  if (options?.campaignId) {
    whereClauses.push(eq(outreachMessages.campaignId, options.campaignId));
  }

  const dueMessages = await db
    .select()
    .from(outreachMessages)
    .where(and(...whereClauses))
    .orderBy(asc(outreachMessages.scheduledFor), asc(outreachMessages.createdAt))
    .limit(100);

  result.scanned = dueMessages.length;
  if (dueMessages.length === 0) {
    return result;
  }

  const leadIds = Array.from(new Set(dueMessages.map((m) => m.leadId)));
  const leadRows = await db
    .select()
    .from(outreachLeads)
    .where(inArray(outreachLeads.id, leadIds));
  const leadsById = new Map<string, typeof outreachLeads.$inferSelect>();
  for (const lead of leadRows) {
    leadsById.set(lead.id, lead);
  }

  for (const msg of dueMessages) {
    // 1. Defensive email-only guardrail (never auto-send DM/WhatsApp)
    if (msg.channel !== 'email') {
      continue;
    }

    const campaign = msg.campaignId ? campaignsById.get(msg.campaignId) ?? null : null;

    // Campaign status check when message belongs to a campaign
    if (msg.campaignId && (!campaign || campaign.status !== 'active')) {
      continue;
    }

    // 5. Respect sendMode: approval_required / standalone sends ONLY approved
    const sendMode = campaign ? normalizeSendMode(campaign.sendMode) : 'approval_required';
    if (sendMode === 'approval_required' && msg.status !== 'approved') {
      continue;
    }

    const lead = leadsById.get(msg.leadId);
    if (!lead) {
      await db
        .update(outreachMessages)
        .set({ status: 'skipped', errorMessage: 'Lead not found', updatedAt: new Date() })
        .where(eq(outreachMessages.id, msg.id));
      continue;
    }

    // 3. Stop-on-reply guardrail
    if (STOP_ON_REPLY_STAGES.has(lead.stage)) {
      await db
        .update(outreachMessages)
        .set({
          status: 'cancelled',
          errorMessage: `Cancelled automatically (lead stage: ${lead.stage})`,
          updatedAt: new Date(),
        })
        .where(eq(outreachMessages.id, msg.id));
      result.skippedReplied++;
      continue;
    }

    const recipient = lead.email?.trim() ?? '';
    if (!recipient) {
      await db
        .update(outreachMessages)
        .set({
          status: 'skipped',
          errorMessage: 'Lead has no email address',
          updatedAt: new Date(),
        })
        .where(eq(outreachMessages.id, msg.id));
      continue;
    }

    // 2. Suppression guardrail
    if (isEmailSuppressed(recipient, suppressionRows)) {
      await db
        .update(outreachMessages)
        .set({
          status: 'cancelled',
          errorMessage: 'Cancelled automatically (email or domain is suppressed)',
          updatedAt: new Date(),
        })
        .where(eq(outreachMessages.id, msg.id));
      result.skippedSuppressed++;
      continue;
    }

    // 4. Send window & daily cap guardrails
    if (campaign) {
      if (
        !options?.ignoreWindow &&
        !isWithinSendWindow(
          now,
          campaign.sendWindowStartHour,
          campaign.sendWindowEndHour,
          campaign.timezone,
        )
      ) {
        result.skippedWindow++;
        continue;
      }

      const sentToday = sentCountByCampaign.get(campaign.id) ?? 0;
      if (sentToday >= campaign.dailyLimit) {
        result.skippedCap++;
        continue;
      }
    }

    // 8. Do not crash if RESEND_API_KEY is missing
    if (!apiKey) {
      result.failed++;
      result.details.push('RESEND_API_KEY not configured — queued messages left unsent.');
      break;
    }

    const unsubscribeToken = msg.unsubscribeToken?.trim() || generateShareToken(24);
    const unsubscribeUrl = `${baseUrl}/api/public/outreach/unsubscribe/${encodeURIComponent(unsubscribeToken)}`;
    const bodyHtml = buildOutreachEmailHtml(msg.bodyText, unsubscribeUrl, studioName);
    const rawFromEmail =
      campaign?.fromEmail?.trim() ||
      env.OUTREACH_FROM_EMAIL?.trim() ||
      env.EMAIL_FROM?.trim() ||
      'outreach@avunor.studio';
    const fromHeader = formatFromHeader(campaign?.fromName ?? studioName, rawFromEmail);
    const replyTo = campaign?.replyToEmail?.trim() || settings?.email?.trim() || undefined;
    const subject = msg.subject?.trim() || `Quick note for ${lead.companyName}`;

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromHeader,
          to: [recipient],
          ...(replyTo ? { reply_to: replyTo } : {}),
          subject,
          text: msg.bodyText,
          html: bodyHtml,
          headers: {
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        const detail = `Resend HTTP ${res.status}: ${errorText.slice(0, 240)}`;
        await db
          .update(outreachMessages)
          .set({
            status: 'failed',
            errorMessage: detail,
            unsubscribeToken,
            updatedAt: new Date(),
          })
          .where(eq(outreachMessages.id, msg.id));
        result.failed++;
        result.details.push(`${recipient}: ${detail}`);
        continue;
      }

      const payload = (await res.json()) as { id?: string };
      const sentAt = new Date();
      await db
        .update(outreachMessages)
        .set({
          status: 'sent',
          sentAt,
          provider: 'resend',
          providerMessageId: payload.id ?? null,
          unsubscribeToken,
          bodyHtml,
          errorMessage: null,
          updatedAt: sentAt,
        })
        .where(eq(outreachMessages.id, msg.id));

      if (
        lead.stage === 'new' ||
        lead.stage === 'audited' ||
        lead.stage === 'drafted' ||
        lead.stage === 'queued'
      ) {
        await db
          .update(outreachLeads)
          .set({ stage: 'contacted', updatedAt: sentAt })
          .where(eq(outreachLeads.id, lead.id));
        lead.stage = 'contacted';
      }

      if (campaign) {
        sentCountByCampaign.set(campaign.id, (sentCountByCampaign.get(campaign.id) ?? 0) + 1);
      }
      result.sent++;
      result.details.push(`sent:${recipient}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      await db
        .update(outreachMessages)
        .set({
          status: 'failed',
          errorMessage: detail.slice(0, 300),
          unsubscribeToken,
          updatedAt: new Date(),
        })
        .where(eq(outreachMessages.id, msg.id));
      result.failed++;
      result.details.push(`${recipient}: ${detail}`);
    }
  }

  return result;
}
