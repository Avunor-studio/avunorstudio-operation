import { Hono } from 'hono';
import type { MeResponse } from '../../shared/types.js';
import { studioSettings } from '../db/schema.js';
import type { AppEnv } from '../lib/context.js';

export const meRoutes = new Hono<AppEnv>();

meRoutes.get('/', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  const [settings] = await db
    .select({ studioName: studioSettings.studioName })
    .from(studioSettings)
    .limit(1);

  const response: MeResponse = {
    member: auth.member,
    permissions: auth.permissions,
    roles: auth.roles,
    highestRolePosition: auth.highestRolePosition,
    studioName: settings?.studioName ?? 'Avunor Studio',
    devBypass: auth.devBypass,
  };

  return c.json(response);
});
