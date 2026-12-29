import { eq, inArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  ALL_PERMISSIONS,
  canManageRole,
  isPermissionKey,
  type PermissionKey,
} from '../../shared/permissions.js';
import type { MemberStatus, TeamMemberDTO } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { memberRoles, roles, teamMembers } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv } from '../lib/context.js';
import {
  getClientIp,
  isUuid,
  requireAnyPermission,
  requirePermission,
} from '../middleware/auth.js';

const permissionEnum = z.enum(ALL_PERMISSIONS);

const createMemberSchema = z.object({
  email: z.string().trim().email().max(255),
  fullName: z.string().trim().min(1).max(120),
  title: z.string().trim().max(120).nullable().optional(),
  roleIds: z.array(z.string().uuid()).default([]),
});

const updateMemberSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().max(120).nullable().optional(),
  status: z.enum(['active', 'invited', 'suspended']).optional(),
  roleIds: z.array(z.string().uuid()).optional(),
  allowOverrides: z.array(permissionEnum).optional(),
  denyOverrides: z.array(permissionEnum).optional(),
});

function toPermissions(values: readonly string[] | null | undefined): PermissionKey[] {
  if (!values) return [];
  return values.filter((v): v is PermissionKey => isPermissionKey(v));
}

function toMemberStatus(value: string): MemberStatus {
  if (value === 'active' || value === 'invited' || value === 'suspended') {
    return value;
  }
  return 'invited';
}

async function hydrateMember(db: Database, member: typeof teamMembers.$inferSelect): Promise<TeamMemberDTO> {
  const assignedRows = await db
    .select({
      id: roles.id,
      name: roles.name,
      color: roles.color,
      position: roles.position,
    })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(eq(memberRoles.memberId, member.id));

  assignedRows.sort((a, b) => b.position - a.position);
  const maxPos = assignedRows.reduce((max, r) => (r.position > max ? r.position : max), 0);

  return {
    id: member.id,
    clerkUserId: member.clerkUserId,
    email: member.email,
    fullName: member.fullName,
    avatarUrl: member.avatarUrl,
    title: member.title,
    status: toMemberStatus(member.status),
    isOwner: member.isOwner,
    roles: assignedRows,
    allowOverrides: toPermissions(member.allowOverrides),
    denyOverrides: toPermissions(member.denyOverrides),
    highestRolePosition: member.isOwner ? Math.max(100, maxPos) : maxPos,
    lastSeenAt: member.lastSeenAt ? member.lastSeenAt.toISOString() : null,
    createdAt: member.createdAt.toISOString(),
    updatedAt: member.updatedAt.toISOString(),
  };
}

export const membersRoutes = new Hono<AppEnv>();

membersRoutes.get(
  '/',
  requireAnyPermission(['members.manage', 'projects.manage_members', 'roles.manage']),
  async (c) => {
    const db = c.get('db');
    const memberRows = await db
      .select()
      .from(teamMembers)
      .orderBy(teamMembers.fullName);

    const assignments = await db
      .select({
        memberId: memberRoles.memberId,
        id: roles.id,
        name: roles.name,
        color: roles.color,
        position: roles.position,
      })
      .from(memberRoles)
      .innerJoin(roles, eq(memberRoles.roleId, roles.id));

    const rolesByMember = new Map<string, { id: string; name: string; color: string; position: number }[]>();
    for (const row of assignments) {
      const list = rolesByMember.get(row.memberId) ?? [];
      list.push({
        id: row.id,
        name: row.name,
        color: row.color,
        position: row.position,
      });
      rolesByMember.set(row.memberId, list);
    }

    const result: TeamMemberDTO[] = memberRows.map((member) => {
      const memberRoleList = (rolesByMember.get(member.id) ?? []).sort(
        (a, b) => b.position - a.position,
      );
      const maxPos = memberRoleList.reduce((max, r) => (r.position > max ? r.position : max), 0);
      return {
        id: member.id,
        clerkUserId: member.clerkUserId,
        email: member.email,
        fullName: member.fullName,
        avatarUrl: member.avatarUrl,
        title: member.title,
        status: toMemberStatus(member.status),
        isOwner: member.isOwner,
        roles: memberRoleList,
        allowOverrides: toPermissions(member.allowOverrides),
        denyOverrides: toPermissions(member.denyOverrides),
        highestRolePosition: member.isOwner ? Math.max(100, maxPos) : maxPos,
        lastSeenAt: member.lastSeenAt ? member.lastSeenAt.toISOString() : null,
        createdAt: member.createdAt.toISOString(),
        updatedAt: member.updatedAt.toISOString(),
      };
    });

    return c.json({ members: result });
  },
);

membersRoutes.post('/', requirePermission('members.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createMemberSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  const email = body.email.toLowerCase();
  const uniqueRoleIds = Array.from(new Set(body.roleIds));

  const [existing] = await db
    .select({ id: teamMembers.id })
    .from(teamMembers)
    .where(sql`lower(${teamMembers.email}) = ${email}`)
    .limit(1);

  if (existing) {
    return c.json({ error: 'A team member with that email already exists' }, 409);
  }

  if (uniqueRoleIds.length > 0) {
    if (!auth.member.isOwner) {
      return c.json({ error: 'Only the Studio Owner can assign or modify member roles.' }, 403);
    }

    const roleRows = await db
      .select()
      .from(roles)
      .where(inArray(roles.id, uniqueRoleIds));

    if (roleRows.length !== uniqueRoleIds.length) {
      return c.json({ error: 'One or more assigned roles do not exist' }, 400);
    }

    for (const role of roleRows) {
      if (role.isSystem && role.name.toLowerCase() === 'owner') {
        return c.json({ error: 'The Owner role cannot be assigned to another member.' }, 403);
      }
      if (!canManageRole(auth.member.isOwner, auth.highestRolePosition, role.position)) {
        return c.json(
          { error: `Cannot assign role "${role.name}" at or above your highest role position` },
          403,
        );
      }
    }
  }

  const [created] = await db
    .insert(teamMembers)
    .values({
      email,
      fullName: body.fullName,
      title: body.title ?? null,
      status: 'invited',
      isOwner: false,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to invite team member' }, 500);
  }

  if (uniqueRoleIds.length > 0) {
    await db.insert(memberRoles).values(
      uniqueRoleIds.map((roleId) => ({
        memberId: created.id,
        roleId,
        assignedBy: auth.member.id,
      })),
    );
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'member.invited',
    entityType: 'team_member',
    entityId: created.id,
    summary: `Invited team member ${created.fullName} (${created.email})`,
    metadata: { roleIds: uniqueRoleIds },
    ipAddress: getClientIp(c),
  });

  return c.json({ member: await hydrateMember(db, created) }, 201);
});

membersRoutes.patch('/:id', requirePermission('members.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid member ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateMemberSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [target] = await db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.id, id))
    .limit(1);

  if (!target) {
    return c.json({ error: 'Team member not found' }, 404);
  }

  if (target.isOwner && !auth.member.isOwner) {
    return c.json({ error: 'Only an Owner can modify another Owner account' }, 403);
  }

  const body = parsed.data;
  if (target.isOwner && body.status === 'suspended') {
    return c.json({ error: 'Owner account cannot be suspended' }, 403);
  }
  if (target.id === auth.member.id && body.status === 'suspended') {
    return c.json({ error: 'You cannot suspend your own account' }, 400);
  }

  const currentRoles = await db
    .select({ role: roles })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(eq(memberRoles.memberId, target.id));

  if (!auth.member.isOwner) {
    const targetHighest = currentRoles.reduce(
      (max, r) => (r.role.position > max ? r.role.position : max),
      0,
    );
    if (currentRoles.length > 0 && targetHighest >= auth.highestRolePosition) {
      return c.json(
        { error: 'Cannot modify a member at or above your highest role position' },
        403,
      );
    }
  }

  if (body.roleIds !== undefined) {
    if (!auth.member.isOwner) {
      return c.json({ error: 'Only the Studio Owner can assign or modify member roles.' }, 403);
    }

    const uniqueRoleIds = Array.from(new Set(body.roleIds));
    if (uniqueRoleIds.length > 0) {
      const roleRows = await db
        .select()
        .from(roles)
        .where(inArray(roles.id, uniqueRoleIds));

      if (roleRows.length !== uniqueRoleIds.length) {
        return c.json({ error: 'One or more assigned roles do not exist' }, 400);
      }

      for (const role of roleRows) {
        if (role.isSystem && role.name.toLowerCase() === 'owner' && !target.isOwner) {
          return c.json({ error: 'The Owner role cannot be assigned to another member.' }, 403);
        }
        if (!canManageRole(auth.member.isOwner, auth.highestRolePosition, role.position)) {
          return c.json(
            { error: `Cannot assign role "${role.name}" at or above your highest role position` },
            403,
          );
        }
      }
    }

    await db.delete(memberRoles).where(eq(memberRoles.memberId, target.id));
    if (uniqueRoleIds.length > 0) {
      await db.insert(memberRoles).values(
        uniqueRoleIds.map((roleId) => ({
          memberId: target.id,
          roleId,
          assignedBy: auth.member.id,
        })),
      );
    }
  }

  const [updated] = await db
    .update(teamMembers)
    .set({
      ...(body.fullName !== undefined ? { fullName: body.fullName } : {}),
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.allowOverrides !== undefined
        ? { allowOverrides: Array.from(new Set(body.allowOverrides)) }
        : {}),
      ...(body.denyOverrides !== undefined
        ? { denyOverrides: Array.from(new Set(body.denyOverrides)) }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(teamMembers.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update team member' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'member.updated',
    entityType: 'team_member',
    entityId: updated.id,
    summary: `Updated team member ${updated.fullName} (${updated.email})`,
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  return c.json({ member: await hydrateMember(db, updated) });
});

membersRoutes.delete('/:id', requirePermission('members.manage'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid member ID' }, 400);
  }

  if (id === auth.member.id) {
    return c.json({ error: 'You cannot delete your own account' }, 400);
  }

  const [target] = await db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.id, id))
    .limit(1);

  if (!target) {
    return c.json({ error: 'Team member not found' }, 404);
  }

  if (target.isOwner) {
    return c.json({ error: 'Owner account cannot be deleted' }, 403);
  }

  if (!auth.member.isOwner) {
    const currentRoles = await db
      .select({ position: roles.position })
      .from(memberRoles)
      .innerJoin(roles, eq(memberRoles.roleId, roles.id))
      .where(eq(memberRoles.memberId, target.id));

    const targetHighest = currentRoles.reduce(
      (max, r) => (r.position > max ? r.position : max),
      0,
    );
    if (currentRoles.length > 0 && targetHighest >= auth.highestRolePosition) {
      return c.json(
        { error: 'Cannot delete a member at or above your highest role position' },
        403,
      );
    }
  }

  await db.delete(teamMembers).where(eq(teamMembers.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'member.deleted',
    entityType: 'team_member',
    entityId: target.id,
    summary: `Removed team member ${target.fullName} (${target.email})`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true, id: target.id });
});
