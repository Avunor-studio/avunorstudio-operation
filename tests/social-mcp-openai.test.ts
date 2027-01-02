import { describe, expect, it } from 'vitest';
import { app } from '../src/server/index.js';
import { createVercelBlobBucket } from '../src/server/lib/storage.js';
import {
  buildOpenAIOAuthUrl,
  getOpenAIOAuthRedirectUri,
} from '../src/server/agent/openai-oauth.js';
import { normalizeJsonSchemaForOpenAI } from '../src/server/agent/openai-provider.js';
import { getAuthorizedTools } from '../src/server/agent/tools.js';
import { assertSafePublicHttpsUrl } from '../src/server/services/youtube.js';
import { DEFAULT_ROLE_PRESETS, resolveEffectivePermissions } from '../src/shared/permissions.js';

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    APP_URL: 'https://avunor-ops.vercel.app',
    STUDIO_FILES: createVercelBlobBucket(),
    ...overrides,
  };
}

describe('OpenAI ChatGPT OAuth 2.0 & Provider', () => {
  it('builds official auth.openai.com PKCE URL with plan-usage scopes and resource', async () => {
    const env = makeTestEnv({
      APP_URL: 'https://avunor-ops.vercel.app///',
      OPENAI_OAUTH_CLIENT_ID: 'oaiapp_test123',
      OAUTH_ENCRYPTION_KEY: 'test-key-32-bytes-minimum-value!',
    });

    expect(getOpenAIOAuthRedirectUri(env)).toBe(
      'https://avunor-ops.vercel.app/api/oauth/openai/callback',
    );

    const { url, state, verifier } = await buildOpenAIOAuthUrl(env);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://auth.openai.com/api/accounts/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('oaiapp_test123');
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('resource')).toBe('https://api.openai.com/v1');
    expect(parsed.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct');
    expect(parsed.searchParams.get('scope')).toContain('offline_access');
    expect(parsed.searchParams.get('state')).toBe(state);
    expect(verifier.length).toBeGreaterThanOrEqual(32);
  });

  it('normalizes uppercase Gemini-style JSON schemas to lowercase for OpenAI', () => {
    const normalized = normalizeJsonSchemaForOpenAI({
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' },
        count: { type: 'INTEGER' },
      },
      required: ['title'],
    });
    expect(normalized).toEqual({
      type: 'object',
      properties: {
        title: { type: 'string' },
        count: { type: 'integer' },
      },
      required: ['title'],
    });
  });
});

describe('SSRF protection for server-side video URL fetching', () => {
  it('accepts safe public HTTPS video URLs', () => {
    expect(() =>
      assertSafePublicHttpsUrl('https://cdn.avunorstudio.com/videos/demo.mp4'),
    ).not.toThrow();
  });

  it('rejects non-HTTPS, localhost, and private/metadata IP ranges', () => {
    const blocked = [
      'http://cdn.avunorstudio.com/demo.mp4',
      'https://localhost/video.mp4',
      'https://127.0.0.1/video.mp4',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/internal.mp4',
      'https://192.168.1.10/lan.mp4',
      'https://172.16.0.2/private.mp4',
    ];
    for (const bad of blocked) {
      expect(() => assertSafePublicHttpsUrl(bad)).toThrow();
    }
  });
});

describe('Kanban AI Agent tools RBAC', () => {
  it('exposes list_tasks, create_task, and move_task to Developer / Designer without finance tools', () => {
    const devPreset = DEFAULT_ROLE_PRESETS.find((r) => r.name === 'Developer / Designer');
    expect(devPreset).toBeDefined();
    const perms = resolveEffectivePermissions({
      isOwner: false,
      roles: devPreset ? [devPreset] : [],
    });
    const toolNames = getAuthorizedTools(perms).map((t) => t.name);
    expect(toolNames).toContain('list_tasks');
    expect(toolNames).toContain('create_task');
    expect(toolNames).toContain('move_task');
    expect(toolNames).not.toContain('list_invoices');
    expect(toolNames).not.toContain('get_financial_summary');
  });
});

describe('Streamable HTTP MCP Server (/api/mcp) & Social Cron', () => {
  it('returns 503 when MCP_API_TOKEN is unset and 401 on wrong Bearer token', async () => {
    const resUnset = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      makeTestEnv(),
    );
    expect(resUnset.status).toBe(503);

    const resWrong = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer wrong-token',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
      makeTestEnv({ MCP_API_TOKEN: 'secret-mcp-token' }),
    );
    expect(resWrong.status).toBe(401);
  });

  it('handles initialize, ping, and tools/list with all 7 Buffer-style tools', async () => {
    const env = makeTestEnv({ MCP_API_TOKEN: 'secret-mcp-token' });
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer secret-mcp-token',
    };

    const initRes = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { serverInfo: { name: string }; protocolVersion: string };
    };
    expect(initJson.result.serverInfo.name).toBe('avunor-ops-mcp');

    const toolsRes = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      }),
      env,
    );
    expect(toolsRes.status).toBe(200);
    const toolsJson = (await toolsRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = toolsJson.result.tools.map((t) => t.name);
    expect(names).toEqual([
      'social_list_channels',
      'youtube_list_videos',
      'youtube_upload_video',
      'instagram_list_media',
      'instagram_publish_reel',
      'social_list_queue',
      'avunor_list_tasks',
      'outreach_list_skills',
      'outreach_import_leads',
      'outreach_audit_website',
      'outreach_generate_sequence',
      'outreach_list_pipeline',
    ]);
  });

  it('protects GET /api/cron/publish-social with CRON_SECRET', async () => {
    const res = await app.fetch(
      new Request('https://avunor-ops.vercel.app/api/cron/publish-social'),
      makeTestEnv({ CRON_SECRET: 'top-secret-cron' }),
    );
    expect(res.status).toBe(401);
  });
});
