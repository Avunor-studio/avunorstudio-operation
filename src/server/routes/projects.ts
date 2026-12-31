import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { hasPermission } from '../../shared/permissions.js';
import type {
  BillingType,
  CurrencyCode,
  MilestoneDTO,
  MilestoneStatus,
  ProjectDTO,
  ProjectStatus,
} from '../../shared/types.js';
import type { Database } from '../db/client.js';
import {
  clients,
  documents,
  expenses,
  projectMembers,
  projectMilestones,
  projects,
  teamMembers,
} from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv, AuthContext } from '../lib/context.js';
import {
  getClientIp,
  isUuid,
  requireAnyPermission,
  requirePermission,
} from '../middleware/auth.js';

const projectStatusSchema = z.enum(['planned', 'active', 'on_hold', 'completed', 'archived']);
const billingTypeSchema = z.enum(['fixed', 'milestone', 'retainer', 'hourly']);
const currencySchema = z.enum(['INR', 'USD', 'EUR', 'GBP']);
const milestoneStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'blocked']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalHttpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine(
    (val) => {
      if (val.length === 0) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL must start with http:// or https://' },
  )
  .nullable()
  .optional();

const createProjectSchema = z.object({
  clientId: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  code: z.string().trim().max(40).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  status: projectStatusSchema.default('planned'),
  billingType: billingTypeSchema.default('fixed'),
  budgetPaise: z.number().int().min(0).default(0),
  currency: currencySchema.default('INR'),
  startDate: isoDateSchema.nullable().optional(),
  dueDate: isoDateSchema.nullable().optional(),
  driveFolderId: z.string().trim().max(200).nullable().optional(),
  driveFolderUrl: z.string().trim().url().max(500).nullable().optional().or(z.literal('')),
  revisionsIncluded: z.number().int().min(0).default(3),
  revisionsUsed: z.number().int().min(0).default(0),
  figmaUrl: optionalHttpUrlSchema,
  repoUrl: optionalHttpUrlSchema,
  stagingUrl: optionalHttpUrlSchema,
  liveUrl: optionalHttpUrlSchema,
  memberIds: z.array(z.string().uuid()).optional(),
});

const updateProjectSchema = createProjectSchema.omit({ memberIds: true }).partial();

const createMilestoneSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  status: milestoneStatusSchema.default('pending'),
  amountPaise: z.number().int().min(0).nullable().optional(),
  dueDate: isoDateSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).default(0),
});

const updateMilestoneSchema = createMilestoneSchema.partial();

const replaceMembersSchema = z.object({
  memberIds: z.array(z.string().uuid()),
});

function toProjectStatus(value: string): ProjectStatus {
  if (
    value === 'planned' ||
    value === 'active' ||
    value === 'on_hold' ||
    value === 'completed' ||
    value === 'archived'
  ) {
    return value;
  }
  return 'planned';
}

function toBillingType(value: string): BillingType {
  if (value === 'fixed' || value === 'milestone' || value === 'retainer' || value === 'hourly') {
    return value;
  }
  return 'fixed';
}

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') {
    return value;
  }
  return 'INR';
}

function toMilestoneStatus(value: string): MilestoneStatus {
  if (
    value === 'pending' ||
    value === 'in_progress' ||
    value === 'completed' ||
    value === 'blocked'
  ) {
    return value;
  }
  return 'pending';
}

function mapMilestoneRow(row: typeof projectMilestones.$inferSelect): MilestoneDTO {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    description: row.description,
    status: toMilestoneStatus(row.status),
    amountPaise: row.amountPaise,
    dueDate: row.dueDate,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function canSeeBudget(auth: AuthContext): boolean {
  return (
    hasPermission(auth.permissions, 'profit.view') ||
    hasPermission(auth.permissions, 'finance.view_dashboard') ||
    hasPermission(auth.permissions, 'projects.edit')
  );
}

function canAccessProject(auth: AuthContext, projectId: string): boolean {
  if (hasPermission(auth.permissions, 'projects.view_all')) {
    return true;
  }
  return auth.assignedProjectIds.includes(projectId);
}

async function hydrateProjects(
  db: Database,
  auth: AuthContext,
  rows: (typeof projects.$inferSelect)[],
): Promise<ProjectDTO[]> {
  if (rows.length === 0) return [];

  const projectIds = rows.map((r) => r.id);
  const clientIds = Array.from(new Set(rows.map((r) => r.clientId)));
  const showProfit = hasPermission(auth.permissions, 'profit.view');
  const showBudget = canSeeBudget(auth);

  const clientRows = await db
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(inArray(clients.id, clientIds));
  const clientNames = new Map<string, string>(clientRows.map((c) => [c.id, c.name]));

  const memberRows = await db
    .select({
      projectId: projectMembers.projectId,
      id: teamMembers.id,
      fullName: teamMembers.fullName,
      email: teamMembers.email,
      avatarUrl: teamMembers.avatarUrl,
      title: teamMembers.title,
    })
    .from(projectMembers)
    .innerJoin(teamMembers, eq(projectMembers.memberId, teamMembers.id))
    .where(inArray(projectMembers.projectId, projectIds));

  const membersByProject = new Map<
    string,
    { id: string; fullName: string; email: string; avatarUrl: string | null; title: string | null }[]
  >();
  for (const row of memberRows) {
    const list = membersByProject.get(row.projectId) ?? [];
    list.push({
      id: row.id,
      fullName: row.fullName,
      email: row.email,
      avatarUrl: row.avatarUrl,
      title: row.title,
    });
    membersByProject.set(row.projectId, list);
  }

  const milestoneRows = await db
    .select()
    .from(projectMilestones)
    .where(inArray(projectMilestones.projectId, projectIds))
    .orderBy(asc(projectMilestones.sortOrder), asc(projectMilestones.createdAt));

  const milestonesByProject = new Map<string, MilestoneDTO[]>();
  for (const m of milestoneRows) {
    const list = milestonesByProject.get(m.projectId) ?? [];
    list.push(mapMilestoneRow(m));
    milestonesByProject.set(m.projectId, list);
  }

  const invoicedMap = new Map<string, number>();
  const collectedMap = new Map<string, number>();
  const expenseMap = new Map<string, number>();

  if (showProfit) {
    const invoiceAgg = await db
      .select({
        projectId: documents.projectId,
        invoiced: sql<number>`coalesce(sum(${documents.totalPaise}), 0)::bigint`,
        collected: sql<number>`coalesce(sum(${documents.amountPaidPaise}), 0)::bigint`,
      })
      .from(documents)
      .where(
        and(
          inArray(documents.projectId, projectIds),
          eq(documents.type, 'invoice'),
          notInArray(documents.status, ['draft', 'void']),
        ),
      )
      .groupBy(documents.projectId);

    for (const row of invoiceAgg) {
      if (row.projectId) {
        invoicedMap.set(row.projectId, Number(row.invoiced));
        collectedMap.set(row.projectId, Number(row.collected));
      }
    }

    const expenseAgg = await db
      .select({
        projectId: expenses.projectId,
        total: sql<number>`coalesce(sum(${expenses.amountPaise}), 0)::bigint`,
      })
      .from(expenses)
      .where(inArray(expenses.projectId, projectIds))
      .groupBy(expenses.projectId);

    for (const row of expenseAgg) {
      if (row.projectId) {
        expenseMap.set(row.projectId, Number(row.total));
      }
    }
  }

  return rows.map((row) => {
    const invoicedPaise = invoicedMap.get(row.id) ?? 0;
    const collectedPaise = collectedMap.get(row.id) ?? 0;
    const expensePaise = expenseMap.get(row.id) ?? 0;

    return {
      id: row.id,
      clientId: row.clientId,
      clientName: clientNames.get(row.clientId) ?? undefined,
      name: row.name,
      code: row.code,
      description: row.description,
      status: toProjectStatus(row.status),
      billingType: toBillingType(row.billingType),
      budgetPaise: showBudget ? Number(row.budgetPaise) : 0,
      currency: toCurrency(row.currency),
      startDate: row.startDate,
      dueDate: row.dueDate,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      driveFolderId: row.driveFolderId,
      driveFolderUrl: row.driveFolderUrl,
      revisionsIncluded: row.revisionsIncluded,
      revisionsUsed: row.revisionsUsed,
      figmaUrl: row.figmaUrl,
      repoUrl: row.repoUrl,
      stagingUrl: row.stagingUrl,
      liveUrl: row.liveUrl,
      members: membersByProject.get(row.id) ?? [],
      milestones: milestonesByProject.get(row.id) ?? [],
      ...(showProfit
        ? {
            invoicedPaise,
            collectedPaise,
            expensePaise,
            profitPaise: collectedPaise - expensePaise,
          }
        : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export const projectsRoutes = new Hono<AppEnv>();

projectsRoutes.get(
  '/',
  requireAnyPermission(['projects.view_all', 'projects.view_assigned']),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const viewAll = hasPermission(auth.permissions, 'projects.view_all');

    let projectRows: (typeof projects.$inferSelect)[];
    if (viewAll) {
      projectRows = await db.select().from(projects).orderBy(desc(projects.updatedAt));
    } else {
      if (auth.assignedProjectIds.length === 0) {
        return c.json({ projects: [] });
      }
      projectRows = await db
        .select()
        .from(projects)
        .where(inArray(projects.id, auth.assignedProjectIds))
        .orderBy(desc(projects.updatedAt));
    }

    const hydrated = await hydrateProjects(db, auth, projectRows);
    return c.json({ projects: hydrated });
  },
);

projectsRoutes.get(
  '/:id',
  requireAnyPermission(['projects.view_all', 'projects.view_assigned']),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const id = c.req.param('id');

    if (!isUuid(id)) {
      return c.json({ error: 'Invalid project ID' }, 400);
    }

    if (!canAccessProject(auth, id)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    const [projectRow] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1);

    if (!projectRow) {
      return c.json({ error: 'Project not found' }, 404);
    }

    const [hydrated] = await hydrateProjects(db, auth, [projectRow]);
    return c.json({ project: hydrated });
  },
);

projectsRoutes.post('/', requirePermission('projects.create'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = createProjectSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  const [clientRow] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(eq(clients.id, body.clientId))
    .limit(1);

  if (!clientRow) {
    return c.json({ error: 'Client not found' }, 404);
  }

  const code = emptyToNull(body.code) ?? null;
  if (code) {
    const [existingCode] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.code, code))
      .limit(1);
    if (existingCode) {
      return c.json({ error: 'A project with that code already exists' }, 409);
    }
  }

  const [created] = await db
    .insert(projects)
    .values({
      clientId: body.clientId,
      name: body.name,
      code,
      description: emptyToNull(body.description) ?? null,
      status: body.status,
      billingType: body.billingType,
      budgetPaise: body.budgetPaise,
      currency: body.currency,
      startDate: body.startDate ?? null,
      dueDate: body.dueDate ?? null,
      completedAt: body.status === 'completed' ? new Date() : null,
      driveFolderId: emptyToNull(body.driveFolderId) ?? null,
      driveFolderUrl: emptyToNull(body.driveFolderUrl) ?? null,
      revisionsIncluded: body.revisionsIncluded,
      revisionsUsed: body.revisionsUsed,
      figmaUrl: emptyToNull(body.figmaUrl) ?? null,
      repoUrl: emptyToNull(body.repoUrl) ?? null,
      stagingUrl: emptyToNull(body.stagingUrl) ?? null,
      liveUrl: emptyToNull(body.liveUrl) ?? null,
      createdBy: auth.member.id,
    })
    .returning();

  if (!created) {
    return c.json({ error: 'Failed to create project' }, 500);
  }

  const memberIdsToAssign = Array.from(new Set(body.memberIds ?? []));
  if (memberIdsToAssign.length > 0) {
    const validMembers = await db
      .select({ id: teamMembers.id })
      .from(teamMembers)
      .where(inArray(teamMembers.id, memberIdsToAssign));
    if (validMembers.length > 0) {
      await db
        .insert(projectMembers)
        .values(validMembers.map((m) => ({ projectId: created.id, memberId: m.id })))
        .onConflictDoNothing();
    }
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'project.created',
    entityType: 'project',
    entityId: created.id,
    summary: `Created project "${created.name}"`,
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateProjects(db, auth, [created]);
  return c.json({ project: hydrated }, 201);
});

projectsRoutes.patch('/:id', requirePermission('projects.edit'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid project ID' }, 400);
  }

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const parsed = updateProjectSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
  }

  const [existing] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Project not found' }, 404);
  }

  const body = parsed.data;
  if (body.clientId !== undefined) {
    const [clientRow] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.id, body.clientId))
      .limit(1);
    if (!clientRow) {
      return c.json({ error: 'Client not found' }, 404);
    }
  }

  const nextCode = body.code !== undefined ? (emptyToNull(body.code) ?? null) : undefined;
  if (nextCode && nextCode !== existing.code) {
    const [dup] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.code, nextCode))
      .limit(1);
    if (dup) {
      return c.json({ error: 'A project with that code already exists' }, 409);
    }
  }

  let completedAtUpdate: { completedAt: Date | null } | undefined;
  if (body.status !== undefined) {
    if (body.status === 'completed' && !existing.completedAt) {
      completedAtUpdate = { completedAt: new Date() };
    } else if (body.status !== 'completed' && existing.status === 'completed') {
      completedAtUpdate = { completedAt: null };
    }
  }

  const [updated] = await db
    .update(projects)
    .set({
      ...(body.clientId !== undefined ? { clientId: body.clientId } : {}),
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(nextCode !== undefined ? { code: nextCode } : {}),
      ...(body.description !== undefined
        ? { description: emptyToNull(body.description) ?? null }
        : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.billingType !== undefined ? { billingType: body.billingType } : {}),
      ...(body.budgetPaise !== undefined ? { budgetPaise: body.budgetPaise } : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.startDate !== undefined ? { startDate: body.startDate } : {}),
      ...(body.dueDate !== undefined ? { dueDate: body.dueDate } : {}),
      ...(body.driveFolderId !== undefined
        ? { driveFolderId: emptyToNull(body.driveFolderId) ?? null }
        : {}),
      ...(body.driveFolderUrl !== undefined
        ? { driveFolderUrl: emptyToNull(body.driveFolderUrl) ?? null }
        : {}),
      ...(body.revisionsIncluded !== undefined
        ? { revisionsIncluded: body.revisionsIncluded }
        : {}),
      ...(body.revisionsUsed !== undefined ? { revisionsUsed: body.revisionsUsed } : {}),
      ...(body.figmaUrl !== undefined ? { figmaUrl: emptyToNull(body.figmaUrl) ?? null } : {}),
      ...(body.repoUrl !== undefined ? { repoUrl: emptyToNull(body.repoUrl) ?? null } : {}),
      ...(body.stagingUrl !== undefined
        ? { stagingUrl: emptyToNull(body.stagingUrl) ?? null }
        : {}),
      ...(body.liveUrl !== undefined ? { liveUrl: emptyToNull(body.liveUrl) ?? null } : {}),
      ...(completedAtUpdate ?? {}),
      updatedAt: new Date(),
    })
    .where(eq(projects.id, id))
    .returning();

  if (!updated) {
    return c.json({ error: 'Failed to update project' }, 500);
  }

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'project.updated',
    entityType: 'project',
    entityId: updated.id,
    summary: `Updated project "${updated.name}"`,
    metadata: { changes: Object.keys(body) },
    ipAddress: getClientIp(c),
  });

  const [hydrated] = await hydrateProjects(db, auth, [updated]);
  return c.json({ project: hydrated });
});

projectsRoutes.delete('/:id', requirePermission('projects.edit'), async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');
  const id = c.req.param('id');

  if (!isUuid(id)) {
    return c.json({ error: 'Invalid project ID' }, 400);
  }

  const [existing] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Project not found' }, 404);
  }

  await db.delete(projects).where(eq(projects.id, id));

  await writeAuditLog(db, {
    actorMemberId: auth.member.id,
    actorEmail: auth.member.email,
    action: 'project.deleted',
    entityType: 'project',
    entityId: id,
    summary: `Deleted project "${existing.name}"`,
    ipAddress: getClientIp(c),
  });

  return c.json({ deleted: true, id });
});

// Milestones
projectsRoutes.post(
  '/:id/milestones',
  requirePermission('projects.manage_milestones'),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const projectId = c.req.param('id');

    if (!isUuid(projectId)) {
      return c.json({ error: 'Invalid project ID' }, 400);
    }

    if (!canAccessProject(auth, projectId)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    const [projectRow] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    if (!projectRow) {
      return c.json({ error: 'Project not found' }, 404);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = createMilestoneSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
    }

    const body = parsed.data;
    const [created] = await db
      .insert(projectMilestones)
      .values({
        projectId,
        title: body.title,
        description: emptyToNull(body.description) ?? null,
        status: body.status,
        amountPaise: body.amountPaise ?? null,
        dueDate: body.dueDate ?? null,
        completedAt: body.status === 'completed' ? new Date() : null,
        sortOrder: body.sortOrder,
      })
      .returning();

    if (!created) {
      return c.json({ error: 'Failed to create milestone' }, 500);
    }

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'milestone.created',
      entityType: 'project_milestone',
      entityId: created.id,
      summary: `Added milestone "${created.title}"`,
      metadata: { projectId },
      ipAddress: getClientIp(c),
    });

    return c.json({ milestone: mapMilestoneRow(created) }, 201);
  },
);

projectsRoutes.patch(
  '/:id/milestones/:milestoneId',
  requirePermission('projects.manage_milestones'),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const projectId = c.req.param('id');
    const milestoneId = c.req.param('milestoneId');

    if (!isUuid(projectId) || !isUuid(milestoneId)) {
      return c.json({ error: 'Invalid project or milestone ID' }, 400);
    }

    if (!canAccessProject(auth, projectId)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    const [existing] = await db
      .select()
      .from(projectMilestones)
      .where(
        sql`${projectMilestones.id} = ${milestoneId} and ${projectMilestones.projectId} = ${projectId}`,
      )
      .limit(1);

    if (!existing) {
      return c.json({ error: 'Milestone not found' }, 404);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = updateMilestoneSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
    }

    const body = parsed.data;
    let completedAtUpdate: { completedAt: Date | null } | undefined;
    if (body.status !== undefined) {
      if (body.status === 'completed' && !existing.completedAt) {
        completedAtUpdate = { completedAt: new Date() };
      } else if (body.status !== 'completed' && existing.status === 'completed') {
        completedAtUpdate = { completedAt: null };
      }
    }

    const [updated] = await db
      .update(projectMilestones)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.description !== undefined
          ? { description: emptyToNull(body.description) ?? null }
          : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.amountPaise !== undefined ? { amountPaise: body.amountPaise } : {}),
        ...(body.dueDate !== undefined ? { dueDate: body.dueDate } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        ...(completedAtUpdate ?? {}),
        updatedAt: new Date(),
      })
      .where(eq(projectMilestones.id, milestoneId))
      .returning();

    if (!updated) {
      return c.json({ error: 'Failed to update milestone' }, 500);
    }

    return c.json({ milestone: mapMilestoneRow(updated) });
  },
);

projectsRoutes.delete(
  '/:id/milestones/:milestoneId',
  requirePermission('projects.manage_milestones'),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const projectId = c.req.param('id');
    const milestoneId = c.req.param('milestoneId');

    if (!isUuid(projectId) || !isUuid(milestoneId)) {
      return c.json({ error: 'Invalid project or milestone ID' }, 400);
    }

    if (!canAccessProject(auth, projectId)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    const [existing] = await db
      .select()
      .from(projectMilestones)
      .where(
        sql`${projectMilestones.id} = ${milestoneId} and ${projectMilestones.projectId} = ${projectId}`,
      )
      .limit(1);

    if (!existing) {
      return c.json({ error: 'Milestone not found' }, 404);
    }

    await db.delete(projectMilestones).where(eq(projectMilestones.id, milestoneId));
    return c.json({ deleted: true, id: milestoneId });
  },
);

// Team member assignments
projectsRoutes.put(
  '/:id/members',
  requirePermission('projects.manage_members'),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const projectId = c.req.param('id');

    if (!isUuid(projectId)) {
      return c.json({ error: 'Invalid project ID' }, 400);
    }

    if (!canAccessProject(auth, projectId) && !hasPermission(auth.permissions, 'projects.view_all')) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    const [projectRow] = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    if (!projectRow) {
      return c.json({ error: 'Project not found' }, 404);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = replaceMembersSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
    }

    const uniqueMemberIds = Array.from(new Set(parsed.data.memberIds));
    if (uniqueMemberIds.length > 0) {
      const existingMembers = await db
        .select({ id: teamMembers.id })
        .from(teamMembers)
        .where(inArray(teamMembers.id, uniqueMemberIds));
      if (existingMembers.length !== uniqueMemberIds.length) {
        return c.json({ error: 'One or more team member IDs do not exist' }, 400);
      }
    }

    await db.delete(projectMembers).where(eq(projectMembers.projectId, projectId));
    if (uniqueMemberIds.length > 0) {
      await db.insert(projectMembers).values(
        uniqueMemberIds.map((memberId) => ({
          projectId,
          memberId,
        })),
      );
    }

    const hydratedMembers = await db
      .select({
        id: teamMembers.id,
        fullName: teamMembers.fullName,
        email: teamMembers.email,
        avatarUrl: teamMembers.avatarUrl,
        title: teamMembers.title,
      })
      .from(projectMembers)
      .innerJoin(teamMembers, eq(projectMembers.memberId, teamMembers.id))
      .where(eq(projectMembers.projectId, projectId));

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'project.members_updated',
      entityType: 'project',
      entityId: projectId,
      summary: `Updated team members on project "${projectRow.name}"`,
      metadata: { memberIds: uniqueMemberIds },
      ipAddress: getClientIp(c),
    });

    return c.json({ projectId, members: hydratedMembers });
  },
);
