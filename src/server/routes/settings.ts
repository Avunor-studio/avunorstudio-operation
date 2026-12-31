import { eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AiProvider, CurrencyCode, StudioSettingsDTO } from '../../shared/types.js';
import {
  buildGoogleOAuthUrl,
  disconnectGoogleOAuth,
  exchangeGoogleOAuthCode,
  getGoogleOAuthStatus,
} from '../agent/oauth.js';
import {
  buildOpenAIOAuthUrl,
  disconnectOpenAIOAuth,
  exchangeOpenAIOAuthCode,
  getOpenAIOAuthStatus,
} from '../agent/openai-oauth.js';
import type { Database } from '../db/client.js';
import { contracts, documents, studioSettings } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { decryptSecret, encryptSecret, timingSafeEqual } from '../lib/crypto.js';
import {
  ensureSeedData,
  getClientIp,
  requireAnyPermission,
  requirePermission,
} from '../middleware/auth.js';
import { sendTestAlerts } from '../services/alerts.js';

const OAUTH_STATE_COOKIE = 'avunor_google_oauth_state';
const OPENAI_OAUTH_COOKIE = 'avunor_openai_oauth';
const DEV_COOKIE_KEY = 'dev-oauth-cookie-key';

const currencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP']);

const updateSettingsSchema = z.object({
  studioName: z.string().trim().min(1).max(160).optional(),
  legalName: z.string().trim().max(200).nullable().optional(),
  email: z.string().trim().email().max(255).nullable().optional().or(z.literal('')),
  phone: z.string().trim().max(40).nullable().optional(),
  website: z.string().trim().max(255).nullable().optional(),
  address: z.string().trim().max(1000).nullable().optional(),
  gstin: z.string().trim().max(20).nullable().optional(),
  pan: z.string().trim().max(20).nullable().optional(),
  stateCode: z.string().trim().max(10).nullable().optional(),
  defaultCurrency: currencySchema.optional(),
  defaultTaxRateBps: z.number().int().min(0).max(10000).optional(),
  invoicePrefix: z.string().trim().min(1).max(20).optional(),
  quotePrefix: z.string().trim().min(1).max(20).optional(),
  contractPrefix: z.string().trim().min(1).max(20).optional(),
  defaultPaymentTerms: z.string().trim().max(2000).nullable().optional(),
  defaultNotes: z.string().trim().max(2000).nullable().optional(),
  bankAccountName: z.string().trim().max(160).nullable().optional(),
  bankName: z.string().trim().max(160).nullable().optional(),
  bankAccountNumber: z.string().trim().max(60).nullable().optional(),
  bankIfsc: z.string().trim().max(30).nullable().optional(),
  upiId: z.string().trim().max(120).nullable().optional(),
  renewalAlertDays: z.array(z.number().int().min(-30).max(365)).optional(),
  invoiceReminderDays: z.array(z.number().int().min(-90).max(90)).optional(),
  whatsappAlertsEnabled: z.boolean().optional(),
  emailAlertsEnabled: z.boolean().optional(),
  whatsappRecipient: z.string().trim().max(40).nullable().optional(),
  alertEmailRecipient: z.string().trim().email().max(255).nullable().optional().or(z.literal('')),
  aiProvider: z.enum(['openai', 'google']).optional(),
  aiModel: z.string().trim().max(120).nullable().optional(),
});

const testAlertSchema = z
  .object({
    email: z.boolean().optional(),
    whatsapp: z.boolean().optional(),
  })
  .optional();

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') return value;
  return 'INR';
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function mapSettingsRow(row: typeof studioSettings.$inferSelect): StudioSettingsDTO {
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

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const ALLOWED_LOGO_TYPES = new Map<string, string>([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
]);

async function invalidateAllCachedPdfs(db: Database): Promise<void> {
  await db.update(documents).set({ pdfR2Key: null });
  await db.update(contracts).set({ pdfR2Key: null });
}

function getCookieEncryptionKey(env: Env): string {
  return env.OAUTH_ENCRYPTION_KEY || DEV_COOKIE_KEY;
}

interface StoredOAuthState {
  state: string;
  verifier: string;
  memberId: string;
}

function buildSettingsRedirectUrl(env: Env, query: string): string {
  const base = env.APP_URL?.trim().replace(/\/+$/, '');
  return base ? `${base}/settings${query}` : `/settings${query}`;
}

function isHttpsRequest(c: Context<AppEnv>): boolean {
  return (
    (c.env.APP_URL || '').trim().startsWith('https://') ||
    c.req.header('x-forwarded-proto') === 'https' ||
    c.req.url.startsWith('https://')
  );
}

function readOAuthStateCookie(c: Context<AppEnv>, cookieName: string): string | undefined {
  const raw = getCookie(c, cookieName);
  if (!raw) return undefined;
  try {
    return raw.includes('%') ? decodeURIComponent(raw) : raw;
  } catch {
    return raw;
  }
}

async function handleGoogleOAuthCallback(c: Context<AppEnv>) {
  const db = c.get('db');
  const code = c.req.query('code');
  const state = c.req.query('state');
  const oauthError = c.req.query('error');
  const format = c.req.query('format');

  const rawCookie = readOAuthStateCookie(c, OAUTH_STATE_COOKIE);
  deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });

  if (oauthError) {
    if (format === 'json') {
      return c.json({ error: `Google OAuth denied: ${oauthError}` }, 400);
    }
    return c.redirect(
      buildSettingsRedirectUrl(c.env, `?google=error&reason=${encodeURIComponent(oauthError)}`),
    );
  }

  if (!code || !state || !rawCookie) {
    if (format === 'json') {
      return c.json({ error: 'Missing OAuth code, state, or state cookie' }, 400);
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?google=error&reason=missing_state'));
  }

  let stored: StoredOAuthState;
  try {
    const decrypted = await decryptSecret(rawCookie, getCookieEncryptionKey(c.env));
    const parsed = JSON.parse(decrypted) as Partial<StoredOAuthState>;
    if (
      typeof parsed.state !== 'string' ||
      typeof parsed.verifier !== 'string' ||
      typeof parsed.memberId !== 'string'
    ) {
      throw new Error('Malformed OAuth state payload');
    }
    stored = {
      state: parsed.state,
      verifier: parsed.verifier,
      memberId: parsed.memberId,
    };
  } catch {
    if (format === 'json') {
      return c.json({ error: 'Invalid or expired OAuth state cookie' }, 400);
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?google=error&reason=invalid_state'));
  }

  if (!timingSafeEqual(stored.state, state)) {
    if (format === 'json') {
      return c.json({ error: 'OAuth state mismatch' }, 400);
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?google=error&reason=state_mismatch'));
  }

  try {
    const result = await exchangeGoogleOAuthCode(db, c.env, {
      code,
      verifier: stored.verifier,
      memberId: stored.memberId,
    });

    await writeAuditLog(db, {
      actorMemberId: stored.memberId,
      action: 'google_oauth.connected',
      entityType: 'oauth_connection',
      entityId: 'google',
      summary: `Connected Google account${result.accountEmail ? ` (${result.accountEmail})` : ''}`,
      ipAddress: getClientIp(c),
    });

    if (format === 'json') {
      return c.json({ connected: true, accountEmail: result.accountEmail });
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?google=connected'));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OAuth exchange failed';
    if (format === 'json') {
      return c.json({ error: message }, 500);
    }
    return c.redirect(
      buildSettingsRedirectUrl(c.env, `?google=error&reason=${encodeURIComponent(message)}`),
    );
  }
}

export const googleOAuthCallbackRoute = new Hono<AppEnv>();
googleOAuthCallbackRoute.get('/', handleGoogleOAuthCallback);

async function handleOpenAIOAuthCallback(c: Context<AppEnv>) {
  const db = c.get('db');
  const code = c.req.query('code');
  const state = c.req.query('state');
  const oauthError = c.req.query('error');
  const format = c.req.query('format');

  const rawCookie = readOAuthStateCookie(c, OPENAI_OAUTH_COOKIE);
  deleteCookie(c, OPENAI_OAUTH_COOKIE, { path: '/' });

  if (oauthError) {
    if (format === 'json') {
      return c.json({ error: `OpenAI OAuth denied: ${oauthError}` }, 400);
    }
    return c.redirect(
      buildSettingsRedirectUrl(c.env, `?openai=error&reason=${encodeURIComponent(oauthError)}`),
    );
  }

  if (!code || !state || !rawCookie) {
    if (format === 'json') {
      return c.json({ error: 'Missing OAuth code, state, or state cookie' }, 400);
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?openai=error&reason=missing_state'));
  }

  let stored: StoredOAuthState;
  try {
    const decrypted = await decryptSecret(rawCookie, getCookieEncryptionKey(c.env));
    const parsed = JSON.parse(decrypted) as Partial<StoredOAuthState>;
    if (
      typeof parsed.state !== 'string' ||
      typeof parsed.verifier !== 'string' ||
      typeof parsed.memberId !== 'string'
    ) {
      throw new Error('Malformed OAuth state payload');
    }
    stored = {
      state: parsed.state,
      verifier: parsed.verifier,
      memberId: parsed.memberId,
    };
  } catch {
    if (format === 'json') {
      return c.json({ error: 'Invalid or expired OAuth state cookie' }, 400);
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?openai=error&reason=invalid_state'));
  }

  if (!timingSafeEqual(stored.state, state)) {
    if (format === 'json') {
      return c.json({ error: 'OAuth state mismatch' }, 400);
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?openai=error&reason=state_mismatch'));
  }

  try {
    const result = await exchangeOpenAIOAuthCode(db, c.env, {
      code,
      verifier: stored.verifier,
      memberId: stored.memberId,
    });

    await writeAuditLog(db, {
      actorMemberId: stored.memberId,
      action: 'openai_oauth.connected',
      entityType: 'oauth_connection',
      entityId: 'openai_chatgpt',
      summary: `Connected ChatGPT (OpenAI OAuth) account${result.accountEmail ? ` (${result.accountEmail})` : ''}`,
      ipAddress: getClientIp(c),
    });

    if (format === 'json') {
      return c.json({ connected: true, accountEmail: result.accountEmail });
    }
    return c.redirect(buildSettingsRedirectUrl(c.env, '?openai=connected'));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OAuth exchange failed';
    if (format === 'json') {
      return c.json({ error: message }, 500);
    }
    return c.redirect(
      buildSettingsRedirectUrl(c.env, `?openai=error&reason=${encodeURIComponent(message)}`),
    );
  }
}

export const openaiOAuthCallbackRoute = new Hono<AppEnv>();
openaiOAuthCallbackRoute.get('/', handleOpenAIOAuthCallback);

export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get(
  '/',
  requireAnyPermission(['settings.manage', 'invoices.view', 'quotes.view']),
  async (c) => {
    const db = c.get('db');
    let [row] = await db.select().from(studioSettings).limit(1);
    if (!row) {
      await ensureSeedData(db);
      [row] = await db.select().from(studioSettings).limit(1);
    }
    if (!row) {
      return c.json({ error: 'Studio settings not initialized' }, 500);
    }
    return c.json({ settings: mapSettingsRow(row) });
  },
);

settingsRoutes.patch('/', requirePermission('settings.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateSettingsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  let [existing] = await db.select().from(studioSettings).limit(1);
  if (!existing) {
    await ensureSeedData(db);
    [existing] = await db.select().from(studioSettings).limit(1);
  }
  if (!existing) {
    return c.json({ error: 'Studio settings not initialized' }, 500);
  }

  const body = parsed.data;
  const [updated] = await db
    .update(studioSettings)
    .set({
      ...(body.studioName !== undefined ? { studioName: body.studioName } : {}),
      ...(body.legalName !== undefined ? { legalName: emptyToNull(body.legalName) ?? null } : {}),
      ...(body.email !== undefined ? { email: emptyToNull(body.email) ?? null } : {}),
      ...(body.phone !== undefined ? { phone: emptyToNull(body.phone) ?? null } : {}),
      ...(body.website !== undefined ? { website: emptyToNull(body.website) ?? null } : {}),
      ...(body.address !== undefined ? { address: emptyToNull(body.address) ?? null } : {}),
      ...(body.gstin !== undefined ? { gstin: emptyToNull(body.gstin) ?? null } : {}),
      ...(body.pan !== undefined ? { pan: emptyToNull(body.pan) ?? null } : {}),
      ...(body.stateCode !== undefined ? { stateCode: emptyToNull(body.stateCode) ?? null } : {}),
      ...(body.defaultCurrency !== undefined ? { defaultCurrency: body.defaultCurrency } : {}),
      ...(body.defaultTaxRateBps !== undefined
        ? { defaultTaxRateBps: body.defaultTaxRateBps }
        : {}),
      ...(body.invoicePrefix !== undefined ? { invoicePrefix: body.invoicePrefix } : {}),
      ...(body.quotePrefix !== undefined ? { quotePrefix: body.quotePrefix } : {}),
      ...(body.contractPrefix !== undefined ? { contractPrefix: body.contractPrefix } : {}),
      ...(body.defaultPaymentTerms !== undefined
        ? { defaultPaymentTerms: emptyToNull(body.defaultPaymentTerms) ?? null }
        : {}),
      ...(body.defaultNotes !== undefined
        ? { defaultNotes: emptyToNull(body.defaultNotes) ?? null }
        : {}),
      ...(body.bankAccountName !== undefined
        ? { bankAccountName: emptyToNull(body.bankAccountName) ?? null }
        : {}),
      ...(body.bankName !== undefined ? { bankName: emptyToNull(body.bankName) ?? null } : {}),
      ...(body.bankAccountNumber !== undefined
        ? { bankAccountNumber: emptyToNull(body.bankAccountNumber) ?? null }
        : {}),
      ...(body.bankIfsc !== undefined ? { bankIfsc: emptyToNull(body.bankIfsc) ?? null } : {}),
      ...(body.upiId !== undefined ? { upiId: emptyToNull(body.upiId) ?? null } : {}),
      ...(body.renewalAlertDays !== undefined ? { renewalAlertDays: body.renewalAlertDays } : {}),
      ...(body.invoiceReminderDays !== undefined
        ? { invoiceReminderDays: body.invoiceReminderDays }
        : {}),
      ...(body.whatsappAlertsEnabled !== undefined
        ? { whatsappAlertsEnabled: body.whatsappAlertsEnabled }
        : {}),
      ...(body.emailAlertsEnabled !== undefined
        ? { emailAlertsEnabled: body.emailAlertsEnabled }
        : {}),
      ...(body.whatsappRecipient !== undefined
        ? { whatsappRecipient: emptyToNull(body.whatsappRecipient) ?? null }
        : {}),
      ...(body.alertEmailRecipient !== undefined
        ? { alertEmailRecipient: emptyToNull(body.alertEmailRecipient) ?? null }
        : {}),
      ...(body.aiProvider !== undefined ? { aiProvider: body.aiProvider } : {}),
      ...(body.aiModel !== undefined ? { aiModel: emptyToNull(body.aiModel) ?? null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(studioSettings.id, existing.id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update studio settings' }, 500);
  }

  await invalidateAllCachedPdfs(db);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'settings.updated',
    entityType: 'studio_settings',
    entityId: updated.id,
    summary: 'Updated studio settings',
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  return c.json({ settings: mapSettingsRow(updated) });
});

settingsRoutes.post('/logo', requirePermission('settings.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ error: 'Expected multipart form-data upload' }, 400);
  }

  const file = formData.get('file');
  if (!file || typeof file === 'string') {
    return c.json({ error: 'Missing logo file field' }, 400);
  }

  const contentType = file.type.toLowerCase();
  const ext = ALLOWED_LOGO_TYPES.get(contentType);
  if (!ext) {
    return c.json({ error: 'Only PNG and JPEG images are supported for the studio logo.' }, 400);
  }

  if (file.size === 0) {
    return c.json({ error: 'Uploaded logo file is empty.' }, 400);
  }
  if (file.size > MAX_LOGO_BYTES) {
    return c.json({ error: 'Logo file must be 2 MB or smaller.' }, 400);
  }

  let [existing] = await db.select().from(studioSettings).limit(1);
  if (!existing) {
    await ensureSeedData(db);
    [existing] = await db.select().from(studioSettings).limit(1);
  }
  if (!existing) {
    return c.json({ error: 'Studio settings not initialized' }, 500);
  }

  const now = Date.now();
  const logoR2Key = `studio/logo-${now}.${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());

  await c.env.STUDIO_FILES.put(logoR2Key, bytes, {
    httpMetadata: { contentType },
  });

  if (existing.logoR2Key) {
    try {
      await c.env.STUDIO_FILES.delete(existing.logoR2Key);
    } catch {
      // Ignore cleanup failures for previous logo object
    }
  }

  await db
    .update(studioSettings)
    .set({ logoR2Key, updatedAt: new Date() })
    .where(eq(studioSettings.id, existing.id));

  await invalidateAllCachedPdfs(db);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'settings.logo_updated',
    entityType: 'studio_settings',
    entityId: existing.id,
    summary: 'Uploaded new studio logo',
    metadata: { logoR2Key, contentType, size: file.size },
    ipAddress: getClientIp(c),
  });

  return c.json({
    logoR2Key,
    logoUrl: `/api/public/logo?v=${now}`,
  });
});

settingsRoutes.delete('/logo', requirePermission('settings.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  const [existing] = await db.select().from(studioSettings).limit(1);
  if (!existing) {
    return c.json({ error: 'Studio settings not initialized' }, 500);
  }

  if (existing.logoR2Key) {
    try {
      await c.env.STUDIO_FILES.delete(existing.logoR2Key);
    } catch {
      // Ignore deletion errors if object is already missing
    }
  }

  await db
    .update(studioSettings)
    .set({ logoR2Key: null, updatedAt: new Date() })
    .where(eq(studioSettings.id, existing.id));

  await invalidateAllCachedPdfs(db);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'settings.logo_removed',
    entityType: 'studio_settings',
    entityId: existing.id,
    summary: 'Removed studio logo',
    ipAddress: getClientIp(c),
  });

  return c.json({ logoR2Key: null, logoUrl: null });
});

settingsRoutes.get(
  '/google-oauth/status',
  requireAnyPermission(['settings.manage', 'agent.use']),
  async (c) => {
    const db = c.get('db');
    const status = await getGoogleOAuthStatus(db, c.env);
    return c.json(status);
  },
);

settingsRoutes.get('/google-oauth/start', requirePermission('settings.manage'), async (c) => {
  const auth = c.get('auth');
  const shouldRedirect = c.req.query('redirect') === '1';

  let oauthStart: { url: string; state: string; verifier: string };
  try {
    oauthStart = await buildGoogleOAuthUrl(c.env);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Google OAuth is not configured' },
      503,
    );
  }

  const statePayload: StoredOAuthState = {
    state: oauthStart.state,
    verifier: oauthStart.verifier,
    memberId: auth.member.id,
  };

  const encrypted = await encryptSecret(
    JSON.stringify(statePayload),
    getCookieEncryptionKey(c.env),
  );

  setCookie(c, OAUTH_STATE_COOKIE, encrypted, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c),
    path: '/',
    maxAge: 600,
  });

  if (shouldRedirect) {
    return c.redirect(oauthStart.url);
  }
  return c.json({ url: oauthStart.url });
});

settingsRoutes.get(
  '/google-oauth/callback',
  requirePermission('settings.manage'),
  handleGoogleOAuthCallback,
);

settingsRoutes.delete('/google-oauth', requirePermission('settings.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  await disconnectGoogleOAuth(db);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'google_oauth.disconnected',
    entityType: 'oauth_connection',
    entityId: 'google',
    summary: 'Disconnected Google OAuth integration',
    ipAddress: getClientIp(c),
  });

  return c.json({ connected: false });
});

settingsRoutes.get(
  '/openai-oauth/status',
  requireAnyPermission(['settings.manage', 'agent.use']),
  async (c) => {
    const db = c.get('db');
    const status = await getOpenAIOAuthStatus(db, c.env);
    return c.json(status);
  },
);

settingsRoutes.get('/openai-oauth/start', requirePermission('settings.manage'), async (c) => {
  const auth = c.get('auth');
  const shouldRedirect = c.req.query('redirect') === '1';

  let oauthStart: { url: string; state: string; verifier: string };
  try {
    oauthStart = await buildOpenAIOAuthUrl(c.env);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'OpenAI OAuth is not configured' },
      503,
    );
  }

  const statePayload: StoredOAuthState = {
    state: oauthStart.state,
    verifier: oauthStart.verifier,
    memberId: auth.member.id,
  };

  const encrypted = await encryptSecret(
    JSON.stringify(statePayload),
    getCookieEncryptionKey(c.env),
  );

  setCookie(c, OPENAI_OAUTH_COOKIE, encrypted, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttpsRequest(c),
    path: '/',
    maxAge: 600,
  });

  if (shouldRedirect) {
    return c.redirect(oauthStart.url);
  }
  return c.json({ url: oauthStart.url });
});

settingsRoutes.delete('/openai-oauth', requirePermission('settings.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  await disconnectOpenAIOAuth(db);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'openai_oauth.disconnected',
    entityType: 'oauth_connection',
    entityId: 'openai_chatgpt',
    summary: 'Disconnected ChatGPT (OpenAI OAuth) integration',
    ipAddress: getClientIp(c),
  });

  return c.json({ connected: false });
});

settingsRoutes.post('/test-alert', requirePermission('settings.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown = undefined;
  try {
    const text = await c.req.text();
    if (text.trim().length > 0) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = testAlertSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const result = await sendTestAlerts(db, c.env, parsed.data);

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'settings.test_alert_sent',
    entityType: 'studio_settings',
    summary: 'Triggered test alerts',
    metadata: { result },
    ipAddress: getClientIp(c),
  });

  return c.json({ result });
});
