import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { hasPermission } from '../../shared/permissions.js';
import type { TaskColumnStatus, TaskDTO, TaskPriority } from '../../shared/types.js';
import type { Database } from '../db/client.js';
import { clients, projectTasks, projects, teamMembers } from '../db/schema.js';
import { writeAuditLog } from '../lib/audit.js';
import type { AppEnv, AuthContext } from '../lib/context.js';
import { getClientIp, isUuid, requireAnyPermission } from '../middleware/auth.js';

const taskColumnStatusSchema = z.enum(['todo', 'in_progress', 'client_review', 'done']);
const taskPrioritySchema = z.enum(['low', 'medium', 'high', 'urgent']);
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const createTaskSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(4000).nullable().optional(),
  columnStatus: taskColumnStatusSchema.default('todo'),
  priority: taskPrioritySchema.default('medium'),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: isoDateSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).default(0),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  columnStatus: taskColumnStatusSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: isoDateSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
});

function toTaskColumnStatus(value: string): TaskColumnStatus {
  if (value === 'todo' || value === 'in_progress' || value === 'client_review' || value === 'done') {
    return value;
  }
  return 'todo';
}

function toTaskPriority(value: string): TaskPriority {
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'urgent') {
    return value;
  }
  return 'medium';
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function canAccessProject(auth: AuthContext, projectId: string): boolean {
  if (hasPermission(auth.permissions, 'projects.view_all')) {
    return true;
  }
  return auth.assignedProjectIds.includes(projectId);
}

interface JoinedTaskRow {
  task: typeof projectTasks.$inferSelect;
  projectName: string | null;
  clientName: string | null;
  assigneeName: string | null;
  assigneeAvatarUrl: string | null;
}

function mapTaskRow(row: JoinedTaskRow): TaskDTO {
  return {
    id: row.task.id,
    projectId: row.task.projectId,
    projectName: row.projectName ?? undefined,
    clientName: row.clientName ?? undefined,
    title: row.task.title,
    description: row.task.description,
    columnStatus: toTaskColumnStatus(row.task.columnStatus),
    priority: toTaskPriority(row.task.priority),
    assigneeId: row.task.assigneeId,
    assigneeName: row.assigneeName ?? null,
    assigneeAvatarUrl: row.assigneeAvatarUrl ?? null,
    dueDate: row.task.dueDate,
    sortOrder: row.task.sortOrder,
    createdBy: row.task.createdBy,
    createdAt: row.task.createdAt.toISOString(),
    updatedAt: row.task.updatedAt.toISOString(),
  };
}

async function fetchTaskDTO(db: Database, taskId: string): Promise<TaskDTO | null> {
  const rows = await db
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
    .leftJoin(teamMembers, eq(projectTasks.assigneeId, teamMembers.id))
    .where(eq(projectTasks.id, taskId))
    .limit(1);

  const row = rows[0];
  return row ? mapTaskRow(row) : null;
}

export const tasksRoutes = new Hono<AppEnv>();

tasksRoutes.get(
  '/',
  requireAnyPermission(['projects.view_all', 'projects.view_assigned']),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const canViewAll = hasPermission(auth.permissions, 'projects.view_all');

    const projectIdParam = c.req.query('projectId')?.trim();
    const columnStatusParam = c.req.query('columnStatus')?.trim();
    const priorityParam = c.req.query('priority')?.trim();
    const assigneeIdParam = c.req.query('assigneeId')?.trim();

    if (projectIdParam && !isUuid(projectIdParam)) {
      return c.json({ error: 'Invalid projectId filter' }, 400);
    }
    if (assigneeIdParam && !isUuid(assigneeIdParam)) {
      return c.json({ error: 'Invalid assigneeId filter' }, 400);
    }

    let columnStatusFilter: TaskColumnStatus | undefined;
    if (columnStatusParam) {
      const parsed = taskColumnStatusSchema.safeParse(columnStatusParam);
      if (!parsed.success) {
        return c.json({ error: 'Invalid columnStatus filter' }, 400);
      }
      columnStatusFilter = parsed.data;
    }

    let priorityFilter: TaskPriority | undefined;
    if (priorityParam) {
      const parsed = taskPrioritySchema.safeParse(priorityParam);
      if (!parsed.success) {
        return c.json({ error: 'Invalid priority filter' }, 400);
      }
      priorityFilter = parsed.data;
    }

    if (!canViewAll) {
      if (auth.assignedProjectIds.length === 0) {
        return c.json({ tasks: [] });
      }
      if (projectIdParam && !auth.assignedProjectIds.includes(projectIdParam)) {
        return c.json({ error: 'Access denied to this project' }, 403);
      }
    }

    const conditions = [];
    if (!canViewAll) {
      conditions.push(inArray(projectTasks.projectId, auth.assignedProjectIds));
    }
    if (projectIdParam) {
      conditions.push(eq(projectTasks.projectId, projectIdParam));
    }
    if (columnStatusFilter) {
      conditions.push(eq(projectTasks.columnStatus, columnStatusFilter));
    }
    if (priorityFilter) {
      conditions.push(eq(projectTasks.priority, priorityFilter));
    }
    if (assigneeIdParam) {
      conditions.push(eq(projectTasks.assigneeId, assigneeIdParam));
    }

    const rows = await db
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
      .leftJoin(teamMembers, eq(projectTasks.assigneeId, teamMembers.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(projectTasks.sortOrder), desc(projectTasks.createdAt));

    return c.json({ tasks: rows.map(mapTaskRow) });
  },
);

tasksRoutes.post(
  '/',
  requireAnyPermission(['projects.manage_milestones', 'projects.edit']),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = createTaskSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
    }

    const body = parsed.data;
    if (!canAccessProject(auth, body.projectId)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    const [projectRow] = await db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.id, body.projectId))
      .limit(1);

    if (!projectRow) {
      return c.json({ error: 'Project not found' }, 404);
    }

    if (body.assigneeId) {
      const [memberRow] = await db
        .select({ id: teamMembers.id })
        .from(teamMembers)
        .where(eq(teamMembers.id, body.assigneeId))
        .limit(1);
      if (!memberRow) {
        return c.json({ error: 'Assignee team member not found' }, 404);
      }
    }

    const [created] = await db
      .insert(projectTasks)
      .values({
        projectId: body.projectId,
        title: body.title,
        description: emptyToNull(body.description) ?? null,
        columnStatus: body.columnStatus,
        priority: body.priority,
        assigneeId: body.assigneeId ?? null,
        dueDate: body.dueDate ?? null,
        sortOrder: body.sortOrder,
        createdBy: auth.member.id,
      })
      .returning({ id: projectTasks.id, title: projectTasks.title });

    if (!created) {
      return c.json({ error: 'Failed to create task' }, 500);
    }

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'task.created',
      entityType: 'project_task',
      entityId: created.id,
      summary: `Created task "${created.title}" on "${projectRow.name}"`,
      metadata: { projectId: body.projectId, columnStatus: body.columnStatus, priority: body.priority },
      ipAddress: getClientIp(c),
    });

    const task = await fetchTaskDTO(db, created.id);
    return c.json({ task }, 201);
  },
);

tasksRoutes.patch(
  '/:id',
  requireAnyPermission(['projects.manage_milestones', 'projects.edit']),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const id = c.req.param('id');

    if (!isUuid(id)) {
      return c.json({ error: 'Invalid task ID' }, 400);
    }

    const [existing] = await db
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.id, id))
      .limit(1);

    if (!existing) {
      return c.json({ error: 'Task not found' }, 404);
    }

    if (!canAccessProject(auth, existing.projectId)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = updateTaskSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', issues: parsed.error.issues }, 400);
    }

    const body = parsed.data;
    if (body.assigneeId) {
      const [memberRow] = await db
        .select({ id: teamMembers.id })
        .from(teamMembers)
        .where(eq(teamMembers.id, body.assigneeId))
        .limit(1);
      if (!memberRow) {
        return c.json({ error: 'Assignee team member not found' }, 404);
      }
    }

    const [updated] = await db
      .update(projectTasks)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.description !== undefined
          ? { description: emptyToNull(body.description) ?? null }
          : {}),
        ...(body.columnStatus !== undefined ? { columnStatus: body.columnStatus } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
        ...(body.dueDate !== undefined ? { dueDate: body.dueDate } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        updatedAt: new Date(),
      })
      .where(eq(projectTasks.id, id))
      .returning({ id: projectTasks.id, title: projectTasks.title });

    if (!updated) {
      return c.json({ error: 'Failed to update task' }, 500);
    }

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'task.updated',
      entityType: 'project_task',
      entityId: updated.id,
      summary: `Updated task "${updated.title}"`,
      metadata: { projectId: existing.projectId, changes: Object.keys(body) },
      ipAddress: getClientIp(c),
    });

    const task = await fetchTaskDTO(db, updated.id);
    return c.json({ task });
  },
);

tasksRoutes.delete(
  '/:id',
  requireAnyPermission(['projects.manage_milestones', 'projects.edit']),
  async (c) => {
    const db = c.get('db');
    const auth = c.get('auth');
    const id = c.req.param('id');

    if (!isUuid(id)) {
      return c.json({ error: 'Invalid task ID' }, 400);
    }

    const [existing] = await db
      .select()
      .from(projectTasks)
      .where(eq(projectTasks.id, id))
      .limit(1);

    if (!existing) {
      return c.json({ error: 'Task not found' }, 404);
    }

    if (!canAccessProject(auth, existing.projectId)) {
      return c.json({ error: 'Access denied to this project' }, 403);
    }

    await db.delete(projectTasks).where(eq(projectTasks.id, id));

    await writeAuditLog(db, {
      actorMemberId: auth.member.id,
      actorEmail: auth.member.email,
      action: 'task.deleted',
      entityType: 'project_task',
      entityId: id,
      summary: `Deleted task "${existing.title}"`,
      metadata: { projectId: existing.projectId },
      ipAddress: getClientIp(c),
    });

    return c.json({ ok: true });
  },
);
