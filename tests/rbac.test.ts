import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLE_PRESETS,
  canManageRole,
  hasPermission,
  isPermissionKey,
  resolveEffectivePermissions,
} from '../src/shared/permissions';

describe('resolveEffectivePermissions', () => {
  it('grants every permission unconditionally to an Owner', () => {
    const perms = resolveEffectivePermissions({
      isOwner: true,
      roles: [
        {
          allowPermissions: [],
          denyPermissions: [...ALL_PERMISSIONS],
        },
      ],
      memberOverrides: {
        deny: ['finance.view_dashboard', 'roles.manage', 'profit.view'],
      },
    });

    expect(perms).toHaveLength(ALL_PERMISSIONS.length);
    for (const p of ALL_PERMISSIONS) {
      expect(perms).toContain(p);
    }
  });

  it('unions allow permissions across multiple assigned roles', () => {
    const perms = resolveEffectivePermissions({
      isOwner: false,
      roles: [
        {
          allowPermissions: ['clients.view', 'projects.view_assigned'],
          denyPermissions: [],
        },
        {
          allowPermissions: ['renewals.view', 'invoices.view'],
          denyPermissions: [],
        },
      ],
    });

    expect(perms).toEqual(
      expect.arrayContaining([
        'clients.view',
        'projects.view_assigned',
        'renewals.view',
        'invoices.view',
      ]),
    );
    expect(perms).toHaveLength(4);
    expect(hasPermission(perms, 'profit.view')).toBe(false);
  });

  it('lets explicit role-level Deny override Allow from another role', () => {
    const perms = resolveEffectivePermissions({
      isOwner: false,
      roles: [
        {
          allowPermissions: ['clients.view', 'clients.view_contacts', 'profit.view'],
          denyPermissions: [],
        },
        {
          allowPermissions: ['renewals.view'],
          denyPermissions: ['profit.view', 'clients.view_contacts'],
        },
      ],
    });

    expect(perms).toContain('clients.view');
    expect(perms).toContain('renewals.view');
    expect(perms).not.toContain('profit.view');
    expect(perms).not.toContain('clients.view_contacts');
  });

  it('lets member-level Deny override role-level and member-level Allow', () => {
    const perms = resolveEffectivePermissions({
      isOwner: false,
      roles: [
        {
          allowPermissions: ['invoices.view', 'invoices.manage', 'expenses.view'],
          denyPermissions: [],
        },
      ],
      memberOverrides: {
        allow: ['quotes.view', 'invoices.manage'],
        deny: ['invoices.manage', 'expenses.view'],
      },
    });

    expect(perms).toContain('invoices.view');
    expect(perms).toContain('quotes.view');
    expect(perms).not.toContain('invoices.manage');
    expect(perms).not.toContain('expenses.view');
  });

  it('ignores invalid permission keys silently', () => {
    expect(isPermissionKey('clients.view')).toBe(true);
    expect(isPermissionKey('nonexistent.super_admin')).toBe(false);

    const perms = resolveEffectivePermissions({
      isOwner: false,
      roles: [
        {
          allowPermissions: ['clients.view', 'fake.perm', 'root.*'],
          denyPermissions: ['another.bogus'],
        },
      ],
      memberOverrides: {
        allow: ['made_up.key'],
        deny: ['bogus.deny'],
      },
    });

    expect(perms).toEqual(['clients.view']);
  });
});

describe('canManageRole', () => {
  it('allows Owner to manage any role position', () => {
    expect(canManageRole(true, 100, 100)).toBe(true);
    expect(canManageRole(true, 100, 999)).toBe(true);
    expect(canManageRole(true, 10, 100)).toBe(true);
  });

  it('allows Admin (80) to manage PM (50) and Contractor (10)', () => {
    expect(canManageRole(false, 80, 50)).toBe(true);
    expect(canManageRole(false, 80, 10)).toBe(true);
    expect(canManageRole(false, 80, 79)).toBe(true);
  });

  it('prevents Admin (80) from managing Admin (80) or Owner (100)', () => {
    expect(canManageRole(false, 80, 80)).toBe(false);
    expect(canManageRole(false, 80, 100)).toBe(false);
  });
});

describe('DEFAULT_ROLE_PRESETS sanity', () => {
  const forbiddenForDeliveryRoles = [
    'finance.view_dashboard',
    'profit.view',
    'invoices.view',
    'expenses.view',
    'clients.view_contacts',
  ] as const;

  it('ensures Developer / Designer NEVER gets sensitive finance or client contact permissions', () => {
    const preset = DEFAULT_ROLE_PRESETS.find((r) => r.name === 'Developer / Designer');
    expect(preset).toBeDefined();
    const effective = resolveEffectivePermissions({
      isOwner: false,
      roles: [preset!],
    });
    for (const key of forbiddenForDeliveryRoles) {
      expect(effective).not.toContain(key);
    }
  });

  it('ensures Contractor NEVER gets sensitive finance or client contact permissions', () => {
    const preset = DEFAULT_ROLE_PRESETS.find((r) => r.name === 'Contractor');
    expect(preset).toBeDefined();
    const effective = resolveEffectivePermissions({
      isOwner: false,
      roles: [preset!],
    });
    for (const key of forbiddenForDeliveryRoles) {
      expect(effective).not.toContain(key);
    }
  });

  it('ensures Owner preset includes every permission and Admin lacks roles.manage', () => {
    const owner = DEFAULT_ROLE_PRESETS.find((r) => r.name === 'Owner');
    const admin = DEFAULT_ROLE_PRESETS.find((r) => r.name === 'Admin');
    expect(owner?.position).toBe(100);
    expect(owner?.allowPermissions).toHaveLength(ALL_PERMISSIONS.length);
    expect(admin?.position).toBe(80);
    expect(admin?.allowPermissions).not.toContain('roles.manage');
  });
});
