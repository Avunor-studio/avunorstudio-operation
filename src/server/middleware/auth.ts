import { createClerkClient, verifyToken } from '@clerk/backend';
import { eq, sql } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import {
  DEFAULT_ROLE_PRESETS,
  hasPermission,
  isPermissionKey,
  resolveEffectivePermissions,
  type PermissionKey,
} from '../../shared/permissions.js';
import type { MemberStatus, RoleDTO, TeamMemberDTO } from '../../shared/types.js';
import { createDb, type Database } from '../db/client.js';
import {
  memberRoles,
  projectMembers,
  roles,
  studioSettings,
  teamMembers,
} from '../db/schema.js';
import type { AppEnv } from '../lib/context.js';

const DEFAULT_OWNER_EMAIL = 'owner@avunorstudio.com';
const seededDatabaseUrls = new Set<string>();

function normalizePermissionList(values: readonly string[] | null | undefined): PermissionKey[] {
  if (!values) return [];
  const out: PermissionKey[] = [];
  for (const value of values) {
    if (isPermissionKey(value)) {
      out.push(value);
    }
  }
  return out;
}

function normalizeStatus(status: string): MemberStatus {
  if (status === 'active' || status === 'invited' || status === 'suspended') {
    return status;
  }
  return 'invited';
}

export function mapRoleRow(row: typeof roles.$inferSelect, memberCount?: number): RoleDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    color: row.color,
    position: row.position,
    isSystem: row.isSystem,
    allowPermissions: normalizePermissionList(row.allowPermissions),
    denyPermissions: normalizePermissionList(row.denyPermissions),
    ...(memberCount !== undefined ? { memberCount } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function getClientIp(c: Context<AppEnv>): string | null {
  return (
    c.req.header('cf-connecting-ip') ??
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
    null
  );
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token ? token : null;
}

export function dbMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const databaseUrl = c.env.DATABASE_URL;
    if (!databaseUrl) {
      return c.json({ error: 'Database is not configured (missing DATABASE_URL)' }, 503);
    }
    const db = createDb(databaseUrl);
    c.set('db', db);
    await next();
  };
}

export async function ensureSeedData(db: Database): Promise<void> {
  const existingSettings = await db
    .select({ id: studioSettings.id })
    .from(studioSettings)
    .limit(1);

  if (existingSettings.length === 0) {
    await db.insert(studioSettings).values({
      studioName: 'Avunor Studio',
      defaultCurrency: 'INR',
      defaultTaxRateBps: 1800,
      invoicePrefix: 'INV',
      quotePrefix: 'QT',
      contractPrefix: 'CTR',
    });
  }

  for (const preset of DEFAULT_ROLE_PRESETS) {
    await db
      .insert(roles)
      .values({
        name: preset.name,
        description: preset.description,
        color: preset.color,
        position: preset.position,
        isSystem: preset.isSystem,
        allowPermissions: [...preset.allowPermissions],
        denyPermissions: [...preset.denyPermissions],
      })
      .onConflictDoNothing({ target: roles.name });
  }
}

async function ensureSeedDataCached(db: Database, databaseUrl: string | undefined): Promise<void> {
  const cacheKey = databaseUrl ?? '__default__';
  if (seededDatabaseUrls.has(cacheKey)) {
    return;
  }
  await ensureSeedData(db);
  seededDatabaseUrls.add(cacheKey);
}

async function assignOwnerRoleIfMissing(db: Database, memberId: string): Promise<void> {
  const [ownerRole] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, 'Owner'))
    .limit(1);

  if (!ownerRole) return;

  await db
    .insert(memberRoles)
    .values({
      memberId,
      roleId: ownerRole.id,
      assignedBy: memberId,
    })
    .onConflictDoNothing();
}

function readClaimString(payload: Record<string, unknown>, key: string): string | null {
  const val = payload[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

async function resolveClerkProfile(
  secretKey: string,
  clerkUserId: string,
  jwtClaims: Record<string, unknown>,
): Promise<{ email: string | null; fullName: string | null; avatarUrl: string | null }> {
  const emailFromJwt =
    readClaimString(jwtClaims, 'email') ??
    readClaimString(jwtClaims, 'email_address') ??
    readClaimString(jwtClaims, 'primary_email_address');
  const fullNameFromJwt = readClaimString(jwtClaims, 'name');
  const avatarFromJwt =
    readClaimString(jwtClaims, 'image_url') ?? readClaimString(jwtClaims, 'picture');

  if (emailFromJwt) {
    return {
      email: emailFromJwt.toLowerCase(),
      fullName: fullNameFromJwt,
      avatarUrl: avatarFromJwt,
    };
  }

  const clerk = createClerkClient({ secretKey });
  const user = await clerk.users.getUser(clerkUserId);
  const primaryEmail =
    user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ??
    user.emailAddresses[0]?.emailAddress ??
    null;
  const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || null;

  return {
    email: primaryEmail ? primaryEmail.toLowerCase() : null,
    fullName,
    avatarUrl: user.imageUrl || null,
  };
}

export function authMiddleware(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const db = c.get('db');
    await ensureSeedDataCached(db, c.env.DATABASE_URL);

    const authHeader = c.req.header('authorization');
    const token = extractBearerToken(authHeader);
    const devBypassEnabled = c.env.DEV_BYPASS_AUTH === 'true';
    const useDevBypass =
      devBypassEnabled &&
      (!c.env.CLERK_SECRET_KEY || !token || token === 'dev-bypass');

    let memberRow: typeof teamMembers.$inferSelect | undefined;
    let devBypass = false;
    let overrideRole: typeof roles.$inferSelect | null = null;

    if (useDevBypass) {
      devBypass = true;
      const ownerEmail = (c.env.OWNER_BOOTSTRAP_EMAIL || DEFAULT_OWNER_EMAIL).trim().toLowerCase();

      const [existing] = await db
        .select()
        .from(teamMembers)
        .where(eq(teamMembers.email, ownerEmail))
        .limit(1);

      if (existing) {
        memberRow = existing;
      } else {
        const [created] = await db
          .insert(teamMembers)
          .values({
            email: ownerEmail,
            fullName: 'Avunor Owner',
            title: 'Founder & Owner',
            status: 'active',
            isOwner: true,
            lastSeenAt: new Date(),
          })
          .returning();
        if (!created) {
          return c.json({ error: 'Failed to initialize dev owner account' }, 500);
        }
        memberRow = created;
        await assignOwnerRoleIfMissing(db, created.id);
      }

      const devRoleHeader = c.req.header('x-dev-role')?.trim();
      if (devRoleHeader && devRoleHeader.toLowerCase() !== 'owner') {
        const [matched] = await db
          .select()
          .from(roles)
          .where(sql`lower(${roles.name}) = ${devRoleHeader.toLowerCase()}`)
          .limit(1);

        if (!matched) {
          return c.json({ error: `Unknown X-Dev-Role: ${devRoleHeader}` }, 400);
        }
        overrideRole = matched;
      }
    } else {
      if (!token) {
        return c.json({ error: 'Authentication required' }, 401);
      }
      if (!c.env.CLERK_SECRET_KEY) {
        return c.json({ error: 'CLERK_SECRET_KEY is not configured' }, 503);
      }

      const verified = await verifyToken(token, {
        secretKey: c.env.CLERK_SECRET_KEY,
      });

      const verifiedPayload =
        verified && typeof verified === 'object' && 'data' in verified
          ? (verified.data as Record<string, unknown> | undefined)
          : (verified as unknown as Record<string, unknown> | undefined);

      const clerkUserId = typeof verifiedPayload?.sub === 'string' ? verifiedPayload.sub : null;

      if (!verifiedPayload || ('errors' in verified && verified.errors) || !clerkUserId) {
        return c.json({ error: 'Invalid or expired authentication token' }, 401);
      }

      const claims = verifiedPayload;

      const [byClerkId] = await db
        .select()
        .from(teamMembers)
        .where(eq(teamMembers.clerkUserId, clerkUserId))
        .limit(1);

      if (byClerkId) {
        memberRow = byClerkId;
      } else {
        const profile = await resolveClerkProfile(c.env.CLERK_SECRET_KEY, clerkUserId, claims);
        if (!profile.email) {
          return c.json(
            { error: 'Access denied. You are not an invited Avunor Studio team member.' },
            403,
          );
        }

        const [byEmail] = await db
          .select()
          .from(teamMembers)
          .where(sql`lower(${teamMembers.email}) = ${profile.email}`)
          .limit(1);

        if (byEmail) {
          memberRow = byEmail;
        } else {
          const bootstrapEmail = c.env.OWNER_BOOTSTRAP_EMAIL?.trim().toLowerCase();
          if (bootstrapEmail && profile.email === bootstrapEmail) {
            const [createdOwner] = await db
              .insert(teamMembers)
              .values({
                clerkUserId,
                email: profile.email,
                fullName: profile.fullName || 'Avunor Owner',
                avatarUrl: profile.avatarUrl,
                title: 'Owner',
                status: 'active',
                isOwner: true,
                lastSeenAt: new Date(),
              })
              .returning();
            if (!createdOwner) {
              return c.json({ error: 'Failed to provision owner account' }, 500);
            }
            memberRow = createdOwner;
            await assignOwnerRoleIfMissing(db, createdOwner.id);
          } else {
            return c.json(
              { error: 'Access denied. You are not an invited Avunor Studio team member.' },
              403,
            );
          }
        }

        if (memberRow.status === 'invited') {
          const [activated] = await db
            .update(teamMembers)
            .set({
              clerkUserId,
              status: 'active',
              avatarUrl: memberRow.avatarUrl ?? profile.avatarUrl,
              lastSeenAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(teamMembers.id, memberRow.id))
            .returning();
          if (activated) {
            memberRow = activated;
          }
        } else if (memberRow.status === 'active' && !memberRow.clerkUserId) {
          const [linked] = await db
            .update(teamMembers)
            .set({
              clerkUserId,
              avatarUrl: memberRow.avatarUrl ?? profile.avatarUrl,
              lastSeenAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(teamMembers.id, memberRow.id))
            .returning();
          if (linked) {
            memberRow = linked;
          }
        }
      }

      if (memberRow.status === 'suspended') {
        return c.json(
          { error: 'Access denied. You are not an invited Avunor Studio team member.' },
          403,
        );
      }

      if (memberRow.status === 'invited') {
        const [activated] = await db
          .update(teamMembers)
          .set({
            status: 'active',
            clerkUserId,
            lastSeenAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(teamMembers.id, memberRow.id))
          .returning();
        if (activated) {
          memberRow = activated;
        }
      }
    }

    let roleDTOs: RoleDTO[];
    let effectiveIsOwner: boolean;
    let allowOverrides: PermissionKey[];
    let denyOverrides: PermissionKey[];

    if (overrideRole) {
      effectiveIsOwner = false;
      roleDTOs = [mapRoleRow(overrideRole)];
      allowOverrides = [];
      denyOverrides = [];
    } else {
      effectiveIsOwner = memberRow.isOwner;
      const assignedRows = await db
        .select({ role: roles })
        .from(memberRoles)
        .innerJoin(roles, eq(memberRoles.roleId, roles.id))
        .where(eq(memberRoles.memberId, memberRow.id));

      roleDTOs = assignedRows
        .map((r) => mapRoleRow(r.role))
        .sort((a, b) => b.position - a.position);
      allowOverrides = normalizePermissionList(memberRow.allowOverrides);
      denyOverrides = normalizePermissionList(memberRow.denyOverrides);
    }

    const maxRolePos = roleDTOs.reduce((max, r) => (r.position > max ? r.position : max), 0);
    const highestRolePosition = effectiveIsOwner ? Math.max(100, maxRolePos) : maxRolePos;

    const permissions = resolveEffectivePermissions({
      isOwner: effectiveIsOwner,
      roles: roleDTOs,
      memberOverrides: {
        allow: allowOverrides,
        deny: denyOverrides,
      },
    });

    const projectRows = await db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.memberId, memberRow.id));

    const assignedProjectIds = projectRows.map((p) => p.projectId);

    const memberDto: TeamMemberDTO = {
      id: memberRow.id,
      clerkUserId: memberRow.clerkUserId,
      email: memberRow.email,
      fullName: memberRow.fullName,
      avatarUrl: memberRow.avatarUrl,
      title: memberRow.title,
      status: normalizeStatus(memberRow.status),
      isOwner: effectiveIsOwner,
      roles: roleDTOs.map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        position: r.position,
      })),
      allowOverrides,
      denyOverrides,
      highestRolePosition,
      lastSeenAt: memberRow.lastSeenAt ? memberRow.lastSeenAt.toISOString() : null,
      createdAt: memberRow.createdAt.toISOString(),
      updatedAt: memberRow.updatedAt.toISOString(),
    };

    c.set('auth', {
      member: memberDto,
      roles: roleDTOs,
      permissions,
      highestRolePosition,
      assignedProjectIds,
      devBypass,
    });

    await next();
  };
}

export function requirePermission(perm: PermissionKey): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth || !hasPermission(auth.permissions, perm)) {
      return c.json({ error: 'Missing required permission', permission: perm }, 403);
    }
    await next();
  };
}

export function requireAnyPermission(perms: PermissionKey[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get('auth');
    const allowed = auth && perms.some((perm) => hasPermission(auth.permissions, perm));
    if (!allowed) {
      return c.json(
        {
          error: 'Missing required permission',
          permission: perms[0] ?? 'unknown',
          permissions: perms,
        },
        403,
      );
    }
    await next();
  };
}
