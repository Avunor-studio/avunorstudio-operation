import { eq, inArray } from 'drizzle-orm';
import type { OutreachLeadDTO } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { outreachLeads } from '../db/schema.js';

const SELLBIRD_HEADER = [
  'email',
  'first_name',
  'last_name',
  'company',
  'title',
  'website',
  'city',
  'country',
  'phone',
  'linkedin',
  'notes',
] as const;

function escapeCsvCell(value: string | null | undefined): string {
  const raw = value ?? '';
  if (raw.includes('"') || raw.includes(',') || raw.includes('\n') || raw.includes('\r')) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function splitName(fullName: string | null | undefined): { firstName: string; lastName: string } {
  const clean = fullName?.trim() ?? '';
  if (!clean) return { firstName: '', lastName: '' };
  const parts = clean.split(/\s+/);
  return {
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join(' '),
  };
}

/**
 * Formats outreach leads into a clean RFC-4180 CSV ready for Sellbird import.
 */
export function formatLeadsAsSellbirdCsv(leads: OutreachLeadDTO[]): string {
  const lines: string[] = [SELLBIRD_HEADER.join(',')];

  for (const lead of leads) {
    const { firstName, lastName } = splitName(lead.contactName);
    const row = [
      lead.email ?? '',
      firstName,
      lastName,
      lead.companyName,
      lead.contactTitle ?? '',
      lead.websiteUrl ?? '',
      lead.city ?? '',
      lead.country ?? '',
      lead.phone ?? '',
      lead.linkedinUrl ?? '',
      lead.notes ?? '',
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  }

  return lines.join('\r\n');
}

interface SellbirdLeadResponse {
  id?: string;
  lead_id?: string;
  data?: { id?: string };
  error?: string;
  message?: string;
}

/**
 * Pushes selected leads to Sellbird when SELLBIRD_API_KEY is configured.
 * Records externalSellbirdId when the API returns one.
 */
export async function pushLeadsToSellbird(
  db: Database,
  env: Env,
  leadIds: string[],
): Promise<{
  ok: boolean;
  configured: boolean;
  pushed: number;
  failed: number;
  detail: string;
}> {
  const apiKey = env.SELLBIRD_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      configured: false,
      pushed: 0,
      failed: 0,
      detail: 'SELLBIRD_API_KEY not configured. Use Sellbird CSV export or push via /api/mcp.',
    };
  }

  const uniqueIds = Array.from(new Set(leadIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return {
      ok: true,
      configured: true,
      pushed: 0,
      failed: 0,
      detail: 'No lead IDs provided.',
    };
  }

  const rows = await db
    .select()
    .from(outreachLeads)
    .where(inArray(outreachLeads.id, uniqueIds));

  let pushed = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const row of rows) {
    const { firstName, lastName } = splitName(row.contactName);
    try {
      const res = await fetch('https://api.sellbird.ai/v1/leads', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: row.email,
          first_name: firstName || undefined,
          last_name: lastName || undefined,
          company: row.companyName,
          title: row.contactTitle || undefined,
          website: row.websiteUrl || undefined,
          city: row.city || undefined,
          country: row.country || undefined,
          phone: row.phone || undefined,
          linkedin: row.linkedinUrl || undefined,
          notes: row.notes || undefined,
        }),
      });

      let payload: SellbirdLeadResponse = {};
      try {
        payload = (await res.json()) as SellbirdLeadResponse;
      } catch {
        payload = {};
      }

      if (!res.ok) {
        failed++;
        errors.push(`${row.companyName}: HTTP ${res.status} ${payload.error || payload.message || ''}`.trim());
        continue;
      }

      const externalId = payload.id ?? payload.lead_id ?? payload.data?.id ?? null;
      if (externalId) {
        await db
          .update(outreachLeads)
          .set({
            externalSellbirdId: externalId,
            updatedAt: new Date(),
          })
          .where(eq(outreachLeads.id, row.id));
      }
      pushed++;
    } catch (err) {
      failed++;
      errors.push(`${row.companyName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: failed === 0,
    configured: true,
    pushed,
    failed,
    detail:
      errors.length > 0
        ? `Pushed ${pushed}, failed ${failed}. ${errors.slice(0, 3).join(' | ')}`
        : `Successfully pushed ${pushed} lead(s) to Sellbird.`,
  };
}
