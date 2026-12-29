import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  generateShareToken,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqual,
} from '../src/server/lib/crypto';
import {
  GOOGLE_GEMINI_SCOPES,
  buildGoogleOAuthUrl,
  getGoogleOAuthRedirectUri,
} from '../src/server/agent/oauth';

describe('crypto utilities', () => {
  it('generates unique high-entropy share tokens', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => generateShareToken(32)));
    expect(tokens.size).toBe(50);
    for (const t of tokens) {
      expect(t.length).toBeGreaterThanOrEqual(42);
      expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it('computes deterministic SHA-256 hex digests', async () => {
    const digest = await sha256Hex('avunor-ops');
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex('avunor-ops')).toBe(digest);
    expect(await sha256Hex('avunor-ops!')).not.toBe(digest);
  });

  it('compares strings in constant time accurately', () => {
    expect(timingSafeEqual('secret-token', 'secret-token')).toBe(true);
    expect(timingSafeEqual('secret-token', 'secret-tokeN')).toBe(false);
    expect(timingSafeEqual('short', 'much-longer-string')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
  });

  it('generates valid PKCE S256 verifier/challenge pairs', async () => {
    const { verifier, challenge } = await generatePkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(await sha256Base64Url(verifier)).toBe(challenge);
  });

  it('round-trips AES-256-GCM encryption with unique IVs per call', async () => {
    const masterKey = 'super-secret-master-key-32-bytes-ok';
    const plaintext = 'ya29.oauth-access-token-value-12345';

    const enc1 = await encryptSecret(plaintext, masterKey);
    const enc2 = await encryptSecret(plaintext, masterKey);

    expect(enc1.startsWith('v1:')).toBe(true);
    expect(enc2.startsWith('v1:')).toBe(true);
    expect(enc1).not.toBe(enc2);

    expect(await decryptSecret(enc1, masterKey)).toBe(plaintext);
    expect(await decryptSecret(enc2, masterKey)).toBe(plaintext);
  });

  it('rejects tampered ciphertext and wrong master key', async () => {
    const masterKey = 'correct-master-key-value-for-tests';
    const enc = await encryptSecret('sensitive-refresh-token', masterKey);

    await expect(decryptSecret(enc, 'wrong-master-key-value-for-tests')).rejects.toThrow();

    const parts = enc.split(':');
    const cipherPart = parts[2] ?? '';
    const flippedChar = cipherPart[0] === 'A' ? 'B' : 'A';
    const tampered = `${parts[0]}:${parts[1]}:${flippedChar}${cipherPart.slice(1)}`;
    await expect(decryptSecret(tampered, masterKey)).rejects.toThrow();
    await expect(decryptSecret('invalid-payload', masterKey)).rejects.toThrow();
  });
});

describe('buildGoogleOAuthUrl', () => {
  it('builds an official Google Cloud OAuth 2.0 URL with PKCE S256 and generative-language scope', async () => {
    const mockEnv = {
      GOOGLE_OAUTH_CLIENT_ID: '123456.apps.googleusercontent.com',
      GOOGLE_OAUTH_CLIENT_SECRET: 'gocspx-test-secret',
      OAUTH_ENCRYPTION_KEY: 'encryption-key-for-oauth-tests',
      APP_URL: 'https://ops.avunor.studio',
    } as unknown as Env;

    const result = await buildGoogleOAuthUrl(mockEnv);
    expect(result.state.length).toBeGreaterThanOrEqual(24);
    expect(result.verifier.length).toBeGreaterThanOrEqual(43);

    const parsed = new URL(result.url);
    expect(parsed.origin).toBe('https://accounts.google.com');
    expect(parsed.pathname).toBe('/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe('123456.apps.googleusercontent.com');
    expect(parsed.searchParams.get('redirect_uri')).toBe(
      'https://ops.avunor.studio/api/oauth/google/callback',
    );
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('access_type')).toBe('offline');
    expect(parsed.searchParams.get('prompt')).toBe('consent');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('code_challenge')).toBe(
      await sha256Base64Url(result.verifier),
    );
    expect(parsed.searchParams.get('state')).toBe(result.state);
    expect(parsed.searchParams.get('key')).toBeNull();

    const scope = parsed.searchParams.get('scope') ?? '';
    expect(scope).toContain('https://www.googleapis.com/auth/generative-language');
    expect(scope).toBe(GOOGLE_GEMINI_SCOPES.join(' '));
  });

  it('normalizes trailing slashes from APP_URL and honors explicit GOOGLE_OAUTH_REDIRECT_URI', () => {
    expect(
      getGoogleOAuthRedirectUri({ APP_URL: 'https://avunor-ops.vercel.app///' } as Env),
    ).toBe('https://avunor-ops.vercel.app/api/oauth/google/callback');

    expect(
      getGoogleOAuthRedirectUri({
        APP_URL: 'https://avunor-ops.vercel.app',
        GOOGLE_OAUTH_REDIRECT_URI: '  https://custom.avunor.studio/api/oauth/google/callback  ',
      } as Env),
    ).toBe('https://custom.avunor.studio/api/oauth/google/callback');
  });
});
