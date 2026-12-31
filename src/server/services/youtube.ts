import { eq } from 'drizzle-orm';
import type {
  SocialChannelDTO,
  SocialChannelStatus,
  SocialPlatform,
  YouTubePrivacyStatus,
  YouTubeVideoDTO,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { clients, socialChannels } from '../db/schema.js';
import {
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  generateShareToken,
} from '../lib/crypto.js';

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

const MAX_SERVER_VIDEO_BYTES = 45 * 1024 * 1024; // 45 MB serverless safety limit
const MAX_REDIRECTS = 3;

export interface DiscoveredYouTubeChannel {
  externalAccountId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  followersCount: number;
  totalViewsCount: number;
  mediaCount: number;
  uploadsPlaylistId: string | null;
}

export interface DiscoveredYouTubeResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  accountEmail: string | null;
  channels: DiscoveredYouTubeChannel[];
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleUserInfoResponse {
  email?: string;
}

interface YouTubeThumbnail {
  url?: string;
}

interface YouTubeThumbnails {
  maxres?: YouTubeThumbnail;
  high?: YouTubeThumbnail;
  medium?: YouTubeThumbnail;
  default?: YouTubeThumbnail;
}

interface YouTubeChannelItem {
  id?: string;
  snippet?: {
    title?: string;
    customUrl?: string;
    thumbnails?: YouTubeThumbnails;
  };
  statistics?: {
    subscriberCount?: string;
    viewCount?: string;
    videoCount?: string;
  };
  contentDetails?: {
    relatedPlaylists?: {
      uploads?: string;
    };
  };
}

interface YouTubeChannelsListResponse {
  items?: YouTubeChannelItem[];
  error?: { message?: string };
}

interface YouTubePlaylistItem {
  contentDetails?: {
    videoId?: string;
  };
}

interface YouTubePlaylistItemsResponse {
  items?: YouTubePlaylistItem[];
  error?: { message?: string };
}

interface YouTubeVideoItem {
  id?: string;
  snippet?: {
    title?: string;
    description?: string;
    publishedAt?: string;
    thumbnails?: YouTubeThumbnails;
  };
  statistics?: {
    viewCount?: string;
    likeCount?: string;
    commentCount?: string;
  };
  status?: {
    privacyStatus?: string;
  };
  contentDetails?: {
    duration?: string;
  };
}

interface YouTubeVideosListResponse {
  items?: YouTubeVideoItem[];
  error?: { message?: string };
}

interface YouTubeUploadResponse {
  id?: string;
  error?: { message?: string };
}

function getYouTubeClientId(env: Env): string | undefined {
  const id = env.YOUTUBE_OAUTH_CLIENT_ID?.trim() || env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  return id || undefined;
}

function getYouTubeClientSecret(env: Env): string | undefined {
  const secret =
    env.YOUTUBE_OAUTH_CLIENT_SECRET?.trim() || env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  return secret || undefined;
}

function toCount(raw: string | number | undefined): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
  }
  if (typeof raw === 'string') {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return 0;
}

function pickThumbnail(thumbnails: YouTubeThumbnails | undefined): string | null {
  return (
    thumbnails?.high?.url ??
    thumbnails?.medium?.url ??
    thumbnails?.default?.url ??
    thumbnails?.maxres?.url ??
    null
  );
}

function normalizePlatform(value: string): SocialPlatform {
  return value === 'instagram' ? 'instagram' : 'youtube';
}

function normalizeChannelStatus(value: string): SocialChannelStatus {
  if (value === 'expired' || value === 'disconnected') return value;
  return 'connected';
}

export function mapSocialChannelRow(
  row: typeof socialChannels.$inferSelect,
  clientName?: string | null,
): SocialChannelDTO {
  return {
    id: row.id,
    platform: normalizePlatform(row.platform),
    externalAccountId: row.externalAccountId,
    clientId: row.clientId,
    ...(clientName !== undefined ? { clientName } : {}),
    displayName: row.displayName,
    handle: row.handle,
    avatarUrl: row.avatarUrl,
    followersCount: row.followersCount,
    totalViewsCount: row.totalViewsCount,
    mediaCount: row.mediaCount,
    status: normalizeChannelStatus(row.status),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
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
  if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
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

export function assertSafePublicHttpsUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid media URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Media URL must use https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Media URL must not contain credentials');
  }

  const unbracketed = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !unbracketed ||
    unbracketed === 'localhost' ||
    unbracketed.endsWith('.localhost') ||
    unbracketed.endsWith('.local') ||
    unbracketed.endsWith('.internal')
  ) {
    throw new Error('Media URL hostname is not allowed');
  }

  if (unbracketed.includes(':')) {
    if (isPrivateOrReservedIpv6(unbracketed)) {
      throw new Error('Media URL points to a private or reserved IPv6 address');
    }
  } else if (/^\d{1,3}(\.\d{1,3}){3}$/.test(unbracketed)) {
    if (isPrivateOrReservedIpv4(unbracketed)) {
      throw new Error('Media URL points to a private or reserved IPv4 address');
    }
  }

  return parsed;
}

async function fetchSafeHttpsBytes(
  initialUrl: string,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  let currentUrl = assertSafePublicHttpsUrl(initialUrl).toString();
  let response: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error('Media URL returned redirect without Location header');
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error('Media URL exceeded maximum redirect limit');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertSafePublicHttpsUrl(nextUrl).toString();
      continue;
    }

    response = res;
    break;
  }

  if (!response) {
    throw new Error('Failed to fetch media URL');
  }
  if (!response.ok) {
    throw new Error(`Failed to fetch media URL (HTTP ${response.status})`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredSize = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
      throw new Error(
        `Video exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB server-side upload limit. Use direct browser upload instead.`,
      );
    }
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(
        `Video exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB server-side upload limit.`,
      );
    }
    return {
      bytes: buf,
      contentType: response.headers.get('content-type')?.split(';')[0]?.trim() || 'video/mp4',
    };
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(
        `Video exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB server-side upload limit. Use direct browser upload instead.`,
      );
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    bytes: merged,
    contentType: response.headers.get('content-type')?.split(';')[0]?.trim() || 'video/mp4',
  };
}

export function getYouTubeOAuthRedirectUri(env: Env): string {
  if (env.YOUTUBE_OAUTH_REDIRECT_URI?.trim()) {
    return env.YOUTUBE_OAUTH_REDIRECT_URI.trim();
  }
  const base = (env.APP_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
  return `${base}/api/oauth/youtube/callback`;
}

export function isYouTubeOAuthConfigured(env: Env): boolean {
  return Boolean(
    getYouTubeClientId(env) &&
      getYouTubeClientSecret(env) &&
      env.OAUTH_ENCRYPTION_KEY?.trim(),
  );
}

export async function buildYouTubeOAuthUrl(
  env: Env,
): Promise<{ url: string; state: string; verifier: string }> {
  const clientId = getYouTubeClientId(env);
  if (!clientId) {
    throw new Error('YOUTUBE_OAUTH_CLIENT_ID (or GOOGLE_OAUTH_CLIENT_ID) is not configured');
  }
  if (!getYouTubeClientSecret(env)) {
    throw new Error(
      'YOUTUBE_OAUTH_CLIENT_SECRET (or GOOGLE_OAUTH_CLIENT_SECRET) is not configured',
    );
  }
  if (!env.OAUTH_ENCRYPTION_KEY?.trim()) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const state = generateShareToken(24);
  const { verifier, challenge } = await generatePkcePair();
  const redirectUri = getYouTubeOAuthRedirectUri(env);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_OAUTH_SCOPES.join(' '),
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

function mapYouTubeChannelItem(item: YouTubeChannelItem): DiscoveredYouTubeChannel | null {
  const id = item.id?.trim();
  if (!id) return null;
  const displayName = item.snippet?.title?.trim() || 'YouTube Channel';
  const rawHandle = item.snippet?.customUrl?.trim() || null;
  const handle = rawHandle
    ? rawHandle.startsWith('@')
      ? rawHandle
      : `@${rawHandle}`
    : null;
  return {
    externalAccountId: id,
    displayName,
    handle,
    avatarUrl: pickThumbnail(item.snippet?.thumbnails),
    followersCount: toCount(item.statistics?.subscriberCount),
    totalViewsCount: toCount(item.statistics?.viewCount),
    mediaCount: toCount(item.statistics?.videoCount),
    uploadsPlaylistId: item.contentDetails?.relatedPlaylists?.uploads ?? null,
  };
}

async function fetchYouTubeChannels(
  accessToken: string,
  filterParam: 'mine' | 'managedByMe',
): Promise<DiscoveredYouTubeChannel[]> {
  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.searchParams.set('part', 'snippet,statistics,contentDetails');
  url.searchParams.set(filterParam, 'true');
  url.searchParams.set('maxResults', '50');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  let data: YouTubeChannelsListResponse = {};
  try {
    data = (await res.json()) as YouTubeChannelsListResponse;
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new Error(
      `YouTube channels fetch failed: ${data.error?.message || `HTTP ${res.status}`}`,
    );
  }

  const out: DiscoveredYouTubeChannel[] = [];
  for (const item of data.items ?? []) {
    const mapped = mapYouTubeChannelItem(item);
    if (mapped) out.push(mapped);
  }
  return out;
}

export async function discoverYouTubeChannelsFromCode(
  env: Env,
  params: { code: string; verifier: string },
): Promise<DiscoveredYouTubeResult> {
  const clientId = getYouTubeClientId(env);
  const clientSecret = getYouTubeClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new Error('YouTube OAuth client credentials are not configured');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: params.code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: getYouTubeOAuthRedirectUri(env),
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
      `YouTube token exchange failed: ${tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`}`,
    );
  }

  const accessToken = tokenData.access_token;
  const refreshToken = tokenData.refresh_token ?? null;
  const expiresInSec = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : 3600;
  const expiresAt = new Date(Date.now() + expiresInSec * 1000);

  let accountEmail: string | null = null;
  try {
    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (userRes.ok) {
      const userData = (await userRes.json()) as GoogleUserInfoResponse;
      accountEmail = userData.email ?? null;
    }
  } catch {
    accountEmail = null;
  }

  let channels = await fetchYouTubeChannels(accessToken, 'mine');
  if (channels.length === 0) {
    try {
      channels = await fetchYouTubeChannels(accessToken, 'managedByMe');
    } catch {
      // managedByMe requires content owner access; leave empty if not eligible
      channels = [];
    }
  }

  return {
    accessToken,
    refreshToken,
    expiresAt,
    accountEmail,
    channels,
  };
}

export async function getValidYouTubeChannelToken(
  db: Database,
  env: Env,
  channelId: string,
): Promise<{ accessToken: string; channel: typeof socialChannels.$inferSelect }> {
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const [channel] = await db
    .select()
    .from(socialChannels)
    .where(eq(socialChannels.id, channelId))
    .limit(1);

  if (!channel || channel.platform !== 'youtube') {
    throw new Error('YouTube channel not found');
  }

  if (channel.status === 'disconnected') {
    throw new Error('YouTube channel is disconnected');
  }

  const nowPlusBuffer = Date.now() + 60_000;
  if (channel.tokenExpiresAt && channel.tokenExpiresAt.getTime() > nowPlusBuffer) {
    const accessToken = await decryptSecret(channel.encryptedAccessToken, masterKey);
    return { accessToken, channel };
  }

  if (!channel.encryptedRefreshToken) {
    await db
      .update(socialChannels)
      .set({ status: 'expired', updatedAt: new Date() })
      .where(eq(socialChannels.id, channel.id));
    throw new Error('YouTube channel token expired and no refresh token is available');
  }

  const clientId = getYouTubeClientId(env);
  const clientSecret = getYouTubeClientSecret(env);
  if (!clientId || !clientSecret) {
    throw new Error('YouTube OAuth client credentials are missing');
  }

  const refreshToken = await decryptSecret(channel.encryptedRefreshToken, masterKey);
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
    if (tokenData.error === 'invalid_grant') {
      await db
        .update(socialChannels)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(eq(socialChannels.id, channel.id));
    }
    throw new Error(
      `YouTube token refresh failed: ${tokenData.error_description || tokenData.error || `HTTP ${res.status}`}`,
    );
  }

  const encryptedAccessToken = await encryptSecret(tokenData.access_token, masterKey);
  const encryptedRefreshToken = tokenData.refresh_token
    ? await encryptSecret(tokenData.refresh_token, masterKey)
    : channel.encryptedRefreshToken;
  const expiresInSec = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : 3600;
  const tokenExpiresAt = new Date(Date.now() + expiresInSec * 1000);

  const [updated] = await db
    .update(socialChannels)
    .set({
      encryptedAccessToken,
      encryptedRefreshToken,
      tokenExpiresAt,
      status: 'connected',
      updatedAt: new Date(),
    })
    .where(eq(socialChannels.id, channel.id))
    .returning();

  return {
    accessToken: tokenData.access_token,
    channel: updated ?? channel,
  };
}

export async function syncYouTubeChannelStats(
  db: Database,
  env: Env,
  channelId: string,
): Promise<SocialChannelDTO> {
  const { accessToken, channel } = await getValidYouTubeChannelToken(db, env, channelId);

  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.searchParams.set('part', 'snippet,statistics,contentDetails');
  url.searchParams.set('id', channel.externalAccountId);

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  let data: YouTubeChannelsListResponse = {};
  try {
    data = (await res.json()) as YouTubeChannelsListResponse;
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new Error(
      `YouTube channel sync failed: ${data.error?.message || `HTTP ${res.status}`}`,
    );
  }

  const item = data.items?.[0];
  const mapped = item ? mapYouTubeChannelItem(item) : null;
  if (!mapped) {
    throw new Error('YouTube channel was not returned by the API');
  }

  const now = new Date();
  const nextMetadata: Record<string, unknown> = {
    ...channel.metadataJson,
    ...(mapped.uploadsPlaylistId ? { uploadsPlaylistId: mapped.uploadsPlaylistId } : {}),
  };

  const [updated] = await db
    .update(socialChannels)
    .set({
      displayName: mapped.displayName,
      handle: mapped.handle,
      avatarUrl: mapped.avatarUrl,
      followersCount: mapped.followersCount,
      totalViewsCount: mapped.totalViewsCount,
      mediaCount: mapped.mediaCount,
      metadataJson: nextMetadata,
      status: 'connected',
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(socialChannels.id, channel.id))
    .returning();

  const finalRow = updated ?? channel;
  let clientName: string | null = null;
  if (finalRow.clientId) {
    const [client] = await db
      .select({ name: clients.name })
      .from(clients)
      .where(eq(clients.id, finalRow.clientId))
      .limit(1);
    clientName = client?.name ?? null;
  }

  return mapSocialChannelRow(finalRow, clientName);
}

async function resolveUploadsPlaylistId(
  db: Database,
  channel: typeof socialChannels.$inferSelect,
  accessToken: string,
): Promise<string | null> {
  const cached = channel.metadataJson.uploadsPlaylistId;
  if (typeof cached === 'string' && cached.trim().length > 0) {
    return cached.trim();
  }

  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.searchParams.set('part', 'contentDetails');
  url.searchParams.set('id', channel.externalAccountId);

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;

  const data = (await res.json()) as YouTubeChannelsListResponse;
  const uploadsId = data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads?.trim() ?? null;
  if (uploadsId) {
    await db
      .update(socialChannels)
      .set({
        metadataJson: { ...channel.metadataJson, uploadsPlaylistId: uploadsId },
        updatedAt: new Date(),
      })
      .where(eq(socialChannels.id, channel.id));
  }
  return uploadsId;
}

export async function listYouTubeChannelVideos(
  db: Database,
  env: Env,
  channelId: string,
  maxResults = 20,
): Promise<YouTubeVideoDTO[]> {
  const clampedLimit = Math.max(1, Math.min(50, Math.floor(maxResults)));
  const { accessToken, channel } = await getValidYouTubeChannelToken(db, env, channelId);

  const uploadsPlaylistId = await resolveUploadsPlaylistId(db, channel, accessToken);
  if (!uploadsPlaylistId) {
    return [];
  }

  const playlistUrl = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
  playlistUrl.searchParams.set('part', 'contentDetails');
  playlistUrl.searchParams.set('playlistId', uploadsPlaylistId);
  playlistUrl.searchParams.set('maxResults', String(clampedLimit));

  const playlistRes = await fetch(playlistUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  let playlistData: YouTubePlaylistItemsResponse = {};
  try {
    playlistData = (await playlistRes.json()) as YouTubePlaylistItemsResponse;
  } catch {
    playlistData = {};
  }

  if (!playlistRes.ok) {
    if (playlistRes.status === 404) {
      return [];
    }
    throw new Error(
      `YouTube playlistItems fetch failed: ${playlistData.error?.message || `HTTP ${playlistRes.status}`}`,
    );
  }

  const videoIds: string[] = [];
  for (const item of playlistData.items ?? []) {
    const id = item.contentDetails?.videoId?.trim();
    if (id) videoIds.push(id);
  }
  if (videoIds.length === 0) {
    return [];
  }

  const videosUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
  videosUrl.searchParams.set('part', 'snippet,statistics,status,contentDetails');
  videosUrl.searchParams.set('id', videoIds.join(','));

  const videosRes = await fetch(videosUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  let videosData: YouTubeVideosListResponse = {};
  try {
    videosData = (await videosRes.json()) as YouTubeVideosListResponse;
  } catch {
    videosData = {};
  }

  if (!videosRes.ok) {
    throw new Error(
      `YouTube videos fetch failed: ${videosData.error?.message || `HTTP ${videosRes.status}`}`,
    );
  }

  const out: YouTubeVideoDTO[] = [];
  for (const video of videosData.items ?? []) {
    const id = video.id?.trim();
    if (!id) continue;
    out.push({
      id,
      title: video.snippet?.title?.trim() || 'Untitled video',
      description: video.snippet?.description ?? '',
      publishedAt: video.snippet?.publishedAt ?? new Date().toISOString(),
      thumbnailUrl: pickThumbnail(video.snippet?.thumbnails),
      url: `https://www.youtube.com/watch?v=${id}`,
      privacyStatus: video.status?.privacyStatus ?? 'public',
      viewCount: toCount(video.statistics?.viewCount),
      likeCount: toCount(video.statistics?.likeCount),
      commentCount: toCount(video.statistics?.commentCount),
      duration: video.contentDetails?.duration ?? null,
    });
  }

  return out;
}

export interface InitiateYouTubeResumableUploadParams {
  channelId: string;
  title: string;
  description?: string;
  tags?: string[];
  privacyStatus?: YouTubePrivacyStatus;
  contentType: string;
  contentLength: number;
  origin?: string;
}

export async function initiateYouTubeResumableUpload(
  db: Database,
  env: Env,
  params: InitiateYouTubeResumableUploadParams,
): Promise<{ uploadUrl: string }> {
  const { accessToken } = await getValidYouTubeChannelToken(db, env, params.channelId);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Upload-Content-Type': params.contentType,
    'X-Upload-Content-Length': String(params.contentLength),
  };

  if (params.origin?.trim()) {
    headers.Origin = params.origin.trim();
  }

  const res = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        snippet: {
          title: params.title.slice(0, 100),
          description: params.description ?? '',
          tags: params.tags && params.tags.length > 0 ? params.tags : undefined,
        },
        status: {
          privacyStatus: params.privacyStatus ?? 'public',
        },
      }),
    },
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `Failed to initiate YouTube resumable upload (HTTP ${res.status}): ${errText.slice(0, 300)}`,
    );
  }

  const uploadUrl = res.headers.get('location')?.trim();
  if (!uploadUrl) {
    throw new Error('YouTube did not return a resumable upload Location URL');
  }

  return { uploadUrl };
}

export interface UploadYouTubeVideoFromUrlParams {
  channelId: string;
  videoUrl: string;
  title: string;
  description?: string;
  tags?: string[];
  privacyStatus?: YouTubePrivacyStatus;
}

export async function uploadYouTubeVideoFromUrl(
  db: Database,
  env: Env,
  params: UploadYouTubeVideoFromUrlParams,
): Promise<{ externalId: string; externalUrl: string }> {
  assertSafePublicHttpsUrl(params.videoUrl);
  const { bytes, contentType } = await fetchSafeHttpsBytes(
    params.videoUrl,
    MAX_SERVER_VIDEO_BYTES,
  );

  const { uploadUrl } = await initiateYouTubeResumableUpload(db, env, {
    channelId: params.channelId,
    title: params.title,
    description: params.description,
    tags: params.tags,
    privacyStatus: params.privacyStatus,
    contentType,
    contentLength: bytes.byteLength,
  });

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength),
    },
    body: bytes as BodyInit,
  });

  let data: YouTubeUploadResponse = {};
  try {
    data = (await putRes.json()) as YouTubeUploadResponse;
  } catch {
    data = {};
  }

  if (!putRes.ok || !data.id) {
    throw new Error(
      `YouTube video upload failed: ${data.error?.message || `HTTP ${putRes.status}`}`,
    );
  }

  return {
    externalId: data.id,
    externalUrl: `https://www.youtube.com/watch?v=${data.id}`,
  };
}
