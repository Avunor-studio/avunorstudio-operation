import { eq } from 'drizzle-orm';
import type { InstagramMediaDTO, SocialChannelDTO } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { clients, socialChannels } from '../db/schema.js';
import { decryptSecret, generateShareToken } from '../lib/crypto.js';
import { assertSafePublicHttpsUrl, mapSocialChannelRow } from './youtube.js';

const META_GRAPH_VERSION = 'v22.0';
const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const MAX_PUBLISH_POLL_ATTEMPTS = 10;
const PUBLISH_POLL_INTERVAL_MS = 2_000;

export const INSTAGRAM_OAUTH_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
  'pages_show_list',
  'pages_read_engagement',
] as const;

export interface DiscoveredInstagramChannel {
  externalAccountId: string;
  displayName: string;
  handle: string | null;
  avatarUrl: string | null;
  followersCount: number;
  totalViewsCount: number;
  mediaCount: number;
  pageId: string;
  pageName: string;
}

export interface DiscoveredInstagramResult {
  accessToken: string;
  expiresAt: Date;
  channels: DiscoveredInstagramChannel[];
}

interface MetaTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: { message?: string };
}

interface MetaIgAccountSummary {
  id?: string;
  username?: string;
  name?: string;
  profile_picture_url?: string;
  followers_count?: number;
  media_count?: number;
}

interface MetaPageAccount {
  id?: string;
  name?: string;
  instagram_business_account?: MetaIgAccountSummary;
}

interface MetaPagesResponse {
  data?: MetaPageAccount[];
  paging?: { next?: string };
  error?: { message?: string };
}

interface MetaMediaItem {
  id?: string;
  caption?: string;
  media_type?: string;
  media_product_type?: string;
  permalink?: string;
  thumbnail_url?: string;
  media_url?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
}

interface MetaMediaListResponse {
  data?: MetaMediaItem[];
  error?: { message?: string };
}

interface MetaInsightItem {
  name?: string;
  values?: Array<{ value?: number }>;
}

interface MetaInsightsResponse {
  data?: MetaInsightItem[];
  error?: { message?: string };
}

interface MetaContainerResponse {
  id?: string;
  status_code?: string;
  status?: string;
  error?: { message?: string };
}

interface MetaPermalinkResponse {
  permalink?: string;
}

function toCount(raw: number | undefined): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getInstagramOAuthRedirectUri(env: Env): string {
  if (env.INSTAGRAM_OAUTH_REDIRECT_URI?.trim()) {
    return env.INSTAGRAM_OAUTH_REDIRECT_URI.trim();
  }
  const base = (env.APP_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
  return `${base}/api/oauth/instagram/callback`;
}

export function isInstagramOAuthConfigured(env: Env): boolean {
  return Boolean(
    env.META_APP_ID?.trim() &&
      env.META_APP_SECRET?.trim() &&
      env.OAUTH_ENCRYPTION_KEY?.trim(),
  );
}

export async function buildInstagramOAuthUrl(
  env: Env,
): Promise<{ url: string; state: string }> {
  const appId = env.META_APP_ID?.trim();
  if (!appId) {
    throw new Error('META_APP_ID is not configured');
  }
  if (!env.META_APP_SECRET?.trim()) {
    throw new Error('META_APP_SECRET is not configured');
  }
  if (!env.OAUTH_ENCRYPTION_KEY?.trim()) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const state = generateShareToken(24);
  const redirectUri = getInstagramOAuthRedirectUri(env);

  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: INSTAGRAM_OAUTH_SCOPES.join(','),
    state,
  });

  return {
    url: `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?${params.toString()}`,
    state,
  };
}

export async function discoverInstagramChannelsFromCode(
  env: Env,
  params: { code: string },
): Promise<DiscoveredInstagramResult> {
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  if (!appId || !appSecret) {
    throw new Error('Meta App credentials (META_APP_ID, META_APP_SECRET) are not configured');
  }

  const shortTokenUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
  shortTokenUrl.searchParams.set('client_id', appId);
  shortTokenUrl.searchParams.set('client_secret', appSecret);
  shortTokenUrl.searchParams.set('redirect_uri', getInstagramOAuthRedirectUri(env));
  shortTokenUrl.searchParams.set('code', params.code);

  const shortRes = await fetch(shortTokenUrl.toString());
  let shortData: MetaTokenResponse = {};
  try {
    shortData = (await shortRes.json()) as MetaTokenResponse;
  } catch {
    shortData = {};
  }

  if (!shortRes.ok || !shortData.access_token) {
    throw new Error(
      `Instagram token exchange failed: ${shortData.error?.message || `HTTP ${shortRes.status}`}`,
    );
  }

  // Exchange for 60-day long-lived user access token
  const longTokenUrl = new URL(`${META_GRAPH_BASE}/oauth/access_token`);
  longTokenUrl.searchParams.set('grant_type', 'fb_exchange_token');
  longTokenUrl.searchParams.set('client_id', appId);
  longTokenUrl.searchParams.set('client_secret', appSecret);
  longTokenUrl.searchParams.set('fb_exchange_token', shortData.access_token);

  const longRes = await fetch(longTokenUrl.toString());
  let longData: MetaTokenResponse = {};
  try {
    longData = (await longRes.json()) as MetaTokenResponse;
  } catch {
    longData = {};
  }

  if (!longRes.ok || !longData.access_token) {
    throw new Error(
      `Instagram long-lived token exchange failed: ${longData.error?.message || `HTTP ${longRes.status}`}`,
    );
  }

  const accessToken = longData.access_token;
  const expiresInSec =
    typeof longData.expires_in === 'number' && longData.expires_in > 0
      ? longData.expires_in
      : 60 * 86_400; // default 60 days
  const expiresAt = new Date(Date.now() + expiresInSec * 1000);

  const channels: DiscoveredInstagramChannel[] = [];
  const seenIds = new Set<string>();

  const firstPageUrl = new URL(`${META_GRAPH_BASE}/me/accounts`);
  firstPageUrl.searchParams.set(
    'fields',
    'id,name,instagram_business_account{id,username,name,profile_picture_url,followers_count,media_count}',
  );
  firstPageUrl.searchParams.set('limit', '50');

  let nextUrl: string | null = firstPageUrl.toString();
  let pagesFetched = 0;

  while (nextUrl && pagesFetched < 5) {
    pagesFetched += 1;
    const pagesRes = await fetch(nextUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    let pagesData: MetaPagesResponse = {};
    try {
      pagesData = (await pagesRes.json()) as MetaPagesResponse;
    } catch {
      pagesData = {};
    }

    if (!pagesRes.ok) {
      throw new Error(
        `Failed to fetch linked Instagram accounts: ${pagesData.error?.message || `HTTP ${pagesRes.status}`}`,
      );
    }

    for (const page of pagesData.data ?? []) {
      const ig = page.instagram_business_account;
      const igId = ig?.id?.trim();
      if (!ig || !igId || seenIds.has(igId)) continue;
      seenIds.add(igId);

      const username = ig.username?.trim() || null;
      const handle = username ? `@${username}` : null;
      const displayName = ig.name?.trim() || username || page.name?.trim() || 'Instagram Account';

      channels.push({
        externalAccountId: igId,
        displayName,
        handle,
        avatarUrl: ig.profile_picture_url ?? null,
        followersCount: toCount(ig.followers_count),
        totalViewsCount: 0,
        mediaCount: toCount(ig.media_count),
        pageId: page.id?.trim() ?? '',
        pageName: page.name?.trim() ?? '',
      });
    }

    nextUrl = pagesData.paging?.next ?? null;
  }

  return {
    accessToken,
    expiresAt,
    channels,
  };
}

export async function getValidInstagramChannelAuth(
  db: Database,
  env: Env,
  channelId: string,
): Promise<{
  accessToken: string;
  igUserId: string;
  channel: typeof socialChannels.$inferSelect;
}> {
  const masterKey = env.OAUTH_ENCRYPTION_KEY?.trim();
  if (!masterKey) {
    throw new Error('OAUTH_ENCRYPTION_KEY is not configured');
  }

  const [channel] = await db
    .select()
    .from(socialChannels)
    .where(eq(socialChannels.id, channelId))
    .limit(1);

  if (!channel || channel.platform !== 'instagram') {
    throw new Error('Instagram channel not found');
  }

  if (channel.status === 'disconnected') {
    throw new Error('Instagram channel is disconnected');
  }

  if (channel.tokenExpiresAt && channel.tokenExpiresAt.getTime() <= Date.now()) {
    await db
      .update(socialChannels)
      .set({ status: 'expired', updatedAt: new Date() })
      .where(eq(socialChannels.id, channel.id));
    throw new Error('Instagram channel access token has expired. Please reconnect.');
  }

  const accessToken = await decryptSecret(channel.encryptedAccessToken, masterKey);
  return {
    accessToken,
    igUserId: channel.externalAccountId,
    channel,
  };
}

export async function syncInstagramChannelStats(
  db: Database,
  env: Env,
  channelId: string,
): Promise<SocialChannelDTO> {
  const { accessToken, igUserId, channel } = await getValidInstagramChannelAuth(
    db,
    env,
    channelId,
  );

  const url = new URL(`${META_GRAPH_BASE}/${encodeURIComponent(igUserId)}`);
  url.searchParams.set('fields', 'id,username,name,profile_picture_url,followers_count,media_count');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  let data: MetaIgAccountSummary & { error?: { message?: string } } = {};
  try {
    data = (await res.json()) as MetaIgAccountSummary & { error?: { message?: string } };
  } catch {
    data = {};
  }

  if (!res.ok) {
    if (res.status === 401) {
      await db
        .update(socialChannels)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(eq(socialChannels.id, channel.id));
    }
    throw new Error(
      `Instagram profile sync failed: ${data.error?.message || `HTTP ${res.status}`}`,
    );
  }

  const username = data.username?.trim() || null;
  const now = new Date();

  const [updated] = await db
    .update(socialChannels)
    .set({
      displayName: data.name?.trim() || username || channel.displayName,
      handle: username ? `@${username}` : channel.handle,
      avatarUrl: data.profile_picture_url ?? channel.avatarUrl,
      followersCount: toCount(data.followers_count),
      mediaCount: toCount(data.media_count),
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

async function fetchMediaInsights(
  accessToken: string,
  mediaId: string,
): Promise<{ viewCount: number; reachCount: number }> {
  const tryMetrics = async (metrics: string): Promise<{ ok: boolean; viewCount: number; reachCount: number }> => {
    const url = new URL(`${META_GRAPH_BASE}/${encodeURIComponent(mediaId)}/insights`);
    url.searchParams.set('metric', metrics);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      return { ok: false, viewCount: 0, reachCount: 0 };
    }

    let data: MetaInsightsResponse = {};
    try {
      data = (await res.json()) as MetaInsightsResponse;
    } catch {
      return { ok: false, viewCount: 0, reachCount: 0 };
    }

    let viewCount = 0;
    let reachCount = 0;
    for (const entry of data.data ?? []) {
      const value = toCount(entry.values?.[0]?.value);
      if (entry.name === 'views' || entry.name === 'plays') {
        viewCount = value;
      } else if (entry.name === 'reach') {
        reachCount = value;
      }
    }
    return { ok: true, viewCount, reachCount };
  };

  try {
    const primary = await tryMetrics('views,reach');
    if (primary.ok) {
      return { viewCount: primary.viewCount, reachCount: primary.reachCount };
    }
    const fallback = await tryMetrics('plays,reach');
    return { viewCount: fallback.viewCount, reachCount: fallback.reachCount };
  } catch {
    return { viewCount: 0, reachCount: 0 };
  }
}

export async function listInstagramChannelMedia(
  db: Database,
  env: Env,
  channelId: string,
  limit = 20,
): Promise<InstagramMediaDTO[]> {
  const clampedLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const { accessToken, igUserId } = await getValidInstagramChannelAuth(db, env, channelId);

  const url = new URL(`${META_GRAPH_BASE}/${encodeURIComponent(igUserId)}/media`);
  url.searchParams.set(
    'fields',
    'id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count',
  );
  url.searchParams.set('limit', String(clampedLimit));

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  let data: MetaMediaListResponse = {};
  try {
    data = (await res.json()) as MetaMediaListResponse;
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new Error(
      `Instagram media fetch failed: ${data.error?.message || `HTTP ${res.status}`}`,
    );
  }

  const items = data.data ?? [];
  const results = await Promise.all(
    items.map(async (item): Promise<InstagramMediaDTO | null> => {
      const id = item.id?.trim();
      if (!id) return null;

      const mediaType = item.media_type ?? 'IMAGE';
      const mediaProductType = item.media_product_type ?? null;
      const isVideoOrReel = mediaType === 'VIDEO' || mediaProductType === 'REELS';

      const insights = isVideoOrReel
        ? await fetchMediaInsights(accessToken, id)
        : { viewCount: 0, reachCount: 0 };

      return {
        id,
        caption: item.caption ?? null,
        mediaType,
        mediaProductType,
        permalink: item.permalink ?? null,
        thumbnailUrl: item.thumbnail_url ?? item.media_url ?? null,
        timestamp: item.timestamp ?? new Date().toISOString(),
        viewCount: insights.viewCount,
        reachCount: insights.reachCount,
        likeCount: toCount(item.like_count),
        commentCount: toCount(item.comments_count),
      };
    }),
  );

  return results.filter((entry): entry is InstagramMediaDTO => entry !== null);
}

export interface PublishInstagramReelParams {
  channelId: string;
  videoUrl: string;
  caption?: string;
  shareToFeed?: boolean;
  coverUrl?: string;
}

export async function publishInstagramReelToChannel(
  db: Database,
  env: Env,
  params: PublishInstagramReelParams,
): Promise<{ externalId: string; externalUrl: string | null }> {
  assertSafePublicHttpsUrl(params.videoUrl);
  if (params.coverUrl) {
    assertSafePublicHttpsUrl(params.coverUrl);
  }

  const { accessToken, igUserId } = await getValidInstagramChannelAuth(db, env, params.channelId);

  // Step 1: Create Reels media container
  const createBody = new URLSearchParams({
    media_type: 'REELS',
    video_url: params.videoUrl.trim(),
    share_to_feed: params.shareToFeed === false ? 'false' : 'true',
  });
  if (params.caption !== undefined && params.caption.trim().length > 0) {
    createBody.set('caption', params.caption);
  }
  if (params.coverUrl?.trim()) {
    createBody.set('cover_url', params.coverUrl.trim());
  }

  const createRes = await fetch(`${META_GRAPH_BASE}/${encodeURIComponent(igUserId)}/media`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: createBody.toString(),
  });

  let createData: MetaContainerResponse = {};
  try {
    createData = (await createRes.json()) as MetaContainerResponse;
  } catch {
    createData = {};
  }

  const creationId = createData.id?.trim();
  if (!createRes.ok || !creationId) {
    throw new Error(
      `Instagram Reel container creation failed: ${createData.error?.message || `HTTP ${createRes.status}`}`,
    );
  }

  // Step 2: Poll container status until FINISHED (up to 10 × 2s)
  let containerReady = false;
  let lastStatus = 'IN_PROGRESS';

  for (let attempt = 0; attempt < MAX_PUBLISH_POLL_ATTEMPTS; attempt++) {
    await delay(PUBLISH_POLL_INTERVAL_MS);

    const statusUrl = new URL(`${META_GRAPH_BASE}/${encodeURIComponent(creationId)}`);
    statusUrl.searchParams.set('fields', 'status_code,status');

    const statusRes = await fetch(statusUrl.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    let statusData: MetaContainerResponse = {};
    try {
      statusData = (await statusRes.json()) as MetaContainerResponse;
    } catch {
      statusData = {};
    }

    if (!statusRes.ok) {
      throw new Error(
        `Instagram container status check failed: ${statusData.error?.message || `HTTP ${statusRes.status}`}`,
      );
    }

    lastStatus = statusData.status_code ?? statusData.status ?? 'IN_PROGRESS';
    if (lastStatus === 'FINISHED' || lastStatus === 'PUBLISHED') {
      containerReady = true;
      break;
    }
    if (lastStatus === 'ERROR' || lastStatus === 'EXPIRED') {
      throw new Error(
        `Instagram Reel processing failed with status ${lastStatus}${statusData.status ? `: ${statusData.status}` : ''}`,
      );
    }
  }

  if (!containerReady) {
    throw new Error(
      `Instagram Reel is still processing (last status: ${lastStatus}). Try publishing again shortly.`,
    );
  }

  // Step 3: Publish the container
  const publishBody = new URLSearchParams({ creation_id: creationId });
  const publishRes = await fetch(
    `${META_GRAPH_BASE}/${encodeURIComponent(igUserId)}/media_publish`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: publishBody.toString(),
    },
  );

  let publishData: MetaContainerResponse = {};
  try {
    publishData = (await publishRes.json()) as MetaContainerResponse;
  } catch {
    publishData = {};
  }

  const publishedId = publishData.id?.trim();
  if (!publishRes.ok || !publishedId) {
    throw new Error(
      `Instagram Reel publish failed: ${publishData.error?.message || `HTTP ${publishRes.status}`}`,
    );
  }

  // Step 4: Best-effort permalink fetch
  let permalink: string | null = null;
  try {
    const linkUrl = new URL(`${META_GRAPH_BASE}/${encodeURIComponent(publishedId)}`);
    linkUrl.searchParams.set('fields', 'permalink');
    const linkRes = await fetch(linkUrl.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (linkRes.ok) {
      const linkData = (await linkRes.json()) as MetaPermalinkResponse;
      permalink = linkData.permalink ?? null;
    }
  } catch {
    permalink = null;
  }

  return {
    externalId: publishedId,
    externalUrl: permalink,
  };
}
