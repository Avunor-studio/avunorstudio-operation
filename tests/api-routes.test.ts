import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { PermissionKey } from '../src/shared/permissions';
import { app } from '../src/server/index';
import type { AppEnv, AuthContext } from '../src/server/lib/context';
import { createVercelBlobBucket } from '../src/server/lib/storage';
import { requirePermission } from '../src/server/middleware/auth';
import { rolesRoutes } from '../src/server/routes/roles';
import { membersRoutes } from '../src/server/routes/members';

function createMockAuth(permissions: PermissionKey[]): AuthContext {
  return {
    member: {
      id: '00000000-0000-4000-8000-000000000001',
      clerkUserId: null,
      email: 'tester@avunor.studio',
      fullName: 'Test User',
      avatarUrl: null,
      title: 'QA',
      status: 'active',
      isOwner: false,
      roles: [],
      allowOverrides: [],
      denyOverrides: [],
      highestRolePosition: 50,
      lastSeenAt: null,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    roles: [],
    permissions,
    highestRolePosition: 50,
    assignedProjectIds: [],
    devBypass: false,
  };
}

describe('Hono API routes', () => {
  it('GET /api/health returns 200 { ok: true, service: "avunor-ops" }', async () => {
    const res = await app.fetch(new Request('http://localhost/api/health'), {} as Env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.service).toBe('avunor-ops');
    expect(typeof body.timestamp).toBe('string');
  });

  it('GET /api/v1/clients without DATABASE_URL returns 503 JSON without crashing', async () => {
    const res = await app.fetch(new Request('http://localhost/api/v1/clients'), {} as Env);
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBeTruthy();
  });

  it('GET /api/v1/unknown returns 404 JSON', async () => {
    const res = await app.fetch(new Request('http://localhost/api/v1/unknown'), {} as Env);
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ error: 'Not found' });
  });

  it('requirePermission middleware returns 403 when missing permission and 200 when granted', async () => {
    const makeTestApp = (perms: PermissionKey[]) => {
      const testApp = new Hono<AppEnv>();
      testApp.use('*', async (c, next) => {
        c.set('auth', createMockAuth(perms));
        await next();
      });
      testApp.get('/protected', requirePermission('invoices.view'), (c) =>
        c.json({ ok: true }),
      );
      return testApp;
    };

    const deniedRes = await makeTestApp(['projects.view_assigned']).request('/protected');
    expect(deniedRes.status).toBe(403);
    const deniedBody = (await deniedRes.json()) as { error: string; permission: string };
    expect(deniedBody.permission).toBe('invoices.view');

    const allowedRes = await makeTestApp(['invoices.view']).request('/protected');
    expect(allowedRes.status).toBe(200);
    expect(await allowedRes.json()).toEqual({ ok: true });
  });

  it('GET /api/cron/daily-alerts rejects missing or invalid CRON_SECRET with 401', async () => {
    const envWithSecret = { CRON_SECRET: 'super-secret-cron-token' } as Env;

    const missingRes = await app.fetch(
      new Request('http://localhost/api/cron/daily-alerts'),
      envWithSecret,
    );
    expect(missingRes.status).toBe(401);
    expect(await missingRes.json()).toEqual({ error: 'Unauthorized cron request' });

    const invalidRes = await app.fetch(
      new Request('http://localhost/api/cron/daily-alerts', {
        headers: { Authorization: 'Bearer wrong-token' },
      }),
      envWithSecret,
    );
    expect(invalidRes.status).toBe(401);
    expect(await invalidRes.json()).toEqual({ error: 'Unauthorized cron request' });

    const validNoDbRes = await app.fetch(
      new Request('http://localhost/api/cron/daily-alerts', {
        headers: { Authorization: 'Bearer super-secret-cron-token' },
      }),
      envWithSecret,
    );
    expect(validNoDbRes.status).toBe(503);
  });

  it('createVercelBlobBucket() in-memory fallback round-trips put, get, and delete', async () => {
    const bucket = createVercelBlobBucket();
    const key = 'documents/test/sample.pdf';
    const payload = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);

    await bucket.put(key, payload, { httpMetadata: { contentType: 'application/pdf' } });

    const fetched = await bucket.get(key);
    expect(fetched).not.toBeNull();
    expect(fetched?.httpMetadata?.contentType).toBe('application/pdf');
    expect(new Uint8Array(await fetched!.arrayBuffer())).toEqual(payload);

    await bucket.delete(key);
    expect(await bucket.get(key)).toBeNull();
  });

  it('rolesRoutes blocks non-owner POST, PATCH, DELETE even with roles.manage permission', async () => {
    const testApp = new Hono<AppEnv>();
    testApp.use('*', async (c, next) => {
      c.set('auth', createMockAuth(['roles.manage']));
      c.set('db', {} as AppEnv['Variables']['db']);
      await next();
    });
    testApp.route('/roles', rolesRoutes);

    const postRes = await testApp.request('/roles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'CEO', position: 90, allowPermissions: [], denyPermissions: [] }),
    });
    expect(postRes.status).toBe(403);
    expect(await postRes.json()).toEqual({
      error: 'Only the Studio Owner can create, edit, or delete roles.',
    });

    const patchRes = await testApp.request('/roles/00000000-0000-4000-8000-000000000099', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed' }),
    });
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({
      error: 'Only the Studio Owner can create, edit, or delete roles.',
    });

    const delRes = await testApp.request('/roles/00000000-0000-4000-8000-000000000099', {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(403);
    expect(await delRes.json()).toEqual({
      error: 'Only the Studio Owner can create, edit, or delete roles.',
    });
  });

  it('membersRoutes blocks non-owner role assignment on POST and PATCH', async () => {
    const fakeSelectDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    };
    const fakePatchDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: '00000000-0000-4000-8000-000000000050',
                isOwner: false,
                email: 'dev@avunor.studio',
                fullName: 'Dev Member',
              },
            ],
            innerJoin: () => ({
              where: async () => [],
            }),
          }),
          innerJoin: () => ({
            where: async () => [],
          }),
        }),
      }),
    };

    const postApp = new Hono<AppEnv>();
    postApp.use('*', async (c, next) => {
      c.set('auth', createMockAuth(['members.manage']));
      c.set('db', fakeSelectDb as unknown as AppEnv['Variables']['db']);
      await next();
    });
    postApp.route('/members', membersRoutes);

    const postRes = await postApp.request('/members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'new@avunor.studio',
        fullName: 'New Member',
        roleIds: ['00000000-0000-4000-8000-000000000099'],
      }),
    });
    expect(postRes.status).toBe(403);
    expect(await postRes.json()).toEqual({
      error: 'Only the Studio Owner can assign or modify member roles.',
    });

    const patchApp = new Hono<AppEnv>();
    patchApp.use('*', async (c, next) => {
      c.set('auth', createMockAuth(['members.manage']));
      c.set('db', fakePatchDb as unknown as AppEnv['Variables']['db']);
      await next();
    });
    patchApp.route('/members', membersRoutes);

    const patchRes = await patchApp.request('/members/00000000-0000-4000-8000-000000000050', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roleIds: ['00000000-0000-4000-8000-000000000099'],
      }),
    });
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({
      error: 'Only the Studio Owner can assign or modify member roles.',
    });
  });
});
