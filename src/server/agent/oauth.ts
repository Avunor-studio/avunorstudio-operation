import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { oauthConnections } from '../db/schema.js';
import { decryptSecret, encryptSecret, generatePkcePair, generateShareToken } from '../lib/crypto.js';

export const GOOGLE_GEMINI_PROVIDER = 'google_gemini';
export const GOOGLE_GEMINI_SCOPES = [
  'https://www.googleapis.com/auth/generative-language',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

export interface GoogleOAuthStatus {
  connected: boolean;
  accountEmail: string | null;
  updatedAt: string | null;
  configured: boolean;
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface GoogleUserInfoResponse {
  email?: string;
}

export function getGoogleOAuthRedirectUri(env: Env): string {
  if (env.GOOGLE_OAUTH_REDIRECT_URI?.trim()) {
    return env.GOOGLE_OAUTH_REDIRECT_URI.trim();
  }
  const base = (env.APP_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
  return `${base}/api/oauth/google/callback`;
}

function isOAuthConfigured(env: Env): boolean {
  return Boolean(
    env.GOOGLE_OAUTH_CLIENT_ID?.trim() &&
      env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() &&
      env.OAUTH_ENCRYPTION_KEY?.trim(),
  );
}

export async function getGoogleOAuthStatus(db: Database, env: Env): Promise<GoogleOAuthStatus> {
  const configured = isOAuthConfigured(env);
  const rows = await db
    .select({
      accountEmail: oauthConnections.accountEmail,
      updatedAt: oauthConnections.updatedAt,
    })
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, GOOGLE_GEMINI_PROVIDER))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return {
      connected: false,
      accountEmail: null,
      updatedAt: null,
      configured,
    };
  }

  return {
    connected: true,
    accountEmail: row.accountEmail,
    updatedAt: row.updatedAt.toISOString(),
    configured,
  };
}

export async function buildGoogleOAuthUrl(
  env: Env,
): Promise<{ url: string; state: string; verifier: string }> {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID is not configured');
  }
  if (!env.GOOGLE_OAUTH_CLIENT_SECRET?.trim()) {
    throw new Error('GOOGLE_OAUTH_CLIENT_SECRET is not configured');
  }
  if (!env.OAUTH_ENCRYPTION_KEY?.trim()) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const state = generateShareToken(24);
  const { verifier, challenge } = await generatePkcePair();
  const redirectUri = getGoogleOAuthRedirectUri(env);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_GEMINI_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });

  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    state,
    verifier,
  };
}

export async function exchangeGoogleOAuthCode(
  db: Database,
  env: Env,
  params: { code: string; verifier: string; memberId: string },
): Promise<{ accountEmail: string | null }> {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();

  if (!clientId || !clientSecret || !masterKey) {
    throw new Error('Google Cloud OAuth 2.0 secrets are not fully configured');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: getGoogleOAuthRedirectUri(env),
      grant_type: 'authorization_code',
      code_verifier: params.verifier,
    }).toString(),
  });

  let tokenData: GoogleTokenResponse = {};
  try {
    tokenData = (await tokenRes.json()) as GoogleTokenResponse;
  } catch {
    tokenData = {};
  }
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      `Google token exchange failed: ${tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`}`,
    );
  }

  // Fetch connected Google account email for display
  let accountEmail: string | null = null;
  try {
    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (userRes.ok) {
      const userData = (await userRes.json()) as GoogleUserInfoResponse;
      accountEmail = userData.email ?? null;
    }
  } catch {
    accountEmail = null;
  }

  const encryptedAccessToken = await encryptSecret(tokenData.access_token, masterKey);
  const encryptedRefreshToken = tokenData.refresh_token
    ? await encryptSecret(tokenData.refresh_token, masterKey)
    : null;
  const expiresInSec = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : 3600;
  const tokenExpiresAt = new Date(Date.now() + expiresInSec * 1000);
  const grantedScopes = tokenData.scope ? tokenData.scope.split(' ').filter(Boolean) : [...GOOGLE_GEMINI_SCOPES];

  const existing = await db
    .select({ id: oauthConnections.id, encryptedRefreshToken: oauthConnections.encryptedRefreshToken })
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, GOOGLE_GEMINI_PROVIDER))
    .limit(1);

  if (existing[0]) {
    await db
      .update(oauthConnections)
      .set({
        memberId: params.memberId,
        accountEmail,
        scopes: grantedScopes,
        encryptedAccessToken,
        encryptedRefreshToken: encryptedRefreshToken ?? existing[0].encryptedRefreshToken,
        tokenExpiresAt,
        updatedAt: new Date(),
      })
      .where(eq(oauthConnections.provider, GOOGLE_GEMINI_PROVIDER));
  } else {
    await db.insert(oauthConnections).values({
      provider: GOOGLE_GEMINI_PROVIDER,
      memberId: params.memberId,
      accountEmail,
      scopes: grantedScopes,
      encryptedAccessToken,
      encryptedRefreshToken,
      tokenExpiresAt,
      metadata: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  return { accountEmail };
}

export async function getValidGoogleAccessToken(db: Database, env: Env): Promise<string> {
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const rows = await db
    .select()
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, GOOGLE_GEMINI_PROVIDER))
    .limit(1);

  const connection = rows[0];
  if (!connection) {
    throw new Error('GOOGLE_OAUTH_NOT_CONNECTED');
  }

  // Reuse access token if still valid with >60s buffer
  const nowPlusBuffer = Date.now() + 60_000;
  if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() > nowPlusBuffer) {
    return decryptSecret(connection.encryptedAccessToken, masterKey);
  }

  if (!connection.encryptedRefreshToken) {
    throw new Error('GOOGLE_OAUTH_EXPIRED_NO_REFRESH');
  }

  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('Google Cloud OAuth client credentials are missing');
  }

  const refreshToken = await decryptSecret(connection.encryptedRefreshToken, masterKey);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });

  let tokenData: GoogleTokenResponse = {};
  try {
    tokenData = (await res.json()) as GoogleTokenResponse;
  } catch {
    tokenData = {};
  }
  if (!res.ok || !tokenData.access_token) {
    throw new Error(
      `Google token refresh failed: ${tokenData.error_description || tokenData.error || `HTTP ${res.status}`}`,
    );
  }

  const encryptedAccessToken = await encryptSecret(tokenData.access_token, masterKey);
  const encryptedRefreshToken = tokenData.refresh_token
    ? await encryptSecret(tokenData.refresh_token, masterKey)
    : connection.encryptedRefreshToken;
  const expiresInSec = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : 3600;
  const tokenExpiresAt = new Date(Date.now() + expiresInSec * 1000);

  await db
    .update(oauthConnections)
    .set({
      encryptedAccessToken,
      encryptedRefreshToken,
      tokenExpiresAt,
      updatedAt: new Date(),
    })
    .where(eq(oauthConnections.provider, GOOGLE_GEMINI_PROVIDER));

  return tokenData.access_token;
}

export async function disconnectGoogleOAuth(db: Database): Promise<void> {
  await db.delete(oauthConnections).where(eq(oauthConnections.provider, GOOGLE_GEMINI_PROVIDER));
}
