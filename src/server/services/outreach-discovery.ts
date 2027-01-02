import type { OutreachLeadDTO, OutreachSegment } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import {
  outreachDiscoveryRuns,
  outreachLeads,
  outreachSuppressions,
} from '../db/schema.js';
import { assertSafeProspectUrl, mapOutreachLeadRow } from './outreach-audit.js';

export interface ParsedLeadInput {
  companyName: string;
  contactName?: string | null;
  contactTitle?: string | null;
  email?: string | null;
  phone?: string | null;
  websiteUrl?: string | null;
  instagramHandle?: string | null;
  linkedinUrl?: string | null;
  city?: string | null;
  country?: string | null;
  segment?: OutreachSegment;
  notes?: string | null;
  source?: string;
}

const NOISE_HOSTNAMES = new Set([
  'yelp.com',
  'wikipedia.org',
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'crunchbase.com',
  'reddit.com',
  'youtube.com',
  'twitter.com',
  'x.com',
  'glassdoor.com',
  'indeed.com',
  'g2.com',
  'capterra.com',
  'tripadvisor.com',
  'tripadvisor.in',
  'justdial.com',
  'indiamart.com',
  'sulekha.com',
  'yellowpages.com',
  'medium.com',
  'quora.com',
  'pinterest.com',
  'amazon.com',
  'amazon.in',
  'apple.com',
  'play.google.com',
  'clutch.co',
  'goodfirms.co',
  'trustpilot.com',
  'zomato.com',
  'swiggy.com',
  'practo.com',
  'magicbricks.com',
  '99acres.com',
  'housing.com',
  'forbes.com',
  'techcrunch.com',
  'producthunt.com',
  'github.com',
]);

function normalizeHostname(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = assertSafeProspectUrl(trimmed);
    return parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function normalizeEmail(rawEmail: string | null | undefined): string | null {
  if (!rawEmail) return null;
  const clean = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return null;
  return clean;
}

function normalizeSegment(raw: string | null | undefined, fallback: OutreachSegment): OutreachSegment {
  if (!raw) return fallback;
  const value = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (value === 'local_business' || value === 'local' || value === 'smb') return 'local_business';
  if (value === 'global_saas' || value === 'saas' || value === 'startup') return 'global_saas';
  if (value === 'global_founder' || value === 'founder' || value === 'sme') return 'global_founder';
  if (value === 'custom') return 'custom';
  return fallback;
}

function isNoiseDomain(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  for (const noise of NOISE_HOSTNAMES) {
    if (clean === noise || clean.endsWith(`.${noise}`)) {
      return true;
    }
  }
  return false;
}

/**
 * RFC-4180 quote-aware CSV parser splitting rows and fields cleanly.
 */
function parseCsvRows(csvText: string): string[][] {
  const input = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        const next = input[i + 1];
        if (next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * Parses CSV text into normalized prospect inputs using common outreach column names.
 */
export function parseOutreachCsv(
  csvText: string,
  defaultSegment: OutreachSegment,
): ParsedLeadInput[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];

  const headerRow = rows[0] ?? [];
  const headers = headerRow.map(normalizeHeaderKey);

  const getField = (cells: string[], aliases: string[]): string | null => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx >= 0) {
        const value = cells[idx]?.trim();
        if (value) return value;
      }
    }
    return null;
  };

  const results: ParsedLeadInput[] = [];

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    const explicitCompany = getField(cells, [
      'company',
      'company_name',
      'business',
      'business_name',
      'organization',
      'org',
    ]);
    const genericName = getField(cells, ['name']);
    const explicitContact = getField(cells, ['contact_name', 'contact', 'full_name', 'person', 'founder']);
    const firstName = getField(cells, ['first_name', 'firstname']);
    const lastName = getField(cells, ['last_name', 'lastname']);
    const combinedFirstLast = [firstName, lastName].filter(Boolean).join(' ').trim() || null;

    const companyName = explicitCompany ?? genericName ?? combinedFirstLast;
    if (!companyName) continue;

    const contactName = explicitContact ?? combinedFirstLast ?? (explicitCompany ? genericName : null);
    const rawWebsite = getField(cells, ['website', 'website_url', 'url', 'domain', 'site']);
    let websiteUrl: string | null = null;
    if (rawWebsite) {
      try {
        websiteUrl = assertSafeProspectUrl(rawWebsite).toString();
      } catch {
        websiteUrl = null;
      }
    }

    const rawIg = getField(cells, ['instagram', 'instagram_handle', 'ig', 'ig_handle']);
    const instagramHandle = rawIg
      ? rawIg
          .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
          .replace(/\/.*$/, '')
          .replace(/^@?/, '@')
      : null;

    results.push({
      companyName,
      contactName,
      contactTitle: getField(cells, ['title', 'contact_title', 'role', 'job_title', 'position']),
      email: normalizeEmail(getField(cells, ['email', 'email_address', 'work_email'])),
      phone: getField(cells, ['phone', 'phone_number', 'telephone', 'mobile', 'whatsapp']),
      websiteUrl,
      instagramHandle: instagramHandle === '@' ? null : instagramHandle,
      linkedinUrl: getField(cells, ['linkedin', 'linkedin_url', 'linked_in']),
      city: getField(cells, ['city', 'location', 'area']),
      country: getField(cells, ['country', 'nation']),
      segment: normalizeSegment(getField(cells, ['segment', 'type', 'category']), defaultSegment),
      notes: getField(cells, ['notes', 'note', 'comment', 'comments']),
      source: 'csv',
    });
  }

  return results;
}

function isDomainSuppressed(hostname: string, suppressedDomains: Set<string>): boolean {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  if (suppressedDomains.has(clean)) return true;
  for (const domain of suppressedDomains) {
    if (clean.endsWith(`.${domain}`)) return true;
  }
  return false;
}

export async function importOutreachLeads(
  db: Database,
  params: {
    leads: ParsedLeadInput[];
    campaignId?: string | null;
    source: string;
    createdBy: string | null;
    query?: string;
    location?: string;
    segment?: OutreachSegment;
  },
): Promise<{
  imported: OutreachLeadDTO[];
  skippedDuplicates: number;
  skippedSuppressed: number;
  runId: string;
}> {
  const defaultSegment = params.segment ?? 'local_business';

  const [existingLeads, suppressionRows] = await Promise.all([
    db
      .select({
        email: outreachLeads.email,
        websiteUrl: outreachLeads.websiteUrl,
      })
      .from(outreachLeads),
    db
      .select({
        email: outreachSuppressions.email,
        domain: outreachSuppressions.domain,
      })
      .from(outreachSuppressions),
  ]);

  const seenEmails = new Set<string>();
  const seenHosts = new Set<string>();
  for (const row of existingLeads) {
    const email = normalizeEmail(row.email);
    if (email) seenEmails.add(email);
    const host = normalizeHostname(row.websiteUrl);
    if (host) seenHosts.add(host);
  }

  const suppressedEmails = new Set<string>();
  const suppressedDomains = new Set<string>();
  for (const row of suppressionRows) {
    if (row.email?.trim()) suppressedEmails.add(row.email.trim().toLowerCase());
    if (row.domain?.trim()) suppressedDomains.add(row.domain.trim().toLowerCase().replace(/^www\./, ''));
  }

  let skippedDuplicates = 0;
  let skippedSuppressed = 0;
  const rowsToInsert: Array<typeof outreachLeads.$inferInsert> = [];

  for (const raw of params.leads) {
    const companyName = raw.companyName.trim();
    if (!companyName) continue;

    const email = normalizeEmail(raw.email);
    let safeWebsiteUrl: string | null = null;
    let host: string | null = null;
    if (raw.websiteUrl?.trim()) {
      try {
        const parsed = assertSafeProspectUrl(raw.websiteUrl);
        safeWebsiteUrl = parsed.toString();
        host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        safeWebsiteUrl = null;
        host = null;
      }
    }

    const emailDomain = email ? email.split('@')[1]?.toLowerCase() ?? null : null;
    if (
      (email && suppressedEmails.has(email)) ||
      (emailDomain && isDomainSuppressed(emailDomain, suppressedDomains)) ||
      (host && isDomainSuppressed(host, suppressedDomains))
    ) {
      skippedSuppressed++;
      continue;
    }

    if ((email && seenEmails.has(email)) || (host && seenHosts.has(host))) {
      skippedDuplicates++;
      continue;
    }

    if (email) seenEmails.add(email);
    if (host) seenHosts.add(host);

    rowsToInsert.push({
      campaignId: params.campaignId ?? null,
      companyName: companyName.slice(0, 200),
      contactName: raw.contactName?.trim() || null,
      contactTitle: raw.contactTitle?.trim() || null,
      email,
      phone: raw.phone?.trim() || null,
      websiteUrl: safeWebsiteUrl,
      instagramHandle: raw.instagramHandle?.trim() || null,
      linkedinUrl: raw.linkedinUrl?.trim() || null,
      city: raw.city?.trim() || null,
      country: raw.country?.trim() || null,
      segment: raw.segment ?? defaultSegment,
      source: raw.source?.trim() || params.source,
      stage: 'new',
      aiScore: 0,
      notes: raw.notes?.trim() || null,
      createdBy: params.createdBy,
    });
  }

  const inserted =
    rowsToInsert.length > 0
      ? await db.insert(outreachLeads).values(rowsToInsert).returning()
      : [];

  const [run] = await db
    .insert(outreachDiscoveryRuns)
    .values({
      query: params.query?.trim() || `${params.source} import`,
      location: params.location?.trim() || null,
      segment: defaultSegment,
      source: params.source,
      resultsFound: params.leads.length,
      leadsImported: inserted.length,
      createdBy: params.createdBy,
    })
    .returning();

  return {
    imported: inserted.map((row) => mapOutreachLeadRow(row)),
    skippedDuplicates,
    skippedSuppressed,
    runId: run?.id ?? '',
  };
}

interface GooglePlacesSearchResponse {
  places?: Array<{
    displayName?: { text?: string };
    formattedAddress?: string;
    websiteUri?: string;
    internationalPhoneNumber?: string;
  }>;
  error?: { message?: string };
}

interface SerperSearchResponse {
  organic?: Array<{
    title?: string;
    link?: string;
    snippet?: string;
  }>;
  message?: string;
}

async function fetchFromGooglePlaces(
  apiKey: string,
  textQuery: string,
  limit: number,
  segment: OutreachSegment,
  fallbackLocation?: string,
): Promise<ParsedLeadInput[]> {
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask':
        'places.displayName,places.formattedAddress,places.websiteUri,places.internationalPhoneNumber',
    },
    body: JSON.stringify({
      textQuery,
      maxResultCount: Math.max(1, Math.min(20, limit)),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Places HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as GooglePlacesSearchResponse;
  const leads: ParsedLeadInput[] = [];
  for (const place of data.places ?? []) {
    const companyName = place.displayName?.text?.trim();
    if (!companyName) continue;
    leads.push({
      companyName,
      websiteUrl: place.websiteUri?.trim() || null,
      phone: place.internationalPhoneNumber?.trim() || null,
      city: fallbackLocation?.trim() || null,
      notes: place.formattedAddress?.trim() || null,
      segment,
      source: 'google_places',
    });
  }
  return leads;
}

function cleanSerperTitle(rawTitle: string, hostname: string): string {
  const parts = rawTitle.split(/\s+[|\-–—:]\s+/);
  const first = parts[0]?.trim();
  if (first && first.length >= 2 && first.length <= 80) {
    return first;
  }
  const stem = hostname.replace(/^www\./, '').split('.')[0] ?? hostname;
  return stem.charAt(0).toUpperCase() + stem.slice(1);
}

async function fetchFromSerper(
  apiKey: string,
  query: string,
  limit: number,
  segment: OutreachSegment,
  location?: string,
): Promise<ParsedLeadInput[]> {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      q: query,
      num: Math.max(5, Math.min(30, limit * 2)),
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Serper HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as SerperSearchResponse;
  const leads: ParsedLeadInput[] = [];
  const seenHosts = new Set<string>();

  for (const item of data.organic ?? []) {
    if (leads.length >= limit) break;
    const rawLink = item.link?.trim();
    if (!rawLink) continue;

    let parsed: URL;
    try {
      parsed = assertSafeProspectUrl(rawLink);
    } catch {
      continue;
    }

    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (isNoiseDomain(host) || seenHosts.has(host)) continue;
    seenHosts.add(host);

    const companyName = cleanSerperTitle(item.title?.trim() ?? '', host);
    leads.push({
      companyName,
      websiteUrl: `${parsed.protocol}//${parsed.hostname}`,
      city: location?.trim() || null,
      notes: item.snippet?.trim() || null,
      segment,
      source: 'serper',
    });
  }

  return leads;
}

export async function discoverProspects(
  db: Database,
  env: Env,
  params: {
    query: string;
    location?: string;
    segment: OutreachSegment;
    limit?: number;
    campaignId?: string | null;
    createdBy: string | null;
  },
): Promise<{
  configuredProviders: { googlePlaces: boolean; serper: boolean };
  imported: OutreachLeadDTO[];
  skippedDuplicates: number;
  skippedSuppressed: number;
  rawFound: number;
  notice?: string;
}> {
  const googlePlacesKey = env.GOOGLE_PLACES_API_KEY?.trim() || '';
  const serperKey = env.SERPER_API_KEY?.trim() || '';
  const configuredProviders = {
    googlePlaces: Boolean(googlePlacesKey),
    serper: Boolean(serperKey),
  };

  if (!configuredProviders.googlePlaces && !configuredProviders.serper) {
    return {
      configuredProviders,
      imported: [],
      skippedDuplicates: 0,
      skippedSuppressed: 0,
      rawFound: 0,
      notice:
        'No live discovery API keys are configured yet. Add GOOGLE_PLACES_API_KEY (best for local businesses) or SERPER_API_KEY (best for global SaaS & founders) in environment variables — or use CSV import or push leads from OpenSEO/Sellbird via /api/mcp (outreach_import_leads).',
    };
  }

  const limit = Math.max(1, Math.min(25, Math.floor(params.limit ?? 10)));
  const fullQuery = [params.query.trim(), params.location?.trim()].filter(Boolean).join(' ').trim();
  const collected: ParsedLeadInput[] = [];
  const errors: string[] = [];
  let primarySource = 'serper';

  if (
    configuredProviders.googlePlaces &&
    (params.segment === 'local_business' || !configuredProviders.serper)
  ) {
    primarySource = 'google_places';
    try {
      const placeLeads = await fetchFromGooglePlaces(
        googlePlacesKey,
        fullQuery,
        limit,
        params.segment,
        params.location,
      );
      collected.push(...placeLeads);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (configuredProviders.serper && collected.length < limit) {
    if (collected.length === 0) primarySource = 'serper';
    try {
      const serperLeads = await fetchFromSerper(
        serperKey,
        fullQuery,
        limit - collected.length,
        params.segment,
        params.location,
      );
      collected.push(...serperLeads);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (collected.length === 0) {
    return {
      configuredProviders,
      imported: [],
      skippedDuplicates: 0,
      skippedSuppressed: 0,
      rawFound: 0,
      ...(errors.length > 0 ? { notice: `Discovery query failed: ${errors.join(' | ')}` } : {}),
    };
  }

  const importResult = await importOutreachLeads(db, {
    leads: collected,
    campaignId: params.campaignId ?? null,
    source: primarySource,
    createdBy: params.createdBy,
    query: params.query,
    location: params.location,
    segment: params.segment,
  });

  return {
    configuredProviders,
    imported: importResult.imported,
    skippedDuplicates: importResult.skippedDuplicates,
    skippedSuppressed: importResult.skippedSuppressed,
    rawFound: collected.length,
    ...(errors.length > 0 ? { notice: `Partial provider warning: ${errors.join(' | ')}` } : {}),
  };
}
