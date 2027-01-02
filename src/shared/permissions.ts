export interface PermissionDefinition {
  key: PermissionKey;
  label: string;
  description: string;
}

export interface PermissionGroup {
  id: string;
  label: string;
  description: string;
  permissions: readonly PermissionDefinition[];
}

export const PERMISSION_GROUPS = [
  {
    id: 'clients',
    label: 'Clients',
    description: 'Manage client accounts and contact details.',
    permissions: [
      { key: 'clients.view', label: 'View clients', description: 'Browse client list and profiles.' },
      { key: 'clients.view_contacts', label: 'View client contacts', description: 'See email, phone, and billing contact info.' },
      { key: 'clients.create', label: 'Create clients', description: 'Add new client records.' },
      { key: 'clients.edit', label: 'Edit clients', description: 'Update client details and GST info.' },
      { key: 'clients.delete', label: 'Delete clients', description: 'Archive or remove client records.' },
    ],
  },
  {
    id: 'projects',
    label: 'Projects',
    description: 'Access and deliver studio projects and milestones.',
    permissions: [
      { key: 'projects.view_all', label: 'View all projects', description: 'See every studio project.' },
      { key: 'projects.view_assigned', label: 'View assigned projects', description: 'See only projects the member is assigned to.' },
      { key: 'projects.create', label: 'Create projects', description: 'Start new studio projects.' },
      { key: 'projects.edit', label: 'Edit projects', description: 'Update project scope, status, and dates.' },
      { key: 'projects.manage_milestones', label: 'Manage milestones', description: 'Create, update, and complete milestones.' },
      { key: 'projects.manage_members', label: 'Manage project members', description: 'Assign or remove team members on projects.' },
    ],
  },
  {
    id: 'renewals',
    label: 'Renewals & Assets',
    description: 'Track domains, hosting, SaaS, and recurring assets.',
    permissions: [
      { key: 'renewals.view', label: 'View renewals', description: 'See domains, hosting, and renewal dates.' },
      { key: 'renewals.manage', label: 'Manage renewals', description: 'Add, edit, and mark renewals completed.' },
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    description: 'Quotes, invoices, payments, expenses, and profitability.',
    permissions: [
      { key: 'finance.view_dashboard', label: 'View finance dashboard', description: 'See cashflow, revenue, and overdue totals.' },
      { key: 'quotes.view', label: 'View quotes', description: 'Browse quotes and estimates.' },
      { key: 'quotes.manage', label: 'Manage quotes', description: 'Create, edit, send, and convert quotes.' },
      { key: 'invoices.view', label: 'View invoices', description: 'Browse invoices and download PDFs.' },
      { key: 'invoices.manage', label: 'Manage invoices', description: 'Create, edit, send, and void invoices.' },
      { key: 'payments.record', label: 'Record payments', description: 'Log partial or full invoice payments.' },
      { key: 'expenses.view', label: 'View expenses', description: 'Browse studio and project expenses.' },
      { key: 'expenses.manage', label: 'Manage expenses', description: 'Add, edit, and delete expense entries.' },
      { key: 'profit.view', label: 'View profit & margins', description: 'See project margins and studio net profit.' },
    ],
  },
  {
    id: 'contracts',
    label: 'Contracts',
    description: 'Draft, share, and track client agreements.',
    permissions: [
      { key: 'contracts.view', label: 'View contracts', description: 'Browse studio contracts and signatures.' },
      { key: 'contracts.manage', label: 'Manage contracts', description: 'Create, edit, share, and manage contracts.' },
    ],
  },
  {
    id: 'social',
    label: 'Social & Videos',
    description: 'Manage YouTube & Instagram analytics, videos, and Reels.',
    permissions: [
      { key: 'social.view', label: 'View social & videos', description: 'View YouTube & Instagram analytics, videos, and Reels.' },
      { key: 'social.publish', label: 'Publish social content', description: 'Connect channels and upload YouTube videos or Instagram Reels.' },
    ],
  },
  {
    id: 'outreach',
    label: 'Outreach & Skills',
    description: 'Automated lead discovery, outreach playbooks, and sequences.',
    permissions: [
      { key: 'outreach.view', label: 'View outreach', description: 'View outreach leads, campaigns, scripts, and metrics.' },
      { key: 'outreach.manage', label: 'Manage outreach', description: 'Discover/import leads, run website audits, edit campaigns, and convert leads to clients.' },
      { key: 'outreach.send', label: 'Send outreach', description: 'Approve and send email sequences, toggle auto-send, and manage DNC suppressions.' },
      { key: 'outreach.skills', label: 'Manage outreach skills', description: 'Create, edit, and delete Outreach Skills playbooks.' },
    ],
  },
  {
    id: 'agent',
    label: 'AI Agent',
    description: 'Use the studio operations assistant and approve actions.',
    permissions: [
      { key: 'agent.use', label: 'Use AI agent', description: 'Chat with the ops assistant and run read tools.' },
      { key: 'agent.approve_writes', label: 'Approve AI write actions', description: 'Confirm or reject proposed mutations from the agent.' },
    ],
  },
  {
    id: 'admin',
    label: 'Administration',
    description: 'Control roles, team members, studio settings, and audit logs.',
    permissions: [
      { key: 'roles.manage', label: 'Manage roles', description: 'Create, reorder, and edit role permissions.' },
      { key: 'members.manage', label: 'Manage members', description: 'Invite, suspend, and assign roles to members.' },
      { key: 'settings.manage', label: 'Manage studio settings', description: 'Update branding, GST, bank, and alert settings.' },
      { key: 'audit.view', label: 'View audit logs', description: 'Inspect activity and security audit history.' },
    ],
  },
] as const;

export const ALL_PERMISSIONS = [
  'clients.view',
  'clients.view_contacts',
  'clients.create',
  'clients.edit',
  'clients.delete',
  'projects.view_all',
  'projects.view_assigned',
  'projects.create',
  'projects.edit',
  'projects.manage_milestones',
  'projects.manage_members',
  'renewals.view',
  'renewals.manage',
  'finance.view_dashboard',
  'quotes.view',
  'quotes.manage',
  'invoices.view',
  'invoices.manage',
  'payments.record',
  'expenses.view',
  'expenses.manage',
  'profit.view',
  'contracts.view',
  'contracts.manage',
  'social.view',
  'social.publish',
  'outreach.view',
  'outreach.manage',
  'outreach.send',
  'outreach.skills',
  'agent.use',
  'agent.approve_writes',
  'roles.manage',
  'members.manage',
  'settings.manage',
  'audit.view',
] as const;

export type PermissionKey = (typeof ALL_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(ALL_PERMISSIONS);

export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSION_SET.has(value);
}

export interface RolePreset {
  name: string;
  description: string;
  color: string;
  position: number;
  isSystem: boolean;
  allowPermissions: readonly PermissionKey[];
  denyPermissions: readonly PermissionKey[];
}

export const DEFAULT_ROLE_PRESETS: readonly RolePreset[] = [
  {
    name: 'Owner',
    description: 'Unrestricted studio owner with full access across all systems.',
    color: '#18181b',
    position: 100,
    isSystem: true,
    allowPermissions: [...ALL_PERMISSIONS],
    denyPermissions: [],
  },
  {
    name: 'Admin',
    description: 'Operations lead who can manage team, clients, projects, and finance.',
    color: '#2563eb',
    position: 80,
    isSystem: true,
    allowPermissions: ALL_PERMISSIONS.filter((p) => p !== 'roles.manage'),
    denyPermissions: [],
  },
  {
    name: 'Accountant',
    description: 'Handles quotes, invoices, payments, expenses, and financial reporting.',
    color: '#059669',
    position: 60,
    isSystem: true,
    allowPermissions: [
      'clients.view',
      'clients.view_contacts',
      'projects.view_all',
      'renewals.view',
      'finance.view_dashboard',
      'quotes.view',
      'quotes.manage',
      'invoices.view',
      'invoices.manage',
      'payments.record',
      'expenses.view',
      'expenses.manage',
      'profit.view',
      'contracts.view',
      'agent.use',
    ],
    denyPermissions: [],
  },
  {
    name: 'Project Manager',
    description: 'Coordinates clients, projects, milestones, renewals, and drafts quotes.',
    color: '#7c3aed',
    position: 50,
    isSystem: true,
    allowPermissions: [
      'clients.view',
      'clients.view_contacts',
      'clients.create',
      'clients.edit',
      'projects.view_all',
      'projects.create',
      'projects.edit',
      'projects.manage_milestones',
      'projects.manage_members',
      'renewals.view',
      'renewals.manage',
      'quotes.view',
      'quotes.manage',
      'invoices.view',
      'contracts.view',
      'social.view',
      'social.publish',
      'outreach.view',
      'outreach.manage',
      'agent.use',
    ],
    denyPermissions: ['profit.view'],
  },
  {
    name: 'Developer / Designer',
    description: 'Works on assigned projects, milestones, and technical renewals.',
    color: '#0891b2',
    position: 30,
    isSystem: true,
    allowPermissions: [
      'projects.view_assigned',
      'projects.manage_milestones',
      'renewals.view',
      'social.view',
      'agent.use',
    ],
    denyPermissions: [
      'clients.view_contacts',
      'finance.view_dashboard',
      'profit.view',
      'outreach.view',
    ],
  },
  {
    name: 'Contractor',
    description: 'Limited access to explicitly assigned projects and milestones only.',
    color: '#d97706',
    position: 10,
    isSystem: true,
    allowPermissions: [
      'projects.view_assigned',
      'projects.manage_milestones',
    ],
    denyPermissions: [
      'clients.view',
      'clients.view_contacts',
      'finance.view_dashboard',
      'invoices.view',
      'quotes.view',
      'expenses.view',
      'profit.view',
      'contracts.view',
      'outreach.view',
    ],
  },
] as const;

export interface RolePermissionInput {
  allowPermissions: readonly string[];
  denyPermissions: readonly string[];
}

export interface MemberPermissionOverrides {
  allow?: readonly string[];
  deny?: readonly string[];
}

export interface ResolveEffectivePermissionsInput {
  isOwner: boolean;
  roles: readonly RolePermissionInput[];
  memberOverrides?: MemberPermissionOverrides;
}

/**
 * Discord-style RBAC resolution:
 * - Owners unconditionally receive every permission.
 * - Effective allow = union of role allows + member allow overrides.
 * - Effective deny  = union of role denies + member deny overrides.
 * - Any permission in deny explicitly blocks it (Deny always wins over Allow).
 */
export function resolveEffectivePermissions(
  input: ResolveEffectivePermissionsInput,
): PermissionKey[] {
  if (input.isOwner) {
    return [...ALL_PERMISSIONS];
  }

  const allow = new Set<PermissionKey>();
  const deny = new Set<PermissionKey>();

  for (const role of input.roles) {
    for (const perm of role.allowPermissions) {
      if (isPermissionKey(perm)) {
        allow.add(perm);
      }
    }
    for (const perm of role.denyPermissions) {
      if (isPermissionKey(perm)) {
        deny.add(perm);
      }
    }
  }

  if (input.memberOverrides?.allow) {
    for (const perm of input.memberOverrides.allow) {
      if (isPermissionKey(perm)) {
        allow.add(perm);
      }
    }
  }

  if (input.memberOverrides?.deny) {
    for (const perm of input.memberOverrides.deny) {
      if (isPermissionKey(perm)) {
        deny.add(perm);
      }
    }
  }

  return ALL_PERMISSIONS.filter((perm) => allow.has(perm) && !deny.has(perm));
}

export function hasPermission(
  effectivePermissions: readonly PermissionKey[],
  permission: PermissionKey,
): boolean {
  return effectivePermissions.includes(permission);
}

/**
 * Discord-style role hierarchy guard:
 * - Owners can manage any role position.
 * - Non-owners can only manage roles strictly below their highest assigned role position.
 */
export function canManageRole(
  actorIsOwner: boolean,
  actorHighestPosition: number,
  targetRolePosition: number,
): boolean {
  if (actorIsOwner) {
    return true;
  }
  return actorHighestPosition > targetRolePosition;
}
