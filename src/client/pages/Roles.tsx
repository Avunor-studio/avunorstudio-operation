import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Loader2,
  Lock,
  Plus,
  Save,
  Slash,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  PERMISSION_GROUPS,
  resolveEffectivePermissions,
  type PermissionKey,
} from '../../shared/permissions';
import type { RoleDTO, TeamMemberDTO } from '../../shared/types';
import { usePermissions } from '../context/AuthContext';
import { apiFetch, extractList } from '../lib/api';
import {
  AccessDenied,
  Badge,
  Button,
  Card,
  cn,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  StatusPill,
} from '../components/Ui';

type PermState = 'deny' | 'inherit' | 'allow';
type RightTab = 'display' | 'permissions' | 'members';

const ROLE_SWATCHES = [
  '#18181B',
  '#2563EB',
  '#059669',
  '#D97706',
  '#DC2626',
  '#0891B2',
  '#7C3AED',
  '#475569',
] as const;

interface RoleDraft {
  name: string;
  description: string;
  color: string;
  position: number;
  allowPermissions: PermissionKey[];
  denyPermissions: PermissionKey[];
}

function toDraft(role: RoleDTO): RoleDraft {
  return {
    name: role.name,
    description: role.description ?? '',
    color: role.color,
    position: role.position,
    allowPermissions: [...role.allowPermissions],
    denyPermissions: [...role.denyPermissions],
  };
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, idx) => v === sb[idx]);
}

function TriStateControl({
  value,
  disabled,
  onChange,
  label,
}: {
  value: PermState;
  disabled?: boolean;
  onChange: (next: PermState) => void;
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex shrink-0 overflow-hidden rounded-[6px] border border-[#D4D4CE] bg-white"
    >
      <button
        type="button"
        role="radio"
        aria-checked={value === 'deny'}
        aria-label={`${label}: Deny`}
        disabled={disabled}
        onClick={() => onChange('deny')}
        className={cn(
          'flex h-8 w-9 items-center justify-center border-r border-[#E5E5E0] transition-colors sm:h-7 sm:w-8',
          value === 'deny'
            ? 'bg-[#DC2626] text-white'
            : 'text-[#71717A] hover:bg-[#FEF2F2] hover:text-[#DC2626]',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        <X className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'inherit'}
        aria-label={`${label}: Inherit`}
        disabled={disabled}
        onClick={() => onChange('inherit')}
        className={cn(
          'flex h-8 w-9 items-center justify-center border-r border-[#E5E5E0] transition-colors sm:h-7 sm:w-8',
          value === 'inherit'
            ? 'bg-[#E5E5E0] text-[#111827]'
            : 'text-[#71717A] hover:bg-[#F4F4F1] hover:text-[#111827]',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        <Slash className="h-3 w-3" />
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'allow'}
        aria-label={`${label}: Allow`}
        disabled={disabled}
        onClick={() => onChange('allow')}
        className={cn(
          'flex h-8 w-9 items-center justify-center transition-colors sm:h-7 sm:w-8',
          value === 'allow'
            ? 'bg-[#059669] text-white'
            : 'text-[#71717A] hover:bg-[#ECFDF5] hover:text-[#059669]',
          disabled && 'cursor-not-allowed opacity-50',
        )}
      >
        <Check className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function RolesPage() {
  const { me, can, canAny, refreshMe } = usePermissions();
  const isOwner = Boolean(me?.member.isOwner);
  const canManageRoles = can('roles.manage');
  const canManageMembers = can('members.manage');
  const canEditRoles = canManageRoles && isOwner;
  const canAssignRoles = canManageMembers && isOwner;

  const [viewMode, setViewMode] = useState<'roles' | 'members'>(
    canManageRoles ? 'roles' : 'members',
  );
  const [roles, setRoles] = useState<RoleDTO[]>([]);
  const [members, setMembers] = useState<TeamMemberDTO[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>('permissions');
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [assigningKey, setAssigningKey] = useState<string | null>(null);
  const [openPopoverMemberId, setOpenPopoverMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewMemberId, setPreviewMemberId] = useState<string | null>(null);

  const [newRoleOpen, setNewRoleOpen] = useState(false);
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleColor, setNewRoleColor] = useState('#2563EB');
  const [newRolePosition, setNewRolePosition] = useState(25);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteForm, setInviteForm] = useState({
    fullName: '',
    email: '',
    title: '',
    roleIds: [] as string[],
  });

  const [overrideMember, setOverrideMember] = useState<TeamMemberDTO | null>(null);
  const [overrideAllow, setOverrideAllow] = useState<PermissionKey[]>([]);
  const [overrideDeny, setOverrideDeny] = useState<PermissionKey[]>([]);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [rolesRes, membersRes] = await Promise.all([
        apiFetch<RoleDTO[] | Record<string, unknown>>('/api/v1/roles'),
        apiFetch<TeamMemberDTO[] | Record<string, unknown>>('/api/v1/members'),
      ]);
      const sortedRoles = extractList<RoleDTO>(rolesRes, 'roles').sort(
        (a, b) => b.position - a.position,
      );
      const memberList = extractList<TeamMemberDTO>(membersRes, 'members');
      setRoles(sortedRoles);
      setMembers(memberList);
      setSelectedRoleId((prev) => {
        if (prev && sortedRoles.some((r) => r.id === prev)) return prev;
        return sortedRoles[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load roles and members.');
    }
  }, []);

  useEffect(() => {
    if (canAny(['roles.manage', 'members.manage'])) {
      void loadData();
    }
  }, [canAny, loadData]);

  const selectedRole = useMemo(
    () => roles.find((r) => r.id === selectedRoleId) ?? null,
    [roles, selectedRoleId],
  );

  useEffect(() => {
    if (selectedRole) {
      setDraft(toDraft(selectedRole));
    } else {
      setDraft(null);
    }
  }, [selectedRole]);

  useEffect(() => {
    if (!openPopoverMemberId) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-role-popover="true"]')) {
        setOpenPopoverMemberId(null);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenPopoverMemberId(null);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [openPopoverMemberId]);

  const assignableRoles = useMemo(
    () => roles.filter((r) => !(r.isSystem && r.name.toLowerCase() === 'owner')),
    [roles],
  );

  const isDirty = useMemo(() => {
    if (!selectedRole || !draft) return false;
    return (
      draft.name !== selectedRole.name ||
      draft.description !== (selectedRole.description ?? '') ||
      draft.color !== selectedRole.color ||
      draft.position !== selectedRole.position ||
      !arraysEqual(draft.allowPermissions, selectedRole.allowPermissions) ||
      !arraysEqual(draft.denyPermissions, selectedRole.denyPermissions)
    );
  }, [selectedRole, draft]);

  if (!canAny(['roles.manage', 'members.manage'])) {
    return <AccessDenied permission="roles.manage or members.manage" />;
  }

  const isOwnerSystemRole = Boolean(
    selectedRole && selectedRole.isSystem && selectedRole.name.toLowerCase() === 'owner',
  );

  const getPermState = (key: PermissionKey): PermState => {
    if (!draft) return 'inherit';
    if (draft.denyPermissions.includes(key)) return 'deny';
    if (draft.allowPermissions.includes(key)) return 'allow';
    return 'inherit';
  };

  const setPermState = (key: PermissionKey, state: PermState) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const allow = prev.allowPermissions.filter((p) => p !== key);
      const deny = prev.denyPermissions.filter((p) => p !== key);
      if (state === 'allow') allow.push(key);
      if (state === 'deny') deny.push(key);
      return { ...prev, allowPermissions: allow, denyPermissions: deny };
    });
  };

  const handleSaveRole = async () => {
    if (!selectedRole || !draft) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/roles/${selectedRole.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: draft.name.trim(),
          description: draft.description.trim() || null,
          color: draft.color,
          position: Number(draft.position),
          allowPermissions: draft.allowPermissions,
          denyPermissions: draft.denyPermissions,
        }),
      });
      await loadData();
      await refreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save role.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateRole = async () => {
    if (!newRoleName.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const created = await apiFetch<RoleDTO | { role: RoleDTO }>('/api/v1/roles', {
        method: 'POST',
        body: JSON.stringify({
          name: newRoleName.trim(),
          color: newRoleColor,
          position: Number(newRolePosition),
          allowPermissions: [],
          denyPermissions: [],
        }),
      });
      const roleObj = 'role' in created ? created.role : created;
      setNewRoleOpen(false);
      setNewRoleName('');
      await loadData();
      setSelectedRoleId(roleObj.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create role.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRole = async (role: RoleDTO) => {
    if (!window.confirm(`Delete role "${role.name}"?`)) return;
    setError(null);
    try {
      await apiFetch(`/api/v1/roles/${role.id}`, { method: 'DELETE' });
      await loadData();
      await refreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete role.');
    }
  };

  const toggleMemberRole = async (member: TeamMemberDTO, roleId: string) => {
    if (!canAssignRoles) return;
    const key = `${member.id}:${roleId}`;
    setAssigningKey(key);
    setError(null);
    const currentIds = member.roles.map((r) => r.id);
    const nextIds = currentIds.includes(roleId)
      ? currentIds.filter((id) => id !== roleId)
      : [...currentIds, roleId];
    try {
      await apiFetch(`/api/v1/members/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ roleIds: nextIds }),
      });
      await loadData();
      await refreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update member roles.');
    } finally {
      setAssigningKey(null);
    }
  };

  const handleInviteMember = async () => {
    if (!inviteForm.fullName.trim() || !inviteForm.email.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/api/v1/members', {
        method: 'POST',
        body: JSON.stringify({
          fullName: inviteForm.fullName.trim(),
          email: inviteForm.email.trim(),
          title: inviteForm.title.trim() || null,
          roleIds: inviteForm.roleIds,
        }),
      });
      setInviteOpen(false);
      setInviteForm({ fullName: '', email: '', title: '', roleIds: [] });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to invite member.');
    } finally {
      setSaving(false);
    }
  };

  const openOverrides = (member: TeamMemberDTO) => {
    setOverrideMember(member);
    setOverrideAllow([...member.allowOverrides]);
    setOverrideDeny([...member.denyOverrides]);
  };

  const saveOverrides = async () => {
    if (!overrideMember) return;
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/members/${overrideMember.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          allowOverrides: overrideAllow,
          denyOverrides: overrideDeny,
        }),
      });
      setOverrideMember(null);
      await loadData();
      await refreshMe();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save member overrides.');
    } finally {
      setSaving(false);
    }
  };

  const getEffectiveForMember = (member: TeamMemberDTO): PermissionKey[] => {
    const memberRoles = member.roles
      .map((mr) => roles.find((r) => r.id === mr.id))
      .filter((r): r is RoleDTO => Boolean(r));
    return resolveEffectivePermissions({
      isOwner: member.isOwner,
      roles: memberRoles,
      memberOverrides: { allow: member.allowOverrides, deny: member.denyOverrides },
    });
  };

  const previewMember = members.find((m) => m.id === previewMemberId) ?? null;

  return (
    <div>
      <PageHeader
        title="Roles & Access"
        description="Discord-style hierarchical RBAC. Explicit Deny always overrides Allow."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-[7px] border border-[#E5E5E0] bg-white p-0.5">
              {canManageRoles ? (
                <button
                  type="button"
                  onClick={() => setViewMode('roles')}
                  className={cn(
                    'rounded-[5px] px-3 py-1.5 text-xs font-medium sm:py-1',
                    viewMode === 'roles' ? 'bg-[#18181B] text-white' : 'text-[#52525B]',
                  )}
                >
                  Roles
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setViewMode('members')}
                className={cn(
                  'rounded-[5px] px-3 py-1.5 text-xs font-medium sm:py-1',
                  viewMode === 'members' ? 'bg-[#18181B] text-white' : 'text-[#52525B]',
                )}
              >
                Team Members ({members.length})
              </button>
            </div>
            {canManageMembers ? (
              <Button variant="secondary" size="sm" onClick={() => setInviteOpen(true)}>
                <UserPlus className="h-3.5 w-3.5" />
                Invite Member
              </Button>
            ) : null}
            {canManageRoles ? (
              <Button size="sm" disabled={!canEditRoles} onClick={() => setNewRoleOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                New Role
              </Button>
            ) : null}
          </div>
        }
      />

      {!isOwner ? (
        <div className="mb-4 flex items-center gap-2.5 rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-xs font-medium text-[#92400E]">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>Only the Studio Owner can create, edit, or assign roles.</span>
        </div>
      ) : null}

      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {viewMode === 'roles' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[270px_1fr] lg:gap-5">
          {/* Mobile Horizontal Role Chip Bar */}
          <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-2 overflow-x-auto px-1 pb-1 lg:hidden">
            {roles.map((role) => {
              const count =
                role.memberCount ??
                members.filter((m) => m.roles.some((mr) => mr.id === role.id)).length;
              const active = role.id === selectedRoleId;
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setSelectedRoleId(role.id)}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'border-[#18181B] bg-[#18181B] text-white'
                      : 'border-[#E5E5E0] bg-white text-[#111827]',
                  )}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full ring-1 ring-black/10"
                    style={{ backgroundColor: role.color }}
                  />
                  <span>{role.name}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] tabular-nums',
                      active ? 'bg-white/15 text-white' : 'bg-[#F4F4F1] text-[#52525B]',
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
            {canManageRoles ? (
              <button
                type="button"
                disabled={!canEditRoles}
                onClick={() => setNewRoleOpen(true)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[#D4D4CE] bg-white px-3 py-1.5 text-xs font-medium text-[#52525B] hover:border-[#18181B] hover:text-[#111827] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
            ) : null}
          </div>

          {/* Desktop Left Role Hierarchy List */}
          <Card padding={false} className="hidden h-fit lg:block">
            <div className="flex items-center justify-between border-b border-[#E5E5E0] px-4 py-3">
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                Roles · {roles.length}
              </span>
              {canManageRoles ? (
                <button
                  type="button"
                  disabled={!canEditRoles}
                  onClick={() => setNewRoleOpen(true)}
                  className="rounded p-1 text-[#52525B] hover:bg-[#F4F4F1] hover:text-[#111827] disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Create role"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <div className="divide-y divide-[#E5E5E0]">
              {roles.map((role) => {
                const count =
                  role.memberCount ??
                  members.filter((m) => m.roles.some((mr) => mr.id === role.id)).length;
                const active = role.id === selectedRoleId;
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => setSelectedRoleId(role.id)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition-colors',
                      active ? 'bg-[#18181B] text-white' : 'hover:bg-[#FAFAF8] text-[#111827]',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-black/10"
                        style={{ backgroundColor: role.color }}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{role.name}</p>
                        <p
                          className={cn(
                            'text-[10px] tabular-nums',
                            active ? 'text-white/70' : 'text-[#71717A]',
                          )}
                        >
                          #{role.position}
                          {role.isSystem ? ' · system' : ''}
                        </p>
                      </div>
                    </div>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums',
                        active ? 'bg-white/15 text-white' : 'bg-[#F4F4F1] text-[#52525B]',
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Right Role Editor */}
          {selectedRole && draft ? (
            <Card padding={false} className="relative overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E5E0] px-4 py-3 sm:px-5 sm:py-3.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: draft.color }}
                  />
                  <h2 className="studio-heading truncate text-base font-semibold text-[#111827]">
                    {selectedRole.name}
                  </h2>
                  {selectedRole.isSystem ? <Badge>System</Badge> : null}
                </div>
                <div className="flex items-center gap-1 rounded-[7px] border border-[#E5E5E0] bg-[#F7F7F5] p-0.5">
                  {(['display', 'permissions', 'members'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setRightTab(tab)}
                      className={cn(
                        'rounded-[5px] px-3 py-1.5 text-xs font-medium capitalize sm:py-1',
                        rightTab === tab
                          ? 'bg-white text-[#111827] shadow-2xs'
                          : 'text-[#52525B] hover:text-[#111827]',
                      )}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-4 sm:p-5">
                {rightTab === 'display' ? (
                  <div className="max-w-lg space-y-4">
                    <Input
                      label="Role Name"
                      value={draft.name}
                      disabled={!canEditRoles || isOwnerSystemRole}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                    <Input
                      label="Description"
                      value={draft.description}
                      disabled={!canEditRoles}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    />
                    <div className="space-y-2">
                      <span className="block text-xs font-medium text-[#27272A]">Role Color</span>
                      <div className="flex flex-wrap items-center gap-2">
                        {ROLE_SWATCHES.map((swatch) => (
                          <button
                            key={swatch}
                            type="button"
                            disabled={!canEditRoles}
                            onClick={() => setDraft({ ...draft, color: swatch })}
                            aria-label={`Select color ${swatch}`}
                            className={cn(
                              'h-7 w-7 rounded-full border-2 transition-transform disabled:cursor-not-allowed disabled:opacity-50',
                              draft.color.toLowerCase() === swatch.toLowerCase()
                                ? 'scale-110 border-[#18181B]'
                                : 'border-transparent',
                            )}
                            style={{ backgroundColor: swatch }}
                          />
                        ))}
                        <input
                          type="text"
                          value={draft.color}
                          disabled={!canEditRoles}
                          onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                          className="h-8 w-24 rounded-[6px] border border-[#D4D4CE] px-2 font-mono text-xs text-[#111827] disabled:cursor-not-allowed disabled:opacity-50"
                          aria-label="Hex color"
                        />
                      </div>
                    </div>
                    <Input
                      label="Hierarchy Position"
                      type="number"
                      min={0}
                      max={999}
                      hint="Higher positions outrank lower roles when managing permissions."
                      value={String(draft.position)}
                      disabled={!canEditRoles || isOwnerSystemRole}
                      onChange={(e) =>
                        setDraft({ ...draft, position: Number(e.target.value) || 0 })
                      }
                    />
                    {!selectedRole.isSystem && canEditRoles ? (
                      <div className="border-t border-[#E5E5E0] pt-4">
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => void handleDeleteRole(selectedRole)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete Role
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {rightTab === 'permissions' ? (
                  <div className="space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] px-3.5 py-2 text-xs text-[#52525B]">
                      <span>
                        <strong className="text-[#DC2626]">X Deny</strong> overrides all allows ·{' '}
                        <strong className="text-[#3F3F46]">/ Inherit</strong> defers to other roles ·{' '}
                        <strong className="text-[#059669]">✓ Allow</strong> grants access
                      </span>
                      <span className="tabular-nums font-medium text-[#111827]">
                        {draft.allowPermissions.length} allow · {draft.denyPermissions.length} deny
                      </span>
                    </div>

                    {PERMISSION_GROUPS.map((group) => (
                      <div key={group.id}>
                        <div className="mb-2">
                          <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[#111827]">
                            {group.label}
                          </h3>
                          <p className="text-xs text-[#71717A]">{group.description}</p>
                        </div>
                        <div className="divide-y divide-[#E5E5E0] rounded-[8px] border border-[#E5E5E0]">
                          {group.permissions.map((perm) => (
                            <div
                              key={perm.key}
                              className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4 sm:py-2.5"
                            >
                              <div className="min-w-0">
                                <p className="text-sm font-medium text-[#111827]">{perm.label}</p>
                                <p className="break-words text-xs text-[#52525B]">
                                  {perm.description}
                                  <span className="ml-2 break-all font-mono text-[10px] text-[#A1A1AA]">
                                    {perm.key}
                                  </span>
                                </p>
                              </div>
                              <div className="shrink-0 self-start sm:self-center">
                                <TriStateControl
                                  label={perm.label}
                                  value={getPermState(perm.key)}
                                  disabled={!canEditRoles || isOwnerSystemRole}
                                  onChange={(state) => setPermState(perm.key, state)}
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {rightTab === 'members' ? (
                  <div className="space-y-4">
                    <div className="divide-y divide-[#E5E5E0] rounded-[8px] border border-[#E5E5E0]">
                      {members.map((member) => {
                        const holdsRole = member.roles.some((r) => r.id === selectedRole.id);
                        const isOwnerSystemRole =
                          selectedRole.isSystem && selectedRole.name.toLowerCase() === 'owner';
                        const isLockedOwnerBadge = isOwnerSystemRole && member.isOwner;
                        const cannotAssignOwner = isOwnerSystemRole && !member.isOwner;
                        const isBusy = assigningKey === `${member.id}:${selectedRole.id}`;
                        const disabledAssign =
                          !canAssignRoles || isLockedOwnerBadge || cannotAssignOwner || isBusy;

                        return (
                          <div
                            key={member.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-[#111827]">
                                {member.fullName}
                                {member.isOwner ? (
                                  <Badge tone="neutral" className="ml-2">
                                    Owner
                                  </Badge>
                                ) : null}
                              </p>
                              <p className="text-xs text-[#52525B]">{member.email}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  setPreviewMemberId(
                                    previewMemberId === member.id ? null : member.id,
                                  )
                                }
                              >
                                {previewMemberId === member.id
                                  ? 'Hide effective'
                                  : 'Preview perms'}
                              </Button>
                              <Button
                                variant={holdsRole ? 'success' : 'secondary'}
                                size="sm"
                                disabled={disabledAssign}
                                title={
                                  cannotAssignOwner
                                    ? 'The Owner role is reserved for the Studio Owner'
                                    : isLockedOwnerBadge
                                      ? 'The Owner badge cannot be removed'
                                      : undefined
                                }
                                onClick={() => void toggleMemberRole(member, selectedRole.id)}
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : holdsRole ? (
                                  <Check className="h-3.5 w-3.5" />
                                ) : (
                                  <Plus className="h-3.5 w-3.5" />
                                )}
                                {holdsRole
                                  ? isLockedOwnerBadge
                                    ? 'Assigned ✓'
                                    : 'Assigned ✓ (Remove)'
                                  : 'Assign'}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {previewMember ? (
                      <div className="rounded-[8px] border border-[#E5E5E0] bg-[#FAFAF8] p-4">
                        <p className="text-xs font-semibold text-[#111827]">
                          Effective permissions for {previewMember.fullName}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {getEffectiveForMember(previewMember).map((p) => (
                            <span
                              key={p}
                              className="rounded border border-[#A7F3D0] bg-[#ECFDF5] px-1.5 py-0.5 font-mono text-[10px] text-[#065F46]"
                            >
                              {p}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {isDirty && canEditRoles ? (
                <div className="sticky bottom-0 flex flex-col gap-2.5 border-t border-[#E5E5E0] bg-[#18181B] px-4 py-3 text-white sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-5">
                  <p className="text-xs font-medium">Unsaved changes to {selectedRole.name}</p>
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-white hover:bg-white/10 hover:text-white"
                      onClick={() => setDraft(toDraft(selectedRole))}
                    >
                      Reset
                    </Button>
                    <Button
                      variant="success"
                      size="sm"
                      disabled={saving}
                      onClick={() => void handleSaveRole()}
                    >
                      <Save className="h-3.5 w-3.5" />
                      {saving ? 'Saving…' : 'Save Changes'}
                    </Button>
                  </div>
                </div>
              ) : null}
            </Card>
          ) : null}
        </div>
      ) : (
        <Card padding={false} className="overflow-visible">
          {/* Mobile Member Cards */}
          <div className="divide-y divide-[#E5E5E0] md:hidden">
            {members.map((member) => {
              const isPopoverOpen = openPopoverMemberId === member.id;
              return (
                <div key={member.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-[#111827]">
                        {member.fullName}
                      </p>
                      <p className="break-all text-xs text-[#52525B]">
                        {member.email}
                        {member.title ? ` · ${member.title}` : ''}
                      </p>
                    </div>
                    <StatusPill status={member.status} />
                  </div>

                  <div className="relative flex flex-wrap items-center gap-1.5">
                    {member.roles.map((r) => {
                      const isProtectedOwner =
                        member.isOwner && r.name.toLowerCase() === 'owner';
                      const isRemoving = assigningKey === `${member.id}:${r.id}`;
                      return (
                        <span
                          key={r.id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E5E0] bg-white px-2.5 py-1 text-[11px] font-medium text-[#111827]"
                          style={{
                            borderColor: `${r.color}40`,
                            backgroundColor: `${r.color}12`,
                          }}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: r.color }}
                          />
                          <span>{r.name}</span>
                          {canAssignRoles && !isProtectedOwner ? (
                            <button
                              type="button"
                              disabled={isRemoving}
                              onClick={() => void toggleMemberRole(member, r.id)}
                              aria-label={`Remove ${r.name} from ${member.fullName}`}
                              className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-[#52525B] transition-colors hover:bg-black/10 hover:text-[#111827] disabled:opacity-40"
                            >
                              {isRemoving ? (
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              ) : (
                                <X className="h-2.5 w-2.5" />
                              )}
                            </button>
                          ) : null}
                        </span>
                      );
                    })}

                    <div data-role-popover={isPopoverOpen ? 'true' : undefined}>
                      <button
                        type="button"
                        disabled={!canAssignRoles}
                        onClick={() =>
                          setOpenPopoverMemberId(isPopoverOpen ? null : member.id)
                        }
                        className={cn(
                          'inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-[11px] font-medium transition-colors',
                          canAssignRoles
                            ? 'border-[#18181B]/40 bg-white text-[#111827] hover:border-[#18181B] hover:bg-[#F4F4F1]'
                            : 'cursor-not-allowed border-[#E5E5E0] bg-[#F7F7F5] text-[#A1A1AA]',
                        )}
                      >
                        <Plus className="h-3 w-3" />
                        Assign Role
                      </button>

                      {isPopoverOpen && canAssignRoles ? (
                        <div className="absolute left-0 top-full z-30 mt-1.5 w-60 max-w-[calc(100vw-2rem)] rounded-[10px] border border-[#E5E5E0] bg-white p-1.5 shadow-lg md:left-auto md:right-0">
                          <div className="flex items-center justify-between border-b border-[#E5E5E0] px-2 pb-1.5 pt-1">
                            <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#52525B]">
                              Toggle Roles
                            </span>
                            <button
                              type="button"
                              onClick={() => setOpenPopoverMemberId(null)}
                              className="rounded p-0.5 text-[#71717A] hover:bg-[#F4F4F1] hover:text-[#111827]"
                              aria-label="Close role menu"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="max-h-60 space-y-0.5 overflow-y-auto py-1">
                            {assignableRoles.length === 0 ? (
                              <p className="px-2 py-2 text-xs text-[#71717A]">
                                No assignable roles yet.
                              </p>
                            ) : (
                              assignableRoles.map((role) => {
                                const checked = member.roles.some((mr) => mr.id === role.id);
                                const isBusy = assigningKey === `${member.id}:${role.id}`;
                                return (
                                  <button
                                    key={role.id}
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void toggleMemberRole(member, role.id)}
                                    className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-2 text-left text-xs transition-colors hover:bg-[#F4F4F1] disabled:opacity-60"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <span
                                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: role.color }}
                                      />
                                      <span className="truncate font-medium text-[#111827]">
                                        {role.name}
                                      </span>
                                    </span>
                                    {isBusy ? (
                                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#52525B]" />
                                    ) : (
                                      <span
                                        className={cn(
                                          'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                                          checked
                                            ? 'border-[#059669] bg-[#059669] text-white'
                                            : 'border-[#D4D4CE] bg-white',
                                        )}
                                      >
                                        {checked ? <Check className="h-3 w-3" /> : null}
                                      </span>
                                    )}
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E5E0] pt-2.5 text-xs">
                    <span className="tabular-nums text-[#52525B]">
                      {member.allowOverrides.length} allow / {member.denyOverrides.length} deny
                    </span>
                    {canManageMembers ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!isOwner}
                        onClick={() => openOverrides(member)}
                      >
                        Overrides
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden overflow-x-auto overflow-y-visible md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#E5E5E0] bg-[#FAFAF8] text-[11px] font-medium uppercase tracking-[0.05em] text-[#52525B]">
                  <th className="px-5 py-2.5">Member</th>
                  <th className="px-5 py-2.5">Status</th>
                  <th className="px-5 py-2.5">Roles</th>
                  <th className="px-5 py-2.5">Overrides</th>
                  <th className="px-5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E5E0]">
                {members.map((member) => {
                  const isPopoverOpen = openPopoverMemberId === member.id;
                  return (
                    <tr key={member.id} className="hover:bg-[#FAFAF8]">
                      <td className="px-5 py-3">
                        <p className="font-medium text-[#111827]">{member.fullName}</p>
                        <p className="text-xs text-[#52525B]">
                          {member.email}
                          {member.title ? ` · ${member.title}` : ''}
                        </p>
                      </td>
                      <td className="px-5 py-3">
                        <StatusPill status={member.status} />
                      </td>
                      <td className="px-5 py-3">
                        <div className="relative flex flex-wrap items-center gap-1.5">
                          {member.roles.map((r) => {
                            const isProtectedOwner =
                              member.isOwner && r.name.toLowerCase() === 'owner';
                            const isRemoving = assigningKey === `${member.id}:${r.id}`;
                            return (
                              <span
                                key={r.id}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E5E0] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#111827]"
                                style={{
                                  borderColor: `${r.color}40`,
                                  backgroundColor: `${r.color}12`,
                                }}
                              >
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: r.color }}
                                />
                                <span>{r.name}</span>
                                {canAssignRoles && !isProtectedOwner ? (
                                  <button
                                    type="button"
                                    disabled={isRemoving}
                                    onClick={() => void toggleMemberRole(member, r.id)}
                                    aria-label={`Remove ${r.name} from ${member.fullName}`}
                                    className="ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full text-[#52525B] transition-colors hover:bg-black/10 hover:text-[#111827] disabled:opacity-40"
                                  >
                                    {isRemoving ? (
                                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                    ) : (
                                      <X className="h-2.5 w-2.5" />
                                    )}
                                  </button>
                                ) : null}
                              </span>
                            );
                          })}

                          <div
                            className="relative"
                            data-role-popover={isPopoverOpen ? 'true' : undefined}
                          >
                            <button
                              type="button"
                              disabled={!canAssignRoles}
                              onClick={() =>
                                setOpenPopoverMemberId(isPopoverOpen ? null : member.id)
                              }
                              className={cn(
                                'inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                                canAssignRoles
                                  ? 'border-[#18181B]/40 bg-white text-[#111827] hover:border-[#18181B] hover:bg-[#F4F4F1]'
                                  : 'cursor-not-allowed border-[#E5E5E0] bg-[#F7F7F5] text-[#A1A1AA]',
                              )}
                            >
                              <Plus className="h-3 w-3" />
                              Assign Role
                            </button>

                            {isPopoverOpen && canAssignRoles ? (
                              <div className="absolute left-0 top-full z-30 mt-1.5 w-60 max-w-[calc(100vw-2rem)] rounded-[10px] border border-[#E5E5E0] bg-white p-1.5 shadow-lg md:left-auto md:right-0">
                                <div className="flex items-center justify-between border-b border-[#E5E5E0] px-2 pb-1.5 pt-1">
                                  <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#52525B]">
                                    Toggle Roles
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setOpenPopoverMemberId(null)}
                                    className="rounded p-0.5 text-[#71717A] hover:bg-[#F4F4F1] hover:text-[#111827]"
                                    aria-label="Close role menu"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                                <div className="max-h-60 space-y-0.5 overflow-y-auto py-1">
                                  {assignableRoles.length === 0 ? (
                                    <p className="px-2 py-2 text-xs text-[#71717A]">
                                      No assignable roles yet.
                                    </p>
                                  ) : (
                                    assignableRoles.map((role) => {
                                      const checked = member.roles.some((mr) => mr.id === role.id);
                                      const isBusy = assigningKey === `${member.id}:${role.id}`;
                                      return (
                                        <button
                                          key={role.id}
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void toggleMemberRole(member, role.id)}
                                          className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-xs transition-colors hover:bg-[#F4F4F1] disabled:opacity-60"
                                        >
                                          <span className="flex min-w-0 items-center gap-2">
                                            <span
                                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                                              style={{ backgroundColor: role.color }}
                                            />
                                            <span className="truncate font-medium text-[#111827]">
                                              {role.name}
                                            </span>
                                          </span>
                                          {isBusy ? (
                                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#52525B]" />
                                          ) : (
                                            <span
                                              className={cn(
                                                'flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                                                checked
                                                  ? 'border-[#059669] bg-[#059669] text-white'
                                                  : 'border-[#D4D4CE] bg-white',
                                              )}
                                            >
                                              {checked ? <Check className="h-3 w-3" /> : null}
                                            </span>
                                          )}
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-xs tabular-nums text-[#52525B]">
                        {member.allowOverrides.length} allow / {member.denyOverrides.length} deny
                      </td>
                      <td className="px-5 py-3 text-right">
                        {canManageMembers ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={!isOwner}
                            onClick={() => openOverrides(member)}
                          >
                            Edit Overrides
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Create Role Modal */}
      <Modal
        open={newRoleOpen}
        onClose={() => setNewRoleOpen(false)}
        title="Create Role"
        description="Add a custom Discord-style role to your studio hierarchy."
        footer={
          <>
            <Button variant="secondary" onClick={() => setNewRoleOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleCreateRole()} disabled={saving || !newRoleName.trim()}>
              Create Role
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            label="Role Name"
            required
            placeholder="e.g. Senior Designer"
            value={newRoleName}
            onChange={(e) => setNewRoleName(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {ROLE_SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                onClick={() => setNewRoleColor(swatch)}
                className={cn(
                  'h-7 w-7 rounded-full border-2',
                  newRoleColor === swatch ? 'border-[#18181B]' : 'border-transparent',
                )}
                style={{ backgroundColor: swatch }}
              />
            ))}
          </div>
          <Input
            label="Position"
            type="number"
            value={String(newRolePosition)}
            onChange={(e) => setNewRolePosition(Number(e.target.value) || 0)}
          />
        </div>
      </Modal>

      {/* Invite Member Modal */}
      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite Team Member"
        description="Assign initial roles; the member will link automatically on first sign-in."
        footer={
          <>
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleInviteMember()}
              disabled={saving || !inviteForm.fullName.trim() || !inviteForm.email.trim()}
            >
              Send Invite
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input
            label="Full Name"
            required
            value={inviteForm.fullName}
            onChange={(e) => setInviteForm({ ...inviteForm, fullName: e.target.value })}
          />
          <Input
            label="Email"
            type="email"
            required
            value={inviteForm.email}
            onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
          />
          <Input
            label="Title"
            placeholder="e.g. Frontend Engineer"
            value={inviteForm.title}
            onChange={(e) => setInviteForm({ ...inviteForm, title: e.target.value })}
          />
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-[#27272A]">
              Initial Roles {!isOwner ? '(Owner only)' : ''}
            </span>
            <div className="flex flex-wrap gap-2">
              {assignableRoles.map((role) => {
                const selected = inviteForm.roleIds.includes(role.id);
                return (
                  <button
                    key={role.id}
                    type="button"
                    disabled={!isOwner}
                    onClick={() =>
                      setInviteForm({
                        ...inviteForm,
                        roleIds: selected
                          ? inviteForm.roleIds.filter((id) => id !== role.id)
                          : [...inviteForm.roleIds, role.id],
                      })
                    }
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50',
                      selected
                        ? 'border-[#18181B] bg-[#18181B] text-white'
                        : 'border-[#D4D4CE] bg-white text-[#27272A]',
                    )}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: role.color }}
                    />
                    {role.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </Modal>

      {/* Member Overrides Modal */}
      <Modal
        open={Boolean(overrideMember)}
        onClose={() => setOverrideMember(null)}
        title={`Overrides · ${overrideMember?.fullName ?? ''}`}
        description="Per-member Allow/Deny overrides layered on top of their assigned roles."
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOverrideMember(null)}>
              Cancel
            </Button>
            <Button onClick={() => void saveOverrides()} disabled={saving}>
              Save Overrides
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {PERMISSION_GROUPS.map((group) => (
            <div key={group.id}>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.06em] text-[#52525B]">
                {group.label}
              </p>
              <div className="divide-y divide-[#E5E5E0] rounded-[8px] border border-[#E5E5E0]">
                {group.permissions.map((perm) => {
                  const state: PermState = overrideDeny.includes(perm.key)
                    ? 'deny'
                    : overrideAllow.includes(perm.key)
                      ? 'allow'
                      : 'inherit';
                  return (
                    <div
                      key={perm.key}
                      className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                    >
                      <span className="text-xs font-medium text-[#111827]">{perm.label}</span>
                      <div className="shrink-0 self-start sm:self-center">
                        <TriStateControl
                          label={perm.label}
                          value={state}
                          onChange={(next) => {
                            setOverrideAllow((prev) =>
                              next === 'allow'
                                ? [...prev.filter((p) => p !== perm.key), perm.key]
                                : prev.filter((p) => p !== perm.key),
                            );
                            setOverrideDeny((prev) =>
                              next === 'deny'
                                ? [...prev.filter((p) => p !== perm.key), perm.key]
                                : prev.filter((p) => p !== perm.key),
                            );
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
