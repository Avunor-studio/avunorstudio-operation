import { describe, expect, it } from 'vitest';
import type { OutreachLeadDTO } from '../src/shared/types.js';
import {
  DEFAULT_ROLE_PRESETS,
  hasPermission,
  resolveEffectivePermissions,
} from '../src/shared/permissions.js';
import {
  buildOutreachEmailHtml,
  isEmailSuppressed,
  isWithinSendWindow,
} from '../src/server/cron/send-outreach.js';
import { app } from '../src/server/index.js';
import { createVercelBlobBucket } from '../src/server/lib/storage.js';
import {
  analyzeHtmlAudit,
  assertSafeProspectUrl,
} from '../src/server/services/outreach-audit.js';
import { parseOutreachCsv } from '../src/server/services/outreach-discovery.js';
import { formatLeadsAsSellbirdCsv } from '../src/server/services/outreach-sellbird.js';

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_URL: 'https://avunor-ops.vercel.app',
    STUDIO_FILES: createVercelBlobBucket(),
    ...overrides,
  };
}

function makeLeadDto(overrides: Partial<OutreachLeadDTO> = {}): OutreachLeadDTO {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    campaignId: null,
    companyName: 'Apex Dental Studio',
    contactName: 'Dr. Priya Nair',
    contactTitle: 'Founder',
    email: 'priya@apexdental.example',
    phone: '+919876543210',
    websiteUrl: 'https://apexdental.example',
    instagramHandle: '@apexdentalstudio',
    linkedinUrl: 'https://www.linkedin.com/in/priyanair',
    city: 'Bengaluru',
    country: 'India',
    segment: 'local_business',
    source: 'csv',
    stage: 'new',
    auditSummary: null,
    aiScore: 0,
    notes: 'Needs faster mobile booking, "high priority"',
    lastReplyText: null,
    lastReplyIntent: null,
    convertedClientId: null,
    externalSellbirdId: null,
    createdBy: null,
    createdAt: '2026-12-29T00:00:00.000Z',
    updatedAt: '2026-12-29T00:00:00.000Z',
    ...overrides,
  };
}

describe('Outreach SSRF Guard (assertSafeProspectUrl)', () => {
  it('blocks localhost, private/metadata IPs, credentials, custom ports, and non-HTTP schemes', () => {
    const blockedUrls = [
      'http://localhost',
      'https://localhost/admin',
      'http://127.0.0.1',
      'http://10.0.0.1',
      'http://172.16.0.1',
      'http://192.168.1.1',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/secret',
      'http://user:pass@example.com',
      'https://example.com:8080',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ];

    for (const bad of blockedUrls) {
      expect(() => assertSafeProspectUrl(bad), `expected ${bad} to be blocked`).toThrow();
    }
  });

  it('accepts https://avunor.studio and normalizes bare example.com', () => {
    const avunor = assertSafeProspectUrl('https://avunor.studio');
    expect(avunor.protocol).toBe('https:');
    expect(avunor.hostname).toBe('avunor.studio');

    const bare = assertSafeProspectUrl('example.com');
    expect(bare.toString()).toBe('https://example.com/');
  });
});

describe('Website HTML Auditor (analyzeHtmlAudit)', () => {
  it('extracts metadata, tech hints, real emails, socials, and computes score', () => {
    const richHtml = `<!doctype html>
      <html>
        <head>
          <title>SmileCraft Dental Studio | Bengaluru</title>
          <meta name="description" content="Modern cosmetic dentistry and implants." />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta property="og:title" content="SmileCraft Dental" />
          <script type="application/ld+json">{"@type":"Dentist"}</script>
          <link rel="stylesheet" href="/wp-content/themes/smile/style.css" />
        </head>
        <body>
          <h1>Confident Smiles in Bengaluru</h1>
          <a href="https://wa.me/919876543210">Book on WhatsApp</a>
          <a href="mailto:hello@smilecraft.in">Email Us</a>
          <p>Backup contact: desk@smilecraft.in</p>
          <p>Ignore: noreply@smilecraft.in alerts@sentry.io logo@2x.png hero.webp</p>
          <a href="https://www.instagram.com/smilecraftdental/">Instagram</a>
          <a href="https://www.linkedin.com/company/smilecraft-dental">LinkedIn</a>
          <script src="/_next/static/chunks/app.js"></script>
        </body>
      </html>`;

    const result = analyzeHtmlAudit(richHtml, {
      fetchedUrl: 'https://smilecraft.in/',
      httpStatus: 200,
      loadTimeMs: 650,
    });

    expect(result.summary.hasSsl).toBe(true);
    expect(result.summary.title).toBe('SmileCraft Dental Studio | Bengaluru');
    expect(result.summary.hasMetaDescription).toBe(true);
    expect(result.metaDescription).toBe('Modern cosmetic dentistry and implants.');
    expect(result.summary.hasViewport).toBe(true);
    expect(result.summary.hasOgTags).toBe(true);
    expect(result.summary.hasSchemaMarkup).toBe(true);
    expect(result.hasH1).toBe(true);
    expect(result.summary.hasBookingOrForm).toBe(true);
    expect(result.summary.hasClearCta).toBe(true);
    expect(result.summary.techHints).toContain('WordPress');
    expect(result.summary.techHints).toContain('Next.js');
    expect(result.extractedEmails).toEqual(['hello@smilecraft.in', 'desk@smilecraft.in']);
    expect(result.extractedSocials.instagram).toBe('@smilecraftdental');
    expect(result.extractedSocials.linkedin).toBe('https://www.linkedin.com/company/smilecraft-dental');
    expect(result.summary.score).toBeGreaterThanOrEqual(0);
    expect(result.summary.score).toBeLessThanOrEqual(100);
    expect(result.aiScore).toBe(result.summary.score);
  });

  it('flags missing HTTPS, viewport, meta, H1, CTA, and legacy Wix builder', () => {
    const legacyHtml = `<html><head><title>Old Biz</title></head><body><img src="https://static.wixstatic.com/a.jpg" /><p>Welcome</p></body></html>`;

    const result = analyzeHtmlAudit(legacyHtml, {
      fetchedUrl: 'http://oldbiz.in/',
      httpStatus: 200,
      loadTimeMs: 3200,
    });

    expect(result.summary.hasSsl).toBe(false);
    expect(result.summary.hasViewport).toBe(false);
    expect(result.summary.hasMetaDescription).toBe(false);
    expect(result.hasH1).toBe(false);
    expect(result.summary.hasClearCta).toBe(false);
    expect(result.summary.techHints).toContain('Wix');
    expect(result.summary.issues.some((i) => i.includes('HTTPS'))).toBe(true);
    expect(result.summary.issues.some((i) => i.includes('Slow response'))).toBe(true);
    expect(result.summary.issues.some((i) => i.includes('viewport'))).toBe(true);
    expect(result.summary.issues.some((i) => i.includes('meta description'))).toBe(true);
    expect(result.summary.issues.some((i) => i.includes('H1'))).toBe(true);
    expect(result.summary.issues.some((i) => i.includes('CTA'))).toBe(true);
    expect(result.summary.issues.some((i) => i.includes('Wix'))).toBe(true);
    expect(result.summary.score).toBeGreaterThanOrEqual(0);
    expect(result.summary.score).toBeLessThanOrEqual(100);
  });
});

describe('CSV Parser & Sellbird Formatter', () => {
  it('parses CRLF, quoted commas, and header aliases cleanly', () => {
    const csv = [
      'Business Name,First Name,Last Name,Work Email,Website,IG,Location,Nation,Note',
      '"Acme, Inc.",Maya,Rao,Maya@Acme.example,acme.example,https://instagram.com/acmehq,"Bengaluru, KA",India,"Said ""call later"", good fit"',
    ].join('\r\n');

    const rows = parseOutreachCsv(csv, 'local_business');
    expect(rows).toHaveLength(1);
    const first = rows[0];
    expect(first).toBeDefined();
    expect(first?.companyName).toBe('Acme, Inc.');
    expect(first?.contactName).toBe('Maya Rao');
    expect(first?.email).toBe('maya@acme.example');
    expect(first?.websiteUrl).toBe('https://acme.example/');
    expect(first?.instagramHandle).toBe('@acmehq');
    expect(first?.city).toBe('Bengaluru, KA');
    expect(first?.country).toBe('India');
    expect(first?.notes).toBe('Said "call later", good fit');
    expect(first?.segment).toBe('local_business');
  });

  it('exports leads as RFC-4180 escaped Sellbird CSV', () => {
    const csv = formatLeadsAsSellbirdCsv([
      makeLeadDto({
        companyName: 'Northwind, LLC',
        contactName: 'Jordan Vance Lee',
        notes: 'Line 1, "quoted"',
      }),
    ]);

    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'email,first_name,last_name,company,title,website,city,country,phone,linkedin,notes',
    );
    expect(lines[1]).toContain('Jordan,Vance Lee,"Northwind, LLC"');
    expect(lines[1]).toContain('"Line 1, ""quoted"""');
  });
});

describe('Drip Deliverability Guardrails', () => {
  it('isEmailSuppressed matches exact emails and domains/subdomains case-insensitively', () => {
    const list = [
      { email: 'Blocked@Client.com', domain: null },
      { email: null, domain: 'DoNotMail.org' },
    ];

    expect(isEmailSuppressed('blocked@client.com', list)).toBe(true);
    expect(isEmailSuppressed('  BLOCKED@CLIENT.COM  ', list)).toBe(true);
    expect(isEmailSuppressed('other@client.com', list)).toBe(false);
    expect(isEmailSuppressed('hello@donotmail.org', list)).toBe(true);
    expect(isEmailSuppressed('ceo@sub.donotmail.org', list)).toBe(true);
    expect(isEmailSuppressed('ceo@safe-donotmail.org', list)).toBe(false);
  });

  it('isWithinSendWindow enforces hour boundaries and timezone conversion', () => {
    // 2026-06-15T04:00:00Z === 09:30 IST (Asia/Kolkata, UTC+5:30)
    const istMorning = new Date('2026-06-15T04:00:00Z');
    expect(isWithinSendWindow(istMorning, 9, 19, 'Asia/Kolkata')).toBe(true);
    expect(isWithinSendWindow(istMorning, 10, 19, 'Asia/Kolkata')).toBe(false);

    // 2026-06-15T13:30:00Z === 19:00 IST (exclusive end hour)
    const istEndBoundary = new Date('2026-06-15T13:30:00Z');
    expect(isWithinSendWindow(istEndBoundary, 9, 19, 'Asia/Kolkata')).toBe(false);

    // 2026-06-15T14:00:00Z === 10:00 EDT (America/New_York, UTC-4)
    const nyMorning = new Date('2026-06-15T14:00:00Z');
    expect(isWithinSendWindow(nyMorning, 9, 17, 'America/New_York')).toBe(true);
    expect(isWithinSendWindow(nyMorning, 11, 17, 'America/New_York')).toBe(false);

    // Overnight window 22 -> 6 at 04:00 UTC (04:00 is inside)
    expect(isWithinSendWindow(istMorning, 22, 6, 'UTC')).toBe(true);
    expect(isWithinSendWindow(nyMorning, 22, 6, 'UTC')).toBe(false);
  });

  it('buildOutreachEmailHtml escapes HTML and embeds public unsubscribe link', () => {
    const unsubUrl = 'https://avunor-ops.vercel.app/api/public/outreach/unsubscribe/tok_abc123';
    const html = buildOutreachEmailHtml(
      'Hi <script>alert("xss")</script> & team,\n\nQuick idea for you.',
      unsubUrl,
      'Avunor <Studio>',
    );

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; team');
    expect(html).toContain('Avunor &lt;Studio&gt;');
    expect(html).toContain(`href="${unsubUrl}"`);
    expect(html).toContain('unsubscribe in one click');
  });
});

describe('Outreach RBAC (resolveEffectivePermissions)', () => {
  const getRolePerms = (roleName: string) => {
    const preset = DEFAULT_ROLE_PRESETS.find((r) => r.name === roleName);
    expect(preset, `preset ${roleName} should exist`).toBeDefined();
    return resolveEffectivePermissions({
      isOwner: roleName === 'Owner',
      roles: preset ? [preset] : [],
    });
  };

  it('grants all 4 outreach permissions to Owner and Admin', () => {
    for (const role of ['Owner', 'Admin']) {
      const perms = getRolePerms(role);
      expect(hasPermission(perms, 'outreach.view')).toBe(true);
      expect(hasPermission(perms, 'outreach.manage')).toBe(true);
      expect(hasPermission(perms, 'outreach.send')).toBe(true);
      expect(hasPermission(perms, 'outreach.skills')).toBe(true);
    }
  });

  it('grants only outreach.view and outreach.manage to Project Manager', () => {
    const perms = getRolePerms('Project Manager');
    expect(hasPermission(perms, 'outreach.view')).toBe(true);
    expect(hasPermission(perms, 'outreach.manage')).toBe(true);
    expect(hasPermission(perms, 'outreach.send')).toBe(false);
    expect(hasPermission(perms, 'outreach.skills')).toBe(false);
  });

  it('denies outreach.view to Contractor and Developer / Designer', () => {
    for (const role of ['Contractor', 'Developer / Designer']) {
      const perms = getRolePerms(role);
      expect(hasPermission(perms, 'outreach.view')).toBe(false);
      expect(hasPermission(perms, 'outreach.manage')).toBe(false);
      expect(hasPermission(perms, 'outreach.send')).toBe(false);
      expect(hasPermission(perms, 'outreach.skills')).toBe(false);
    }
  });
});

describe('Outreach Routes, Cron Protection & MCP Tools', () => {
  it('GET /api/cron/send-outreach rejects missing or wrong CRON_SECRET with 401', async () => {
    const env = makeTestEnv({ CRON_SECRET: 'outreach-cron-secret' });

    const missing = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/cron/send-outreach'),
      env,
    );
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: 'Unauthorized cron request' });

    const wrong = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/cron/send-outreach', {
        headers: { Authorization: 'Bearer nope' },
      }),
      env,
    );
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ error: 'Unauthorized cron request' });
  });

  it('GET /api/v1/outreach/overview without DB/auth returns 401 or 503 cleanly', async () => {
    const res = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/v1/outreach/overview'),
      makeTestEnv(),
    );
    expect([401, 503]).toContain(res.status);
    const body = (await res.json()) as { error?: string };
    expect(typeof body.error).toBe('string');
    expect(body.error!.length).toBeGreaterThan(0);
  });

  it('POST /api/mcp tools/list returns all 12 tools including all 5 outreach_* tools', async () => {
    const env = makeTestEnv({ MCP_API_TOKEN: 'test-mcp-token' });
    const res = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-mcp-token',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/list' }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = json.result.tools.map((t) => t.name);
    expect(names).toHaveLength(12);
    expect(names).toContain('outreach_list_skills');
    expect(names).toContain('outreach_import_leads');
    expect(names).toContain('outreach_audit_website');
    expect(names).toContain('outreach_generate_sequence');
    expect(names).toContain('outreach_list_pipeline');
  });
});
