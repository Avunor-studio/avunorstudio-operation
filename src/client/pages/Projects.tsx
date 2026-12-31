import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  GitBranch,
  Globe,
  KanbanSquare,
  Loader2,
  Minus,
  Monitor,
  PenTool,
  Plus,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  BillingType,
  ClientDTO,
  CurrencyCode,
  MilestoneDTO,
  MilestoneStatus,
  ProjectDTO,
  ProjectStatus,
  TeamMemberDTO,
} from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList } from '../lib/api';
import {
  formatDate,
  formatPaise,
  paiseToRupeesInput,
  rupeesToPaise,
  toDateInputValue,
} from '../lib/format';
import {
  AccessDenied,
  Badge,
  Button,
  Card,
  cn,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusPill,
  Textarea,
} from '../components/Ui';

interface ProjectForm {
  clientId: string;
  name: string;
  code: string;
  description: string;
  status: ProjectStatus;
  billingType: BillingType;
  budgetRupees: string;
  currency: CurrencyCode;
  startDate: string;
  dueDate: string;
  revisionsIncluded: string;
  revisionsUsed: string;
  figmaUrl: string;
  repoUrl: string;
  stagingUrl: string;
  liveUrl: string;
}

const EMPTY_FORM: ProjectForm = {
  clientId: '',
  name: '',
  code: '',
  description: '',
  status: 'planned',
  billingType: 'fixed',
  budgetRupees: '',
  currency: 'INR',
  startDate: '',
  dueDate: '',
  revisionsIncluded: '3',
  revisionsUsed: '0',
  figmaUrl: '',
  repoUrl: '',
  stagingUrl: '',
  liveUrl: '',
};

export function ProjectsPage() {
  const { can, canAny } = usePermissions();
  const canView = canAny(['projects.view_all', 'projects.view_assigned']);
  const canCreate = can('projects.create');
  const canEdit = can('projects.edit');
  const canMilestones = can('projects.manage_milestones');
  const canManageMembers = can('projects.manage_members');
  const canProfit = can('profit.view');
  const canViewClients = can('clients.view');

  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [clients, setClients] = useState<ClientDTO[]>([]);
  const [teamMembers, setTeamMembers] = useState<TeamMemberDTO[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProjectDTO | null>(null);
  const [form, setForm] = useState<ProjectForm>(EMPTY_FORM);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const [revisionUpdatingId, setRevisionUpdatingId] = useState<string | null>(null);
  const [newMilestone, setNewMilestone] = useState({ title: '', amountRupees: '', dueDate: '' });
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [projRes, clientRes, memberRes] = await Promise.all([
        apiFetch<ProjectDTO[] | Record<string, unknown>>('/api/v1/projects'),
        canViewClients
          ? apiFetch<ClientDTO[] | Record<string, unknown>>('/api/v1/clients')
          : Promise.resolve<ClientDTO[]>([]),
        canManageMembers
          ? apiFetch<TeamMemberDTO[] | Record<string, unknown>>('/api/v1/members')
          : Promise.resolve<TeamMemberDTO[]>([]),
      ]);
      setProjects(extractList<ProjectDTO>(projRes, 'projects'));
      setClients(extractList<ClientDTO>(clientRes, 'clients'));
      setTeamMembers(extractList<TeamMemberDTO>(memberRes, 'members'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load projects.');
    } finally {
      setLoading(false);
    }
  }, [canViewClients, canManageMembers]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: projects.length,
      planned: 0,
      active: 0,
      on_hold: 0,
      completed: 0,
      archived: 0,
    };
    for (const p of projects) {
      counts[p.status] = (counts[p.status] ?? 0) + 1;
    }
    return counts;
  }, [projects]);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return projects;
    return projects.filter((p) => p.status === statusFilter);
  }, [projects, statusFilter]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedId) ?? null,
    [projects, selectedId],
  );

  useEffect(() => {
    if (selectedProject) {
      setSelectedMemberIds(selectedProject.members?.map((m) => m.id) ?? []);
    }
  }, [selectedProject]);

  useEffect(() => {
    if (!selectedId) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [selectedId]);

  if (!canView) {
    return <AccessDenied permission="projects.view_all or projects.view_assigned" />;
  }

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, clientId: clients[0]?.id ?? '' });
    setModalOpen(true);
  };

  const openEdit = (project: ProjectDTO) => {
    setEditing(project);
    setForm({
      clientId: project.clientId,
      name: project.name,
      code: project.code ?? '',
      description: project.description ?? '',
      status: project.status,
      billingType: project.billingType,
      budgetRupees: paiseToRupeesInput(project.budgetPaise),
      currency: project.currency,
      startDate: toDateInputValue(project.startDate),
      dueDate: toDateInputValue(project.dueDate),
      revisionsIncluded: String(project.revisionsIncluded ?? 3),
      revisionsUsed: String(project.revisionsUsed ?? 0),
      figmaUrl: project.figmaUrl ?? '',
      repoUrl: project.repoUrl ?? '',
      stagingUrl: project.stagingUrl ?? '',
      liveUrl: project.liveUrl ?? '',
    });
    setModalOpen(true);
  };

  const handleSaveProject = async () => {
    if (!form.name.trim() || !form.clientId) return;
    setSaving(true);
    setError(null);
    const parsedIncluded = Number.parseInt(form.revisionsIncluded, 10);
    const parsedUsed = Number.parseInt(form.revisionsUsed, 10);
    const payload = {
      clientId: form.clientId,
      name: form.name.trim(),
      code: form.code.trim() || null,
      description: form.description.trim() || null,
      status: form.status,
      billingType: form.billingType,
      budgetPaise: rupeesToPaise(form.budgetRupees),
      currency: form.currency,
      startDate: form.startDate || null,
      dueDate: form.dueDate || null,
      revisionsIncluded: Number.isFinite(parsedIncluded) ? Math.max(0, parsedIncluded) : 3,
      revisionsUsed: Number.isFinite(parsedUsed) ? Math.max(0, parsedUsed) : 0,
      figmaUrl: form.figmaUrl.trim() || null,
      repoUrl: form.repoUrl.trim() || null,
      stagingUrl: form.stagingUrl.trim() || null,
      liveUrl: form.liveUrl.trim() || null,
    };
    try {
      if (editing) {
        await apiFetch(`/api/v1/projects/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/v1/projects', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save project.');
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (project: ProjectDTO, nextStatus: ProjectStatus) => {
    if (nextStatus === project.status) return;
    setStatusUpdatingId(project.id);
    setError(null);
    try {
      await apiFetch(`/api/v1/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update project status.');
    } finally {
      setStatusUpdatingId(null);
    }
  };

  const handleAdjustRevisions = async (project: ProjectDTO, delta: number) => {
    const currentUsed = project.revisionsUsed ?? 0;
    const nextUsed = Math.max(0, currentUsed + delta);
    if (nextUsed === currentUsed) return;

    const snapshot = projects;
    setRevisionUpdatingId(project.id);
    setError(null);
    setProjects((prev) =>
      prev.map((p) => (p.id === project.id ? { ...p, revisionsUsed: nextUsed } : p)),
    );
    try {
      await apiFetch(`/api/v1/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ revisionsUsed: nextUsed }),
      });
    } catch (err) {
      setProjects(snapshot);
      setError(err instanceof Error ? err.message : 'Unable to update revisions counter.');
    } finally {
      setRevisionUpdatingId(null);
    }
  };

  const handleAddMilestone = async () => {
    if (!selectedProject || !newMilestone.title.trim()) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/projects/${selectedProject.id}/milestones`, {
        method: 'POST',
        body: JSON.stringify({
          title: newMilestone.title.trim(),
          amountPaise: newMilestone.amountRupees ? rupeesToPaise(newMilestone.amountRupees) : null,
          dueDate: newMilestone.dueDate || null,
          status: 'pending',
        }),
      });
      setNewMilestone({ title: '', amountRupees: '', dueDate: '' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add milestone.');
    }
  };

  const handleToggleMilestone = async (milestone: MilestoneDTO) => {
    if (!selectedProject) return;
    const nextStatus: MilestoneStatus =
      milestone.status === 'completed' ? 'pending' : 'completed';
    setError(null);
    try {
      await apiFetch(`/api/v1/projects/${selectedProject.id}/milestones/${milestone.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update milestone.');
    }
  };

  const handleDeleteMilestone = async (milestone: MilestoneDTO) => {
    if (!selectedProject) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/projects/${selectedProject.id}/milestones/${milestone.id}`, {
        method: 'DELETE',
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete milestone.');
    }
  };

  const handleDeleteProject = async (project: ProjectDTO) => {
    if (
      !window.confirm(
        `Delete project "${project.name}" and its milestones? Linked invoices and expenses will be preserved.`,
      )
    )
      return;
    setError(null);
    try {
      await apiFetch(`/api/v1/projects/${project.id}`, { method: 'DELETE' });
      if (selectedId === project.id) setSelectedId(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete project.');
    }
  };

  const handleSaveMembers = async () => {
    if (!selectedProject) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/projects/${selectedProject.id}/members`, {
        method: 'PUT',
        body: JSON.stringify({ memberIds: selectedMemberIds }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update project members.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Projects"
        description={
          can('projects.view_all')
            ? 'Studio delivery, milestones, team assignments, and margins.'
            : 'Projects assigned to you and their milestones.'
        }
        actions={
          canCreate ? (
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5" />
              New Project
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="no-scrollbar -mx-1 mb-4 flex flex-nowrap gap-1.5 overflow-x-auto px-1 pb-1">
        {(
          [
            { id: 'all', label: 'All' },
            { id: 'planned', label: 'Planned' },
            { id: 'active', label: 'Active' },
            { id: 'on_hold', label: 'On Hold' },
            { id: 'completed', label: 'Completed' },
            { id: 'archived', label: 'Archived' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setStatusFilter(tab.id)}
            className={cn(
              'shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors sm:py-1',
              statusFilter === tab.id
                ? 'border-[#18181B] bg-[#18181B] text-white'
                : 'border-[#E5E5E0] bg-white text-[#52525B] hover:text-[#111827]',
            )}
          >
            {tab.label} ({statusCounts[tab.id] ?? 0})
          </button>
        ))}
      </div>

      <Card padding={false}>
        {loading ? (
          <div className="p-8 text-center text-sm text-[#52525B]">Loading projects…</div>
        ) : filtered.length === 0 ? (
          <div className="p-4 sm:p-6">
            <EmptyState
              title="No projects match this filter"
              description="Create a project or switch the status filter above."
            />
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="divide-y divide-[#E5E5E0] md:hidden">
              {filtered.map((project) => {
                const totalMs = project.milestones?.length ?? 0;
                const doneMs =
                  project.milestones?.filter((m) => m.status === 'completed').length ?? 0;
                return (
                  <div key={project.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-semibold text-[#111827]">
                          {project.name}
                        </p>
                        <p className="break-words text-xs text-[#52525B]">
                          {project.clientName ?? '—'}
                          {project.code ? (
                            <span className="ml-1.5 font-mono text-[11px] text-[#71717A]">
                              · {project.code}
                            </span>
                          ) : null}
                        </p>
                      </div>
                      {!canEdit ? <StatusPill status={project.status} /> : null}
                    </div>

                    {canEdit ? (
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 text-xs text-[#71717A]">Status</span>
                        <select
                          aria-label={`Status for ${project.name}`}
                          value={project.status}
                          disabled={statusUpdatingId === project.id}
                          onChange={(e) =>
                            void handleStatusChange(project, e.target.value as ProjectStatus)
                          }
                          className="h-9 min-w-0 flex-1 rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-sm font-medium text-[#111827] focus:border-[#18181B] focus:outline-none disabled:opacity-60"
                        >
                          <option value="planned">Planned</option>
                          <option value="active">Active</option>
                          <option value="on_hold">On Hold</option>
                          <option value="completed">Completed</option>
                          <option value="archived">Archived</option>
                        </select>
                        {statusUpdatingId === project.id ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#52525B]" />
                        ) : null}
                      </div>
                    ) : null}

                    <dl className="grid grid-cols-2 gap-2 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-2.5 text-xs">
                      <div>
                        <dt className="text-[10px] uppercase text-[#71717A]">Milestones</dt>
                        <dd className="mt-0.5 font-medium tabular-nums text-[#111827]">
                          {totalMs > 0 ? `${doneMs}/${totalMs} done` : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] uppercase text-[#71717A]">Due Date</dt>
                        <dd className="mt-0.5 font-medium tabular-nums text-[#111827]">
                          {formatDate(project.dueDate)}
                        </dd>
                      </div>
                      {canProfit ? (
                        <div className="col-span-2 border-t border-[#E5E5E0] pt-2">
                          <dt className="text-[10px] uppercase text-[#71717A]">Budget</dt>
                          <dd className="mt-0.5 font-semibold tabular-nums text-[#111827]">
                            {formatPaise(project.budgetPaise, project.currency)}
                          </dd>
                        </div>
                      ) : null}
                    </dl>

                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        className="flex-1"
                        onClick={() => setSelectedId(project.id)}
                      >
                        Open
                      </Button>
                      {canEdit ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEdit(project)}
                        >
                          Edit
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                    <th className="px-5 py-2.5">Project</th>
                    <th className="px-5 py-2.5">Client</th>
                    <th className="px-5 py-2.5">Status</th>
                    <th className="px-5 py-2.5">Milestones</th>
                    <th className="px-5 py-2.5">Due Date</th>
                    {canProfit ? <th className="px-5 py-2.5 text-right">Budget</th> : null}
                    <th className="px-5 py-2.5 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E5E0]">
                  {filtered.map((project) => {
                    const totalMs = project.milestones?.length ?? 0;
                    const doneMs =
                      project.milestones?.filter((m) => m.status === 'completed').length ?? 0;
                    return (
                      <tr
                        key={project.id}
                        onClick={() => setSelectedId(project.id)}
                        className="cursor-pointer hover:bg-[#FAFAF8]"
                      >
                        <td className="px-5 py-3">
                          <p className="font-medium text-[#111827]">{project.name}</p>
                          {project.code ? (
                            <p className="font-mono text-[11px] text-[#71717A]">{project.code}</p>
                          ) : null}
                        </td>
                        <td className="px-5 py-3 text-[#52525B]">{project.clientName ?? '—'}</td>
                        <td className="px-5 py-3" onClick={(e) => e.stopPropagation()}>
                          {canEdit ? (
                            <div className="inline-flex items-center gap-1.5">
                              <select
                                aria-label={`Status for ${project.name}`}
                                value={project.status}
                                disabled={statusUpdatingId === project.id}
                                onChange={(e) =>
                                  void handleStatusChange(project, e.target.value as ProjectStatus)
                                }
                                className="h-7 rounded-[6px] border border-[#D4D4CE] bg-white px-2 text-xs font-medium text-[#111827] focus:border-[#18181B] focus:outline-none disabled:opacity-60"
                              >
                                <option value="planned">Planned</option>
                                <option value="active">Active</option>
                                <option value="on_hold">On Hold</option>
                                <option value="completed">Completed</option>
                                <option value="archived">Archived</option>
                              </select>
                              {statusUpdatingId === project.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#52525B]" />
                              ) : null}
                            </div>
                          ) : (
                            <StatusPill status={project.status} />
                          )}
                        </td>
                        <td className="px-5 py-3 text-xs tabular-nums text-[#52525B]">
                          {totalMs > 0 ? `${doneMs}/${totalMs} done` : '—'}
                        </td>
                        <td className="px-5 py-3 text-xs tabular-nums text-[#52525B]">
                          {formatDate(project.dueDate)}
                        </td>
                        {canProfit ? (
                          <td className="px-5 py-3 text-right font-medium tabular-nums text-[#111827]">
                            {formatPaise(project.budgetPaise, project.currency)}
                          </td>
                        ) : null}
                        <td
                          className="px-5 py-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex gap-1">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setSelectedId(project.id)}
                            >
                              Open
                            </Button>
                            {canEdit ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openEdit(project)}
                              >
                                Edit
                              </Button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      {/* Project Detail Slide-Over */}
      {selectedProject ? (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-[#111827]/25"
            onClick={() => setSelectedId(null)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex h-[100dvh] w-full flex-col border-l border-[#E5E5E0] bg-white shadow-xl sm:max-w-xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#E5E5E0] px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="studio-heading break-words text-base font-semibold text-[#111827]">
                    {selectedProject.name}
                  </h2>
                  {canEdit ? (
                    <div className="inline-flex items-center gap-1.5">
                      <select
                        aria-label={`Status for ${selectedProject.name}`}
                        value={selectedProject.status}
                        disabled={statusUpdatingId === selectedProject.id}
                        onChange={(e) =>
                          void handleStatusChange(selectedProject, e.target.value as ProjectStatus)
                        }
                        className="h-8 rounded-[6px] border border-[#D4D4CE] bg-white px-2 text-xs font-medium text-[#111827] focus:border-[#18181B] focus:outline-none disabled:opacity-60 sm:h-7"
                      >
                        <option value="planned">Planned</option>
                        <option value="active">Active</option>
                        <option value="on_hold">On Hold</option>
                        <option value="completed">Completed</option>
                        <option value="archived">Archived</option>
                      </select>
                      {statusUpdatingId === selectedProject.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#52525B]" />
                      ) : null}
                    </div>
                  ) : (
                    <StatusPill status={selectedProject.status} />
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[#52525B]">
                  {selectedProject.clientName ?? 'Client'}
                  {selectedProject.dueDate ? ` · Due ${formatDate(selectedProject.dueDate)}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F1] sm:h-7 sm:w-7"
                aria-label="Close project detail"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4 sm:px-5">
              {/* Financial Strip strictly gated behind profit.view */}
              {canProfit ? (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-2.5">
                    <p className="text-[10px] uppercase text-[#71717A]">Budget</p>
                    <p className="mt-0.5 text-xs font-semibold tabular-nums text-[#111827]">
                      {formatPaise(selectedProject.budgetPaise, selectedProject.currency)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-2.5">
                    <p className="text-[10px] uppercase text-[#71717A]">Invoiced</p>
                    <p className="mt-0.5 text-xs font-semibold tabular-nums text-[#111827]">
                      {formatPaise(selectedProject.invoicedPaise ?? 0, selectedProject.currency)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-2.5">
                    <p className="text-[10px] uppercase text-[#71717A]">Expenses</p>
                    <p className="mt-0.5 text-xs font-semibold tabular-nums text-[#111827]">
                      {formatPaise(selectedProject.expensePaise ?? 0, selectedProject.currency)}
                    </p>
                  </div>
                  <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-2.5">
                    <p className="text-[10px] uppercase text-[#71717A]">Profit</p>
                    <p
                      className={cn(
                        'mt-0.5 text-xs font-semibold tabular-nums',
                        (selectedProject.profitPaise ?? 0) >= 0
                          ? 'text-[#059669]'
                          : 'text-[#DC2626]',
                      )}
                    >
                      {formatPaise(selectedProject.profitPaise ?? 0, selectedProject.currency)}
                    </p>
                  </div>
                </div>
              ) : null}

              {selectedProject.description ? (
                <p className="whitespace-pre-line text-sm text-[#3F3F46]">
                  {selectedProject.description}
                </p>
              ) : null}

              {/* Revisions Counter Card */}
              {(() => {
                const used = selectedProject.revisionsUsed ?? 0;
                const included = selectedProject.revisionsIncluded ?? 3;
                const overScope = used > included;
                const atLimit = used === included && included > 0;
                const pct = included > 0 ? Math.min(100, Math.round((used / included) * 100)) : used > 0 ? 100 : 0;
                const canUpdateRevisions = canEdit;
                const isUpdatingRev = revisionUpdatingId === selectedProject.id;

                return (
                  <div className="rounded-[10px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                            Revisions
                          </h3>
                          {overScope ? (
                            <Badge tone="crimson">Over scope</Badge>
                          ) : atLimit ? (
                            <Badge tone="amber">At limit</Badge>
                          ) : null}
                        </div>
                        <p className="mt-1 text-sm font-semibold tabular-nums text-[#111827]">
                          {used} / {included}{' '}
                          <span className="text-xs font-normal text-[#52525B]">used</span>
                        </p>
                      </div>

                      {canUpdateRevisions ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isUpdatingRev || used <= 0}
                            onClick={() => void handleAdjustRevisions(selectedProject, -1)}
                            aria-label="Decrease revisions used"
                            className="flex h-10 w-10 items-center justify-center rounded-[7px] border border-[#D4D4CE] bg-white text-[#111827] transition-colors hover:bg-[#F4F4F1] disabled:cursor-not-allowed disabled:opacity-40 sm:h-8 sm:w-8"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isUpdatingRev}
                            onClick={() => void handleAdjustRevisions(selectedProject, 1)}
                            aria-label="Increase revisions used"
                            className="flex h-10 w-10 items-center justify-center rounded-[7px] border border-[#18181B] bg-[#18181B] text-white transition-colors hover:bg-[#27272A] disabled:cursor-not-allowed disabled:opacity-50 sm:h-8 sm:w-8"
                          >
                            {isUpdatingRev ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      ) : null}
                    </div>

                    <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E5E5E0]">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          overScope ? 'bg-[#DC2626]' : atLimit ? 'bg-[#D97706]' : 'bg-[#18181B]',
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })()}

              {/* Project Links Bar */}
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                  Project Links
                </h3>
                <div className="flex flex-wrap gap-2">
                  <Link
                    to={`/tasks?projectId=${encodeURIComponent(selectedProject.id)}`}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[7px] border border-[#18181B] bg-[#18181B] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#27272A] sm:min-h-[32px]"
                  >
                    <KanbanSquare className="h-3.5 w-3.5" />
                    Open Kanban Board →
                  </Link>

                  {selectedProject.figmaUrl ? (
                    <a
                      href={selectedProject.figmaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[7px] border border-[#E5E5E0] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F7F7F5] sm:min-h-[32px]"
                    >
                      <PenTool className="h-3.5 w-3.5 text-[#52525B]" />
                      Figma
                      <ExternalLink className="h-3 w-3 text-[#A1A1AA]" />
                    </a>
                  ) : null}

                  {selectedProject.repoUrl ? (
                    <a
                      href={selectedProject.repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[7px] border border-[#E5E5E0] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F7F7F5] sm:min-h-[32px]"
                    >
                      <GitBranch className="h-3.5 w-3.5 text-[#52525B]" />
                      GitHub / Repo
                      <ExternalLink className="h-3 w-3 text-[#A1A1AA]" />
                    </a>
                  ) : null}

                  {selectedProject.stagingUrl ? (
                    <a
                      href={selectedProject.stagingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[7px] border border-[#E5E5E0] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] transition-colors hover:bg-[#F7F7F5] sm:min-h-[32px]"
                    >
                      <Monitor className="h-3.5 w-3.5 text-[#52525B]" />
                      Staging
                      <ExternalLink className="h-3 w-3 text-[#A1A1AA]" />
                    </a>
                  ) : null}

                  {selectedProject.liveUrl ? (
                    <a
                      href={selectedProject.liveUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[7px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-1.5 text-xs font-medium text-[#065F46] transition-colors hover:bg-[#D1FAE5] sm:min-h-[32px]"
                    >
                      <Globe className="h-3.5 w-3.5" />
                      Live Site
                      <ExternalLink className="h-3 w-3 opacity-70" />
                    </a>
                  ) : null}
                </div>
                {!selectedProject.figmaUrl &&
                !selectedProject.repoUrl &&
                !selectedProject.stagingUrl &&
                !selectedProject.liveUrl &&
                canEdit ? (
                  <p className="mt-2 text-[11px] text-[#71717A]">
                    Add Figma, Repo, Staging, or Live URLs from Edit Project.
                  </p>
                ) : null}
              </div>

              {/* Milestones */}
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                  Milestones
                </h3>
                <div className="divide-y divide-[#E5E5E0] rounded-[8px] border border-[#E5E5E0]">
                  {(selectedProject.milestones ?? []).length === 0 ? (
                    <p className="px-4 py-3 text-xs text-[#71717A]">No milestones added yet.</p>
                  ) : (
                    (selectedProject.milestones ?? []).map((ms) => (
                      <div
                        key={ms.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                      >
                        <button
                          type="button"
                          disabled={!canMilestones}
                          onClick={() => void handleToggleMilestone(ms)}
                          className="flex min-w-0 items-center gap-2.5 text-left"
                        >
                          {ms.status === 'completed' ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#059669]" />
                          ) : (
                            <Circle className="h-4 w-4 shrink-0 text-[#A1A1AA]" />
                          )}
                          <div className="min-w-0">
                            <p
                              className={cn(
                                'truncate text-sm',
                                ms.status === 'completed'
                                  ? 'text-[#71717A] line-through'
                                  : 'font-medium text-[#111827]',
                              )}
                            >
                              {ms.title}
                            </p>
                            <p className="text-[11px] tabular-nums text-[#71717A]">
                              {ms.dueDate ? `Due ${formatDate(ms.dueDate)}` : 'No due date'}
                              {canProfit && ms.amountPaise
                                ? ` · ${formatPaise(ms.amountPaise, selectedProject.currency)}`
                                : ''}
                            </p>
                          </div>
                        </button>
                        {canMilestones ? (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMilestone(ms)}
                            className="rounded p-1 text-[#A1A1AA] hover:bg-[#FEF2F2] hover:text-[#DC2626]"
                            aria-label={`Delete milestone ${ms.title}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>

                {canMilestones ? (
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_110px_130px_auto]">
                    <input
                      type="text"
                      placeholder="New milestone title…"
                      value={newMilestone.title}
                      onChange={(e) =>
                        setNewMilestone({ ...newMilestone, title: e.target.value })
                      }
                      className="h-10 rounded-[6px] border border-[#D4D4CE] px-2.5 text-base focus:border-[#18181B] focus:outline-none sm:h-8 sm:text-xs"
                    />
                    <input
                      type="number"
                      placeholder="Amount ₹"
                      value={newMilestone.amountRupees}
                      onChange={(e) =>
                        setNewMilestone({ ...newMilestone, amountRupees: e.target.value })
                      }
                      className="h-10 rounded-[6px] border border-[#D4D4CE] px-2.5 text-base tabular-nums focus:border-[#18181B] focus:outline-none sm:h-8 sm:text-xs"
                    />
                    <input
                      type="date"
                      value={newMilestone.dueDate}
                      onChange={(e) =>
                        setNewMilestone({ ...newMilestone, dueDate: e.target.value })
                      }
                      className="h-10 rounded-[6px] border border-[#D4D4CE] px-2 text-base focus:border-[#18181B] focus:outline-none sm:h-8 sm:text-xs"
                    />
                    <Button
                      size="sm"
                      disabled={!newMilestone.title.trim()}
                      onClick={() => void handleAddMilestone()}
                    >
                      Add
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* Team Members Assignment */}
              <div>
                <div className="mb-2 flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-[#52525B]" />
                  <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                    Assigned Team
                  </h3>
                </div>
                {canManageMembers ? (
                  <div className="space-y-3 rounded-[8px] border border-[#E5E5E0] p-3">
                    <div className="flex flex-wrap gap-2">
                      {teamMembers.map((member) => {
                        const checked = selectedMemberIds.includes(member.id);
                        return (
                          <button
                            key={member.id}
                            type="button"
                            onClick={() =>
                              setSelectedMemberIds((prev) =>
                                checked
                                  ? prev.filter((id) => id !== member.id)
                                  : [...prev, member.id],
                              )
                            }
                            className={cn(
                              'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                              checked
                                ? 'border-[#18181B] bg-[#18181B] text-white'
                                : 'border-[#D4D4CE] bg-white text-[#27272A]',
                            )}
                          >
                            {member.fullName}
                          </button>
                        );
                      })}
                    </div>
                    <Button size="sm" variant="secondary" disabled={saving} onClick={() => void handleSaveMembers()}>
                      Save Team Assignments
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {(selectedProject.members ?? []).length === 0 ? (
                      <span className="text-xs text-[#71717A]">No team members listed.</span>
                    ) : (
                      (selectedProject.members ?? []).map((m) => (
                        <Badge key={m.id}>{m.fullName}</Badge>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
            {canEdit ? (
              <div className="pb-safe flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E5E0] bg-[#FAFAF8] px-4 pt-3 sm:px-5 sm:py-3">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void handleDeleteProject(selectedProject)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Project
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => openEdit(selectedProject)}
                >
                  Edit Project
                </Button>
              </div>
            ) : null}
          </aside>
        </div>
      ) : null}

      {/* Create / Edit Project Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Project' : 'New Project'}
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleSaveProject()}
              disabled={saving || !form.name.trim() || !form.clientId}
            >
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Project'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label="Client"
            required
            value={form.clientId}
            onChange={(e) => setForm({ ...form, clientId: e.target.value })}
          >
            <option value="">Select client…</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.companyName ? ` (${c.companyName})` : ''}
              </option>
            ))}
          </Select>
          <Input
            label="Project Code"
            placeholder="AVN-2025-01"
            value={form.code}
            onChange={(e) => setForm({ ...form, code: e.target.value })}
          />
          <div className="sm:col-span-2">
            <Input
              label="Project Name"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <Select
            label="Status"
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value as ProjectStatus })}
          >
            <option value="planned">Planned</option>
            <option value="active">Active</option>
            <option value="on_hold">On Hold</option>
            <option value="completed">Completed</option>
            <option value="archived">Archived</option>
          </Select>
          <Select
            label="Billing Type"
            value={form.billingType}
            onChange={(e) => setForm({ ...form, billingType: e.target.value as BillingType })}
          >
            <option value="fixed">Fixed Price</option>
            <option value="milestone">Milestone</option>
            <option value="retainer">Retainer</option>
            <option value="hourly">Hourly</option>
          </Select>
          <Input
            label="Budget (Major units)"
            type="number"
            placeholder="150000"
            value={form.budgetRupees}
            onChange={(e) => setForm({ ...form, budgetRupees: e.target.value })}
          />
          <Select
            label="Currency"
            value={form.currency}
            onChange={(e) => setForm({ ...form, currency: e.target.value as CurrencyCode })}
          >
            <option value="INR">INR (₹)</option>
            <option value="USD">USD ($)</option>
            <option value="EUR">EUR (€)</option>
            <option value="GBP">GBP (£)</option>
          </Select>
          <Input
            label="Start Date"
            type="date"
            value={form.startDate}
            onChange={(e) => setForm({ ...form, startDate: e.target.value })}
          />
          <Input
            label="Due Date"
            type="date"
            value={form.dueDate}
            onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
          />
          <Input
            label="Revisions Included"
            type="number"
            min="0"
            value={form.revisionsIncluded}
            onChange={(e) => setForm({ ...form, revisionsIncluded: e.target.value })}
          />
          <Input
            label="Revisions Used"
            type="number"
            min="0"
            value={form.revisionsUsed}
            onChange={(e) => setForm({ ...form, revisionsUsed: e.target.value })}
          />
          <div className="sm:col-span-2 border-t border-[#E5E5E0] pt-2">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#52525B]">
              Project Links
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                label="Figma URL"
                type="url"
                placeholder="https://figma.com/design/..."
                value={form.figmaUrl}
                onChange={(e) => setForm({ ...form, figmaUrl: e.target.value })}
              />
              <Input
                label="GitHub / Repo URL"
                type="url"
                placeholder="https://github.com/..."
                value={form.repoUrl}
                onChange={(e) => setForm({ ...form, repoUrl: e.target.value })}
              />
              <Input
                label="Staging URL"
                type="url"
                placeholder="https://staging.example.com"
                value={form.stagingUrl}
                onChange={(e) => setForm({ ...form, stagingUrl: e.target.value })}
              />
              <Input
                label="Live Site URL"
                type="url"
                placeholder="https://example.com"
                value={form.liveUrl}
                onChange={(e) => setForm({ ...form, liveUrl: e.target.value })}
              />
            </div>
          </div>
          <div className="sm:col-span-2">
            <Textarea
              label="Description"
              rows={3}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
