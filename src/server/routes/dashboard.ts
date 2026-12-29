import { and, asc, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { hasPermission } from '../../shared/permissions.js';
import type {
  CurrencyCode,
  DashboardDTO,
  DocumentDTO,
  DocumentStatus,
  DocumentType,
  PaymentDTO,
  PaymentMethod,
  RenewalCategory,
  RenewalDTO,
  RenewalStatus,
} from '../../shared/types.js';
import {
  clients,
  documents,
  expenses,
  payments,
  projects,
  renewalsAssets,
  studioSettings,
  teamMembers,
} from '../db/schema.js';
import type { AppEnv } from '../lib/context.js';

function toCurrency(value: string): CurrencyCode {
  if (value === 'INR' || value === 'USD' || value === 'EUR' || value === 'GBP') return value;
  return 'INR';
}

function toDocType(value: string): DocumentType {
  return value === 'quote' ? 'quote' : 'invoice';
}

function toDocStatus(value: string): DocumentStatus {
  if (
    value === 'draft' ||
    value === 'sent' ||
    value === 'viewed' ||
    value === 'accepted' ||
    value === 'partially_paid' ||
    value === 'paid' ||
    value === 'overdue' ||
    value === 'void' ||
    value === 'rejected'
  ) {
    return value;
  }
  return 'draft';
}

function toPaymentMethod(value: string): PaymentMethod {
  if (
    value === 'bank_transfer' ||
    value === 'upi' ||
    value === 'card' ||
    value === 'cash' ||
    value === 'cheque' ||
    value === 'other'
  ) {
    return value;
  }
  return 'other';
}

function toRenewalCategory(value: string): RenewalCategory {
  if (
    value === 'domain' ||
    value === 'hosting' ||
    value === 'ssl' ||
    value === 'saas' ||
    value === 'email' ||
    value === 'license' ||
    value === 'other'
  ) {
    return value;
  }
  return 'other';
}

function toRenewalStatus(value: string): RenewalStatus {
  if (
    value === 'active' ||
    value === 'expiring_soon' ||
    value === 'expired' ||
    value === 'cancelled'
  ) {
    return value;
  }
  return 'active';
}

function getLastSixMonths(): string[] {
  const now = new Date();
  const months: string[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    months.push(`${y}-${m}`);
  }
  return months;
}

function isoDateDaysFromNow(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const dashboardRoutes = new Hono<AppEnv>();

dashboardRoutes.get('/', async (c) => {
  const db = c.get('db');
  const auth = c.get('auth');

  const canViewFinance = hasPermission(auth.permissions, 'finance.view_dashboard');
  const canViewProfit = hasPermission(auth.permissions, 'profit.view');
  const canViewInvoices = hasPermission(auth.permissions, 'invoices.view');
  const canViewRenewals = hasPermission(auth.permissions, 'renewals.view');
  const canViewAllProjects = hasPermission(auth.permissions, 'projects.view_all');
  const canViewAssignedProjects = hasPermission(auth.permissions, 'projects.view_assigned');
  const canViewClients = hasPermission(auth.permissions, 'clients.view');

  const [settingsRow] = await db
    .select({ defaultCurrency: studioSettings.defaultCurrency })
    .from(studioSettings)
    .limit(1);
  const currency = toCurrency(settingsRow?.defaultCurrency ?? 'INR');

  const todayIso = isoDateDaysFromNow(0);
  const plus45Iso = isoDateDaysFromNow(45);

  let revenueCollectedPaise = 0;
  let outstandingReceivablesPaise = 0;
  let overduePaise = 0;
  let overdueCount = 0;
  let totalExpensesPaise = 0;
  let monthlyCashflow: DashboardDTO['monthlyCashflow'] = [];
  let recentPayments: PaymentDTO[] = [];

  if (canViewFinance) {
    const [revRow] = await db
      .select({
        total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::bigint`,
      })
      .from(payments);
    revenueCollectedPaise = Number(revRow?.total ?? 0);

    const [invAgg] = await db
      .select({
        outstanding: sql<number>`coalesce(sum(greatest(${documents.totalPaise} - ${documents.amountPaidPaise}, 0)), 0)::bigint`,
        overdueTotal: sql<number>`coalesce(sum(case when (${documents.status} = 'overdue' or (${documents.dueDate} is not null and ${documents.dueDate} < ${todayIso})) and (${documents.totalPaise} - ${documents.amountPaidPaise}) > 0 then (${documents.totalPaise} - ${documents.amountPaidPaise}) else 0 end), 0)::bigint`,
        overdueCount: sql<number>`count(case when (${documents.status} = 'overdue' or (${documents.dueDate} is not null and ${documents.dueDate} < ${todayIso})) and (${documents.totalPaise} - ${documents.amountPaidPaise}) > 0 then 1 end)::int`,
      })
      .from(documents)
      .where(
        sql`${documents.type} = 'invoice' and ${documents.status} not in ('draft', 'void', 'paid')`,
      );

    outstandingReceivablesPaise = Number(invAgg?.outstanding ?? 0);
    overduePaise = Number(invAgg?.overdueTotal ?? 0);
    overdueCount = Number(invAgg?.overdueCount ?? 0);

    const [expAgg] = await db
      .select({
        total: sql<number>`coalesce(sum(${expenses.amountPaise}), 0)::bigint`,
      })
      .from(expenses);
    totalExpensesPaise = Number(expAgg?.total ?? 0);

    const months = getLastSixMonths();
    const earliestMonthStart = `${months[0] ?? todayIso.slice(0, 7)}-01`;

    const payByMonthRows = await db
      .select({
        month: sql<string>`to_char(${payments.paidAt}, 'YYYY-MM')`,
        total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::bigint`,
      })
      .from(payments)
      .where(sql`${payments.paidAt} >= ${earliestMonthStart}`)
      .groupBy(sql`to_char(${payments.paidAt}, 'YYYY-MM')`);

    const expByMonthRows = await db
      .select({
        month: sql<string>`to_char(${expenses.expenseDate}, 'YYYY-MM')`,
        total: sql<number>`coalesce(sum(${expenses.amountPaise}), 0)::bigint`,
      })
      .from(expenses)
      .where(sql`${expenses.expenseDate} >= ${earliestMonthStart}`)
      .groupBy(sql`to_char(${expenses.expenseDate}, 'YYYY-MM')`);

    const payMap = new Map<string, number>();
    for (const r of payByMonthRows) payMap.set(r.month, Number(r.total));
    const expMap = new Map<string, number>();
    for (const r of expByMonthRows) expMap.set(r.month, Number(r.total));

    monthlyCashflow = months.map((month) => ({
      month,
      collectedPaise: payMap.get(month) ?? 0,
      expensesPaise: expMap.get(month) ?? 0,
    }));

    const recentPayRows = await db
      .select({
        payment: payments,
        docNumber: documents.docNumber,
        recorderName: teamMembers.fullName,
      })
      .from(payments)
      .innerJoin(documents, eq(payments.documentId, documents.id))
      .leftJoin(teamMembers, eq(payments.recordedBy, teamMembers.id))
      .orderBy(desc(payments.paidAt), desc(payments.createdAt))
      .limit(8);

    recentPayments = recentPayRows.map((row) => ({
      id: row.payment.id,
      documentId: row.payment.documentId,
      documentNumber: row.docNumber,
      amountPaise: Number(row.payment.amountPaise),
      method: toPaymentMethod(row.payment.method),
      reference: row.payment.reference,
      paidAt: row.payment.paidAt,
      notes: row.payment.notes,
      recordedBy: row.payment.recordedBy,
      recordedByName: row.recorderName ?? null,
      createdAt: row.payment.createdAt.toISOString(),
    }));
  }

  let netProfitPaise: number | null = null;
  if (canViewProfit) {
    if (!canViewFinance) {
      const [revRow] = await db
        .select({ total: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::bigint` })
        .from(payments);
      const [expRow] = await db
        .select({ total: sql<number>`coalesce(sum(${expenses.amountPaise}), 0)::bigint` })
        .from(expenses);
      netProfitPaise = Number(revRow?.total ?? 0) - Number(expRow?.total ?? 0);
    } else {
      netProfitPaise = revenueCollectedPaise - totalExpensesPaise;
    }
  }

  let overdueInvoices: DocumentDTO[] = [];
  if (canViewInvoices) {
    const overdueRows = await db
      .select({
        doc: documents,
        clientName: clients.name,
        projectName: projects.name,
      })
      .from(documents)
      .innerJoin(clients, eq(documents.clientId, clients.id))
      .leftJoin(projects, eq(documents.projectId, projects.id))
      .where(
        sql`${documents.type} = 'invoice' and ${documents.status} not in ('draft', 'void', 'paid') and (${documents.status} = 'overdue' or (${documents.dueDate} is not null and ${documents.dueDate} < ${todayIso})) and (${documents.totalPaise} - ${documents.amountPaidPaise}) > 0`,
      )
      .orderBy(asc(documents.dueDate))
      .limit(10);

    overdueInvoices = overdueRows.map((row) => ({
      id: row.doc.id,
      type: toDocType(row.doc.type),
      docNumber: row.doc.docNumber,
      status: toDocStatus(row.doc.status),
      clientId: row.doc.clientId,
      clientName: row.clientName,
      projectId: row.doc.projectId,
      projectName: row.projectName ?? null,
      convertedFromQuoteId: row.doc.convertedFromQuoteId,
      title: row.doc.title,
      currency: toCurrency(row.doc.currency),
      issueDate: row.doc.issueDate,
      dueDate: row.doc.dueDate,
      validUntil: row.doc.validUntil,
      isInterstate: row.doc.isInterstate,
      subtotalPaise: Number(row.doc.subtotalPaise),
      discountPaise: Number(row.doc.discountPaise),
      cgstPaise: Number(row.doc.cgstPaise),
      sgstPaise: Number(row.doc.sgstPaise),
      igstPaise: Number(row.doc.igstPaise),
      taxTotalPaise: Number(row.doc.taxTotalPaise),
      totalPaise: Number(row.doc.totalPaise),
      amountPaidPaise: Number(row.doc.amountPaidPaise),
      balanceDuePaise: Math.max(Number(row.doc.totalPaise) - Number(row.doc.amountPaidPaise), 0),
      notes: row.doc.notes,
      terms: row.doc.terms,
      shareToken: row.doc.shareToken,
      pdfR2Key: row.doc.pdfR2Key,
      sentAt: row.doc.sentAt ? row.doc.sentAt.toISOString() : null,
      viewedAt: row.doc.viewedAt ? row.doc.viewedAt.toISOString() : null,
      paidAt: row.doc.paidAt ? row.doc.paidAt.toISOString() : null,
      createdAt: row.doc.createdAt.toISOString(),
      updatedAt: row.doc.updatedAt.toISOString(),
    }));
  }

  let upcomingRenewals: RenewalDTO[] = [];
  if (canViewRenewals) {
    let renewalRows: (typeof renewalsAssets.$inferSelect)[] = [];
    if (canViewAllProjects) {
      renewalRows = await db
        .select()
        .from(renewalsAssets)
        .where(
          sql`${renewalsAssets.status} != 'cancelled' and ${renewalsAssets.renewsAt} <= ${plus45Iso}`,
        )
        .orderBy(asc(renewalsAssets.renewsAt))
        .limit(12);
    } else if (auth.assignedProjectIds.length > 0) {
      renewalRows = await db
        .select()
        .from(renewalsAssets)
        .where(
          and(
            ne(renewalsAssets.status, 'cancelled'),
            lte(renewalsAssets.renewsAt, plus45Iso),
            inArray(renewalsAssets.projectId, auth.assignedProjectIds),
          ),
        )
        .orderBy(asc(renewalsAssets.renewsAt))
        .limit(12);
    }

    if (renewalRows.length > 0) {
      const clientIds = Array.from(
        new Set(renewalRows.map((r) => r.clientId).filter((v): v is string => Boolean(v))),
      );
      const projectIds = Array.from(
        new Set(renewalRows.map((r) => r.projectId).filter((v): v is string => Boolean(v))),
      );
      const clientMap = new Map<string, string>();
      if (clientIds.length > 0) {
        const cRows = await db
          .select({ id: clients.id, name: clients.name })
          .from(clients)
          .where(inArray(clients.id, clientIds));
        for (const cr of cRows) clientMap.set(cr.id, cr.name);
      }
      const projectMap = new Map<string, string>();
      if (projectIds.length > 0) {
        const pRows = await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(inArray(projects.id, projectIds));
        for (const pr of pRows) projectMap.set(pr.id, pr.name);
      }

      upcomingRenewals = renewalRows.map((row) => ({
        id: row.id,
        clientId: row.clientId,
        clientName: row.clientId ? (clientMap.get(row.clientId) ?? null) : null,
        projectId: row.projectId,
        projectName: row.projectId ? (projectMap.get(row.projectId) ?? null) : null,
        name: row.name,
        category: toRenewalCategory(row.category),
        provider: row.provider,
        identifier: row.identifier,
        costPaise: Number(row.costPaise),
        chargePaise: row.chargePaise !== null ? Number(row.chargePaise) : null,
        currency: toCurrency(row.currency),
        billingCycleMonths: row.billingCycleMonths,
        renewsAt: row.renewsAt,
        autoRenew: row.autoRenew,
        ownerResponsible: row.ownerResponsible === 'client' ? 'client' : 'studio',
        status: toRenewalStatus(row.status),
        notes: row.notes,
        lastAlertedAt: row.lastAlertedAt ? row.lastAlertedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));
    }
  }

  let activeProjectsCount = 0;
  if (canViewAllProjects) {
    const [projAgg] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(projects)
      .where(eq(projects.status, 'active'));
    activeProjectsCount = Number(projAgg?.count ?? 0);
  } else if (canViewAssignedProjects && auth.assignedProjectIds.length > 0) {
    const [projAgg] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(projects)
      .where(
        and(
          eq(projects.status, 'active'),
          inArray(projects.id, auth.assignedProjectIds),
        ),
      );
    activeProjectsCount = Number(projAgg?.count ?? 0);
  }

  let activeClientsCount = 0;
  if (canViewClients) {
    const [clientAgg] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(clients)
      .where(eq(clients.isArchived, false));
    activeClientsCount = Number(clientAgg?.count ?? 0);
  }

  const payload: DashboardDTO = {
    currency,
    revenueCollectedPaise,
    outstandingReceivablesPaise,
    overduePaise,
    overdueCount,
    totalExpensesPaise,
    netProfitPaise,
    activeProjectsCount,
    activeClientsCount,
    upcomingRenewals,
    overdueInvoices,
    recentPayments,
    monthlyCashflow,
  };

  return c.json(payload);
});
