import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { hasPermission, type PermissionKey } from '../../shared/permissions.js';
import type { Database } from '../db/client.js';
import {
  clients,
  documentItems,
  documents,
  expenses,
  outreachLeads,
  outreachSkills,
  payments,
  projectTasks,
  projects,
  renewalsAssets,
  studioSettings,
  teamMembers,
} from '../db/schema.js';
import type { AuthContext } from '../lib/context.js';
import { generateShareToken } from '../lib/crypto.js';
import { convertOutreachLeadToClient } from '../routes/outreach.js';
import { calculateDocumentTotals, formatINR, getNextDocumentNumber } from '../services/gst.js';
import { generateOutreachSequenceForLead } from '../services/outreach-ai.js';
import {
  auditAndPersistLead,
  auditProspectWebsite,
  mapOutreachLeadRow,
} from '../services/outreach-audit.js';
import {
  ensureDefaultOutreachSkills,
  mapOutreachSkillRow,
} from '../services/outreach-skills.js';

export interface ToolExecutionContext {
  db: Database;
  auth: AuthContext;
  env: Env;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  mode: 'read' | 'write';
  requiredPermission: PermissionKey;
  alternativePermissions?: readonly PermissionKey[];
  parametersJsonSchema: Record<string, unknown>;
  argsSchema: z.ZodType;
  summarize: (args: Record<string, unknown>) => string;
  execute: (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<unknown>;
}

const listClientsSchema = z.object({
  search: z.string().optional(),
  includeArchived: z.boolean().optional(),
});

const listProjectsSchema = z.object({
  status: z.enum(['planned', 'active', 'on_hold', 'completed', 'archived']).optional(),
  clientId: z.string().uuid().optional(),
});

const listInvoicesSchema = z.object({
  status: z
    .enum(['draft', 'sent', 'viewed', 'accepted', 'partially_paid', 'paid', 'overdue', 'void', 'rejected'])
    .optional(),
  overdueOnly: z.boolean().optional(),
  clientId: z.string().uuid().optional(),
});

const listRenewalsSchema = z.object({
  daysAhead: z.number().int().min(1).max(365).optional(),
  category: z.enum(['domain', 'hosting', 'ssl', 'saas', 'email', 'license', 'other']).optional(),
});

const financialSummarySchema = z.object({
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const createClientSchema = z.object({
  name: z.string().min(1).max(200),
  companyName: z.string().max(200).optional(),
  email: z.string().email().optional(),
  phone: z.string().max(40).optional(),
  whatsapp: z.string().max(40).optional(),
  billingAddress: z.string().max(500).optional(),
  gstin: z.string().max(20).optional(),
  stateCode: z.string().max(10).optional(),
  currency: z.enum(['INR', 'USD', 'EUR', 'GBP']).optional(),
});

const createProjectSchema = z.object({
  clientId: z.string().uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  status: z.enum(['planned', 'active', 'on_hold']).optional(),
  billingType: z.enum(['fixed', 'milestone', 'retainer', 'hourly']).optional(),
  budgetPaise: z.number().int().min(0).optional(),
  currency: z.enum(['INR', 'USD', 'EUR', 'GBP']).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const createInvoiceDraftSchema = z.object({
  clientId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  title: z.string().max(200).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  isInterstate: z.boolean().optional(),
  discountPaise: z.number().int().min(0).optional(),
  notes: z.string().max(1000).optional(),
  items: z
    .array(
      z.object({
        description: z.string().min(1).max(300),
        hsnSac: z.string().max(20).optional(),
        quantity: z.number().positive(),
        unit: z.string().max(30).optional(),
        unitPricePaise: z.number().int().min(0),
        taxRateBps: z.number().int().min(0).max(5000).optional(),
      }),
    )
    .min(1),
});

const recordPaymentSchema = z.object({
  documentId: z.string().uuid(),
  amountPaise: z.number().int().positive(),
  method: z.enum(['bank_transfer', 'upi', 'card', 'cash', 'cheque', 'other']),
  reference: z.string().max(120).optional(),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().max(500).optional(),
});

const logExpenseSchema = z.object({
  category: z.string().min(1).max(80),
  description: z.string().min(1).max(300),
  amountPaise: z.number().int().positive(),
  taxPaise: z.number().int().min(0).optional(),
  vendor: z.string().max(160).optional(),
  projectId: z.string().uuid().optional(),
  clientId: z.string().uuid().optional(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  isReimbursable: z.boolean().optional(),
});

const createRenewalSchema = z.object({
  name: z.string().min(1).max(200),
  category: z.enum(['domain', 'hosting', 'ssl', 'saas', 'email', 'license', 'other']),
  renewsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  costPaise: z.number().int().min(0),
  chargePaise: z.number().int().min(0).optional(),
  provider: z.string().max(120).optional(),
  identifier: z.string().max(200).optional(),
  clientId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  billingCycleMonths: z.number().int().min(1).max(120).optional(),
  ownerResponsible: z.enum(['studio', 'client']).optional(),
});

const taskColumnStatusSchema = z.enum(['todo', 'in_progress', 'client_review', 'done']);
const taskPrioritySchema = z.enum(['low', 'medium', 'high', 'urgent']);

const listTasksSchema = z.object({
  projectId: z.string().uuid().optional(),
  columnStatus: taskColumnStatusSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().uuid().optional(),
});

const createTaskSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(4000).optional(),
  columnStatus: taskColumnStatusSchema.optional(),
  priority: taskPrioritySchema.optional(),
  assigneeId: z.string().uuid().optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sortOrder: z.number().int().min(0).optional(),
});

const moveTaskSchema = z.object({
  taskId: z.string().uuid(),
  columnStatus: taskColumnStatusSchema,
  sortOrder: z.number().int().min(0).optional(),
});

const listOutreachLeadsSchema = z.object({
  segment: z.enum(['local_business', 'global_saas', 'global_founder', 'custom']).optional(),
  stage: z
    .enum([
      'new',
      'audited',
      'drafted',
      'queued',
      'contacted',
      'replied',
      'interested',
      'converted',
      'not_interested',
      'suppressed',
    ])
    .optional(),
  search: z.string().optional(),
});

const listOutreachSkillsSchema = z.object({
  segment: z.enum(['local_business', 'global_saas', 'global_founder', 'custom']).optional(),
  activeOnly: z.boolean().optional(),
});

const auditProspectWebsiteSchema = z.object({
  leadId: z.string().uuid().optional(),
  url: z.string().trim().min(3).max(500).optional(),
});

const generateOutreachDraftsSchema = z.object({
  leadId: z.string().uuid(),
  skillId: z.string().uuid(),
  campaignId: z.string().uuid().optional(),
});

const convertLeadToClientSchema = z.object({
  leadId: z.string().uuid(),
  createDraftQuote: z.boolean().optional(),
  quoteTitle: z.string().trim().max(240).optional(),
  quoteItems: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(400),
        amountMajor: z.number().positive(),
        currency: z.enum(['INR', 'USD']).optional(),
      }),
    )
    .max(20)
    .optional(),
});

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export const AGENT_TOOLS: readonly AgentToolDefinition[] = [
  // -------------------------------------------------------------------------
  // READ TOOLS
  // -------------------------------------------------------------------------
  {
    name: 'list_clients',
    description: 'List Avunor Studio clients. Contact fields (email, phone, WhatsApp, address) are automatically masked if the caller lacks clients.view_contacts.',
    mode: 'read',
    requiredPermission: 'clients.view',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        search: { type: 'STRING', description: 'Optional case-insensitive filter on client name or company.' },
        includeArchived: { type: 'BOOLEAN', description: 'Include archived clients if true.' },
      },
    },
    argsSchema: listClientsSchema,
    summarize: (args) => `List clients${args.search ? ` matching "${String(args.search)}"` : ''}`,
    async execute(rawArgs, { db, auth }) {
      const args = listClientsSchema.parse(rawArgs);
      const canSeeContacts = hasPermission(auth.permissions, 'clients.view_contacts');

      const rows = args.includeArchived
        ? await db.select().from(clients).orderBy(clients.name).limit(100)
        : await db.select().from(clients).where(eq(clients.isArchived, false)).orderBy(clients.name).limit(100);

      const q = args.search?.trim().toLowerCase();
      const filtered = q
        ? rows.filter(
            (c) =>
              c.name.toLowerCase().includes(q) ||
              (c.companyName?.toLowerCase().includes(q) ?? false),
          )
        : rows;

      return {
        count: filtered.length,
        contactsMasked: !canSeeContacts,
        clients: filtered.map((c) => ({
          id: c.id,
          name: c.name,
          companyName: c.companyName,
          email: canSeeContacts ? c.email : null,
          phone: canSeeContacts ? c.phone : null,
          whatsapp: canSeeContacts ? c.whatsapp : null,
          gstin: canSeeContacts ? c.gstin : null,
          currency: c.currency,
          isArchived: c.isArchived,
        })),
      };
    },
  },
  {
    name: 'list_projects',
    description: 'List studio projects. Automatically scoped to assigned projects when the user lacks projects.view_all, and omits profit unless the user has profit.view.',
    mode: 'read',
    requiredPermission: 'projects.view_assigned',
    alternativePermissions: ['projects.view_all'],
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        status: { type: 'STRING', enum: ['planned', 'active', 'on_hold', 'completed', 'archived'] },
        clientId: { type: 'STRING', description: 'Optional client UUID filter.' },
      },
    },
    argsSchema: listProjectsSchema,
    summarize: (args) => `List projects${args.status ? ` (${String(args.status)})` : ''}`,
    async execute(rawArgs, { db, auth }) {
      const args = listProjectsSchema.parse(rawArgs);
      const canViewAll = hasPermission(auth.permissions, 'projects.view_all');
      const canViewProfit = hasPermission(auth.permissions, 'profit.view');

      if (!canViewAll && auth.assignedProjectIds.length === 0) {
        return { count: 0, projects: [], scopedToAssigned: true };
      }

      const conditions = [];
      if (!canViewAll) {
        conditions.push(inArray(projects.id, auth.assignedProjectIds));
      }
      if (args.status) {
        conditions.push(eq(projects.status, args.status));
      }
      if (args.clientId) {
        conditions.push(eq(projects.clientId, args.clientId));
      }

      const rows = await db
        .select({
          id: projects.id,
          name: projects.name,
          code: projects.code,
          status: projects.status,
          billingType: projects.billingType,
          budgetPaise: projects.budgetPaise,
          currency: projects.currency,
          startDate: projects.startDate,
          dueDate: projects.dueDate,
          clientId: projects.clientId,
          clientName: clients.name,
        })
        .from(projects)
        .leftJoin(clients, eq(projects.clientId, clients.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(projects.updatedAt))
        .limit(50);

      let expenseByProject = new Map<string, number>();
      let collectedByProject = new Map<string, number>();

      if (canViewProfit && rows.length > 0) {
        const ids = rows.map((r) => r.id);
        const expRows = await db
          .select({
            projectId: expenses.projectId,
            total: sql<number>`coalesce(sum(${expenses.amountPaise}), 0)`,
          })
          .from(expenses)
          .where(inArray(expenses.projectId, ids))
          .groupBy(expenses.projectId);
        for (const e of expRows) {
          if (e.projectId) expenseByProject.set(e.projectId, Number(e.total));
        }

        const invRows = await db
          .select({
            projectId: documents.projectId,
            total: sql<number>`coalesce(sum(${documents.amountPaidPaise}), 0)`,
          })
          .from(documents)
          .where(and(eq(documents.type, 'invoice'), inArray(documents.projectId, ids)))
          .groupBy(documents.projectId);
        for (const inv of invRows) {
          if (inv.projectId) collectedByProject.set(inv.projectId, Number(inv.total));
        }
      }

      return {
        count: rows.length,
        scopedToAssigned: !canViewAll,
        projects: rows.map((p) => {
          const base = {
            id: p.id,
            code: p.code,
            name: p.name,
            clientId: p.clientId,
            clientName: p.clientName,
            status: p.status,
            billingType: p.billingType,
            budgetPaise: p.budgetPaise,
            currency: p.currency,
            startDate: p.startDate,
            dueDate: p.dueDate,
          };
          if (!canViewProfit) return base;
          const collected = collectedByProject.get(p.id) ?? 0;
          const exp = expenseByProject.get(p.id) ?? 0;
          return {
            ...base,
            collectedPaise: collected,
            expensePaise: exp,
            profitPaise: collected - exp,
          };
        }),
      };
    },
  },
  {
    name: 'list_invoices',
    description: 'List studio invoices with totals, paid amount, and balance due in paise.',
    mode: 'read',
    requiredPermission: 'invoices.view',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        status: {
          type: 'STRING',
          enum: ['draft', 'sent', 'viewed', 'partially_paid', 'paid', 'overdue', 'void'],
        },
        overdueOnly: { type: 'BOOLEAN', description: 'When true, returns only overdue unpaid invoices.' },
        clientId: { type: 'STRING', description: 'Optional client UUID filter.' },
      },
    },
    argsSchema: listInvoicesSchema,
    summarize: (args) =>
      `List invoices${args.overdueOnly ? ' (overdue only)' : args.status ? ` (${String(args.status)})` : ''}`,
    async execute(rawArgs, { db }) {
      const args = listInvoicesSchema.parse(rawArgs);
      const conditions = [eq(documents.type, 'invoice')];
      if (args.clientId) {
        conditions.push(eq(documents.clientId, args.clientId));
      }
      if (args.overdueOnly) {
        const today = todayIsoDate();
        conditions.push(
          sql`(${documents.status} = 'overdue' OR (${documents.dueDate} IS NOT NULL AND ${documents.dueDate} < ${today} AND ${documents.status} IN ('sent', 'viewed', 'partially_paid') AND ${documents.totalPaise} > ${documents.amountPaidPaise}))`,
        );
      } else if (args.status) {
        conditions.push(eq(documents.status, args.status));
      }

      const rows = await db
        .select({
          id: documents.id,
          docNumber: documents.docNumber,
          status: documents.status,
          clientName: clients.name,
          title: documents.title,
          currency: documents.currency,
          issueDate: documents.issueDate,
          dueDate: documents.dueDate,
          totalPaise: documents.totalPaise,
          amountPaidPaise: documents.amountPaidPaise,
        })
        .from(documents)
        .leftJoin(clients, eq(documents.clientId, clients.id))
        .where(and(...conditions))
        .orderBy(desc(documents.issueDate))
        .limit(50);

      return {
        count: rows.length,
        invoices: rows.map((d) => ({
          id: d.id,
          docNumber: d.docNumber,
          status: d.status,
          clientName: d.clientName,
          title: d.title,
          currency: d.currency,
          issueDate: d.issueDate,
          dueDate: d.dueDate,
          totalPaise: d.totalPaise,
          amountPaidPaise: d.amountPaidPaise,
          balanceDuePaise: Math.max(0, d.totalPaise - d.amountPaidPaise),
        })),
      };
    },
  },
  {
    name: 'list_upcoming_renewals',
    description: 'List domain, hosting, SSL, and SaaS renewals coming up within the next N days (default 45). Scoped to assigned projects when caller lacks projects.view_all.',
    mode: 'read',
    requiredPermission: 'renewals.view',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        daysAhead: { type: 'INTEGER', description: 'Number of days ahead to inspect (1–365, default 45).' },
        category: { type: 'STRING', enum: ['domain', 'hosting', 'ssl', 'saas', 'email', 'license', 'other'] },
      },
    },
    argsSchema: listRenewalsSchema,
    summarize: (args) => `List renewals due in next ${Number(args.daysAhead ?? 45)} days`,
    async execute(rawArgs, { db, auth }) {
      const args = listRenewalsSchema.parse(rawArgs);
      const canViewAll = hasPermission(auth.permissions, 'projects.view_all');
      if (!canViewAll && auth.assignedProjectIds.length === 0) {
        return { count: 0, renewals: [], scopedToAssigned: true };
      }

      const daysAhead = args.daysAhead ?? 45;
      const limitDate = new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);

      const conditions = [lte(renewalsAssets.renewsAt, limitDate)];
      if (!canViewAll) {
        conditions.push(inArray(renewalsAssets.projectId, auth.assignedProjectIds));
      }
      if (args.category) {
        conditions.push(eq(renewalsAssets.category, args.category));
      }

      const rows = await db
        .select({
          id: renewalsAssets.id,
          name: renewalsAssets.name,
          category: renewalsAssets.category,
          provider: renewalsAssets.provider,
          identifier: renewalsAssets.identifier,
          renewsAt: renewalsAssets.renewsAt,
          costPaise: renewalsAssets.costPaise,
          chargePaise: renewalsAssets.chargePaise,
          currency: renewalsAssets.currency,
          ownerResponsible: renewalsAssets.ownerResponsible,
          status: renewalsAssets.status,
          clientName: clients.name,
          projectName: projects.name,
        })
        .from(renewalsAssets)
        .leftJoin(clients, eq(renewalsAssets.clientId, clients.id))
        .leftJoin(projects, eq(renewalsAssets.projectId, projects.id))
        .where(and(...conditions))
        .orderBy(renewalsAssets.renewsAt)
        .limit(50);

      return {
        count: rows.length,
        daysAhead,
        scopedToAssigned: !canViewAll,
        renewals: rows.filter((r) => r.status !== 'cancelled'),
      };
    },
  },
  {
    name: 'get_financial_summary',
    description: 'Return studio revenue collected, outstanding receivables, overdue totals, and expenses (all in paise). Net profit is omitted unless caller has profit.view.',
    mode: 'read',
    requiredPermission: 'finance.view_dashboard',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        fromDate: { type: 'STRING', description: 'Optional YYYY-MM-DD start date filter for collected payments & expenses.' },
        toDate: { type: 'STRING', description: 'Optional YYYY-MM-DD end date filter for collected payments & expenses.' },
      },
    },
    argsSchema: financialSummarySchema,
    summarize: () => 'Get studio financial summary',
    async execute(rawArgs, { db, auth }) {
      const args = financialSummarySchema.parse(rawArgs);
      const canViewProfit = hasPermission(auth.permissions, 'profit.view');

      const paymentConds = [];
      const expenseConds = [];
      if (args.fromDate) {
        paymentConds.push(gte(payments.paidAt, args.fromDate));
        expenseConds.push(gte(expenses.expenseDate, args.fromDate));
      }
      if (args.toDate) {
        paymentConds.push(lte(payments.paidAt, args.toDate));
        expenseConds.push(lte(expenses.expenseDate, args.toDate));
      }

      const [paidRow] = await db
        .select({ total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)` })
        .from(payments)
        .where(paymentConds.length > 0 ? and(...paymentConds) : undefined);

      const [expenseRow] = await db
        .select({ total: sql<number>`coalesce(sum(${expenses.amountPaise}), 0)` })
        .from(expenses)
        .where(expenseConds.length > 0 ? and(...expenseConds) : undefined);

      const openInvoices = await db
        .select({
          status: documents.status,
          totalPaise: documents.totalPaise,
          amountPaidPaise: documents.amountPaidPaise,
        })
        .from(documents)
        .where(
          and(
            eq(documents.type, 'invoice'),
            inArray(documents.status, ['sent', 'viewed', 'partially_paid', 'overdue']),
          ),
        );

      let outstandingPaise = 0;
      let overduePaise = 0;
      let overdueCount = 0;
      for (const inv of openInvoices) {
        const balance = Math.max(0, inv.totalPaise - inv.amountPaidPaise);
        outstandingPaise += balance;
        if (inv.status === 'overdue') {
          overduePaise += balance;
          overdueCount++;
        }
      }

      const collectedPaise = Number(paidRow?.total ?? 0);
      const totalExpensesPaise = Number(expenseRow?.total ?? 0);

      const summary: Record<string, unknown> = {
        currency: 'INR',
        revenueCollectedPaise: collectedPaise,
        revenueCollectedFormatted: formatINR(collectedPaise, 'INR'),
        outstandingReceivablesPaise: outstandingPaise,
        outstandingReceivablesFormatted: formatINR(outstandingPaise, 'INR'),
        overduePaise,
        overdueFormatted: formatINR(overduePaise, 'INR'),
        overdueCount,
        totalExpensesPaise,
        totalExpensesFormatted: formatINR(totalExpensesPaise, 'INR'),
      };

      if (canViewProfit) {
        const net = collectedPaise - totalExpensesPaise;
        summary.netProfitPaise = net;
        summary.netProfitFormatted = formatINR(net, 'INR');
      }

      return summary;
    },
  },
  {
    name: 'list_tasks',
    description:
      'List Kanban project tasks. Automatically scoped to assigned projects when the caller lacks projects.view_all.',
    mode: 'read',
    requiredPermission: 'projects.view_assigned',
    alternativePermissions: ['projects.view_all'],
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        projectId: { type: 'STRING', description: 'Optional project UUID filter.' },
        columnStatus: {
          type: 'STRING',
          enum: ['todo', 'in_progress', 'client_review', 'done'],
          description: 'Optional Kanban column filter.',
        },
        priority: {
          type: 'STRING',
          enum: ['low', 'medium', 'high', 'urgent'],
          description: 'Optional priority filter.',
        },
        assigneeId: { type: 'STRING', description: 'Optional assignee team member UUID filter.' },
      },
    },
    argsSchema: listTasksSchema,
    summarize: (args) =>
      `List tasks${args.columnStatus ? ` in "${String(args.columnStatus)}"` : ''}${args.priority ? ` (${String(args.priority)} priority)` : ''}`,
    async execute(rawArgs, { db, auth }) {
      const args = listTasksSchema.parse(rawArgs);
      const canViewAll = hasPermission(auth.permissions, 'projects.view_all');

      if (!canViewAll) {
        if (auth.assignedProjectIds.length === 0) {
          return { count: 0, tasks: [], scopedToAssigned: true };
        }
        if (args.projectId && !auth.assignedProjectIds.includes(args.projectId)) {
          throw new Error('Access denied to this project');
        }
      }

      const conditions = [];
      if (!canViewAll) {
        conditions.push(inArray(projectTasks.projectId, auth.assignedProjectIds));
      }
      if (args.projectId) {
        conditions.push(eq(projectTasks.projectId, args.projectId));
      }
      if (args.columnStatus) {
        conditions.push(eq(projectTasks.columnStatus, args.columnStatus));
      }
      if (args.priority) {
        conditions.push(eq(projectTasks.priority, args.priority));
      }
      if (args.assigneeId) {
        conditions.push(eq(projectTasks.assigneeId, args.assigneeId));
      }

      const rows = await db
        .select({
          id: projectTasks.id,
          projectId: projectTasks.projectId,
          projectName: projects.name,
          title: projectTasks.title,
          description: projectTasks.description,
          columnStatus: projectTasks.columnStatus,
          priority: projectTasks.priority,
          assigneeId: projectTasks.assigneeId,
          assigneeName: teamMembers.fullName,
          dueDate: projectTasks.dueDate,
          sortOrder: projectTasks.sortOrder,
        })
        .from(projectTasks)
        .innerJoin(projects, eq(projectTasks.projectId, projects.id))
        .leftJoin(teamMembers, eq(projectTasks.assigneeId, teamMembers.id))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(projectTasks.sortOrder), desc(projectTasks.createdAt))
        .limit(100);

      return {
        count: rows.length,
        scopedToAssigned: !canViewAll,
        tasks: rows,
      };
    },
  },

  // -------------------------------------------------------------------------
  // WRITE TOOLS (ALL HUMAN-IN-THE-LOOP APPROVAL GATED)
  // -------------------------------------------------------------------------
  {
    name: 'create_client',
    description: 'Create a new studio client record (requires human approval before executing).',
    mode: 'write',
    requiredPermission: 'clients.create',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['name'],
      properties: {
        name: { type: 'STRING', description: 'Client contact name.' },
        companyName: { type: 'STRING' },
        email: { type: 'STRING' },
        phone: { type: 'STRING' },
        whatsapp: { type: 'STRING' },
        billingAddress: { type: 'STRING' },
        gstin: { type: 'STRING' },
        stateCode: { type: 'STRING' },
        currency: { type: 'STRING', enum: ['INR', 'USD', 'EUR', 'GBP'] },
      },
    },
    argsSchema: createClientSchema,
    summarize: (args) =>
      `Create client "${String(args.name)}"${args.companyName ? ` (${String(args.companyName)})` : ''}`,
    async execute(rawArgs, { db, auth }) {
      const args = createClientSchema.parse(rawArgs);
      const inserted = await db
        .insert(clients)
        .values({
          name: args.name.trim(),
          companyName: args.companyName?.trim() ?? null,
          email: args.email?.trim() ?? null,
          phone: args.phone?.trim() ?? null,
          whatsapp: args.whatsapp?.trim() ?? null,
          billingAddress: args.billingAddress?.trim() ?? null,
          gstin: args.gstin?.trim().toUpperCase() ?? null,
          stateCode: args.stateCode?.trim() ?? null,
          currency: args.currency ?? 'INR',
          createdBy: auth.member.id,
        })
        .returning({ id: clients.id, name: clients.name, companyName: clients.companyName });
      return { created: inserted[0] };
    },
  },
  {
    name: 'create_project',
    description: 'Create a new project for an existing client (requires human approval).',
    mode: 'write',
    requiredPermission: 'projects.create',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['clientId', 'name'],
      properties: {
        clientId: { type: 'STRING', description: 'UUID of the client.' },
        name: { type: 'STRING', description: 'Project name.' },
        description: { type: 'STRING' },
        status: { type: 'STRING', enum: ['planned', 'active', 'on_hold'] },
        billingType: { type: 'STRING', enum: ['fixed', 'milestone', 'retainer', 'hourly'] },
        budgetPaise: { type: 'INTEGER', description: 'Budget in integer paise (100 = INR 1).' },
        currency: { type: 'STRING', enum: ['INR', 'USD', 'EUR', 'GBP'] },
        startDate: { type: 'STRING', description: 'YYYY-MM-DD' },
        dueDate: { type: 'STRING', description: 'YYYY-MM-DD' },
      },
    },
    argsSchema: createProjectSchema,
    summarize: (args) =>
      `Create project "${String(args.name)}"${typeof args.budgetPaise === 'number' ? ` (${formatINR(args.budgetPaise, 'INR')})` : ''}`,
    async execute(rawArgs, { db, auth }) {
      const args = createProjectSchema.parse(rawArgs);
      const inserted = await db
        .insert(projects)
        .values({
          clientId: args.clientId,
          name: args.name.trim(),
          description: args.description?.trim() ?? null,
          status: args.status ?? 'planned',
          billingType: args.billingType ?? 'fixed',
          budgetPaise: args.budgetPaise ?? 0,
          currency: args.currency ?? 'INR',
          startDate: args.startDate ?? null,
          dueDate: args.dueDate ?? null,
          createdBy: auth.member.id,
        })
        .returning({ id: projects.id, name: projects.name, status: projects.status });
      return { created: inserted[0] };
    },
  },
  {
    name: 'create_invoice_draft',
    description: 'Create a draft GST invoice with auto-calculated CGST/SGST or IGST and FY sequential numbering (requires human approval). All amounts are in integer paise.',
    mode: 'write',
    requiredPermission: 'invoices.manage',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['clientId', 'items'],
      properties: {
        clientId: { type: 'STRING', description: 'Client UUID.' },
        projectId: { type: 'STRING', description: 'Optional project UUID.' },
        title: { type: 'STRING' },
        dueDate: { type: 'STRING', description: 'YYYY-MM-DD' },
        isInterstate: { type: 'BOOLEAN', description: 'True for IGST, false for CGST+SGST.' },
        discountPaise: { type: 'INTEGER' },
        notes: { type: 'STRING' },
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['description', 'quantity', 'unitPricePaise'],
            properties: {
              description: { type: 'STRING' },
              hsnSac: { type: 'STRING' },
              quantity: { type: 'NUMBER' },
              unit: { type: 'STRING' },
              unitPricePaise: { type: 'INTEGER', description: 'Unit price in paise.' },
              taxRateBps: { type: 'INTEGER', description: 'GST rate in basis points (e.g. 1800 = 18%).' },
            },
          },
        },
      },
    },
    argsSchema: createInvoiceDraftSchema,
    summarize: (args) => {
      const items = Array.isArray(args.items) ? args.items.length : 0;
      return `Create draft invoice${args.title ? ` "${String(args.title)}"` : ''} with ${items} line item(s)`;
    },
    async execute(rawArgs, { db, auth }) {
      const args = createInvoiceDraftSchema.parse(rawArgs);
      const settingsRows = await db.select().from(studioSettings).limit(1);
      const settings = settingsRows[0];
      const defaultTaxBps = settings?.defaultTaxRateBps ?? 1800;
      const prefix = settings?.invoicePrefix ?? 'INV';

      const totals = calculateDocumentTotals({
        items: args.items.map((item) => ({
          description: item.description,
          hsnSac: item.hsnSac ?? null,
          quantity: item.quantity,
          unit: item.unit ?? 'unit',
          unitPricePaise: item.unitPricePaise,
          taxRateBps: item.taxRateBps ?? defaultTaxBps,
        })),
        discountPaise: args.discountPaise ?? 0,
        isInterstate: Boolean(args.isInterstate),
      });

      const docNumber = await getNextDocumentNumber(db, 'invoice', prefix);
      const shareToken = generateShareToken(32);

      const [doc] = await db
        .insert(documents)
        .values({
          type: 'invoice',
          docNumber,
          status: 'draft',
          clientId: args.clientId,
          projectId: args.projectId ?? null,
          title: args.title?.trim() ?? null,
          currency: 'INR',
          issueDate: todayIsoDate(),
          dueDate: args.dueDate ?? null,
          isInterstate: Boolean(args.isInterstate),
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          cgstPaise: totals.cgstPaise,
          sgstPaise: totals.sgstPaise,
          igstPaise: totals.igstPaise,
          taxTotalPaise: totals.taxTotalPaise,
          totalPaise: totals.totalPaise,
          amountPaidPaise: 0,
          notes: args.notes?.trim() ?? settings?.defaultNotes ?? null,
          terms: settings?.defaultPaymentTerms ?? null,
          shareToken,
          createdBy: auth.member.id,
        })
        .returning({ id: documents.id, docNumber: documents.docNumber, totalPaise: documents.totalPaise });

      if (doc) {
        await db.insert(documentItems).values(
          totals.items.map((line) => ({
            documentId: doc.id,
            description: line.description,
            hsnSac: line.hsnSac,
            quantity: String(line.quantity),
            unit: line.unit,
            unitPricePaise: line.unitPricePaise,
            taxRateBps: line.taxRateBps,
            lineSubtotalPaise: line.lineSubtotalPaise,
            lineTaxPaise: line.lineTaxPaise,
            lineTotalPaise: line.lineTotalPaise,
            sortOrder: line.sortOrder,
          })),
        );
      }

      return { created: doc, totalFormatted: formatINR(totals.totalPaise, 'INR') };
    },
  },
  {
    name: 'record_payment',
    description: 'Record a full or partial payment against an invoice and update its paid status (requires human approval).',
    mode: 'write',
    requiredPermission: 'payments.record',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['documentId', 'amountPaise', 'method'],
      properties: {
        documentId: { type: 'STRING', description: 'Invoice UUID.' },
        amountPaise: { type: 'INTEGER', description: 'Payment amount in integer paise.' },
        method: { type: 'STRING', enum: ['bank_transfer', 'upi', 'card', 'cash', 'cheque', 'other'] },
        reference: { type: 'STRING', description: 'UTR / transaction reference.' },
        paidAt: { type: 'STRING', description: 'YYYY-MM-DD (defaults to today).' },
        notes: { type: 'STRING' },
      },
    },
    argsSchema: recordPaymentSchema,
    summarize: (args) =>
      `Record ${formatINR(Number(args.amountPaise ?? 0), 'INR')} ${String(args.method ?? '').replace(/_/g, ' ')} payment`,
    async execute(rawArgs, { db, auth }) {
      const args = recordPaymentSchema.parse(rawArgs);
      const docRows = await db
        .select()
        .from(documents)
        .where(eq(documents.id, args.documentId))
        .limit(1);
      const doc = docRows[0];
      if (!doc) throw new Error('Invoice not found');

      const [payment] = await db
        .insert(payments)
        .values({
          documentId: doc.id,
          amountPaise: args.amountPaise,
          method: args.method,
          reference: args.reference?.trim() ?? null,
          paidAt: args.paidAt ?? todayIsoDate(),
          notes: args.notes?.trim() ?? null,
          recordedBy: auth.member.id,
        })
        .returning({ id: payments.id });

      const sumRows = await db
        .select({ total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)` })
        .from(payments)
        .where(eq(payments.documentId, doc.id));

      const amountPaidPaise = Number(sumRows[0]?.total ?? 0);
      const isFullyPaid = amountPaidPaise >= doc.totalPaise;
      const nextStatus = isFullyPaid ? 'paid' : 'partially_paid';

      await db
        .update(documents)
        .set({
          amountPaidPaise,
          status: nextStatus,
          paidAt: isFullyPaid ? new Date() : doc.paidAt,
          pdfR2Key: null,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, doc.id));

      return {
        paymentId: payment?.id,
        docNumber: doc.docNumber,
        amountPaidPaise,
        balanceDuePaise: Math.max(0, doc.totalPaise - amountPaidPaise),
        status: nextStatus,
      };
    },
  },
  {
    name: 'log_expense',
    description: 'Log a studio or project expense entry (requires human approval).',
    mode: 'write',
    requiredPermission: 'expenses.manage',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['category', 'description', 'amountPaise'],
      properties: {
        category: { type: 'STRING', description: 'e.g. Hosting, Software, Freelancer, Office' },
        description: { type: 'STRING' },
        amountPaise: { type: 'INTEGER', description: 'Amount in integer paise.' },
        taxPaise: { type: 'INTEGER' },
        vendor: { type: 'STRING' },
        projectId: { type: 'STRING' },
        clientId: { type: 'STRING' },
        expenseDate: { type: 'STRING', description: 'YYYY-MM-DD' },
        isReimbursable: { type: 'BOOLEAN' },
      },
    },
    argsSchema: logExpenseSchema,
    summarize: (args) =>
      `Log ${String(args.category)} expense: ${String(args.description)} (${formatINR(Number(args.amountPaise ?? 0), 'INR')})`,
    async execute(rawArgs, { db, auth }) {
      const args = logExpenseSchema.parse(rawArgs);
      const inserted = await db
        .insert(expenses)
        .values({
          category: args.category.trim(),
          description: args.description.trim(),
          amountPaise: args.amountPaise,
          taxPaise: args.taxPaise ?? 0,
          vendor: args.vendor?.trim() ?? null,
          projectId: args.projectId ?? null,
          clientId: args.clientId ?? null,
          expenseDate: args.expenseDate ?? todayIsoDate(),
          isReimbursable: Boolean(args.isReimbursable),
          currency: 'INR',
          createdBy: auth.member.id,
        })
        .returning({ id: expenses.id, category: expenses.category, amountPaise: expenses.amountPaise });
      return { created: inserted[0] };
    },
  },
  {
    name: 'create_renewal',
    description: 'Track a new recurring domain, hosting, SSL, or SaaS renewal (requires human approval).',
    mode: 'write',
    requiredPermission: 'renewals.manage',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['name', 'category', 'renewsAt', 'costPaise'],
      properties: {
        name: { type: 'STRING' },
        category: { type: 'STRING', enum: ['domain', 'hosting', 'ssl', 'saas', 'email', 'license', 'other'] },
        renewsAt: { type: 'STRING', description: 'YYYY-MM-DD' },
        costPaise: { type: 'INTEGER', description: 'Cost in integer paise.' },
        chargePaise: { type: 'INTEGER', description: 'Optional client charge in paise.' },
        provider: { type: 'STRING' },
        identifier: { type: 'STRING' },
        clientId: { type: 'STRING' },
        projectId: { type: 'STRING' },
        billingCycleMonths: { type: 'INTEGER' },
        ownerResponsible: { type: 'STRING', enum: ['studio', 'client'] },
      },
    },
    argsSchema: createRenewalSchema,
    summarize: (args) =>
      `Add ${String(args.category)} renewal "${String(args.name)}" due ${String(args.renewsAt)}`,
    async execute(rawArgs, { db, auth }) {
      const args = createRenewalSchema.parse(rawArgs);
      const inserted = await db
        .insert(renewalsAssets)
        .values({
          name: args.name.trim(),
          category: args.category,
          renewsAt: args.renewsAt,
          costPaise: args.costPaise,
          chargePaise: args.chargePaise ?? null,
          provider: args.provider?.trim() ?? null,
          identifier: args.identifier?.trim() ?? null,
          clientId: args.clientId ?? null,
          projectId: args.projectId ?? null,
          billingCycleMonths: args.billingCycleMonths ?? 12,
          ownerResponsible: args.ownerResponsible ?? 'studio',
          currency: 'INR',
          status: 'active',
          createdBy: auth.member.id,
        })
        .returning({ id: renewalsAssets.id, name: renewalsAssets.name, renewsAt: renewalsAssets.renewsAt });
      return { created: inserted[0] };
    },
  },
  {
    name: 'create_task',
    description: 'Create a new Kanban task on a project (requires human approval before executing).',
    mode: 'write',
    requiredPermission: 'projects.manage_milestones',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['projectId', 'title'],
      properties: {
        projectId: { type: 'STRING', description: 'UUID of the project.' },
        title: { type: 'STRING', description: 'Short task title.' },
        description: { type: 'STRING', description: 'Optional detailed task description.' },
        columnStatus: {
          type: 'STRING',
          enum: ['todo', 'in_progress', 'client_review', 'done'],
          description: 'Initial Kanban column (default: todo).',
        },
        priority: {
          type: 'STRING',
          enum: ['low', 'medium', 'high', 'urgent'],
          description: 'Task priority (default: medium).',
        },
        assigneeId: { type: 'STRING', description: 'Optional assignee team member UUID.' },
        dueDate: { type: 'STRING', description: 'Optional due date (YYYY-MM-DD).' },
        sortOrder: { type: 'INTEGER', description: 'Optional sort position within the column.' },
      },
    },
    argsSchema: createTaskSchema,
    summarize: (args) =>
      `Create task "${String(args.title)}"${args.columnStatus ? ` in ${String(args.columnStatus)}` : ''}`,
    async execute(rawArgs, { db, auth }) {
      const args = createTaskSchema.parse(rawArgs);
      const canViewAll = hasPermission(auth.permissions, 'projects.view_all');
      if (!canViewAll && !auth.assignedProjectIds.includes(args.projectId)) {
        throw new Error('Access denied to this project');
      }

      const [projectRow] = await db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(eq(projects.id, args.projectId))
        .limit(1);
      if (!projectRow) {
        throw new Error('Project not found');
      }

      if (args.assigneeId) {
        const [memberRow] = await db
          .select({ id: teamMembers.id })
          .from(teamMembers)
          .where(eq(teamMembers.id, args.assigneeId))
          .limit(1);
        if (!memberRow) {
          throw new Error('Assignee team member not found');
        }
      }

      const inserted = await db
        .insert(projectTasks)
        .values({
          projectId: args.projectId,
          title: args.title.trim(),
          description: args.description?.trim() ?? null,
          columnStatus: args.columnStatus ?? 'todo',
          priority: args.priority ?? 'medium',
          assigneeId: args.assigneeId ?? null,
          dueDate: args.dueDate ?? null,
          sortOrder: args.sortOrder ?? 0,
          createdBy: auth.member.id,
        })
        .returning({
          id: projectTasks.id,
          projectId: projectTasks.projectId,
          title: projectTasks.title,
          columnStatus: projectTasks.columnStatus,
          priority: projectTasks.priority,
        });

      return { created: inserted[0], projectName: projectRow.name };
    },
  },
  {
    name: 'move_task',
    description:
      'Move a Kanban task to another column (todo, in_progress, client_review, or done) (requires human approval).',
    mode: 'write',
    requiredPermission: 'projects.manage_milestones',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['taskId', 'columnStatus'],
      properties: {
        taskId: { type: 'STRING', description: 'UUID of the task to move.' },
        columnStatus: {
          type: 'STRING',
          enum: ['todo', 'in_progress', 'client_review', 'done'],
          description: 'Destination Kanban column.',
        },
        sortOrder: { type: 'INTEGER', description: 'Optional sort position within the destination column.' },
      },
    },
    argsSchema: moveTaskSchema,
    summarize: (args) =>
      `Move task ${String(args.taskId).slice(0, 8)} to "${String(args.columnStatus)}"`,
    async execute(rawArgs, { db, auth }) {
      const args = moveTaskSchema.parse(rawArgs);
      const [existing] = await db
        .select()
        .from(projectTasks)
        .where(eq(projectTasks.id, args.taskId))
        .limit(1);

      if (!existing) {
        throw new Error('Task not found');
      }

      const canViewAll = hasPermission(auth.permissions, 'projects.view_all');
      if (!canViewAll && !auth.assignedProjectIds.includes(existing.projectId)) {
        throw new Error('Access denied to this project');
      }

      const [updated] = await db
        .update(projectTasks)
        .set({
          columnStatus: args.columnStatus,
          ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
          updatedAt: new Date(),
        })
        .where(eq(projectTasks.id, existing.id))
        .returning({
          id: projectTasks.id,
          title: projectTasks.title,
          columnStatus: projectTasks.columnStatus,
          sortOrder: projectTasks.sortOrder,
        });

      return {
        updated,
        previousColumnStatus: existing.columnStatus,
      };
    },
  },

  // -------------------------------------------------------------------------
  // OUTREACH & SKILLS TOOLS
  // -------------------------------------------------------------------------
  {
    name: 'list_outreach_leads',
    description:
      'List automated outreach prospect leads with stage, segment, website audit score, and reply intent.',
    mode: 'read',
    requiredPermission: 'outreach.view',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        segment: {
          type: 'STRING',
          enum: ['local_business', 'global_saas', 'global_founder', 'custom'],
        },
        stage: {
          type: 'STRING',
          enum: [
            'new',
            'audited',
            'drafted',
            'queued',
            'contacted',
            'replied',
            'interested',
            'converted',
            'not_interested',
            'suppressed',
          ],
        },
        search: { type: 'STRING', description: 'Optional filter on company, contact, email, or city.' },
      },
    },
    argsSchema: listOutreachLeadsSchema,
    summarize: (args) =>
      `List outreach leads${args.stage ? ` (${String(args.stage)})` : ''}${args.segment ? ` in ${String(args.segment)}` : ''}`,
    async execute(rawArgs, { db }) {
      const args = listOutreachLeadsSchema.parse(rawArgs);
      const conditions = [];
      if (args.segment) conditions.push(eq(outreachLeads.segment, args.segment));
      if (args.stage) conditions.push(eq(outreachLeads.stage, args.stage));

      const rows = await db
        .select()
        .from(outreachLeads)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(outreachLeads.updatedAt))
        .limit(100);

      const q = args.search?.trim().toLowerCase();
      const filtered = q
        ? rows.filter(
            (l) =>
              l.companyName.toLowerCase().includes(q) ||
              (l.contactName?.toLowerCase().includes(q) ?? false) ||
              (l.email?.toLowerCase().includes(q) ?? false) ||
              (l.city?.toLowerCase().includes(q) ?? false),
          )
        : rows;

      return {
        count: filtered.length,
        leads: filtered.map((row) => mapOutreachLeadRow(row)),
      };
    },
  },
  {
    name: 'list_outreach_skills',
    description:
      'List outreach playbooks (Skills) containing tone prompts and multi-channel follow-up steps.',
    mode: 'read',
    requiredPermission: 'outreach.view',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        segment: {
          type: 'STRING',
          enum: ['local_business', 'global_saas', 'global_founder', 'custom'],
        },
        activeOnly: { type: 'BOOLEAN' },
      },
    },
    argsSchema: listOutreachSkillsSchema,
    summarize: () => 'List outreach skills',
    async execute(rawArgs, { db }) {
      const args = listOutreachSkillsSchema.parse(rawArgs);
      await ensureDefaultOutreachSkills(db);
      const conditions = [];
      if (args.segment) conditions.push(eq(outreachSkills.segment, args.segment));
      if (args.activeOnly) conditions.push(eq(outreachSkills.isActive, true));

      const rows = await db
        .select()
        .from(outreachSkills)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(outreachSkills.isSystem), desc(outreachSkills.updatedAt));

      return {
        count: rows.length,
        skills: rows.map(mapOutreachSkillRow),
      };
    },
  },
  {
    name: 'audit_prospect_website',
    description:
      'Run a live SSRF-safe website conversion & SEO audit on an outreach lead (by leadId) or a standalone URL.',
    mode: 'read',
    requiredPermission: 'outreach.manage',
    parametersJsonSchema: {
      type: 'OBJECT',
      properties: {
        leadId: { type: 'STRING', description: 'Optional outreach lead UUID to audit and persist.' },
        url: { type: 'STRING', description: 'Optional standalone prospect website URL to audit.' },
      },
    },
    argsSchema: auditProspectWebsiteSchema,
    summarize: (args) =>
      args.leadId
        ? `Audit website for lead ${String(args.leadId).slice(0, 8)}`
        : `Audit prospect URL ${String(args.url ?? '')}`,
    async execute(rawArgs, { db }) {
      const args = auditProspectWebsiteSchema.parse(rawArgs);
      if (args.leadId) {
        const lead = await auditAndPersistLead(db, args.leadId);
        return { lead, audit: lead.auditSummary };
      }
      if (args.url) {
        const audit = await auditProspectWebsite(args.url);
        return { audit };
      }
      throw new Error('Provide either leadId or url to audit');
    },
  },
  {
    name: 'generate_outreach_drafts',
    description:
      'Generate personalized multi-channel outreach sequence drafts for a lead using a selected Skill (requires human approval).',
    mode: 'write',
    requiredPermission: 'outreach.manage',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['leadId', 'skillId'],
      properties: {
        leadId: { type: 'STRING', description: 'UUID of the outreach lead.' },
        skillId: { type: 'STRING', description: 'UUID of the outreach skill playbook.' },
        campaignId: { type: 'STRING', description: 'Optional campaign UUID.' },
      },
    },
    argsSchema: generateOutreachDraftsSchema,
    summarize: (args) =>
      `Generate outreach sequence drafts for lead ${String(args.leadId).slice(0, 8)}`,
    async execute(rawArgs, { db, auth, env }) {
      const args = generateOutreachDraftsSchema.parse(rawArgs);
      return generateOutreachSequenceForLead(db, env, {
        leadId: args.leadId,
        skillId: args.skillId,
        campaignId: args.campaignId ?? null,
        createdBy: auth.member.id,
      });
    },
  },
  {
    name: 'convert_lead_to_client',
    description:
      'Convert an outreach lead into a studio Client record and optionally create a draft quote in INR or USD (requires human approval).',
    mode: 'write',
    requiredPermission: 'outreach.manage',
    parametersJsonSchema: {
      type: 'OBJECT',
      required: ['leadId'],
      properties: {
        leadId: { type: 'STRING', description: 'UUID of the outreach lead to convert.' },
        createDraftQuote: {
          type: 'BOOLEAN',
          description: 'When true, also creates a draft quote in the appropriate currency.',
        },
        quoteTitle: { type: 'STRING' },
        quoteItems: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['description', 'amountMajor'],
            properties: {
              description: { type: 'STRING' },
              amountMajor: { type: 'NUMBER', description: 'Major currency amount (e.g. 35000 INR or 2800 USD).' },
              currency: { type: 'STRING', enum: ['INR', 'USD'] },
            },
          },
        },
      },
    },
    argsSchema: convertLeadToClientSchema,
    summarize: (args) =>
      `Convert outreach lead ${String(args.leadId).slice(0, 8)} to client${args.createDraftQuote ? ' with draft quote' : ''}`,
    async execute(rawArgs, { db, auth }) {
      if (!hasPermission(auth.permissions, 'clients.create')) {
        throw new Error('Forbidden: missing clients.create permission');
      }
      const args = convertLeadToClientSchema.parse(rawArgs);
      const canCreateQuote = auth.member.isOwner || hasPermission(auth.permissions, 'quotes.manage');
      return convertOutreachLeadToClient(db, {
        leadId: args.leadId,
        actorMemberId: auth.member.id,
        createDraftQuote: args.createDraftQuote,
        canCreateQuote,
        quoteTitle: args.quoteTitle,
        quoteItems: args.quoteItems,
      });
    },
  },
];

export function canExecuteTool(
  tool: AgentToolDefinition,
  permissions: readonly PermissionKey[],
): boolean {
  if (hasPermission(permissions, tool.requiredPermission)) {
    return true;
  }
  if (tool.alternativePermissions) {
    return tool.alternativePermissions.some((alt) => hasPermission(permissions, alt));
  }
  return false;
}

export function getAuthorizedTools(permissions: readonly PermissionKey[]): AgentToolDefinition[] {
  return AGENT_TOOLS.filter((tool) => canExecuteTool(tool, permissions));
}

export function getToolByName(name: string): AgentToolDefinition | undefined {
  return AGENT_TOOLS.find((tool) => tool.name === name);
}
