import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROLE_PRESETS,
  resolveEffectivePermissions,
} from '../src/shared/permissions';
import {
  AGENT_TOOLS,
  canExecuteTool,
  getAuthorizedTools,
  getToolByName,
} from '../src/server/agent/tools';
import { resolveAgentApproval } from '../src/server/agent/orchestrator';
import type { Database } from '../src/server/db/client';
import type { AuthContext } from '../src/server/lib/context';

function permsForRole(roleName: string) {
  const preset = DEFAULT_ROLE_PRESETS.find((r) => r.name === roleName);
  if (!preset) throw new Error(`Missing role preset ${roleName}`);
  return resolveEffectivePermissions({
    isOwner: roleName === 'Owner',
    roles: [preset],
  });
}

const sensitiveFinanceTools = [
  'list_invoices',
  'get_financial_summary',
  'create_invoice_draft',
  'record_payment',
  'log_expense',
] as const;

describe('Agent RBAC tool scoping', () => {
  it('NEVER exposes finance tools to Developer / Designer or Contractor roles', () => {
    for (const roleName of ['Developer / Designer', 'Contractor']) {
      const perms = permsForRole(roleName);
      const toolNames = getAuthorizedTools(perms).map((t) => t.name);
      for (const forbidden of sensitiveFinanceTools) {
        expect(toolNames).not.toContain(forbidden);
      }
    }
  });

  it('exposes finance tools to Accountant', () => {
    const perms = permsForRole('Accountant');
    const toolNames = getAuthorizedTools(perms).map((t) => t.name);
    for (const financeTool of sensitiveFinanceTools) {
      expect(toolNames).toContain(financeTool);
    }
  });

  it('exposes ALL tools to Owner', () => {
    const perms = permsForRole('Owner');
    const toolNames = getAuthorizedTools(perms).map((t) => t.name);
    expect(toolNames).toHaveLength(AGENT_TOOLS.length);
    for (const tool of AGENT_TOOLS) {
      expect(toolNames).toContain(tool.name);
    }
  });

  it('blocks unauthorized direct tool execution even if hallucinated by LLM', () => {
    const designerPerms = permsForRole('Developer / Designer');
    for (const forbidden of sensitiveFinanceTools) {
      const tool = getToolByName(forbidden);
      expect(tool).toBeDefined();
      expect(canExecuteTool(tool!, designerPerms)).toBe(false);
    }
  });

  it('requires BOTH tool permission AND agent.approve_writes to execute write approvals', async () => {
    const accountantWithoutApprovePerms = permsForRole('Accountant').filter(
      (p) => p !== 'agent.approve_writes',
    );
    expect(accountantWithoutApprovePerms).toContain('invoices.manage');

    const authWithoutApprove: AuthContext = {
      member: {
        id: '00000000-0000-4000-8000-000000000099',
        clerkUserId: null,
        email: 'accountant@avunor.studio',
        fullName: 'Accountant User',
        avatarUrl: null,
        title: 'Accountant',
        status: 'active',
        isOwner: false,
        roles: [],
        allowOverrides: [],
        denyOverrides: [],
        highestRolePosition: 60,
        lastSeenAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      roles: [],
      permissions: accountantWithoutApprovePerms,
      highestRolePosition: 60,
      assignedProjectIds: [],
      devBypass: false,
    };

    const dummyDb = {} as Database;
    await expect(
      resolveAgentApproval({
        db: dummyDb,
        env: {} as Env,
        auth: authWithoutApprove,
        approvalId: '00000000-0000-4000-8000-000000000123',
        approved: true,
      }),
    ).rejects.toThrow(/agent\.approve_writes/);

    // Now test user WITH agent.approve_writes but WITHOUT invoices.manage
    const mockDbWithPendingInvoiceTool = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                id: '00000000-0000-4000-8000-000000000123',
                threadId: '00000000-0000-4000-8000-000000000200',
                messageId: null,
                requestedBy: authWithoutApprove.member.id,
                toolName: 'create_invoice_draft',
                summary: 'Draft invoice',
                argsJson: {},
                status: 'pending',
                reviewedBy: null,
                reviewedAt: null,
                resultJson: null,
                errorMessage: null,
                createdAt: new Date(),
              },
            ],
          }),
        }),
      }),
    } as unknown as Database;

    await expect(
      resolveAgentApproval({
        db: mockDbWithPendingInvoiceTool,
        env: {} as Env,
        auth: {
          ...authWithoutApprove,
          permissions: ['agent.use', 'agent.approve_writes'],
        },
        approvalId: '00000000-0000-4000-8000-000000000123',
        approved: true,
      }),
    ).rejects.toThrow(/invoices\.manage/);
  });
});
