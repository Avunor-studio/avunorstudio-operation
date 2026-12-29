/**
 * Web Crypto utilities for Cloudflare Workers:
 * - Cryptographically secure share tokens & PKCE verifiers
 * - SHA-256 hashing & constant-time comparison
 * - AES-256-GCM encryption/decryption for OAuth tokens stored in Neon
 */

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateShareToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Base64Url(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToBase64Url(new Uint8Array(digest));
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = generateShareToken(48);
  const challenge = await sha256Base64Url(verifier);
  return { verifier, challenge };
}

async function importAesKey(secretBase64OrPassphrase: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(secretBase64OrPassphrase);
  const keyMaterial = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', keyMaterial, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plaintext: string, masterKey: string): Promise<string> {
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is required to encrypt secrets');
  }
  const key = await importAesKey(masterKey);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(plaintext);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded),
  );
  return `v1:${bytesToBase64Url(iv)}:${bytesToBase64Url(ciphertext)}`;
}

export async function decryptSecret(payload: string, masterKey: string): Promise<string> {
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is required to decrypt secrets');
  }
  const [version, ivPart, cipherPart] = payload.split(':');
  if (version !== 'v1' || !ivPart || !cipherPart) {
    throw new Error('Invalid encrypted secret format');
  }
  const key = await importAesKey(masterKey);
  const iv = base64UrlToBytes(ivPart);
  const ciphertext = base64UrlToBytes(cipherPart);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ciphertext as BufferSource,
  );
  return new TextDecoder().decode(plainBuffer);
}
