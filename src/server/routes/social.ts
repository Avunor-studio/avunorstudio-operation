import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type {
  PendingSocialChannelDTO,
  SocialChannelDTO,
  SocialMediaType,
  SocialPlatform,
  SocialPostDTO,
  SocialPostStatus,
  YouTubePrivacyStatus,
} from '../../shared/types.js';
import { mapSocialPostRow, publishPostRecord } from '../cron/publish-social.js';
import type { Database } from '../db/client.js';
import { clients, projects, socialChannels, socialPosts } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { decryptSecret, encryptSecret, timingSafeEqual } from '../lib/crypto.js';
import { getClientIp, isUuid, requirePermission } from '../middleware/auth.js';
import {
  buildInstagramOAuthUrl,
  discoverInstagramChannelsFromCode,
  isInstagramOAuthConfigured,
  listInstagramChannelMedia,
  syncInstagramChannelStats,
} from '../services/instagram.js';
import {
  buildYouTubeOAuthUrl,
  discoverYouTubeChannelsFromCode,
  initiateYouTubeResumableUpload,
  isYouTubeOAuthConfigured,
  listYouTubeChannelVideos,
  mapSocialChannelRow,
  syncYouTubeChannelStats,
} from '../services/youtube.js';

const SOCIAL_OAUTH_COOKIE = 'avunor_social_oauth';
const PENDING_SOCIAL_COOKIE = 'avunor_pending_social';
const DEV_COOKIE_KEY = 'dev-social-oauth-cookie-key';
const OAUTH_COOKIE_TTL_SEC = 600;
const PENDING_COOKIE_TTL_SEC = 600;
const MAX_DIRECT_MEDIA_BYTES = 500 * 1024 * 1024; // 500 MB

const ALLOWED_MEDIA_CONTENT_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'image/jpeg',
  'image/png',
] as const;

interface SocialOAuthStateCookie {
  platform: SocialPlatform;
  state: string;
  verifier?: string;
  memberId: string;
  clientId?: string | null;
}

interface PendingChannelPayload {
  externalAccountId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  followersCount: number;
  totalViewsCount: number;
  mediaCount: number;
  uploadsPlaylistId?: string | null;
  pageId?: string;
  pageName?: string;
}

interface PendingSocialCookie {
  platform: SocialPlatform;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  accountEmail?: string | null;
  memberId: string;
  clientId: string | null;
  channels: PendingChannelPayload[];
}

const patchChannelSchema = z.object({
  clientId: z.string().uuid().nullable(),
});

const confirmPendingSchema = z.object({
  externalAccountIds: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  clientId: z.string().uuid().nullable().optional(),
});

const youtubeUploadSessionSchema = z.object({
  channelId: z.string().uuid(),
  title: z.string().trim().min(1).max(100),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  privacyStatus: z.enum(['public', 'unlisted', 'private']).optional(),
  contentType: z.string().trim().min(1).max(120),
  contentLength: z.number().int().positive(),
  mediaType: z.enum(['video', 'short']).optional(),
  clientId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
});

const youtubeUploadCompleteSchema = z.object({
  postId: z.string().uuid(),
  externalId: z.string().trim().min(1).max(120),
  externalUrl: z.string().trim().url().max(500).optional(),
});

const createPostsSchema = z.object({
  channelIds: z.array(z.string().uuid()).min(1).max(25),
  title: z.string().trim().min(1).max(200),
  caption: z.string().max(5000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  privacyStatus: z.enum(['public', 'unlisted', 'private']).optional(),
  shareToFeed: z.boolean().optional(),
  mediaUrl: z.string().trim().url().max(2000).nullable().optional(),
  mediaType: z.enum(['video', 'short', 'reel', 'post']).optional(),
  mode: z.enum(['draft', 'schedule', 'publish_now']),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  clientId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
});

const patchPostSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  caption: z.string().max(5000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  privacyStatus: z.enum(['public', 'unlisted', 'private']).optional(),
  shareToFeed: z.boolean().optional(),
  mediaUrl: z.string().trim().url().max(2000).nullable().optional(),
  mediaType: z.enum(['video', 'short', 'reel', 'post']).optional(),
  status: z.enum(['draft', 'scheduled']).optional(),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  clientId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
});

function getCookieEncryptionKey(env: Env): string {
  return env.OAUTH_ENCRYPTION_KEY?.trim() || DEV_COOKIE_KEY;
}

function isSecureCookieRequest(c: Context<AppEnv>): boolean {
  const proto = c.req.header('x-forwarded-proto');
  if (proto) {
    return proto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  if (c.req.url.startsWith('https://')) return true;
  return c.env.APP_URL?.trim().startsWith('https://') ?? false;
}

function readEncryptedCookieRaw(c: Context<AppEnv>, name: string): string | undefined {
  const raw = getCookie(c, name);
  if (!raw) return undefined;
  try {
    return raw.includes('%') ? decodeURIComponent(raw) : raw;
  } catch {
    return raw;
  }
}

function buildSocialRedirectUrl(env: Env, query: string): string {
  const base = env.APP_URL?.trim().replace(/\/+$/, '');
  return base ? `${base}/social${query}` : `/social${query}`;
}

function getMcpEndpointUrl(env: Env, requestUrl: string): string {
  const configuredBase = env.APP_URL?.trim().replace(/\/+$/, '');
  if (configuredBase) {
    return `${configuredBase}/api/mcp`;
  }
  try {
    const parsed = new URL(requestUrl);
    return `${parsed.origin}/api/mcp`;
  } catch {
    return '/api/mcp';
  }
}

async function listChannelsWithClients(db: Database): Promise<SocialChannelDTO[]> {
  const rows = await db
    .select({
      channel: socialChannels,
      clientName: clients.name,
    })
    .from(socialChannels)
    .leftJoin(clients, eq(socialChannels.clientId, clients.id))
    .orderBy(desc(socialChannels.createdAt));

  return rows.map((row) => mapSocialChannelRow(row.channel, row.clientName ?? null));
}

async function listPostsWithChannels(
  db: Database,
  filters?: {
    channelId?: string;
    platform?: SocialPlatform;
    status?: SocialPostStatus;
  },
): Promise<SocialPostDTO[]> {
  const conditions: SQL[] = [];
  if (filters?.channelId) conditions.push(eq(socialPosts.channelId, filters.channelId));
  if (filters?.platform) conditions.push(eq(socialPosts.platform, filters.platform));
  if (filters?.status) conditions.push(eq(socialPosts.status, filters.status));

  const query = db
    .select({
      post: socialPosts,
      channelDisplayName: socialChannels.displayName,
      channelHandle: socialChannels.handle,
    })
    .from(socialPosts)
    .leftJoin(socialChannels, eq(socialPosts.channelId, socialChannels.id));

  const rows =
    conditions.length > 0
      ? await query.where(and(...conditions)).orderBy(desc(socialPosts.createdAt)).limit(200)
      : await query.orderBy(desc(socialPosts.createdAt)).limit(200);

  return rows.map((row) =>
    mapSocialPostRow(
      row.post,
      row.channelDisplayName !== null
        ? { displayName: row.channelDisplayName, handle: row.channelHandle }
        : null,
    ),
  );
}

async function upsertSocialChannel(
  db: Database,
  env: Env,
  params: {
    platform: SocialPlatform;
    accessToken: string;
    refreshToken: string | null;
    expiresAt: Date;
    accountEmail?: string | null;
    memberId: string;
    clientId: string | null;
    channel: PendingChannelPayload;
  },
): Promise<SocialChannelDTO> {
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const encryptedAccessToken = await encryptSecret(params.accessToken, masterKey);
  const encryptedRefreshToken = params.refreshToken
    ? await encryptSecret(params.refreshToken, masterKey)
    : null;
  const now = new Date();

  const [existing] = await db
    .select()
    .from(socialChannels)
    .where(
      and(
        eq(socialChannels.platform, params.platform),
        eq(socialChannels.externalAccountId, params.channel.externalAccountId),
      ),
    )
    .limit(1);

  const metadata: Record<string, unknown> = {
    ...(existing?.metadataJson ?? {}),
    ...(params.accountEmail ? { accountEmail: params.accountEmail } : {}),
    ...(params.channel.uploadsPlaylistId
      ? { uploadsPlaylistId: params.channel.uploadsPlaylistId }
      : {}),
    ...(params.channel.pageId ? { pageId: params.channel.pageId } : {}),
    ...(params.channel.pageName ? { pageName: params.channel.pageName } : {}),
  };

  let saved: typeof socialChannels.$inferSelect | undefined;
  if (existing) {
    const [updated] = await db
      .update(socialChannels)
      .set({
        clientId: params.clientId ?? existing.clientId,
        displayName: params.channel.displayName,
        handle: params.channel.handle,
        avatarUrl: params.channel.avatarUrl,
        followersCount: params.channel.followersCount,
        totalViewsCount: params.channel.totalViewsCount,
        mediaCount: params.channel.mediaCount,
        encryptedAccessToken,
        encryptedRefreshToken: encryptedRefreshToken ?? existing.encryptedRefreshToken,
        tokenExpiresAt: params.expiresAt,
        status: 'connected',
        metadataJson: metadata,
        connectedBy: params.memberId,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(socialChannels.id, existing.id))
      .returning();
    saved = updated;
  } else {
    const [inserted] = await db
      .insert(socialChannels)
      .values({
        platform: params.platform,
        externalAccountId: params.channel.externalAccountId,
        clientId: params.clientId,
        displayName: params.channel.displayName,
        handle: params.channel.handle,
        avatarUrl: params.channel.avatarUrl,
        followersCount: params.channel.followersCount,
        totalViewsCount: params.channel.totalViewsCount,
        mediaCount: params.channel.mediaCount,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt: params.expiresAt,
        status: 'connected',
        metadataJson: metadata,
        connectedBy: params.memberId,
        lastSyncedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    saved = inserted;
  }

  if (!saved) {
    throw new Error('Failed to save social channel');
  }

  let clientName: string | null = null;
  if (saved.clientId) {
    const [client] = await db
      .select({ name: clients.name })
      .from(clients)
      .where(eq(clients.id, saved.clientId))
      .limit(1);
    clientName = client?.name ?? null;
  }

  return mapSocialChannelRow(saved, clientName);
}

async function handleOAuthCallback(c: Context<AppEnv>, platform: SocialPlatform) {
  const db = c.get('db');
  const code = c.req.query('code');
  const state = c.req.query('state');
  const oauthError = c.req.query('error');

  const rawCookie = readEncryptedCookieRaw(c, SOCIAL_OAUTH_COOKIE);
  deleteCookie(c, SOCIAL_OAUTH_COOKIE, { path: '/' });

  if (oauthError) {
    return c.redirect(
      buildSocialRedirectUrl(c.env, `?error=${encodeURIComponent(oauthError)}`),
    );
  }

  if (!code || !state || !rawCookie) {
    return c.redirect(buildSocialRedirectUrl(c.env, '?error=missing_state'));
  }

  let stored: SocialOAuthStateCookie;
  try {
    const decrypted = await decryptSecret(rawCookie, getCookieEncryptionKey(c.env));
    const parsed = JSON.parse(decrypted) as Partial<SocialOAuthStateCookie>;
    if (
      parsed.platform !== platform ||
      typeof parsed.state !== 'string' ||
      typeof parsed.memberId !== 'string'
    ) {
      throw new Error('Malformed social OAuth state payload');
    }
    stored = {
      platform,
      state: parsed.state,
      verifier: typeof parsed.verifier === 'string' ? parsed.verifier : undefined,
      memberId: parsed.memberId,
      clientId: typeof parsed.clientId === 'string' ? parsed.clientId : null,
    };
  } catch {
    return c.redirect(buildSocialRedirectUrl(c.env, '?error=invalid_state'));
  }

  if (!timingSafeEqual(stored.state, state)) {
    return c.redirect(buildSocialRedirectUrl(c.env, '?error=state_mismatch'));
  }

  try {
    let pending: PendingSocialCookie;
    if (platform === 'youtube') {
      if (!stored.verifier) {
        return c.redirect(buildSocialRedirectUrl(c.env, '?error=missing_verifier'));
      }
      const discovered = await discoverYouTubeChannelsFromCode(c.env, {
        code,
        verifier: stored.verifier,
      });
      pending = {
        platform: 'youtube',
        accessToken: discovered.accessToken,
        refreshToken: discovered.refreshToken,
        expiresAt: discovered.expiresAt.toISOString(),
        accountEmail: discovered.accountEmail,
        memberId: stored.memberId,
        clientId: stored.clientId ?? null,
        channels: discovered.channels.map((ch) => ({
          externalAccountId: ch.externalAccountId,
          displayName: ch.displayName,
          handle: ch.handle,
          avatarUrl: ch.avatarUrl,
          followersCount: ch.followersCount,
          totalViewsCount: ch.totalViewsCount,
          mediaCount: ch.mediaCount,
          uploadsPlaylistId: ch.uploadsPlaylistId,
        })),
      };
    } else {
      const discovered = await discoverInstagramChannelsFromCode(c.env, { code });
      pending = {
        platform: 'instagram',
        accessToken: discovered.accessToken,
        refreshToken: null,
        expiresAt: discovered.expiresAt.toISOString(),
        memberId: stored.memberId,
        clientId: stored.clientId ?? null,
        channels: discovered.channels.map((ch) => ({
          externalAccountId: ch.externalAccountId,
          displayName: ch.displayName,
          handle: ch.handle,
          avatarUrl: ch.avatarUrl,
          followersCount: ch.followersCount,
          totalViewsCount: 0,
          mediaCount: ch.mediaCount,
          pageId: ch.pageId,
          pageName: ch.pageName,
        })),
      };
    }

    if (pending.channels.length === 0) {
      return c.redirect(buildSocialRedirectUrl(c.env, '?error=no_channels_found'));
    }

    if (pending.channels.length === 1) {
      const single = pending.channels[0];
      if (!single) {
        return c.redirect(buildSocialRedirectUrl(c.env, '?error=no_channels_found'));
      }
      const saved = await upsertSocialChannel(db, c.env, {
        platform: pending.platform,
        accessToken: pending.accessToken,
        refreshToken: pending.refreshToken,
        expiresAt: new Date(pending.expiresAt),
        accountEmail: pending.accountEmail,
        memberId: pending.memberId,
        clientId: pending.clientId,
        channel: single,
      });

      await writeAuditLog(db, {
        actorMemberId: pending.memberId,
        action: 'social_channel.connected',
        entityType: 'social_channel',
        entityId: saved.id,
        summary: `Connected ${saved.platform} channel ${saved.displayName}${saved.handle ? ` (${saved.handle})` : ''}`,
        metadata: { platform: saved.platform, externalAccountId: saved.externalAccountId },
        ipAddress: getClientIp(c),
      });

      return c.redirect(buildSocialRedirectUrl(c.env, '?connected=1'));
    }

    // Multiple channels found: persist encrypted picker cookie for 10 min
    const encryptedPending = await encryptSecret(
      JSON.stringify(pending),
      getCookieEncryptionKey(c.env),
    );
    setCookie(c, PENDING_SOCIAL_COOKIE, encryptedPending, {
      httpOnly: true,
      secure: isSecureCookieRequest(c),
      sameSite: 'Lax',
      path: '/',
      maxAge: PENDING_COOKIE_TTL_SEC,
    });

    return c.redirect(buildSocialRedirectUrl(c.env, '?select_channels=1'));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OAuth callback failed';
    return c.redirect(buildSocialRedirectUrl(c.env, `?error=${encodeURIComponent(message)}`));
  }
}

export const youtubeOAuthCallbackRoute = new Hono<AppEnv>();
youtubeOAuthCallbackRoute.get('/', (c) => handleOAuthCallback(c, 'youtube'));

export const instagramOAuthCallbackRoute = new Hono<AppEnv>();
instagramOAuthCallbackRoute.get('/', (c) => handleOAuthCallback(c, 'instagram'));

export const socialRoutes = new Hono<AppEnv>();

// 1. Overview
socialRoutes.get('/overview', requirePermission('social.view'), async (c) => {
  const db = c.get('db');
  const [channels, posts] = await Promise.all([
    listChannelsWithClients(db),
    listPostsWithChannels(db),
  ]);

  return c.json({
    channels,
    posts,
    config: {
      youtubeConfigured: isYouTubeOAuthConfigured(c.env),
      instagramConfigured: isInstagramOAuthConfigured(c.env),
      mediaUploadConfigured: Boolean(c.env.MEDIA_BLOB_READ_WRITE_TOKEN?.trim()),
      mcpConfigured: Boolean(c.env.MCP_API_TOKEN?.trim()),
      mcpEndpoint: getMcpEndpointUrl(c.env, c.req.url),
    },
  });
});

// 2. Channels CRUD
socialRoutes.get('/channels', requirePermission('social.view'), async (c) => {
  const db = c.get('db');
  const channels = await listChannelsWithClients(db);
  return c.json({ channels });
});

socialRoutes.patch('/channels/:id', requirePermission('social.publish'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid channel ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = patchChannelSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
  }

  const db = c.get('db');
  if (parsed.data.clientId) {
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.id, parsed.data.clientId))
      .limit(1);
    if (!client) {
      return c.json({ error: 'Client not found' }, 404);
    }
  }

  const [updated] = await db
    .update(socialChannels)
    .set({ clientId: parsed.data.clientId, updatedAt: new Date() })
    .where(eq(socialChannels.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Social channel not found' }, 404);
  }

  let clientName: string | null = null;
  if (updated.clientId) {
    const [client] = await db
      .select({ name: clients.name })
      .from(clients)
      .where(eq(clients.id, updated.clientId))
      .limit(1);
    clientName = client?.name ?? null;
  }

  const auth = c.get('auth');
  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'social_channel.updated',
    entityType: 'social_channel',
    entityId: updated.id,
    summary: `Updated client link for ${updated.platform} channel ${updated.displayName}`,
    metadata: { clientId: updated.clientId },
    ipAddress: getClientIp(c),
  });

  return c.json({ channel: mapSocialChannelRow(updated, clientName) });
});

socialRoutes.delete('/channels/:id', requirePermission('social.publish'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid channel ID' }, 400);
  }

  const db = c.get('db');
  const [deleted] = await db
    .delete(socialChannels)
    .where(eq(socialChannels.id, id))
    .returning();

  if (!deleted) {
    return c.json({ error: 'Social channel not found' }, 404);
  }

  const auth = c.get('auth');
  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'social_channel.disconnected',
    entityType: 'social_channel',
    entityId: deleted.id,
    summary: `Removed ${deleted.platform} channel ${deleted.displayName}`,
    metadata: { platform: deleted.platform, externalAccountId: deleted.externalAccountId },
    ipAddress: getClientIp(c),
  });

  return c.json({ ok: true, id: deleted.id });
});

// 3. OAuth Connect Initiation
socialRoutes.get('/connect/youtube', requirePermission('social.publish'), async (c) => {
  if (!isYouTubeOAuthConfigured(c.env)) {
    return c.json(
      {
        error:
          'YouTube OAuth is not configured. Set YOUTUBE_OAUTH_CLIENT_ID (or GOOGLE_OAUTH_CLIENT_ID), secret, and OAUTH_ENCRYPTION_KEY.',
      },
      503,
    );
  }

  const clientIdParam = c.req.query('clientId')?.trim() || null;
  if (clientIdParam && !isUuid(clientIdParam)) {
    return c.json({ error: 'Invalid clientId query parameter' }, 400);
  }

  const auth = c.get('auth');
  const { url, state, verifier } = await buildYouTubeOAuthUrl(c.env);
  const payload: SocialOAuthStateCookie = {
    platform: 'youtube',
    state,
    verifier,
    memberId: auth.member.id,
    clientId: clientIdParam,
  };

  const encrypted = await encryptSecret(JSON.stringify(payload), getCookieEncryptionKey(c.env));
  setCookie(c, SOCIAL_OAUTH_COOKIE, encrypted, {
    httpOnly: true,
    secure: isSecureCookieRequest(c),
    sameSite: 'Lax',
    path: '/',
    maxAge: OAUTH_COOKIE_TTL_SEC,
  });

  return c.json({ url });
});

socialRoutes.get('/connect/instagram', requirePermission('social.publish'), async (c) => {
  if (!isInstagramOAuthConfigured(c.env)) {
    return c.json(
      {
        error:
          'Instagram OAuth is not configured. Set META_APP_ID, META_APP_SECRET, and OAUTH_ENCRYPTION_KEY.',
      },
      503,
    );
  }

  const clientIdParam = c.req.query('clientId')?.trim() || null;
  if (clientIdParam && !isUuid(clientIdParam)) {
    return c.json({ error: 'Invalid clientId query parameter' }, 400);
  }

  const auth = c.get('auth');
  const { url, state } = await buildInstagramOAuthUrl(c.env);
  const payload: SocialOAuthStateCookie = {
    platform: 'instagram',
    state,
    memberId: auth.member.id,
    clientId: clientIdParam,
  };

  const encrypted = await encryptSecret(JSON.stringify(payload), getCookieEncryptionKey(c.env));
  setCookie(c, SOCIAL_OAUTH_COOKIE, encrypted, {
    httpOnly: true,
    secure: isSecureCookieRequest(c),
    sameSite: 'Lax',
    path: '/',
    maxAge: OAUTH_COOKIE_TTL_SEC,
  });

  return c.json({ url });
});

// 4. Buffer-Style Multi-Channel Picker
socialRoutes.get('/pending-channels', requirePermission('social.publish'), async (c) => {
  const rawCookie = readEncryptedCookieRaw(c, PENDING_SOCIAL_COOKIE);
  if (!rawCookie) {
    return c.json({ platform: null, clientId: null, channels: [] });
  }

  let pending: PendingSocialCookie;
  try {
    const decrypted = await decryptSecret(rawCookie, getCookieEncryptionKey(c.env));
    pending = JSON.parse(decrypted) as PendingSocialCookie;
  } catch {
    deleteCookie(c, PENDING_SOCIAL_COOKIE, { path: '/' });
    return c.json({ error: 'Pending channels session expired. Please reconnect.' }, 400);
  }

  const db = c.get('db');
  const existingRows = await db
    .select({ externalAccountId: socialChannels.externalAccountId })
    .from(socialChannels)
    .where(eq(socialChannels.platform, pending.platform));
  const existingSet = new Set(existingRows.map((r) => r.externalAccountId));

  const channels: PendingSocialChannelDTO[] = pending.channels.map((ch) => ({
    platform: pending.platform,
    externalAccountId: ch.externalAccountId,
    displayName: ch.displayName,
    handle: ch.handle,
    avatarUrl: ch.avatarUrl,
    followersCount: ch.followersCount,
    totalViewsCount: ch.totalViewsCount,
    mediaCount: ch.mediaCount,
    alreadyConnected: existingSet.has(ch.externalAccountId),
  }));

  return c.json({
    platform: pending.platform,
    clientId: pending.clientId,
    channels,
  });
});

socialRoutes.post('/pending-channels/confirm', requirePermission('social.publish'), async (c) => {
  const rawCookie = readEncryptedCookieRaw(c, PENDING_SOCIAL_COOKIE);
  if (!rawCookie) {
    return c.json({ error: 'No pending social channels found or session expired' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = confirmPendingSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
  }

  let pending: PendingSocialCookie;
  try {
    const decrypted = await decryptSecret(rawCookie, getCookieEncryptionKey(c.env));
    pending = JSON.parse(decrypted) as PendingSocialCookie;
  } catch {
    deleteCookie(c, PENDING_SOCIAL_COOKIE, { path: '/' });
    return c.json({ error: 'Invalid or expired pending channels session' }, 400);
  }

  const db = c.get('db');
  const resolvedClientId =
    parsed.data.clientId !== undefined ? parsed.data.clientId : pending.clientId;
  if (resolvedClientId) {
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.id, resolvedClientId))
      .limit(1);
    if (!client) {
      return c.json({ error: 'Client not found' }, 404);
    }
  }

  const selectedIds = new Set(parsed.data.externalAccountIds);
  const selectedChannels = pending.channels.filter((ch) =>
    selectedIds.has(ch.externalAccountId),
  );

  if (selectedChannels.length === 0) {
    return c.json({ error: 'None of the selected channels match the pending OAuth session' }, 400);
  }

  const auth = c.get('auth');
  const savedChannels: SocialChannelDTO[] = [];
  for (const ch of selectedChannels) {
    const saved = await upsertSocialChannel(db, c.env, {
      platform: pending.platform,
      accessToken: pending.accessToken,
      refreshToken: pending.refreshToken,
      expiresAt: new Date(pending.expiresAt),
      accountEmail: pending.accountEmail,
      memberId: auth.member.id,
      clientId: resolvedClientId,
      channel: ch,
    });
    savedChannels.push(saved);
  }

  deleteCookie(c, PENDING_SOCIAL_COOKIE, { path: '/' });

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'social_channel.connected_batch',
    entityType: 'social_channel',
    summary: `Connected ${savedChannels.length} ${pending.platform} channel(s)`,
    metadata: {
      platform: pending.platform,
      channelIds: savedChannels.map((ch) => ch.id),
      handles: savedChannels.map((ch) => ch.handle ?? ch.displayName),
    },
    ipAddress: getClientIp(c),
  });

  return c.json({ channels: savedChannels });
});

// 5. Channel Videos / Media & Sync
socialRoutes.get('/channels/:id/videos', requirePermission('social.view'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid channel ID' }, 400);
  }

  const limitParam = Number.parseInt(c.req.query('limit') ?? '20', 10);
  const limit = Number.isFinite(limitParam) ? Math.max(1, Math.min(50, limitParam)) : 20;

  const db = c.get('db');
  const [channel] = await db
    .select()
    .from(socialChannels)
    .where(eq(socialChannels.id, id))
    .limit(1);

  if (!channel) {
    return c.json({ error: 'Social channel not found' }, 404);
  }

  try {
    if (channel.platform === 'youtube') {
      const videos = await listYouTubeChannelVideos(db, c.env, channel.id, limit);
      await syncYouTubeChannelStats(db, c.env, channel.id).catch(() => null);
      return c.json({ platform: 'youtube' as const, videos });
    }

    const media = await listInstagramChannelMedia(db, c.env, channel.id, limit);
    await syncInstagramChannelStats(db, c.env, channel.id).catch(() => null);
    return c.json({ platform: 'instagram' as const, media });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to fetch channel media' },
      502,
    );
  }
});

socialRoutes.post('/channels/:id/sync', requirePermission('social.view'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid channel ID' }, 400);
  }

  const db = c.get('db');
  const [channel] = await db
    .select({ id: socialChannels.id, platform: socialChannels.platform })
    .from(socialChannels)
    .where(eq(socialChannels.id, id))
    .limit(1);

  if (!channel) {
    return c.json({ error: 'Social channel not found' }, 404);
  }

  try {
    const synced =
      channel.platform === 'youtube'
        ? await syncYouTubeChannelStats(db, c.env, channel.id)
        : await syncInstagramChannelStats(db, c.env, channel.id);
    return c.json({ channel: synced });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to sync channel stats' },
      502,
    );
  }
});

// 6. Direct Large Media Upload Token (@vercel/blob/client)
socialRoutes.post('/media-upload-token', requirePermission('social.publish'), async (c) => {
  const blobToken = c.env.MEDIA_BLOB_READ_WRITE_TOKEN?.trim();
  if (!blobToken) {
    return c.json(
      {
        error:
          'MEDIA_BLOB_READ_WRITE_TOKEN is not configured yet. Connect a Vercel Blob store and set MEDIA_BLOB_READ_WRITE_TOKEN to enable direct uploads up to 500 MB.',
      },
      503,
    );
  }

  let body: HandleUploadBody;
  try {
    body = (await c.req.json()) as HandleUploadBody;
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  try {
    const result = await handleUpload({
      request: c.req.raw,
      body,
      token: blobToken,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: [...ALLOWED_MEDIA_CONTENT_TYPES],
        maximumSizeInBytes: MAX_DIRECT_MEDIA_BYTES,
        addRandomSuffix: true,
      }),
      onUploadCompleted: async () => {
        // Post metadata is recorded explicitly by the composer after upload completes.
      },
    });
    return c.json(result);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to generate media upload token' },
      400,
    );
  }
});

// 7. Direct Browser -> YouTube Resumable Upload
socialRoutes.post('/youtube/upload-session', requirePermission('social.publish'), async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = youtubeUploadSessionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
  }

  const db = c.get('db');
  const [channel] = await db
    .select()
    .from(socialChannels)
    .where(eq(socialChannels.id, parsed.data.channelId))
    .limit(1);

  if (!channel || channel.platform !== 'youtube') {
    return c.json({ error: 'YouTube channel not found' }, 404);
  }

  const origin = c.req.header('origin') ?? undefined;
  let uploadUrl: string;
  try {
    const session = await initiateYouTubeResumableUpload(db, c.env, {
      channelId: channel.id,
      title: parsed.data.title,
      description: parsed.data.description,
      tags: parsed.data.tags,
      privacyStatus: parsed.data.privacyStatus,
      contentType: parsed.data.contentType,
      contentLength: parsed.data.contentLength,
      origin,
    });
    uploadUrl = session.uploadUrl;
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : 'Failed to create YouTube upload session' },
      502,
    );
  }

  const auth = c.get('auth');
  const [created] = await db
    .insert(socialPosts)
    .values({
      channelId: channel.id,
      clientId: parsed.data.clientId ?? channel.clientId,
      projectId: parsed.data.projectId ?? null,
      platform: 'youtube',
      mediaType: parsed.data.mediaType ?? 'video',
      title: parsed.data.title,
      caption: parsed.data.description ?? null,
      tagsJson: parsed.data.tags ?? [],
      privacyStatus: parsed.data.privacyStatus ?? 'public',
      shareToFeed: true,
      status: 'uploading',
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create upload record' }, 500);
  }

  return c.json(
    {
      post: mapSocialPostRow(created, channel),
      uploadUrl,
    },
    201,
  );
});

socialRoutes.post('/youtube/upload-complete', requirePermission('social.publish'), async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = youtubeUploadCompleteSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
  }

  const db = c.get('db');
  const [existing] = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.id, parsed.data.postId))
    .limit(1);

  if (!existing || existing.platform !== 'youtube') {
    return c.json({ error: 'YouTube upload post not found' }, 404);
  }

  const externalUrl =
    parsed.data.externalUrl ?? `https://www.youtube.com/watch?v=${parsed.data.externalId}`;
  const now = new Date();

  const [updated] = await db
    .update(socialPosts)
    .set({
      status: 'published',
      externalId: parsed.data.externalId,
      externalUrl,
      publishedAt: now,
      errorMessage: null,
      updatedAt: now,
    })
    .where(eq(socialPosts.id, existing.id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to finalize YouTube upload' }, 500);
  }

  let channel: { displayName: string; handle: string | null } | null = null;
  if (updated.channelId) {
    const [found] = await db
      .select({ displayName: socialChannels.displayName, handle: socialChannels.handle })
      .from(socialChannels)
      .where(eq(socialChannels.id, updated.channelId))
      .limit(1);
    channel = found ?? null;
  }

  const auth = c.get('auth');
  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'social_post.published',
    entityType: 'social_post',
    entityId: updated.id,
    summary: `Published YouTube video "${updated.title}"`,
    metadata: { externalId: parsed.data.externalId, externalUrl },
    ipAddress: getClientIp(c),
  });

  return c.json({ post: mapSocialPostRow(updated, channel) });
});

// 8. Buffer-Style Multi-Channel Posts & Queue
socialRoutes.get('/posts', requirePermission('social.view'), async (c) => {
  const channelIdParam = c.req.query('channelId')?.trim();
  const platformParam = c.req.query('platform')?.trim();
  const statusParam = c.req.query('status')?.trim();

  if (channelIdParam && !isUuid(channelIdParam)) {
    return c.json({ error: 'Invalid channelId query parameter' }, 400);
  }

  const platform: SocialPlatform | undefined =
    platformParam === 'youtube' || platformParam === 'instagram' ? platformParam : undefined;
  const status: SocialPostStatus | undefined =
    statusParam === 'draft' ||
    statusParam === 'scheduled' ||
    statusParam === 'publishing' ||
    statusParam === 'uploading' ||
    statusParam === 'published' ||
    statusParam === 'failed'
      ? statusParam
      : undefined;

  const db = c.get('db');
  const posts = await listPostsWithChannels(db, {
    channelId: channelIdParam || undefined,
    platform,
    status,
  });

  return c.json({ posts });
});

socialRoutes.post('/posts', requirePermission('social.publish'), async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createPostsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
  }

  const data = parsed.data;
  if (data.mode === 'schedule' && !data.scheduledFor) {
    return c.json({ error: 'scheduledFor is required when mode is "schedule"' }, 400);
  }
  if (data.mode === 'publish_now' && !data.mediaUrl) {
    return c.json({ error: 'mediaUrl is required when mode is "publish_now"' }, 400);
  }

  const db = c.get('db');
  if (data.clientId) {
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.id, data.clientId))
      .limit(1);
    if (!client) {
      return c.json({ error: 'Client not found' }, 404);
    }
  }
  if (data.projectId) {
    const [project] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, data.projectId))
      .limit(1);
    if (!project) {
      return c.json({ error: 'Project not found' }, 404);
    }
  }

  const uniqueChannelIds = [...new Set(data.channelIds)];
  const targetChannels = await db
    .select()
    .from(socialChannels)
    .where(inArray(socialChannels.id, uniqueChannelIds));

  if (targetChannels.length === 0) {
    return c.json({ error: 'No matching social channels found' }, 404);
  }

  const auth = c.get('auth');
  const initialStatus: SocialPostStatus =
    data.mode === 'schedule' ? 'scheduled' : 'draft';
  const scheduledDate = data.scheduledFor ? new Date(data.scheduledFor) : null;

  const createdPosts: SocialPostDTO[] = [];
  for (const channel of targetChannels) {
    const platform: SocialPlatform = channel.platform === 'instagram' ? 'instagram' : 'youtube';
    const mediaType: SocialMediaType =
      data.mediaType ?? (platform === 'instagram' ? 'reel' : 'video');
    const privacyStatus: YouTubePrivacyStatus = data.privacyStatus ?? 'public';

    const [inserted] = await db
      .insert(socialPosts)
      .values({
        channelId: channel.id,
        clientId: data.clientId ?? channel.clientId,
        projectId: data.projectId ?? null,
        platform,
        mediaType,
        title: data.title,
        caption: data.caption ?? null,
        tagsJson: data.tags ?? [],
        privacyStatus,
        shareToFeed: data.shareToFeed ?? true,
        mediaUrl: data.mediaUrl ?? null,
        status: initialStatus,
        scheduledFor: data.mode === 'schedule' ? scheduledDate : null,
        createdBy: auth.member.id,
      })
      .returning();

    if (!inserted) continue;

    if (data.mode === 'publish_now') {
      const published = await publishPostRecord(db, c.env, inserted.id);
      createdPosts.push(published);
    } else {
      createdPosts.push(mapSocialPostRow(inserted, channel));
    }
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: `social_post.${data.mode}`,
    entityType: 'social_post',
    summary: `${data.mode === 'publish_now' ? 'Published' : data.mode === 'schedule' ? 'Scheduled' : 'Drafted'} "${data.title}" to ${createdPosts.length} channel(s)`,
    metadata: {
      mode: data.mode,
      postIds: createdPosts.map((p) => p.id),
      channelIds: targetChannels.map((ch) => ch.id),
    },
    ipAddress: getClientIp(c),
  });

  return c.json({ posts: createdPosts }, 201);
});

socialRoutes.post('/posts/:id/publish', requirePermission('social.publish'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid post ID' }, 400);
  }

  const db = c.get('db');
  const [existing] = await db
    .select({ id: socialPosts.id })
    .from(socialPosts)
    .where(eq(socialPosts.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Social post not found' }, 404);
  }

  const post = await publishPostRecord(db, c.env, id);

  const auth = c.get('auth');
  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: post.status === 'published' ? 'social_post.published' : 'social_post.publish_failed',
    entityType: 'social_post',
    entityId: post.id,
    summary: `${post.status === 'published' ? 'Published' : 'Failed to publish'} "${post.title}"`,
    metadata: { platform: post.platform, externalId: post.externalId, error: post.errorMessage },
    ipAddress: getClientIp(c),
  });

  return c.json({ post });
});

socialRoutes.patch('/posts/:id', requirePermission('social.publish'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid post ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = patchPostSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
  }

  const db = c.get('db');
  const [existing] = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Social post not found' }, 404);
  }

  const updates: Partial<typeof socialPosts.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (parsed.data.title !== undefined) updates.title = parsed.data.title;
  if (parsed.data.caption !== undefined) updates.caption = parsed.data.caption;
  if (parsed.data.tags !== undefined) updates.tagsJson = parsed.data.tags;
  if (parsed.data.privacyStatus !== undefined) updates.privacyStatus = parsed.data.privacyStatus;
  if (parsed.data.shareToFeed !== undefined) updates.shareToFeed = parsed.data.shareToFeed;
  if (parsed.data.mediaUrl !== undefined) updates.mediaUrl = parsed.data.mediaUrl;
  if (parsed.data.mediaType !== undefined) updates.mediaType = parsed.data.mediaType;
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;
  if (parsed.data.scheduledFor !== undefined) {
    updates.scheduledFor = parsed.data.scheduledFor ? new Date(parsed.data.scheduledFor) : null;
  }
  if (parsed.data.clientId !== undefined) updates.clientId = parsed.data.clientId;
  if (parsed.data.projectId !== undefined) updates.projectId = parsed.data.projectId;

  const [updated] = await db
    .update(socialPosts)
    .set(updates)
    .where(eq(socialPosts.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update social post' }, 500);
  }

  let channel: { displayName: string; handle: string | null } | null = null;
  if (updated.channelId) {
    const [found] = await db
      .select({ displayName: socialChannels.displayName, handle: socialChannels.handle })
      .from(socialChannels)
      .where(eq(socialChannels.id, updated.channelId))
      .limit(1);
    channel = found ?? null;
  }

  return c.json({ post: mapSocialPostRow(updated, channel) });
});

socialRoutes.delete('/posts/:id', requirePermission('social.publish'), async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) {
    return c.json({ error: 'Invalid post ID' }, 400);
  }

  const db = c.get('db');
  const [deleted] = await db
    .delete(socialPosts)
    .where(eq(socialPosts.id, id))
    .returning();

  if (!deleted) {
    return c.json({ error: 'Social post not found' }, 404);
  }

  const auth = c.get('auth');
  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'social_post.deleted',
    entityType: 'social_post',
    entityId: deleted.id,
    summary: `Deleted social post "${deleted.title}"`,
    metadata: { platform: deleted.platform, status: deleted.status },
    ipAddress: getClientIp(c),
  });

  return c.json({ ok: true, id: deleted.id });
});
