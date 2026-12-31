import { and, asc, eq, lte } from 'drizzle-orm';
import type {
  SocialMediaType,
  SocialPlatform,
  SocialPostDTO,
  SocialPostStatus,
  YouTubePrivacyStatus,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { socialChannels, socialPosts } from '../db/schema.js';
import { publishInstagramReelToChannel } from '../services/instagram.js';
import { uploadYouTubeVideoFromUrl } from '../services/youtube.js';

function normalizePlatform(value: string): SocialPlatform {
  return value === 'instagram' ? 'instagram' : 'youtube';
}

function normalizeMediaType(value: string): SocialMediaType {
  if (value === 'short' || value === 'reel' || value === 'post') return value;
  return 'video';
}

function normalizePrivacy(value: string): YouTubePrivacyStatus {
  if (value === 'unlisted' || value === 'private') return value;
  return 'public';
}

function normalizeStatus(value: string): SocialPostStatus {
  if (
    value === 'scheduled' ||
    value === 'publishing' ||
    value === 'uploading' ||
    value === 'published' ||
    value === 'failed'
  ) {
    return value;
  }
  return 'draft';
}

export function mapSocialPostRow(
  row: typeof socialPosts.$inferSelect,
  channel?: { displayName: string; handle: string | null } | null,
): SocialPostDTO {
  return {
    id: row.id,
    channelId: row.channelId,
    ...(channel !== undefined
      ? {
          channelName: channel?.displayName ?? null,
          channelHandle: channel?.handle ?? null,
        }
      : {}),
    clientId: row.clientId,
    projectId: row.projectId,
    platform: normalizePlatform(row.platform),
    mediaType: normalizeMediaType(row.mediaType),
    title: row.title,
    caption: row.caption,
    tags: row.tagsJson,
    privacyStatus: normalizePrivacy(row.privacyStatus),
    shareToFeed: row.shareToFeed,
    mediaUrl: row.mediaUrl,
    status: normalizeStatus(row.status),
    scheduledFor: row.scheduledFor ? row.scheduledFor.toISOString() : null,
    externalId: row.externalId,
    externalUrl: row.externalUrl,
    videoR2Key: row.videoR2Key,
    thumbnailUrl: row.thumbnailUrl,
    viewsCount: row.viewsCount,
    reachCount: row.reachCount,
    likesCount: row.likesCount,
    commentsCount: row.commentsCount,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function publishPostRecord(
  db: Database,
  env: Env,
  postId: string,
): Promise<SocialPostDTO> {
  const [post] = await db
    .select()
    .from(socialPosts)
    .where(eq(socialPosts.id, postId))
    .limit(1);

  if (!post) {
    throw new Error('Social post not found');
  }

  let channel: typeof socialChannels.$inferSelect | undefined;
  if (post.channelId) {
    const [found] = await db
      .select()
      .from(socialChannels)
      .where(eq(socialChannels.id, post.channelId))
      .limit(1);
    channel = found;
  }

  if (!channel) {
    const message = 'Target social channel not found or removed';
    const [failed] = await db
      .update(socialPosts)
      .set({
        status: 'failed',
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(socialPosts.id, post.id))
      .returning();
    return mapSocialPostRow(failed ?? post, null);
  }

  if (!post.mediaUrl?.trim()) {
    const message = 'Media URL is required before publishing';
    const [failed] = await db
      .update(socialPosts)
      .set({
        status: 'failed',
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(socialPosts.id, post.id))
      .returning();
    return mapSocialPostRow(failed ?? post, channel);
  }

  await db
    .update(socialPosts)
    .set({
      status: 'publishing',
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(socialPosts.id, post.id));

  try {
    let externalId: string;
    let externalUrl: string | null;

    if (post.platform === 'youtube') {
      const result = await uploadYouTubeVideoFromUrl(db, env, {
        channelId: channel.id,
        videoUrl: post.mediaUrl,
        title: post.title,
        description: post.caption ?? undefined,
        tags: post.tagsJson,
        privacyStatus: normalizePrivacy(post.privacyStatus),
      });
      externalId = result.externalId;
      externalUrl = result.externalUrl;
    } else if (post.platform === 'instagram') {
      const result = await publishInstagramReelToChannel(db, env, {
        channelId: channel.id,
        videoUrl: post.mediaUrl,
        caption: post.caption ?? post.title,
        shareToFeed: post.shareToFeed,
        coverUrl: post.thumbnailUrl ?? undefined,
      });
      externalId = result.externalId;
      externalUrl = result.externalUrl;
    } else {
      throw new Error(`Unsupported social platform: ${post.platform}`);
    }

    const now = new Date();
    const [published] = await db
      .update(socialPosts)
      .set({
        status: 'published',
        externalId,
        externalUrl,
        publishedAt: now,
        errorMessage: null,
        updatedAt: now,
      })
      .where(eq(socialPosts.id, post.id))
      .returning();

    return mapSocialPostRow(published ?? post, channel);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const [failed] = await db
      .update(socialPosts)
      .set({
        status: 'failed',
        errorMessage: errorMessage.slice(0, 1000),
        updatedAt: new Date(),
      })
      .where(eq(socialPosts.id, post.id))
      .returning();

    console.error(
      JSON.stringify({
        message: 'social_post_publish_failed',
        postId: post.id,
        platform: post.platform,
        channelId: channel.id,
        error: errorMessage,
      }),
    );

    return mapSocialPostRow(failed ?? post, channel);
  }
}

export async function publishDueSocialPosts(
  db: Database,
  env: Env,
  now: Date = new Date(),
): Promise<{ processed: number; published: number; failed: number }> {
  const duePosts = await db
    .select({ id: socialPosts.id })
    .from(socialPosts)
    .where(and(eq(socialPosts.status, 'scheduled'), lte(socialPosts.scheduledFor, now)))
    .orderBy(asc(socialPosts.scheduledFor))
    .limit(10);

  let published = 0;
  let failed = 0;

  for (const row of duePosts) {
    const result = await publishPostRecord(db, env, row.id);
    if (result.status === 'published') {
      published += 1;
    } else {
      failed += 1;
    }
  }

  const summary = {
    processed: duePosts.length,
    published,
    failed,
  };

  console.log(
    JSON.stringify({
      event: 'publish_due_social_posts_complete',
      at: now.toISOString(),
      ...summary,
    }),
  );

  return summary;
}
