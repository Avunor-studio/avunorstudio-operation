import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Calendar,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ProjectDTO,
  TaskColumnStatus,
  TaskDTO,
  TaskPriority,
  TeamMemberDTO,
} from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList } from '../lib/api';
import { daysUntil, formatDate, labelize, toDateInputValue } from '../lib/format';
import {
  AccessDenied,
  Badge,
  type BadgeTone,
  Button,
  Card,
  cn,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Select,
  Textarea,
} from '../components/Ui';

interface KanbanColumnDef {
  id: TaskColumnStatus;
  label: string;
  shortLabel: string;
  dotClass: string;
}

const COLUMNS: readonly KanbanColumnDef[] = [
  { id: 'todo', label: 'To Do', shortLabel: 'To Do', dotClass: 'bg-[#71717A]' },
  { id: 'in_progress', label: 'In Progress', shortLabel: 'In Progress', dotClass: 'bg-[#2563EB]' },
  { id: 'client_review', label: 'Client Review', shortLabel: 'Review', dotClass: 'bg-[#D97706]' },
  { id: 'done', label: 'Done', shortLabel: 'Done', dotClass: 'bg-[#059669]' },
];

const PRIORITY_TONE: Record<TaskPriority, BadgeTone> = {
  urgent: 'crimson',
  high: 'amber',
  medium: 'blue',
  low: 'neutral',
};

interface TaskForm {
  projectId: string;
  title: string;
  description: string;
  columnStatus: TaskColumnStatus;
  priority: TaskPriority;
  assigneeId: string;
  dueDate: string;
}

const EMPTY_FORM: TaskForm = {
  projectId: '',
  title: '',
  description: '',
  columnStatus: 'todo',
  priority: 'medium',
  assigneeId: '',
  dueDate: '',
};

interface AssigneeOption {
  id: string;
  name: string;
}

function getInitials(name: string | null | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

function isTaskOverdue(task: TaskDTO): boolean {
  if (!task.dueDate || task.columnStatus === 'done') return false;
  return daysUntil(task.dueDate) < 0;
}

export function TasksPage() {
  const { canAny } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();

  const canView = canAny(['projects.view_all', 'projects.view_assigned']);
  const canManage = canAny(['projects.manage_milestones', 'projects.edit']);
  const canLoadMembers = canAny(['members.manage', 'projects.manage_members', 'roles.manage']);

  const [tasks, setTasks] = useState<TaskDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [members, setMembers] = useState<TeamMemberDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [projectFilter, setProjectFilter] = useState<string>(
    () => searchParams.get('projectId') ?? 'all',
  );
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeTab, setActiveTab] = useState<TaskColumnStatus>('todo');

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<TaskColumnStatus | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<TaskDTO | null>(null);
  const [form, setForm] = useState<TaskForm>(EMPTY_FORM);

  useEffect(() => {
    const paramProject = searchParams.get('projectId');
    if (paramProject && paramProject !== projectFilter) {
      setProjectFilter(paramProject);
    }
  }, [searchParams, projectFilter]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tasksRes, projectsRes, membersRes] = await Promise.all([
        apiFetch<{ tasks?: TaskDTO[] } | TaskDTO[]>('/api/v1/tasks'),
        apiFetch<{ projects?: ProjectDTO[] } | ProjectDTO[]>('/api/v1/projects'),
        canLoadMembers
          ? apiFetch<{ members?: TeamMemberDTO[] } | TeamMemberDTO[]>('/api/v1/members').catch(
              () => [] as TeamMemberDTO[],
            )
          : Promise.resolve<TeamMemberDTO[]>([]),
      ]);
      setTasks(extractList<TaskDTO>(tasksRes as TaskDTO[] | Record<string, unknown>, 'tasks'));
      setProjects(
        extractList<ProjectDTO>(projectsRes as ProjectDTO[] | Record<string, unknown>, 'projects'),
      );
      setMembers(
        extractList<TeamMemberDTO>(membersRes as TeamMemberDTO[] | Record<string, unknown>, 'members'),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load tasks.');
    } finally {
      setLoading(false);
    }
  }, [canLoadMembers]);

  useEffect(() => {
    if (canView) void load();
  }, [canView, load]);

  const assigneeOptions = useMemo<AssigneeOption[]>(() => {
    const map = new Map<string, string>();
    for (const member of members) {
      map.set(member.id, member.fullName);
    }
    for (const task of tasks) {
      if (task.assigneeId && task.assigneeName && !map.has(task.assigneeId)) {
        map.set(task.assigneeId, task.assigneeName);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [members, tasks]);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((task) => {
      if (projectFilter !== 'all' && task.projectId !== projectFilter) return false;
      if (priorityFilter !== 'all' && task.priority !== priorityFilter) return false;
      if (assigneeFilter === 'unassigned' && task.assigneeId !== null) return false;
      if (assigneeFilter !== 'all' && assigneeFilter !== 'unassigned' && task.assigneeId !== assigneeFilter) {
        return false;
      }
      if (q) {
        const haystack = [
          task.title,
          task.description ?? '',
          task.projectName ?? '',
          task.assigneeName ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, projectFilter, priorityFilter, assigneeFilter, searchQuery]);

  const tasksByColumn = useMemo<Record<TaskColumnStatus, TaskDTO[]>>(() => {
    const grouped: Record<TaskColumnStatus, TaskDTO[]> = {
      todo: [],
      in_progress: [],
      client_review: [],
      done: [],
    };
    for (const task of filteredTasks) {
      grouped[task.columnStatus].push(task);
    }
    return grouped;
  }, [filteredTasks]);

  const hasActiveFilters =
    projectFilter !== 'all' ||
    priorityFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    searchQuery.trim().length > 0;

  if (!canView) {
    return <AccessDenied permission="projects.view_all or projects.view_assigned" />;
  }

  const updateProjectFilter = (value: string) => {
    setProjectFilter(value);
    const next = new URLSearchParams(searchParams);
    if (value === 'all') {
      next.delete('projectId');
    } else {
      next.set('projectId', value);
    }
    setSearchParams(next, { replace: true });
  };

  const clearFilters = () => {
    updateProjectFilter('all');
    setPriorityFilter('all');
    setAssigneeFilter('all');
    setSearchQuery('');
  };

  const openCreate = (columnStatus: TaskColumnStatus = 'todo') => {
    setEditing(null);
    const defaultProject =
      projectFilter !== 'all' && projects.some((p) => p.id === projectFilter)
        ? projectFilter
        : (projects[0]?.id ?? '');
    setForm({
      ...EMPTY_FORM,
      projectId: defaultProject,
      columnStatus,
    });
    setModalOpen(true);
  };

  const openEdit = (task: TaskDTO) => {
    setEditing(task);
    setForm({
      projectId: task.projectId,
      title: task.title,
      description: task.description ?? '',
      columnStatus: task.columnStatus,
      priority: task.priority,
      assigneeId: task.assigneeId ?? '',
      dueDate: toDateInputValue(task.dueDate),
    });
    setModalOpen(true);
  };

  const handleSaveTask = async () => {
    if (!form.title.trim() || (!editing && !form.projectId)) return;
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        const res = await apiFetch<{ task: TaskDTO }>(`/api/v1/tasks/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: form.title.trim(),
            description: form.description.trim() || null,
            columnStatus: form.columnStatus,
            priority: form.priority,
            assigneeId: form.assigneeId || null,
            dueDate: form.dueDate || null,
          }),
        });
        setTasks((prev) => prev.map((t) => (t.id === editing.id ? res.task : t)));
      } else {
        const res = await apiFetch<{ task: TaskDTO }>('/api/v1/tasks', {
          method: 'POST',
          body: JSON.stringify({
            projectId: form.projectId,
            title: form.title.trim(),
            description: form.description.trim() || null,
            columnStatus: form.columnStatus,
            priority: form.priority,
            assigneeId: form.assigneeId || null,
            dueDate: form.dueDate || null,
          }),
        });
        setTasks((prev) => [res.task, ...prev]);
        setActiveTab(res.task.columnStatus);
      }
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save task.');
    } finally {
      setSaving(false);
    }
  };

  const handleMoveTask = async (taskId: string, nextColumn: TaskColumnStatus) => {
    const existing = tasks.find((t) => t.id === taskId);
    if (!existing || existing.columnStatus === nextColumn) return;

    const snapshot = tasks;
    setError(null);
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, columnStatus: nextColumn } : t)),
    );

    try {
      const res = await apiFetch<{ task: TaskDTO }>(`/api/v1/tasks/${taskId}`, {
        method: 'PATCH',
        body: JSON.stringify({ columnStatus: nextColumn }),
      });
      setTasks((prev) => prev.map((t) => (t.id === taskId ? res.task : t)));
    } catch (err) {
      setTasks(snapshot);
      setError(err instanceof Error ? err.message : 'Unable to move task.');
    }
  };

  const handleDeleteTask = async (task: TaskDTO) => {
    if (!window.confirm(`Delete task "${task.title}"?`)) return;
    const snapshot = tasks;
    setError(null);
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
    try {
      await apiFetch(`/api/v1/tasks/${task.id}`, { method: 'DELETE' });
    } catch (err) {
      setTasks(snapshot);
      setError(err instanceof Error ? err.message : 'Unable to delete task.');
    }
  };

  const handleDragStart = (event: DragEvent<HTMLDivElement>, taskId: string) => {
    setDraggingId(taskId);
    event.dataTransfer.setData('text/plain', taskId);
    event.dataTransfer.effectAllowed = 'move';
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDragOverColumn(null);
  };

  const handleColumnDragOver = (event: DragEvent<HTMLDivElement>, columnId: TaskColumnStatus) => {
    if (!canManage) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverColumn !== columnId) {
      setDragOverColumn(columnId);
    }
  };

  const handleColumnDrop = (event: DragEvent<HTMLDivElement>, columnId: TaskColumnStatus) => {
    if (!canManage) return;
    event.preventDefault();
    const droppedTaskId = event.dataTransfer.getData('text/plain') || draggingId;
    setDragOverColumn(null);
    setDraggingId(null);
    if (droppedTaskId) {
      void handleMoveTask(droppedTaskId, columnId);
    }
  };

  const renderTaskCard = (task: TaskDTO, showMobileMove: boolean) => {
    const overdue = isTaskOverdue(task);
    const isDragging = draggingId === task.id;

    return (
      <div
        key={task.id}
        draggable={canManage && !showMobileMove}
        onDragStart={(e) => handleDragStart(e, task.id)}
        onDragEnd={handleDragEnd}
        className={cn(
          'rounded-[9px] border border-[#E5E5E0] bg-white p-3.5 transition-all',
          canManage && !showMobileMove && 'cursor-grab active:cursor-grabbing hover:border-[#D4D4CE]',
          isDragging && 'opacity-50 ring-1 ring-[#18181B]/20',
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <Badge tone={PRIORITY_TONE[task.priority]}>{labelize(task.priority)}</Badge>
          {canManage ? (
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => openEdit(task)}
                aria-label={`Edit task ${task.title}`}
                className="flex h-9 w-9 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#F4F4F1] hover:text-[#111827] lg:h-7 lg:w-7"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteTask(task)}
                aria-label={`Delete task ${task.title}`}
                className="flex h-9 w-9 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#FEF2F2] hover:text-[#DC2626] lg:h-7 lg:w-7"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}
        </div>

        <h3 className="mt-2 break-words text-sm font-medium leading-snug text-[#111827]">
          {task.title}
        </h3>

        {task.description ? (
          <p className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-[#52525B]">
            {task.description}
          </p>
        ) : null}

        {task.projectName ? (
          <div className="mt-2.5">
            <span className="inline-flex max-w-full items-center truncate rounded-md border border-[#E5E5E0] bg-[#FAFAF8] px-2 py-0.5 text-[11px] font-medium text-[#3F3F46]">
              {task.projectName}
            </span>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F1EC] pt-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            {task.assigneeName ? (
              <>
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#18181B] text-[9px] font-semibold text-white">
                  {getInitials(task.assigneeName)}
                </span>
                <span className="truncate text-[11px] font-medium text-[#3F3F46]">
                  {task.assigneeName}
                </span>
              </>
            ) : (
              <span className="text-[11px] text-[#A1A1AA]">Unassigned</span>
            )}
          </div>

          {task.dueDate ? (
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums',
                overdue ? 'font-semibold text-[#DC2626]' : 'text-[#52525B]',
              )}
            >
              <Calendar className="h-3 w-3" />
              {overdue ? `Overdue · ${formatDate(task.dueDate)}` : formatDate(task.dueDate)}
            </span>
          ) : null}
        </div>

        {showMobileMove && canManage ? (
          <div className="mt-3 border-t border-[#F1F1EC] pt-2.5">
            <label className="flex items-center gap-2">
              <span className="shrink-0 text-[11px] font-medium text-[#52525B]">Move to</span>
              <select
                aria-label={`Move "${task.title}" to column`}
                value={task.columnStatus}
                onChange={(e) => void handleMoveTask(task.id, e.target.value as TaskColumnStatus)}
                className="h-10 min-w-0 flex-1 rounded-[7px] border border-[#D4D4CE] bg-[#FAFAF8] px-2.5 text-base font-medium text-[#111827] focus:border-[#18181B] focus:outline-none sm:text-sm"
              >
                {COLUMNS.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="min-w-0">
      <PageHeader
        title="Tasks"
        description="Track deliverables across To Do, In Progress, Client Review, and Done."
        actions={
          canManage ? (
            <Button size="sm" onClick={() => openCreate(activeTab)} disabled={projects.length === 0}>
              <Plus className="h-3.5 w-3.5" />
              New Task
            </Button>
          ) : null
        }
      />

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {/* Responsive Filters Bar */}
      <Card className="mb-4 p-3 sm:p-3.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_0.9fr_1fr_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A1A1AA]" />
            <input
              type="search"
              placeholder="Search tasks, projects, assignees…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white pl-9 pr-3 text-base text-[#111827] placeholder:text-[#A1A1AA] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
            />
          </div>

          <select
            aria-label="Filter by project"
            value={projectFilter}
            onChange={(e) => updateProjectFilter(e.target.value)}
            className="h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-base text-[#111827] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
          >
            <option value="all">All Projects</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-base text-[#111827] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
          >
            <option value="all">All Priorities</option>
            <option value="urgent">Urgent</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>

          <select
            aria-label="Filter by assignee"
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="h-10 w-full rounded-[7px] border border-[#D4D4CE] bg-white px-2.5 text-base text-[#111827] focus:border-[#18181B] focus:outline-none sm:h-9 sm:text-sm"
          >
            <option value="all">All Assignees</option>
            <option value="unassigned">Unassigned</option>
            {assigneeOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.name}
              </option>
            ))}
          </select>

          {hasActiveFilters ? (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="justify-center">
              <X className="h-3.5 w-3.5" />
              Clear
            </Button>
          ) : (
            <div className="hidden lg:block" />
          )}
        </div>
      </Card>

      {loading ? (
        <Card>
          <p className="py-12 text-center text-sm text-[#52525B]">Loading task board…</p>
        </Card>
      ) : projects.length === 0 && tasks.length === 0 ? (
        <EmptyState
          title="No accessible projects yet"
          description="Create or get assigned to a project before adding tasks to the Kanban board."
        />
      ) : (
        <>
          {/* Mobile & Tablet Column Tab Switcher */}
          <div className="lg:hidden">
            <div
              role="tablist"
              aria-label="Kanban columns"
              className="no-scrollbar -mx-1 mb-3 flex flex-nowrap gap-1.5 overflow-x-auto px-1 pb-1"
            >
              {COLUMNS.map((col) => {
                const count = tasksByColumn[col.id].length;
                const active = activeTab === col.id;
                return (
                  <button
                    key={col.id}
                    role="tab"
                    type="button"
                    aria-selected={active}
                    onClick={() => setActiveTab(col.id)}
                    className={cn(
                      'inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-xs font-medium transition-colors',
                      active
                        ? 'border-[#18181B] bg-[#18181B] text-white'
                        : 'border-[#E5E5E0] bg-white text-[#52525B] hover:text-[#111827]',
                    )}
                  >
                    <span
                      className={cn(
                        'h-2 w-2 rounded-full',
                        active ? 'bg-white' : col.dotClass,
                      )}
                    />
                    {col.shortLabel}
                    <span className={cn('tabular-nums', active ? 'text-white/80' : 'text-[#71717A]')}>
                      ({count})
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-3">
              {canManage ? (
                <button
                  type="button"
                  onClick={() => openCreate(activeTab)}
                  disabled={projects.length === 0}
                  className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-[9px] border border-dashed border-[#D4D4CE] bg-white px-3 text-xs font-medium text-[#3F3F46] transition-colors hover:border-[#18181B] hover:text-[#111827] disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" />
                  Add Task to {COLUMNS.find((c) => c.id === activeTab)?.label ?? 'Column'}
                </button>
              ) : null}

              {tasksByColumn[activeTab].length === 0 ? (
                <EmptyState
                  title={`No tasks in ${COLUMNS.find((c) => c.id === activeTab)?.label ?? 'this column'}`}
                  description={
                    hasActiveFilters
                      ? 'Try adjusting or clearing your filters above.'
                      : 'Add a task here or move one from another column.'
                  }
                />
              ) : (
                tasksByColumn[activeTab].map((task) => renderTaskCard(task, true))
              )}
            </div>
          </div>

          {/* Desktop 4-Column Kanban Board */}
          <div className="hidden lg:grid lg:grid-cols-4 lg:items-start lg:gap-4">
            {COLUMNS.map((col) => {
              const colTasks = tasksByColumn[col.id];
              const isDropTarget = dragOverColumn === col.id;
              return (
                <div
                  key={col.id}
                  onDragOver={(e) => handleColumnDragOver(e, col.id)}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragOverColumn((prev) => (prev === col.id ? null : prev));
                    }
                  }}
                  onDrop={(e) => handleColumnDrop(e, col.id)}
                  className={cn(
                    'flex min-h-[420px] flex-col rounded-[10px] border p-3 transition-colors',
                    isDropTarget
                      ? 'border-[#18181B] bg-[#EFEFEA] ring-2 ring-[#18181B]/10'
                      : 'border-[#E5E5E0] bg-[#F2F2EE]',
                  )}
                >
                  <div className="mb-3 flex items-center justify-between gap-2 px-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={cn('h-2 w-2 shrink-0 rounded-full', col.dotClass)} />
                      <h2 className="truncate text-xs font-semibold uppercase tracking-[0.06em] text-[#27272A]">
                        {col.label}
                      </h2>
                      <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full border border-[#E5E5E0] bg-white px-1.5 text-[11px] font-medium tabular-nums text-[#52525B]">
                        {colTasks.length}
                      </span>
                    </div>
                    {canManage ? (
                      <button
                        type="button"
                        onClick={() => openCreate(col.id)}
                        disabled={projects.length === 0}
                        aria-label={`Add task to ${col.label}`}
                        title={`Add task to ${col.label}`}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] border border-transparent text-[#52525B] transition-colors hover:border-[#D4D4CE] hover:bg-white hover:text-[#111827] disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>

                  <div className="flex flex-1 flex-col gap-2.5">
                    {colTasks.length === 0 ? (
                      <div
                        className={cn(
                          'flex flex-1 items-center justify-center rounded-[8px] border border-dashed px-3 py-8 text-center text-xs transition-colors',
                          isDropTarget
                            ? 'border-[#18181B]/40 text-[#111827]'
                            : 'border-[#D4D4CE] text-[#71717A]',
                        )}
                      >
                        {isDropTarget ? 'Drop task here' : 'No tasks'}
                      </div>
                    ) : (
                      colTasks.map((task) => renderTaskCard(task, false))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Create / Edit Task Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Edit Task' : 'New Task'}
        maxWidth="max-w-lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleSaveTask()}
              disabled={saving || !form.title.trim() || (!editing && !form.projectId)}
            >
              {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Task'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Select
              label="Project"
              required
              disabled={Boolean(editing)}
              value={form.projectId}
              onChange={(e) => setForm({ ...form, projectId: e.target.value })}
            >
              <option value="">Select project…</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                  {project.clientName ? ` — ${project.clientName}` : ''}
                </option>
              ))}
            </Select>
          </div>

          <div className="sm:col-span-2">
            <Input
              label="Task Title"
              required
              placeholder="Design mobile checkout flow"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>

          <Select
            label="Column Status"
            value={form.columnStatus}
            onChange={(e) => setForm({ ...form, columnStatus: e.target.value as TaskColumnStatus })}
          >
            {COLUMNS.map((col) => (
              <option key={col.id} value={col.id}>
                {col.label}
              </option>
            ))}
          </Select>

          <Select
            label="Priority"
            value={form.priority}
            onChange={(e) => setForm({ ...form, priority: e.target.value as TaskPriority })}
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </Select>

          <Select
            label="Assignee"
            value={form.assigneeId}
            onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}
          >
            <option value="">Unassigned</option>
            {assigneeOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.name}
              </option>
            ))}
          </Select>

          <Input
            label="Due Date"
            type="date"
            value={form.dueDate}
            onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
          />

          <div className="sm:col-span-2">
            <Textarea
              label="Description"
              rows={3}
              placeholder="Acceptance criteria, notes, or links…"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
