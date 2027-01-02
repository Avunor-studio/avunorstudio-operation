import { eq } from 'drizzle-orm';
import type {
  OutreachAuditSummary,
  OutreachChannel,
  OutreachLeadDTO,
  OutreachLeadStage,
  OutreachSegment,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { outreachLeads } from '../db/schema.js';

const AUDIT_TIMEOUT_MS = 8_000;
const MAX_HTML_BYTES = 512 * 1024; // 512 KB
const MAX_REDIRECT_HOPS = 5;

export interface ExtractedSocials {
  instagram?: string;
  linkedin?: string;
}

export interface AnalyzedProspectAudit {
  summary: OutreachAuditSummary;
  aiScore: number;
  metaDescription: string | null;
  hasH1: boolean;
  extractedEmails: string[];
  extractedSocials: ExtractedSocials;
}

export interface LeadRowExtras {
  campaignName?: string | null;
  messageCount?: number;
}

function isOutreachSegment(value: string): value is OutreachSegment {
  return (
    value === 'local_business' ||
    value === 'global_saas' ||
    value === 'global_founder' ||
    value === 'custom'
  );
}

function isOutreachLeadStage(value: string): value is OutreachLeadStage {
  return (
    value === 'new' ||
    value === 'audited' ||
    value === 'drafted' ||
    value === 'queued' ||
    value === 'contacted' ||
    value === 'replied' ||
    value === 'interested' ||
    value === 'converted' ||
    value === 'not_interested' ||
    value === 'suppressed'
  );
}

export function isOutreachChannel(value: string): value is OutreachChannel {
  return (
    value === 'email' ||
    value === 'instagram_dm' ||
    value === 'linkedin_dm' ||
    value === 'whatsapp_script' ||
    value === 'multi'
  );
}

export function mapOutreachLeadRow(
  row: typeof outreachLeads.$inferSelect,
  extras?: LeadRowExtras,
): OutreachLeadDTO {
  return {
    id: row.id,
    campaignId: row.campaignId,
    ...(extras?.campaignName !== undefined ? { campaignName: extras.campaignName } : {}),
    companyName: row.companyName,
    contactName: row.contactName,
    contactTitle: row.contactTitle,
    email: row.email,
    phone: row.phone,
    websiteUrl: row.websiteUrl,
    instagramHandle: row.instagramHandle,
    linkedinUrl: row.linkedinUrl,
    city: row.city,
    country: row.country,
    segment: isOutreachSegment(row.segment) ? row.segment : 'local_business',
    source: row.source,
    stage: isOutreachLeadStage(row.stage) ? row.stage : 'new',
    auditSummary: row.auditSummaryJson ?? null,
    aiScore: row.aiScore,
    notes: row.notes,
    lastReplyText: row.lastReplyText,
    lastReplyIntent: row.lastReplyIntent,
    convertedClientId: row.convertedClientId,
    externalSellbirdId: row.externalSellbirdId,
    ...(extras?.messageCount !== undefined ? { messageCount: extras.messageCount } : {}),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function isPrivateOrReservedIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4) return false;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number.parseInt(part, 10);
    if (num < 0 || num > 255) return false;
    octets.push(num);
  }
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (host === '::1' || host === '::' || host === '0:0:0:0:0:0:0:1') return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true;
  if (
    host.startsWith('fe8') ||
    host.startsWith('fe9') ||
    host.startsWith('fea') ||
    host.startsWith('feb')
  ) {
    return true;
  }
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    if (isPrivateOrReservedIpv4(mapped)) return true;
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1] ?? '0', 16);
      const lo = Number.parseInt(hexMatch[2] ?? '0', 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(ipv4);
    }
  }
  return false;
}

/**
 * Validates and normalizes a prospect website URL with strict SSRF protection.
 * Accepts bare domains (e.g. `example.com` -> `https://example.com`).
 */
export function assertSafeProspectUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Website URL is empty');
  }

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid website URL: ${trimmed}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Website URL must use http:// or https://');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Website URL must not contain credentials');
  }

  if (parsed.port !== '' && parsed.port !== '80' && parsed.port !== '443') {
    throw new Error(`Website URL port "${parsed.port}" is not allowed`);
  }

  const unbracketed = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !unbracketed ||
    unbracketed === 'localhost' ||
    unbracketed.endsWith('.localhost') ||
    unbracketed.endsWith('.local') ||
    unbracketed.endsWith('.internal') ||
    !unbracketed.includes('.') && !unbracketed.includes(':')
  ) {
    throw new Error('Website URL hostname is not allowed');
  }

  if (unbracketed.includes(':')) {
    if (isPrivateOrReservedIpv6(unbracketed)) {
      throw new Error('Website URL points to a private or reserved IPv6 address');
    }
  } else if (/^\d{1,3}(\.\d{1,3}){3}$/.test(unbracketed)) {
    if (isPrivateOrReservedIpv4(unbracketed)) {
      throw new Error('Website URL points to a private or reserved IPv4 address');
    }
  }

  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isJunkEmail(email: string): boolean {
  const lower = email.toLowerCase();
  if (
    lower.includes('noreply') ||
    lower.includes('no-reply') ||
    lower.includes('donotreply') ||
    lower.includes('sentry') ||
    lower.includes('wixpress') ||
    lower.includes('example.com') ||
    lower.includes('example.org') ||
    lower.includes('example.net') ||
    lower.includes('yourdomain.com') ||
    lower.includes('domain.com') ||
    lower.includes('email.com') ||
    lower.includes('test.com') ||
    lower.includes('localhost') ||
    lower.includes('@2x')
  ) {
    return true;
  }
  if (/\.(png|jpe?g|svg|webp|gif|css|js|ico|woff2?)$/i.test(lower)) {
    return true;
  }
  return false;
}

function extractPublicEmails(html: string): string[] {
  const found = new Set<string>();

  const mailtoRegex = /href\s*=\s*["']mailto:([^"'?&#]+)/gi;
  let mailtoMatch: RegExpExecArray | null = mailtoRegex.exec(html);
  while (mailtoMatch) {
    const raw = decodeURIComponent(mailtoMatch[1] ?? '').trim().toLowerCase();
    if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/.test(raw) && !isJunkEmail(raw)) {
      found.add(raw);
    }
    mailtoMatch = mailtoRegex.exec(html);
  }

  // Strip script/style tags before scanning visible text for emails
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const textRegex = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12})\b/g;
  let textMatch: RegExpExecArray | null = textRegex.exec(stripped);
  while (textMatch) {
    const candidate = (textMatch[1] ?? '').trim().toLowerCase();
    if (
      candidate.length <= 120 &&
      !isJunkEmail(candidate) &&
      !candidate.startsWith('.') &&
      !candidate.includes('..')
    ) {
      found.add(candidate);
    }
    textMatch = textRegex.exec(stripped);
  }

  return Array.from(found).slice(0, 10);
}

function extractSocials(html: string): ExtractedSocials {
  const result: ExtractedSocials = {};

  const igRegex = /https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._]{2,30})(?:\/|"|'|\?|\s|$)/gi;
  let igMatch: RegExpExecArray | null = igRegex.exec(html);
  while (igMatch) {
    const handle = (igMatch[1] ?? '').replace(/\.+$/, '');
    const lower = handle.toLowerCase();
    if (
      lower &&
      !['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'share', 'tv', 'about'].includes(
        lower,
      )
    ) {
      result.instagram = `@${handle}`;
      break;
    }
    igMatch = igRegex.exec(html);
  }

  const liRegex =
    /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(company|in)\/([a-zA-Z0-9-_%]{2,80})/gi;
  const liMatch = liRegex.exec(html);
  if (liMatch) {
    const kind = (liMatch[1] ?? '').toLowerCase();
    const slug = (liMatch[2] ?? '').replace(/\/+$/, '');
    if (slug && kind) {
      result.linkedin = `https://www.linkedin.com/${kind}/${slug}`;
    }
  }

  return result;
}

function detectTechStack(html: string): string[] {
  const lower = html.toLowerCase();
  const checks: Array<{ name: string; test: () => boolean }> = [
    {
      name: 'WordPress',
      test: () =>
        lower.includes('wp-content/') ||
        lower.includes('wp-includes/') ||
        /generator[^>]+wordpress/.test(lower),
    },
    {
      name: 'Elementor',
      test: () => lower.includes('elementor'),
    },
    {
      name: 'Wix',
      test: () => lower.includes('wixstatic.com') || lower.includes('wix.com') || lower.includes('_wix'),
    },
    {
      name: 'Squarespace',
      test: () => lower.includes('squarespace.com') || lower.includes('static1.squarespace'),
    },
    {
      name: 'Shopify',
      test: () => lower.includes('cdn.shopify.com') || lower.includes('myshopify.com'),
    },
    {
      name: 'Webflow',
      test: () => lower.includes('website-files.com') || lower.includes('data-wf-site'),
    },
    {
      name: 'Next.js',
      test: () => lower.includes('__next_data__') || lower.includes('/_next/static/'),
    },
    {
      name: 'React',
      test: () =>
        lower.includes('__react') ||
        lower.includes('data-reactroot') ||
        lower.includes('react-dom'),
    },
    {
      name: 'Bootstrap',
      test: () => lower.includes('bootstrap.min.css') || lower.includes('bootstrap.css'),
    },
    {
      name: 'GoDaddy',
      test: () =>
        lower.includes('godaddy') ||
        lower.includes('secureserver.net') ||
        lower.includes('wsimg.com'),
    },
  ];

  return checks.filter((c) => c.test()).map((c) => c.name);
}

function clampScore(value: number): number {
  return Math.max(15, Math.min(98, Math.round(value)));
}

/**
 * Pure, unit-testable HTML analyzer returning a structured OutreachAuditSummary
 * plus extracted public contact hints and opportunity score (higher = stronger lead).
 */
export function analyzeHtmlAudit(
  html: string,
  meta: { fetchedUrl: string; httpStatus: number; loadTimeMs: number },
): AnalyzedProspectAudit {
  const lower = html.toLowerCase();
  const hasHttps = meta.fetchedUrl.toLowerCase().startsWith('https://');

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).slice(0, 160) : null;

  const metaDescMatch =
    html.match(/<meta[^>]+name\s*=\s*["']description["'][^>]+content\s*=\s*["']([\s\S]*?)["'][^>]*>/i) ||
    html.match(/<meta[^>]+content\s*=\s*["']([\s\S]*?)["'][^>]+name\s*=\s*["']description["'][^>]*>/i);
  const metaDescription = metaDescMatch?.[1]
    ? decodeHtmlEntities(metaDescMatch[1]).slice(0, 300) || null
    : null;
  const hasMetaDescription = Boolean(metaDescription);

  const hasViewport =
    /<meta[^>]+name\s*=\s*["']viewport["'][^>]*>/i.test(html) ||
    /<meta[^>]+content\s*=\s*["'][^"']*width=device-width[^"']*["'][^>]*>/i.test(html);

  const hasOgTags =
    /<meta[^>]+property\s*=\s*["']og:(title|description|image)["'][^>]*>/i.test(html);

  const hasSchemaMarkup =
    lower.includes('application/ld+json') || lower.includes('itemtype="http://schema.org') || lower.includes('itemtype="https://schema.org');

  const hasH1 = /<h1[\s>]/i.test(html);

  const hasBookingOrForm =
    lower.includes('calendly.com') ||
    lower.includes('cal.com') ||
    lower.includes('wa.me/') ||
    lower.includes('api.whatsapp.com') ||
    lower.includes('acuityscheduling.com') ||
    lower.includes('href="tel:') ||
    lower.includes("href='tel:") ||
    /<form[\s>]/i.test(html);

  const hasClearCta =
    hasBookingOrForm ||
    /\b(book\s*(now|a\s*call|appointment|demo)|schedule\s*(a\s*call|demo|now)|get\s*started|free\s*(demo|trial|audit|consultation)|contact\s*us)\b/i.test(
      html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '),
    );

  const techHints = detectTechStack(html);
  const extractedEmails = extractPublicEmails(html);
  const extractedSocials = extractSocials(html);

  const issues: string[] = [];
  const opportunities: string[] = [];

  if (meta.httpStatus >= 400) {
    issues.push(`HTTP error status (${meta.httpStatus})`);
    opportunities.push('Fix broken pages and launch a reliable, high-converting storefront');
  }
  if (!hasHttps) {
    issues.push('Not using HTTPS');
    opportunities.push('Add SSL security so browsers and Google trust your site');
  }
  if (meta.loadTimeMs > 2500) {
    issues.push(`Slow response (${(meta.loadTimeMs / 1000).toFixed(1)}s)`);
    opportunities.push('Optimize page speed to reduce mobile bounce and improve rankings');
  }
  if (!hasViewport) {
    issues.push('Missing mobile viewport meta tag');
    opportunities.push('Rebuild mobile-first layout so phone visitors can read and convert easily');
  }
  if (!hasMetaDescription) {
    issues.push('Missing SEO meta description');
    opportunities.push('Add search metadata and Open Graph previews for Google & social sharing');
  }
  if (!hasH1) {
    issues.push('Missing H1 headline');
    opportunities.push('Introduce a crisp above-the-fold headline explaining the core offer');
  }
  if (!hasClearCta) {
    issues.push('No clear booking/WhatsApp/CTA found');
    opportunities.push('Add sticky booking / WhatsApp / demo CTAs to turn visitors into inquiries');
  }
  if (techHints.includes('Wix') || techHints.includes('GoDaddy')) {
    const legacy = techHints.filter((t) => t === 'Wix' || t === 'GoDaddy').join('/');
    issues.push(`Legacy website builder detected (${legacy})`);
    opportunities.push(`Migrate off ${legacy} to a fast, custom-designed modern web stack`);
  }

  let score = 45 + Math.min(issues.length * 12, 50);
  if (extractedEmails.length > 0 || extractedSocials.instagram || extractedSocials.linkedin) {
    score += 8;
  }
  const aiScore = clampScore(score);

  const pitchAngle =
    issues.length > 0
      ? `Lead with ${issues.slice(0, 2).join(' and ').toLowerCase()}, then offer a quick mobile teardown focused on turning traffic into bookings.`
      : 'Lead with a sharper hero positioning, faster conversion flow, and cohesive visual polish.';

  const summary: OutreachAuditSummary = {
    url: meta.fetchedUrl,
    reachable: meta.httpStatus >= 200 && meta.httpStatus < 500,
    httpStatus: meta.httpStatus,
    loadTimeMs: meta.loadTimeMs,
    title,
    hasMetaDescription,
    hasViewport,
    hasSsl: hasHttps,
    hasOgTags,
    hasClearCta,
    hasSchemaMarkup,
    hasBookingOrForm,
    techHints,
    issues,
    opportunities,
    pitchAngle,
    score: aiScore,
    auditedAt: new Date().toISOString(),
  };

  return {
    summary,
    aiScore,
    metaDescription,
    hasH1,
    extractedEmails,
    extractedSocials,
  };
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, maxBytes));
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        await reader.cancel();
        break;
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

/**
 * Safely fetches a prospect website (blocking SSRF across redirects, 8s timeout, 512 KB cap)
 * and runs analyzeHtmlAudit on the returned HTML.
 */
export async function auditProspectWebsite(rawUrl: string): Promise<AnalyzedProspectAudit> {
  const initialUrl = assertSafeProspectUrl(rawUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AUDIT_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    let currentUrl = initialUrl.toString();
    let response: Response | null = null;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'AvunorStudioSiteAudit/1.0 (+https://avunor.studio)',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          response = res;
          break;
        }
        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error('Website exceeded maximum redirect limit');
        }
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = assertSafeProspectUrl(nextUrl).toString();
        continue;
      }

      response = res;
      break;
    }

    if (!response) {
      throw new Error('No response received from website');
    }

    const finalUrl = response.url ? assertSafeProspectUrl(response.url).toString() : currentUrl;
    const html = await readBodyCapped(response, MAX_HTML_BYTES);
    const loadTimeMs = Date.now() - startedAt;

    return analyzeHtmlAudit(html, {
      fetchedUrl: finalUrl,
      httpStatus: response.status,
      loadTimeMs,
    });
  } catch (err) {
    // Re-throw SSRF validation errors loudly so callers know the URL was rejected
    const message = err instanceof Error ? err.message : String(err);
    if (
      message.includes('not allowed') ||
      message.includes('private or reserved') ||
      message.includes('credentials') ||
      message.includes('must use http') ||
      message.includes('Invalid website URL')
    ) {
      throw err;
    }

    const loadTimeMs = Date.now() - startedAt;
    const summary: OutreachAuditSummary = {
      url: initialUrl.toString(),
      reachable: false,
      httpStatus: null,
      loadTimeMs,
      title: null,
      hasMetaDescription: false,
      hasViewport: false,
      hasSsl: initialUrl.protocol === 'https:',
      hasOgTags: false,
      hasClearCta: false,
      hasSchemaMarkup: false,
      hasBookingOrForm: false,
      techHints: [],
      issues: [`Website unreachable (${message.slice(0, 120)})`],
      opportunities: ['Launch or restore a reliable, fast website to capture incoming leads'],
      pitchAngle: 'Note that their website failed to load cleanly and offer a quick modern redesign preview.',
      score: 68,
      auditedAt: new Date().toISOString(),
    };

    return {
      summary,
      aiScore: 68,
      metaDescription: null,
      hasH1: false,
      extractedEmails: [],
      extractedSocials: {},
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function auditAndPersistLead(
  db: Database,
  leadId: string,
): Promise<OutreachLeadDTO> {
  const [lead] = await db
    .select()
    .from(outreachLeads)
    .where(eq(outreachLeads.id, leadId))
    .limit(1);

  if (!lead) {
    throw new Error('Outreach lead not found');
  }

  if (!lead.websiteUrl?.trim()) {
    throw new Error('Lead does not have a website URL to audit');
  }

  const result = await auditProspectWebsite(lead.websiteUrl);
  const nextEmail = lead.email?.trim() ? lead.email : (result.extractedEmails[0] ?? null);
  const nextInstagram = lead.instagramHandle?.trim()
    ? lead.instagramHandle
    : (result.extractedSocials.instagram ?? null);
  const nextLinkedin = lead.linkedinUrl?.trim()
    ? lead.linkedinUrl
    : (result.extractedSocials.linkedin ?? null);
  const nextStage = lead.stage === 'new' ? 'audited' : lead.stage;

  const [updated] = await db
    .update(outreachLeads)
    .set({
      auditSummaryJson: result.summary,
      aiScore: result.aiScore,
      email: nextEmail,
      instagramHandle: nextInstagram,
      linkedinUrl: nextLinkedin,
      stage: nextStage,
      updatedAt: new Date(),
    })
    .where(eq(outreachLeads.id, lead.id))
    .returning();

  return mapOutreachLeadRow(updated ?? lead);
}
