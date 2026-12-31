import { and, asc, desc, eq, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type {
  SocialPlatform,
  SocialPostStatus,
  TaskColumnStatus,
  TaskDTO,
  TaskPriority,
} from '../../shared/types.js';
import { mapSocialPostRow, publishPostRecord } from '../cron/publish-social.js';
import { createDb, type Database } from '../db/client.js';
import {
  clients,
  projectTasks,
  projects,
  socialChannels,
  socialPosts,
  teamMembers,
} from '../db/schema.js';
import type { AppEnv } from '../lib/context.js';
import { timingSafeEqual } from '../lib/crypto.js';
import { extractBearerToken, isUuid } from '../middleware/auth.js';
import { listInstagramChannelMedia } from '../services/instagram.js';
import { listYouTubeChannelVideos, mapSocialChannelRow } from '../services/youtube.js';

const MCP_SERVER_NAME = 'avunor-ops-mcp';
const MCP_SERVER_VERSION = '1.0.0';
const MCP_PROTOCOL_VERSION = '2025-03-26';

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'social_list_channels',
    description:
      'List all connected YouTube and Instagram channels in Avunor Ops with follower/subscriber counts, views, and handles.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['youtube', 'instagram'],
          description: 'Optional filter by platform.',
        },
      },
    },
  },
  {
    name: 'youtube_list_videos',
    description:
      'List recent videos from a connected YouTube channel with live view, like, and comment counts.',
    inputSchema: {
      type: 'object',
      properties: {
        channelId: {
          type: 'string',
          description: 'UUID of the connected YouTube channel. Defaults to the first connected YouTube channel.',
        },
        maxResults: {
          type: 'number',
          description: 'Maximum number of videos to return (1-50, default 20).',
        },
      },
    },
  },
  {
    name: 'youtube_upload_video',
    description:
      'Upload or schedule a YouTube video from a public HTTPS video URL to a connected YouTube channel.',
    inputSchema: {
      type: 'object',
      properties: {
        channelId: {
          type: 'string',
          description: 'UUID of the connected YouTube channel. Defaults to the first connected YouTube channel.',
        },
        videoUrl: {
          type: 'string',
          description: 'Public HTTPS URL of the video file to upload (max 45 MB for immediate server-side upload).',
        },
        title: {
          type: 'string',
          description: 'Video title (max 100 characters).',
        },
        description: {
          type: 'string',
          description: 'Optional video description.',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of YouTube tags.',
        },
        privacyStatus: {
          type: 'string',
          enum: ['public', 'unlisted', 'private'],
          description: 'Video privacy status (default: public).',
        },
        scheduledFor: {
          type: 'string',
          description: 'Optional ISO-8601 timestamp to schedule the post instead of uploading immediately.',
        },
      },
      required: ['videoUrl', 'title'],
    },
  },
  {
    name: 'instagram_list_media',
    description:
      'List recent Instagram media and Reels from a connected Instagram account with live views, reach, likes, and comments.',
    inputSchema: {
      type: 'object',
      properties: {
        channelId: {
          type: 'string',
          description: 'UUID of the connected Instagram channel. Defaults to the first connected Instagram channel.',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of media items to return (1-50, default 20).',
        },
      },
    },
  },
  {
    name: 'instagram_publish_reel',
    description:
      'Publish or schedule an Instagram Reel from a public HTTPS video URL to a connected Instagram Business/Creator account.',
    inputSchema: {
      type: 'object',
      properties: {
        channelId: {
          type: 'string',
          description: 'UUID of the connected Instagram channel. Defaults to the first connected Instagram channel.',
        },
        videoUrl: {
          type: 'string',
          description: 'Public HTTPS URL of the MP4/MOV Reel video.',
        },
        caption: {
          type: 'string',
          description: 'Optional Reel caption.',
        },
        shareToFeed: {
          type: 'boolean',
          description: 'Whether to share the Reel to the main profile grid (default: true).',
        },
        scheduledFor: {
          type: 'string',
          description: 'Optional ISO-8601 timestamp to schedule the Reel instead of publishing immediately.',
        },
      },
      required: ['videoUrl'],
    },
  },
  {
    name: 'social_list_queue',
    description:
      'List social posts in the Avunor Ops queue/history (draft, scheduled, publishing, published, failed).',
    inputSchema: {
      type: 'object',
      properties: {
        channelId: {
          type: 'string',
          description: 'Optional UUID of a connected channel to filter by.',
        },
        status: {
          type: 'string',
          enum: ['draft', 'scheduled', 'publishing', 'uploading', 'published', 'failed'],
          description: 'Optional post status filter.',
        },
      },
    },
  },
  {
    name: 'avunor_list_tasks',
    description: 'List project Kanban tasks in Avunor Ops.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional project UUID filter.',
        },
        columnStatus: {
          type: 'string',
          enum: ['todo', 'in_progress', 'client_review', 'done'],
          description: 'Optional Kanban column status filter.',
        },
      },
    },
  },
] as const;

const listChannelsArgsSchema = z.object({
  platform: z.enum(['youtube', 'instagram']).optional(),
});

const youtubeListArgsSchema = z.object({
  channelId: z.string().uuid().optional(),
  maxResults: z.number().int().min(1).max(50).optional(),
});

const youtubeUploadArgsSchema = z.object({
  channelId: z.string().uuid().optional(),
  videoUrl: z.string().trim().url(),
  title: z.string().trim().min(1).max(100),
  description: z.string().max(5000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  privacyStatus: z.enum(['public', 'unlisted', 'private']).optional(),
  scheduledFor: z.string().datetime({ offset: true }).optional(),
});

const instagramListArgsSchema = z.object({
  channelId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const instagramPublishArgsSchema = z.object({
  channelId: z.string().uuid().optional(),
  videoUrl: z.string().trim().url(),
  caption: z.string().max(2200).optional(),
  shareToFeed: z.boolean().optional(),
  scheduledFor: z.string().datetime({ offset: true }).optional(),
});

const listQueueArgsSchema = z.object({
  channelId: z.string().uuid().optional(),
  status: z
    .enum(['draft', 'scheduled', 'publishing', 'uploading', 'published', 'failed'])
    .optional(),
});

const listTasksArgsSchema = z.object({
  projectId: z.string().uuid().optional(),
  columnStatus: z.enum(['todo', 'in_progress', 'client_review', 'done']).optional(),
});

function jsonRpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: '2.0' as const,
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function jsonRpcResult(id: JsonRpcId, result: unknown) {
  return {
    jsonrpc: '2.0' as const,
    id,
    result,
  };
}

function toolSuccess(id: JsonRpcId, payload: unknown) {
  return jsonRpcResult(id, {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError: false,
  });
}

function toolFailure(id: JsonRpcId, message: string) {
  return jsonRpcResult(id, {
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
    isError: true,
  });
}

async function resolveChannel(
  db: Database,
  platform: SocialPlatform,
  channelId?: string,
): Promise<typeof socialChannels.$inferSelect> {
  if (channelId) {
    const [found] = await db
      .select()
      .from(socialChannels)
      .where(and(eq(socialChannels.id, channelId), eq(socialChannels.platform, platform)))
      .limit(1);
    if (!found) {
      throw new Error(`${platform} channel ${channelId} not found`);
    }
    return found;
  }

  const [first] = await db
    .select()
    .from(socialChannels)
    .where(and(eq(socialChannels.platform, platform), eq(socialChannels.status, 'connected')))
    .orderBy(asc(socialChannels.createdAt))
    .limit(1);

  if (first) return first;

  const [anyMatch] = await db
    .select()
    .from(socialChannels)
    .where(eq(socialChannels.platform, platform))
    .orderBy(asc(socialChannels.createdAt))
    .limit(1);

  if (!anyMatch) {
    throw new Error(`No ${platform} channels are connected in Avunor Ops`);
  }
  return anyMatch;
}

function normalizeTaskColumn(value: string): TaskColumnStatus {
  if (value === 'in_progress' || value === 'client_review' || value === 'done') return value;
  return 'todo';
}

function normalizeTaskPriority(value: string): TaskPriority {
  if (value === 'low' || value === 'high' || value === 'urgent') return value;
  return 'medium';
}

async function executeMcpTool(
  db: Database,
  env: Env,
  name: string,
  rawArgs: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case 'social_list_channels': {
      const args = listChannelsArgsSchema.parse(rawArgs);
      const rows = await db
        .select({ channel: socialChannels, clientName: clients.name })
        .from(socialChannels)
        .leftJoin(clients, eq(socialChannels.clientId, clients.id))
        .where(args.platform ? eq(socialChannels.platform, args.platform) : undefined)
        .orderBy(desc(socialChannels.createdAt));
      return {
        channels: rows.map((row) => mapSocialChannelRow(row.channel, row.clientName ?? null)),
      };
    }

    case 'youtube_list_videos': {
      const args = youtubeListArgsSchema.parse(rawArgs);
      const channel = await resolveChannel(db, 'youtube', args.channelId);
      const videos = await listYouTubeChannelVideos(db, env, channel.id, args.maxResults ?? 20);
      return {
        channel: mapSocialChannelRow(channel),
        videos,
      };
    }

    case 'youtube_upload_video': {
      const args = youtubeUploadArgsSchema.parse(rawArgs);
      const channel = await resolveChannel(db, 'youtube', args.channelId);
      const scheduledDate = args.scheduledFor ? new Date(args.scheduledFor) : null;

      const [inserted] = await db
        .insert(socialPosts)
        .values({
          channelId: channel.id,
          clientId: channel.clientId,
          platform: 'youtube',
          mediaType: 'video',
          title: args.title,
          caption: args.description ?? null,
          tagsJson: args.tags ?? [],
          privacyStatus: args.privacyStatus ?? 'public',
          shareToFeed: true,
          mediaUrl: args.videoUrl,
          status: scheduledDate ? 'scheduled' : 'draft',
          scheduledFor: scheduledDate,
        })
        .returning();

      if (!inserted) {
        throw new Error('Failed to create YouTube post record');
      }

      if (scheduledDate) {
        return {
          mode: 'scheduled',
          post: mapSocialPostRow(inserted, channel),
        };
      }

      const published = await publishPostRecord(db, env, inserted.id);
      return {
        mode: 'publish_now',
        post: published,
      };
    }

    case 'instagram_list_media': {
      const args = instagramListArgsSchema.parse(rawArgs);
      const channel = await resolveChannel(db, 'instagram', args.channelId);
      const media = await listInstagramChannelMedia(db, env, channel.id, args.limit ?? 20);
      return {
        channel: mapSocialChannelRow(channel),
        media,
      };
    }

    case 'instagram_publish_reel': {
      const args = instagramPublishArgsSchema.parse(rawArgs);
      const channel = await resolveChannel(db, 'instagram', args.channelId);
      const scheduledDate = args.scheduledFor ? new Date(args.scheduledFor) : null;
      const derivedTitle =
        args.caption?.trim().slice(0, 120) || `Instagram Reel (${channel.handle ?? channel.displayName})`;

      const [inserted] = await db
        .insert(socialPosts)
        .values({
          channelId: channel.id,
          clientId: channel.clientId,
          platform: 'instagram',
          mediaType: 'reel',
          title: derivedTitle,
          caption: args.caption ?? null,
          tagsJson: [],
          privacyStatus: 'public',
          shareToFeed: args.shareToFeed ?? true,
          mediaUrl: args.videoUrl,
          status: scheduledDate ? 'scheduled' : 'draft',
          scheduledFor: scheduledDate,
        })
        .returning();

      if (!inserted) {
        throw new Error('Failed to create Instagram Reel post record');
      }

      if (scheduledDate) {
        return {
          mode: 'scheduled',
          post: mapSocialPostRow(inserted, channel),
        };
      }

      const published = await publishPostRecord(db, env, inserted.id);
      return {
        mode: 'publish_now',
        post: published,
      };
    }

    case 'social_list_queue': {
      const args = listQueueArgsSchema.parse(rawArgs);
      const conditions: SQL[] = [];
      if (args.channelId) conditions.push(eq(socialPosts.channelId, args.channelId));
      if (args.status) conditions.push(eq(socialPosts.status, args.status as SocialPostStatus));

      const baseQuery = db
        .select({
          post: socialPosts,
          channelDisplayName: socialChannels.displayName,
          channelHandle: socialChannels.handle,
        })
        .from(socialPosts)
        .leftJoin(socialChannels, eq(socialPosts.channelId, socialChannels.id));

      const rows =
        conditions.length > 0
          ? await baseQuery.where(and(...conditions)).orderBy(desc(socialPosts.createdAt)).limit(100)
          : await baseQuery.orderBy(desc(socialPosts.createdAt)).limit(100);

      return {
        posts: rows.map((row) =>
          mapSocialPostRow(
            row.post,
            row.channelDisplayName !== null
              ? { displayName: row.channelDisplayName, handle: row.channelHandle }
              : null,
          ),
        ),
      };
    }

    case 'avunor_list_tasks': {
      const args = listTasksArgsSchema.parse(rawArgs);
      if (args.projectId && !isUuid(args.projectId)) {
        throw new Error('Invalid projectId');
      }

      const conditions: SQL[] = [];
      if (args.projectId) conditions.push(eq(projectTasks.projectId, args.projectId));
      if (args.columnStatus) conditions.push(eq(projectTasks.columnStatus, args.columnStatus));

      const baseQuery = db
        .select({
          task: projectTasks,
          projectName: projects.name,
          clientName: clients.name,
          assigneeName: teamMembers.fullName,
          assigneeAvatarUrl: teamMembers.avatarUrl,
        })
        .from(projectTasks)
        .innerJoin(projects, eq(projectTasks.projectId, projects.id))
        .leftJoin(clients, eq(projects.clientId, clients.id))
        .leftJoin(teamMembers, eq(projectTasks.assigneeId, teamMembers.id));

      const rows =
        conditions.length > 0
          ? await baseQuery.where(and(...conditions)).orderBy(asc(projectTasks.sortOrder)).limit(100)
          : await baseQuery.orderBy(asc(projectTasks.sortOrder)).limit(100);

      const tasks: TaskDTO[] = rows.map((row) => ({
        id: row.task.id,
        projectId: row.task.projectId,
        projectName: row.projectName,
        clientName: row.clientName ?? undefined,
        title: row.task.title,
        description: row.task.description,
        columnStatus: normalizeTaskColumn(row.task.columnStatus),
        priority: normalizeTaskPriority(row.task.priority),
        assigneeId: row.task.assigneeId,
        assigneeName: row.assigneeName ?? null,
        assigneeAvatarUrl: row.assigneeAvatarUrl ?? null,
        dueDate: row.task.dueDate,
        sortOrder: row.task.sortOrder,
        createdBy: row.task.createdBy,
        createdAt: row.task.createdAt.toISOString(),
        updatedAt: row.task.updatedAt.toISOString(),
      }));

      return { tasks };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export const mcpRoute = new Hono<AppEnv>();

// Bearer token authentication middleware for all MCP endpoints
mcpRoute.use('*', async (c, next) => {
  const configuredToken = c.env.MCP_API_TOKEN?.trim();
  if (!configuredToken) {
    return c.json(
      jsonRpcError(null, -32001, 'MCP server is not configured (missing MCP_API_TOKEN)'),
      503,
    );
  }

  const presented = extractBearerToken(c.req.header('authorization'));
  if (!presented || !timingSafeEqual(presented, configuredToken)) {
    return c.json(jsonRpcError(null, -32001, 'Unauthorized MCP request'), 401);
  }

  await next();
});

mcpRoute.get('/', (c) => {
  return c.json({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
    protocolVersion: MCP_PROTOCOL_VERSION,
    tools: MCP_TOOLS,
  });
});

mcpRoute.post('/', async (c) => {
  let req: JsonRpcRequest;
  try {
    req = (await c.req.json()) as JsonRpcRequest;
  } catch {
    return c.json(jsonRpcError(null, -32700, 'Parse error: invalid JSON'), 400);
  }

  const id: JsonRpcId = req.id !== undefined ? req.id : null;
  const method = req.method;

  if (req.jsonrpc !== '2.0' || typeof method !== 'string') {
    return c.json(jsonRpcError(id, -32600, 'Invalid JSON-RPC 2.0 request'), 400);
  }

  switch (method) {
    case 'initialize':
      return c.json(
        jsonRpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          },
        }),
      );

    case 'notifications/initialized':
      return c.body(null, 202);

    case 'ping':
      return c.json(jsonRpcResult(id, {}));

    case 'tools/list':
      return c.json(jsonRpcResult(id, { tools: MCP_TOOLS }));

    case 'tools/call': {
      const toolName = typeof req.params?.name === 'string' ? req.params.name : '';
      if (!toolName) {
        return c.json(jsonRpcError(id, -32602, 'Missing tool name in tools/call params'), 400);
      }

      const rawArgs =
        req.params?.arguments && typeof req.params.arguments === 'object'
          ? (req.params.arguments as Record<string, unknown>)
          : {};

      const db = c.get('db') ?? (c.env.DATABASE_URL ? createDb(c.env.DATABASE_URL) : null);
      if (!db) {
        return c.json(
          jsonRpcError(id, -32002, 'Database is not configured (missing DATABASE_URL)'),
          503,
        );
      }

      try {
        const result = await executeMcpTool(db, c.env, toolName, rawArgs);
        return c.json(toolSuccess(id, result));
      } catch (err) {
        const message =
          err instanceof z.ZodError
            ? `Invalid arguments: ${err.issues.map((i) => `${i.path.join('.') || 'arg'}: ${i.message}`).join(', ')}`
            : err instanceof Error
              ? err.message
              : String(err);
        return c.json(toolFailure(id, message));
      }
    }

    default:
      return c.json(jsonRpcError(id, -32601, `Method not found: ${method}`), 404);
  }
});
