import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import type { DashboardDTO, ProjectDTO } from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList } from '../lib/api';
import { daysUntil, formatDate, formatPaise } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  StatTile,
  StatusPill,
} from '../components/Ui';

export function DashboardPage() {
  const { me, can, canAny } = usePermissions();
  const canFinance = can('finance.view_dashboard');
  const canProfit = can('profit.view');
  const canInvoices = can('invoices.view');
  const canRenewals = can('renewals.view');
  const canProjects = canAny(['projects.view_all', 'projects.view_assigned']);

  const [dashboard, setDashboard] = useState<DashboardDTO | null>(null);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, projRes] = await Promise.all([
        apiFetch<DashboardDTO>('/api/v1/dashboard'),
        canProjects
          ? apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects')
          : Promise.resolve<ProjectDTO[]>([]),
      ]);
      setDashboard(dashRes);
      setProjects(extractList<ProjectDTO>(projRes, 'projects'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [canProjects]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeProjects = useMemo(
    () => projects.filter((p) => p.status === 'active' || p.status === 'planned').slice(0, 6),
    [projects],
  );

  const maxCashflow = useMemo(() => {
    if (!dashboard?.monthlyCashflow.length) return 1;
    return Math.max(
      1,
      ...dashboard.monthlyCashflow.flatMap((m) => [m.collectedPaise, m.expensesPaise]),
    );
  }, [dashboard]);

  const currency = dashboard?.currency ?? 'INR';

  return (
    <div>
      <PageHeader
        title={`Welcome back${me?.member.fullName ? `, ${me.member.fullName.split(' ')[0]}` : ''}`}
        description={
          canFinance
            ? 'Studio revenue, overdue invoices, upcoming renewals, and active delivery at a glance.'
            : 'Your active studio workspace scoped to your assigned role.'
        }
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {canFinance && dashboard ? (
        <section className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-4">
          <StatTile
            label="Revenue Collected"
            value={formatPaise(dashboard.revenueCollectedPaise, currency)}
            tone="emerald"
            hint="Paid invoices to date"
          />
          <StatTile
            label="Outstanding Receivables"
            value={formatPaise(dashboard.outstandingReceivablesPaise, currency)}
            hint="Awaiting client settlement"
          />
          <StatTile
            label="Overdue"
            value={formatPaise(dashboard.overduePaise, currency)}
            tone={dashboard.overdueCount > 0 ? 'crimson' : 'default'}
            hint={`${dashboard.overdueCount} overdue invoice${dashboard.overdueCount === 1 ? '' : 's'}`}
          />
          {canProfit && dashboard.netProfitPaise !== null ? (
            <StatTile
              label="Net Profit"
              value={formatPaise(dashboard.netProfitPaise, currency)}
              tone={dashboard.netProfitPaise >= 0 ? 'emerald' : 'crimson'}
              hint={`Expenses: ${formatPaise(dashboard.totalExpensesPaise, currency)}`}
            />
          ) : (
            <StatTile
              label="Active Projects"
              value={String(dashboard.activeProjectsCount)}
              hint={`${dashboard.activeClientsCount} active clients`}
            />
          )}
        </section>
      ) : dashboard ? (
        <section className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
          <StatTile
            label="Active Projects"
            value={String(projects.filter((p) => p.status === 'active').length || dashboard.activeProjectsCount)}
            hint="Visible to your role"
          />
          {canRenewals ? (
            <StatTile
              label="Upcoming Renewals"
              value={String(dashboard.upcomingRenewals.length)}
              tone={dashboard.upcomingRenewals.some((r) => daysUntil(r.renewsAt) <= 7) ? 'amber' : 'default'}
              hint="Due soon or active"
            />
          ) : null}
          <StatTile
            label="Access Level"
            value={`${me?.permissions.length ?? 0} perms`}
            hint="Scoped via Discord-style RBAC"
          />
        </section>
      ) : null}

      {canFinance && dashboard && dashboard.monthlyCashflow.length > 0 ? (
        <Card className="mb-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                Monthly Cashflow
              </h2>
              <p className="text-xs text-[#52525B]">
                Collected revenue vs studio expenses ({currency})
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-[#52525B]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-[#059669]" />
                Collected
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-[2px] bg-[#18181B]" />
                Expenses
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-6 sm:gap-3">
            {dashboard.monthlyCashflow.map((row) => {
              const collectedPct = Math.round((row.collectedPaise / maxCashflow) * 100);
              const expensePct = Math.round((row.expensesPaise / maxCashflow) * 100);
              return (
                <div key={row.month} className="flex min-w-0 flex-col items-center">
                  <div className="flex h-28 w-full items-end justify-center gap-1 border-b border-[#E5E5E0] pb-1 sm:h-36 sm:gap-1.5">
                    <div
                      title={`Collected: ${formatPaise(row.collectedPaise, currency)}`}
                      className="w-4 rounded-t-[3px] bg-[#059669] transition-all sm:w-5"
                      style={{ height: `${Math.max(row.collectedPaise > 0 ? 4 : 0, collectedPct)}%` }}
                    />
                    <div
                      title={`Expenses: ${formatPaise(row.expensesPaise, currency)}`}
                      className="w-4 rounded-t-[3px] bg-[#18181B] transition-all sm:w-5"
                      style={{ height: `${Math.max(row.expensesPaise > 0 ? 4 : 0, expensePct)}%` }}
                    />
                  </div>
                  <p className="mt-2 max-w-full truncate text-[11px] font-medium text-[#3F3F46] tabular-nums">
                    {row.month}
                  </p>
                  <p
                    title={formatPaise(row.collectedPaise, currency)}
                    className="max-w-full truncate text-[10px] text-[#059669] tabular-nums"
                  >
                    {formatPaise(row.collectedPaise, currency)}
                  </p>
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-2">
        {canInvoices && dashboard ? (
          <Card padding={false} className="min-w-0">
            <div className="flex items-center justify-between gap-2 border-b border-[#E5E5E0] px-4 py-3 sm:px-5 sm:py-3.5">
              <div className="min-w-0">
                <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                  Overdue Invoices
                </h2>
                <p className="text-xs text-[#52525B]">Follow up to clear receivables</p>
              </div>
              <Link
                to="/documents"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-[#111827] hover:underline"
              >
                View all <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {dashboard.overdueInvoices.length === 0 ? (
              <div className="p-4 sm:p-5">
                <EmptyState
                  title="No overdue invoices"
                  description="All issued invoices are currently paid or within terms."
                />
              </div>
            ) : (
              <div className="divide-y divide-[#E5E5E0]">
                {dashboard.overdueInvoices.map((inv) => {
                  const overdueDays = inv.dueDate ? Math.abs(daysUntil(inv.dueDate)) : 0;
                  return (
                    <div
                      key={inv.id}
                      className="flex flex-col items-start gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-5"
                    >
                      <div className="min-w-0 break-words">
                        <p className="font-medium text-[#111827] tabular-nums">
                          {inv.docNumber}
                          {inv.clientName ? (
                            <span className="ml-2 font-normal text-[#52525B]">
                              {inv.clientName}
                            </span>
                          ) : null}
                        </p>
                        <p className="text-xs text-[#52525B] tabular-nums">
                          Due {formatDate(inv.dueDate)}
                          {overdueDays > 0 ? (
                            <span className="ml-1.5 text-[#DC2626]">({overdueDays}d overdue)</span>
                          ) : null}
                        </p>
                      </div>
                      <span className="shrink-0 font-semibold text-[#DC2626] tabular-nums">
                        {formatPaise(inv.balanceDuePaise, inv.currency)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        ) : null}

        {canRenewals && dashboard ? (
          <Card padding={false} className="min-w-0">
            <div className="flex items-center justify-between gap-2 border-b border-[#E5E5E0] px-4 py-3 sm:px-5 sm:py-3.5">
              <div className="min-w-0">
                <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                  Upcoming Renewals
                </h2>
                <p className="text-xs text-[#52525B]">Domains, hosting, SSL, and SaaS expiries</p>
              </div>
              <Link
                to="/renewals"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-[#111827] hover:underline"
              >
                Manage <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {dashboard.upcomingRenewals.length === 0 ? (
              <div className="p-4 sm:p-5">
                <EmptyState
                  title="No renewals due soon"
                  description="Tracked assets are healthy for the upcoming cycle."
                />
              </div>
            ) : (
              <div className="divide-y divide-[#E5E5E0]">
                {dashboard.upcomingRenewals.map((ren) => {
                  const left = daysUntil(ren.renewsAt);
                  const tone = left < 0 ? 'crimson' : left <= 14 ? 'amber' : 'emerald';
                  return (
                    <div
                      key={ren.id}
                      className="flex flex-col items-start gap-1.5 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-5"
                    >
                      <div className="min-w-0">
                        <p className="break-words font-medium text-[#111827]">{ren.name}</p>
                        <p className="break-words text-xs text-[#52525B] tabular-nums">
                          {ren.provider ?? ren.category} · {formatDate(ren.renewsAt)}
                        </p>
                      </div>
                      <Badge tone={tone} className="shrink-0 tabular-nums">
                        {left < 0 ? `${Math.abs(left)}d overdue` : left === 0 ? 'Due today' : `In ${left}d`}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        ) : null}
      </div>

      {canProjects ? (
        <Card padding={false} className="mt-4 sm:mt-5">
          <div className="flex items-center justify-between gap-2 border-b border-[#E5E5E0] px-4 py-3 sm:px-5 sm:py-3.5">
            <div className="min-w-0">
              <h2 className="studio-heading text-sm font-semibold text-[#111827]">
                Active Projects
              </h2>
              <p className="text-xs text-[#52525B]">
                {can('projects.view_all')
                  ? 'All ongoing studio engagements.'
                  : 'Projects explicitly assigned to you.'}
              </p>
            </div>
            <Link
              to="/projects"
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-[#111827] hover:underline"
            >
              Open Projects <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          {activeProjects.length === 0 ? (
            <div className="p-4 sm:p-5">
              <EmptyState
                title="No active projects"
                description="Once projects are created or assigned to you, they will appear here."
              />
            </div>
          ) : (
            <>
              <div className="divide-y divide-[#E5E5E0] md:hidden">
                {activeProjects.map((project) => (
                  <div key={project.id} className="space-y-2 px-4 py-3.5 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-words font-medium text-[#111827]">{project.name}</p>
                        <p className="text-xs text-[#52525B]">
                          {project.clientName ?? '—'}
                          {project.code ? (
                            <span className="ml-1.5 font-mono text-[11px] text-[#71717A]">
                              · {project.code}
                            </span>
                          ) : null}
                        </p>
                      </div>
                      <StatusPill status={project.status} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#52525B] tabular-nums">
                      <span>Due {formatDate(project.dueDate)}</span>
                      {canProfit ? (
                        <span className="font-semibold text-[#111827]">
                          {formatPaise(project.budgetPaise, project.currency)}
                        </span>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                      <th className="px-5 py-2.5">Project</th>
                      <th className="px-5 py-2.5">Client</th>
                      <th className="px-5 py-2.5">Status</th>
                      <th className="px-5 py-2.5">Due Date</th>
                      {canProfit ? <th className="px-5 py-2.5 text-right">Budget</th> : null}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E5E0]">
                    {activeProjects.map((project) => (
                      <tr key={project.id} className="hover:bg-[#FAFAF8]">
                        <td className="px-5 py-3 font-medium text-[#111827]">
                          {project.name}
                          {project.code ? (
                            <span className="ml-2 font-mono text-[11px] font-normal text-[#71717A]">
                              {project.code}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-5 py-3 text-[#52525B]">{project.clientName ?? '—'}</td>
                        <td className="px-5 py-3">
                          <StatusPill status={project.status} />
                        </td>
                        <td className="px-5 py-3 text-[#52525B] tabular-nums">
                          {formatDate(project.dueDate)}
                        </td>
                        {canProfit ? (
                          <td className="px-5 py-3 text-right font-medium text-[#111827] tabular-nums">
                            {formatPaise(project.budgetPaise, project.currency)}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      ) : null}
    </div>
  );
}
