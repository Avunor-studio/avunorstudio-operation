import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { oauthConnections } from '../db/schema.js';
import { decryptSecret, encryptSecret, generatePkcePair, generateShareToken } from '../lib/crypto.js';

export const OPENAI_CHATGPT_PROVIDER = 'openai_chatgpt';
export const OPENAI_OAUTH_AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
export const OPENAI_OAUTH_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
export const OPENAI_OAUTH_USERINFO_URL = 'https://auth.openai.com/api/accounts/userinfo';
export const OPENAI_OAUTH_RESOURCE = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_MODEL = 'gpt-4.1-mini';

export const OPENAI_OAUTH_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'resource.invoke',
  'chatgpt.tokens.use.direct',
] as const;

export interface OpenAIOAuthStatus {
  connected: boolean;
  accountEmail: string | null;
  updatedAt: string | null;
  configured: boolean;
  model: string;
}

interface OpenAITokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface OpenAIUserInfoResponse {
  email?: string;
}

interface JwtPayload {
  email?: unknown;
}

export function getOpenAIOAuthRedirectUri(env: Env): string {
  if (env.OPENAI_OAUTH_REDIRECT_URI?.trim()) {
    return env.OPENAI_OAUTH_REDIRECT_URI.trim();
  }
  const base = (env.APP_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
  return `${base}/api/oauth/openai/callback`;
}

function isOpenAIOAuthConfigured(env: Env): boolean {
  return Boolean(env.OPENAI_OAUTH_CLIENT_ID?.trim() && env.OAUTH_ENCRYPTION_KEY?.trim());
}

function decodeBase64UrlToUtf8(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function extractEmailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null;
  const segments = idToken.split('.');
  const payloadSegment = segments[1];
  if (segments.length !== 3 || !payloadSegment) return null;
  try {
    const decoded = decodeBase64UrlToUtf8(payloadSegment);
    const payload = JSON.parse(decoded) as JwtPayload;
    if (typeof payload.email === 'string' && payload.email.trim().length > 0) {
      return payload.email.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export async function getOpenAIOAuthStatus(db: Database, env: Env): Promise<OpenAIOAuthStatus> {
  const configured = isOpenAIOAuthConfigured(env);
  const model = env.OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;

  const rows = await db
    .select({
      accountEmail: oauthConnections.accountEmail,
      updatedAt: oauthConnections.updatedAt,
    })
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, OPENAI_CHATGPT_PROVIDER))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return {
      connected: false,
      accountEmail: null,
      updatedAt: null,
      configured,
      model,
    };
  }

  return {
    connected: true,
    accountEmail: row.accountEmail,
    updatedAt: row.updatedAt.toISOString(),
    configured,
    model,
  };
}

export async function buildOpenAIOAuthUrl(
  env: Env,
): Promise<{ url: string; state: string; verifier: string }> {
  const clientId = env.OPENAI_OAUTH_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error('OPENAI_OAUTH_CLIENT_ID is not configured');
  }
  if (!env.OAUTH_ENCRYPTION_KEY?.trim()) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const state = generateShareToken(24);
  const { verifier, challenge } = await generatePkcePair();
  const redirectUri = getOpenAIOAuthRedirectUri(env);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: OPENAI_OAUTH_SCOPES.join(' '),
    resource: OPENAI_OAUTH_RESOURCE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });

  return {
    url: `${OPENAI_OAUTH_AUTHORIZE_URL}?${params.toString()}`,
    state,
    verifier,
  };
}

export async function exchangeOpenAIOAuthCode(
  db: Database,
  env: Env,
  params: { code: string; verifier: string; memberId: string },
): Promise<{ accountEmail: string | null }> {
  const clientId = env.OPENAI_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.OPENAI_OAUTH_CLIENT_SECRET?.trim();
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();

  if (!clientId || !masterKey) {
    throw new Error('OpenAI OAuth secrets (OPENAI_OAUTH_CLIENT_ID, OAUTH_ENCRYPTION_KEY) are not configured');
  }

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    code: params.code,
    code_verifier: params.verifier,
    redirect_uri: getOpenAIOAuthRedirectUri(env),
    resource: OPENAI_OAUTH_RESOURCE,
  });
  if (clientSecret) {
    form.set('client_secret', clientSecret);
  }

  const tokenRes = await fetch(OPENAI_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  let tokenData: OpenAITokenResponse = {};
  try {
    tokenData = (await tokenRes.json()) as OpenAITokenResponse;
  } catch {
    tokenData = {};
  }

  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(
      `OpenAI token exchange failed: ${tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`}`,
    );
  }

  let accountEmail = extractEmailFromIdToken(tokenData.id_token);
  if (!accountEmail) {
    try {
      const userRes = await fetch(OPENAI_OAUTH_USERINFO_URL, {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (userRes.ok) {
        const userData = (await userRes.json()) as OpenAIUserInfoResponse;
        if (typeof userData.email === 'string' && userData.email.trim().length > 0) {
          accountEmail = userData.email.trim();
        }
      }
    } catch {
      accountEmail = null;
    }
  }

  const encryptedAccessToken = await encryptSecret(tokenData.access_token, masterKey);
  const encryptedRefreshToken = tokenData.refresh_token
    ? await encryptSecret(tokenData.refresh_token, masterKey)
    : null;
  const expiresInSec = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : 3600;
  const tokenExpiresAt = new Date(Date.now() + expiresInSec * 1000);
  const grantedScopes = tokenData.scope
    ? tokenData.scope.split(' ').filter(Boolean)
    : [...OPENAI_OAUTH_SCOPES];

  const existing = await db
    .select({ id: oauthConnections.id, encryptedRefreshToken: oauthConnections.encryptedRefreshToken })
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, OPENAI_CHATGPT_PROVIDER))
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
      .where(eq(oauthConnections.provider, OPENAI_CHATGPT_PROVIDER));
  } else {
    await db.insert(oauthConnections).values({
      provider: OPENAI_CHATGPT_PROVIDER,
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

export async function getValidOpenAIAccessToken(db: Database, env: Env): Promise<string> {
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const rows = await db
    .select()
    .from(oauthConnections)
    .where(eq(oauthConnections.provider, OPENAI_CHATGPT_PROVIDER))
    .limit(1);

  const connection = rows[0];
  if (!connection) {
    throw new Error('OPENAI_OAUTH_NOT_CONNECTED');
  }

  const nowPlusBuffer = Date.now() + 60_000;
  if (connection.tokenExpiresAt && connection.tokenExpiresAt.getTime() > nowPlusBuffer) {
    return decryptSecret(connection.encryptedAccessToken, masterKey);
  }

  if (!connection.encryptedRefreshToken) {
    throw new Error('OPENAI_OAUTH_EXPIRED_NO_REFRESH');
  }

  const clientId = env.OPENAI_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.OPENAI_OAUTH_CLIENT_SECRET?.trim();
  if (!clientId) {
    throw new Error('OPENAI_OAUTH_CLIENT_ID is missing');
  }

  const refreshToken = await decryptSecret(connection.encryptedRefreshToken, masterKey);
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
    resource: OPENAI_OAUTH_RESOURCE,
  });
  if (clientSecret) {
    form.set('client_secret', clientSecret);
  }

  const res = await fetch(OPENAI_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  let tokenData: OpenAITokenResponse = {};
  try {
    tokenData = (await res.json()) as OpenAITokenResponse;
  } catch {
    tokenData = {};
  }

  if (!res.ok || !tokenData.access_token) {
    throw new Error(
      `OpenAI token refresh failed: ${tokenData.error_description || tokenData.error || `HTTP ${res.status}`}`,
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
    .where(eq(oauthConnections.provider, OPENAI_CHATGPT_PROVIDER));

  return tokenData.access_token;
}

export async function disconnectOpenAIOAuth(db: Database): Promise<void> {
  await db.delete(oauthConnections).where(eq(oauthConnections.provider, OPENAI_CHATGPT_PROVIDER));
}
