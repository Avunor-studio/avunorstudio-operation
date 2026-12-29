import { desc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  canManageRole,
} from '../../shared/permissions.js';
import { memberRoles, roles } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import { getClientIp, isUuid, mapRoleRow, requirePermission } from '../middleware/auth.js';

const permissionEnum = z.enum(ALL_PERMISSIONS);

const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).nullable().optional(),
  color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  position: z.number().int().min(0).max(999),
  allowPermissions: z.array(permissionEnum).default([]),
  denyPermissions: z.array(permissionEnum).default([]),
});

const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  position: z.number().int().min(0).max(999).optional(),
  allowPermissions: z.array(permissionEnum).optional(),
  denyPermissions: z.array(permissionEnum).optional(),
});

function dedupe(values: readonly string[]): string[] {
  return Array.from(new Set(values));
}

export const rolesRoutes = new Hono<AppEnv>();

rolesRoutes.get('/', async (c) => {
  const db = c.get('db');

  const roleRows = await db
    .select()
    .from(roles)
    .orderBy(desc(roles.position), roles.name);

  const countRows = await db
    .select({
      roleId: memberRoles.roleId,
      memberCount: sql<number>`count(*)::int`,
    })
    .from(memberRoles)
    .groupBy(memberRoles.roleId);

  const countsByRole = new Map<string, number>();
  for (const row of countRows) {
    countsByRole.set(row.roleId, Number(row.memberCount));
  }

  return c.json({
    roles: roleRows.map((row) => mapRoleRow(row, countsByRole.get(row.id) ?? 0)),
  });
});

rolesRoutes.post('/', requirePermission('roles.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  if (!auth.member.isOwner) {
    return c.json({ error: 'Only the Studio Owner can create, edit, or delete roles.' }, 403);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createRoleSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  if (!canManageRole(auth.member.isOwner, auth.highestRolePosition, body.position)) {
    return c.json(
      { error: 'Cannot create a role at or above your highest role position' },
      403,
    );
  }

  const [existing] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(sql`lower(${roles.name}) = ${body.name.toLowerCase()}`)
    .limit(1);

  if (existing) {
    return c.json({ error: 'A role with that name already exists' }, 409);
  }

  const [created] = await db
    .insert(roles)
    .values({
      name: body.name,
      description: body.description ?? null,
      color: body.color ?? '#52525b',
      position: body.position,
      isSystem: false,
      allowPermissions: dedupe(body.allowPermissions),
      denyPermissions: dedupe(body.denyPermissions),
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create role' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'role.created',
    entityType: 'role',
    entityId: created.id,
    summary: `Created role "${created.name}" at position ${created.position}`,
    metadata: {
      position: created.position,
      allowCount: created.allowPermissions.length,
      denyCount: created.denyPermissions.length,
    },
    ipAddress: getClientIp(c),
  });

  return c.json({ role: mapRoleRow(created, 0) }, 201);
});

rolesRoutes.patch('/:id', requirePermission('roles.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  if (!auth.member.isOwner) {
    return c.json({ error: 'Only the Studio Owner can create, edit, or delete roles.' }, 403);
  }

  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid role ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateRoleSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [existing] = await db
    .select()
    .from(roles)
    .where(eq(roles.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Role not found' }, 404);
  }

  const body = parsed.data;
  const isOwnerSystemRole = existing.isSystem && existing.name.toLowerCase() === 'owner';
  if (isOwnerSystemRole) {
    if (
      (body.name !== undefined && body.name !== existing.name) ||
      (body.position !== undefined && body.position !== existing.position) ||
      body.allowPermissions !== undefined ||
      body.denyPermissions !== undefined
    ) {
      return c.json(
        { error: 'The Owner system role name, position, and permissions are locked' },
        403,
      );
    }
  }

  if (!canManageRole(auth.member.isOwner, auth.highestRolePosition, existing.position)) {
    return c.json(
      { error: 'Cannot modify a role at or above your highest role position' },
      403,
    );
  }

  if (
    body.position !== undefined &&
    !canManageRole(auth.member.isOwner, auth.highestRolePosition, body.position)
  ) {
    return c.json(
      { error: 'Cannot move a role to or above your highest role position' },
      403,
    );
  }

  if (body.name !== undefined && body.name.toLowerCase() !== existing.name.toLowerCase()) {
    const [duplicate] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(sql`lower(${roles.name}) = ${body.name.toLowerCase()}`)
      .limit(1);
    if (duplicate) {
      return c.json({ error: 'A role with that name already exists' }, 409);
    }
  }

  const [updated] = await db
    .update(roles)
    .set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.color !== undefined ? { color: body.color } : {}),
      ...(body.position !== undefined ? { position: body.position } : {}),
      ...(body.allowPermissions !== undefined
        ? { allowPermissions: dedupe(body.allowPermissions) }
        : {}),
      ...(body.denyPermissions !== undefined
        ? { denyPermissions: dedupe(body.denyPermissions) }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(roles.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update role' }, 500);
  }

  const [countRow] = await db
    .select({ memberCount: sql<number>`count(*)::int` })
    .from(memberRoles)
    .where(eq(memberRoles.roleId, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'role.updated',
    entityType: 'role',
    entityId: updated.id,
    summary: `Updated role "${updated.name}"`,
    metadata: {
      changes: Object.keys(body),
      position: updated.position,
    },
    ipAddress: getClientIp(c),
  });

  return c.json({ role: mapRoleRow(updated, Number(countRow?.memberCount ?? 0)) });
});

rolesRoutes.delete('/:id', requirePermission('roles.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  if (!auth.member.isOwner) {
    return c.json({ error: 'Only the Studio Owner can create, edit, or delete roles.' }, 403);
  }

  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid role ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(roles)
    .where(eq(roles.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Role not found' }, 404);
  }

  if (existing.isSystem) {
    return c.json({ error: 'System roles cannot be deleted' }, 403);
  }

  if (!canManageRole(auth.member.isOwner, auth.highestRolePosition, existing.position)) {
    return c.json(
      { error: 'Cannot delete a role at or above your highest role position' },
      403,
    );
  }

  await db.delete(roles).where(eq(roles.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'role.deleted',
    entityType: 'role',
    entityId: existing.id,
    summary: `Deleted role "${existing.name}"`,
    metadata: { position: existing.position },
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true, id: existing.id });
});
