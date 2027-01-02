import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  FileSignature,
  FileText,
  FolderKanban,
  KanbanSquare,
  LayoutDashboard,
  LogOut,
  Menu,
  ReceiptIndianRupee,
  RefreshCw,
  Send,
  Settings,
  Shield,
  Sparkles,
  Users,
  Video,
  X,
} from 'lucide-react';
import type { PermissionKey } from '../../shared/permissions';
import { usePermissions } from '../context/AuthContext';
import { AgentDrawer } from './AgentDrawer';
import { cn } from './Ui';

interface NavItem {
  to: string;
  label: string;
  shortLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
  anyOf?: readonly PermissionKey[];
}

const NAV_ITEMS: readonly NavItem[] = [
  { to: '/', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard },
  { to: '/clients', label: 'Clients', icon: Users, anyOf: ['clients.view'] },
  {
    to: '/projects',
    label: 'Projects',
    icon: FolderKanban,
    anyOf: ['projects.view_all', 'projects.view_assigned'],
  },
  {
    to: '/tasks',
    label: 'Tasks',
    icon: KanbanSquare,
    anyOf: ['projects.view_all', 'projects.view_assigned'],
  },
  {
    to: '/documents',
    label: 'Quotes & Invoices',
    shortLabel: 'Invoices',
    icon: FileText,
    anyOf: ['quotes.view', 'invoices.view'],
  },
  { to: '/renewals', label: 'Renewals', icon: RefreshCw, anyOf: ['renewals.view'] },
  { to: '/expenses', label: 'Expenses', icon: ReceiptIndianRupee, anyOf: ['expenses.view'] },
  { to: '/contracts', label: 'Contracts', icon: FileSignature, anyOf: ['contracts.view'] },
  {
    to: '/social',
    label: 'Social & Videos',
    shortLabel: 'Social',
    icon: Video,
    anyOf: ['social.view'],
  },
  {
    to: '/outreach',
    label: 'Outreach',
    shortLabel: 'Outreach',
    icon: Send,
    anyOf: ['outreach.view'],
  },
  {
    to: '/roles',
    label: 'Roles & Access',
    shortLabel: 'Roles',
    icon: Shield,
    anyOf: ['roles.manage', 'members.manage'],
  },
  { to: '/settings', label: 'Settings', icon: Settings, anyOf: ['settings.manage'] },
];

const DEV_ROLE_OPTIONS = [
  'Owner',
  'Admin',
  'Accountant',
  'Project Manager',
  'Developer / Designer',
  'Contractor',
] as const;

export function Layout({ children }: { children: ReactNode }) {
  const { me, can, canAny, devRole, setDevRole, signOut } = usePermissions();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [logoVersion, setLogoVersion] = useState<number>(0);
  const [logoFailed, setLogoFailed] = useState(false);
  const location = useLocation();

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
    } finally {
      setSigningOut(false);
    }
  };

  useEffect(() => {
    const onLogoUpdated = (event: Event) => {
      const custom = event as CustomEvent<{ removed?: boolean }>;
      if (custom.detail?.removed) {
        setLogoFailed(true);
      } else {
        setLogoFailed(false);
        setLogoVersion(Date.now());
      }
    };
    window.addEventListener('avunor-logo-updated', onLogoUpdated);
    return () => window.removeEventListener('avunor-logo-updated', onLogoUpdated);
  }, []);

  const canUseAgent = can('agent.use');

  useEffect(() => {
    setSidebarOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [sidebarOpen]);

  useEffect(() => {
    if (!canUseAgent) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setAgentOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canUseAgent]);

  const visibleNav = NAV_ITEMS.filter((item) => !item.anyOf || canAny(item.anyOf));
  const showMoreNav = visibleNav.length > 5;
  const quickNavItems = showMoreNav ? visibleNav.slice(0, 4) : visibleNav;
  const roleBadges = me?.member.roles
    ? [...me.member.roles].sort((a, b) => b.position - a.position)
    : [];

  const availableDevRoles = me?.roles?.length
    ? [...me.roles].sort((a, b) => b.position - a.position).map((r) => r.name)
    : [...DEV_ROLE_OPTIONS];

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white">
      <div className="flex h-14 items-center justify-between border-b border-[#E5E5E0] px-4">
        <div className="flex items-center gap-2.5">
          {!logoFailed ? (
            <img
              src={logoVersion ? `/api/public/logo?v=${logoVersion}` : '/api/public/logo'}
              alt="Avunor Studio logo"
              onError={() => setLogoFailed(true)}
              className="h-7 w-auto max-w-[84px] rounded-[5px] object-contain"
            />
          ) : (
            <div className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-[#18181B] text-xs font-semibold text-white">
              A
            </div>
          )}
          <div className="leading-tight">
            <p className="studio-heading text-sm font-semibold text-[#111827]">Avunor Studio</p>
            <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-[#71717A]">
              Operations
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          className="flex h-10 w-10 items-center justify-center rounded-md text-[#52525B] hover:bg-[#F4F4F1] lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-3" aria-label="Primary navigation">
        {visibleNav.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-[13px] font-medium transition-colors',
                  isActive
                    ? 'bg-[#18181B] text-white'
                    : 'text-[#3F3F46] hover:bg-[#F4F4F1] hover:text-[#111827]',
                )
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      <div className="border-t border-[#E5E5E0] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-[#111827]">
              {me?.member.fullName ?? 'Studio Member'}
            </p>
            <p className="truncate text-[11px] text-[#71717A]">{me?.member.email ?? ''}</p>
          </div>
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            aria-label={me?.devBypass ? 'Reset session' : 'Sign out'}
            title={me?.devBypass ? 'Reset session' : 'Sign out'}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[7px] border border-transparent text-[#71717A] transition-colors hover:border-[#E5E5E0] hover:bg-[#F7F7F5] hover:text-[#111827] disabled:opacity-50 lg:h-8 lg:w-8"
          >
            <LogOut className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
          </button>
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {roleBadges.slice(0, 3).map((role) => (
            <span
              key={role.id}
              className="inline-flex items-center gap-1 rounded-full border border-[#E5E5E0] bg-[#F7F7F5] px-2 py-0.5 text-[10px] font-medium text-[#27272A]"
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: role.color }}
              />
              {role.name}
            </span>
          ))}
        </div>
        <button
          type="button"
          disabled={signingOut}
          onClick={() => void handleSignOut()}
          className="mt-2.5 flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-[7px] border border-[#E5E5E0] bg-[#FAFAF8] px-3 py-2 text-xs font-medium text-[#3F3F46] transition-colors hover:bg-[#F4F4F1] hover:text-[#111827] disabled:opacity-50 lg:hidden"
        >
          <LogOut className="h-3.5 w-3.5" />
          {signingOut ? 'Signing out…' : me?.devBypass ? 'Reset Dev Session' : 'Sign Out'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#F7F7F5] text-[#111827]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-[232px] shrink-0 border-r border-[#E5E5E0] lg:sticky lg:top-0 lg:block lg:h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {sidebarOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#111827]/30"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-[100dvh] w-[min(280px,85vw)] border-r border-[#E5E5E0] shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-[#E5E5E0] bg-white/95 px-3.5 backdrop-blur sm:gap-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="-ml-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-[#3F3F46] hover:bg-[#F4F4F1] lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 sm:hidden">
              {!logoFailed ? (
                <img
                  src={logoVersion ? `/api/public/logo?v=${logoVersion}` : '/api/public/logo'}
                  alt="Avunor Studio logo"
                  onError={() => setLogoFailed(true)}
                  className="h-6 w-auto max-w-[64px] rounded-[4px] object-contain"
                />
              ) : (
                <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] bg-[#18181B] text-[11px] font-semibold text-white">
                  A
                </div>
              )}
              <span className="studio-heading truncate text-sm font-semibold text-[#111827]">
                Avunor
              </span>
            </div>
            <div className="hidden min-w-0 items-center gap-2 sm:flex">
              <span className="truncate text-sm font-medium text-[#111827]">
                {me?.member.fullName ?? 'Loading…'}
              </span>
              {roleBadges.map((role) => (
                <span
                  key={role.id}
                  className="inline-flex items-center gap-1 rounded-full border border-[#E5E5E0] bg-[#F7F7F5] px-2 py-0.5 text-[11px] font-medium text-[#27272A]"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: role.color }}
                  />
                  {role.name}
                </span>
              ))}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {me?.devBypass ? (
              <div className="flex items-center gap-1.5 rounded-[7px] border border-[#FDE68A] bg-[#FFFBEB] px-1.5 py-1 sm:px-2">
                <span className="hidden text-[10px] font-semibold uppercase tracking-[0.06em] text-[#92400E] md:inline">
                  Dev Role
                </span>
                <select
                  aria-label="Switch dev role"
                  value={devRole ?? roleBadges[0]?.name ?? 'Owner'}
                  onChange={(e) => setDevRole(e.target.value)}
                  className="h-7 max-w-[100px] rounded border border-[#FCD34D] bg-white px-1 text-xs font-medium text-[#111827] focus:outline-none sm:h-6 sm:max-w-none sm:px-1.5"
                >
                  {availableDevRoles.map((roleName) => (
                    <option key={roleName} value={roleName}>
                      {roleName}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {canUseAgent ? (
              <button
                type="button"
                onClick={() => setAgentOpen(true)}
                aria-label="Open AI Ops Agent"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[7px] border border-[#E5E5E0] bg-[#18181B] px-2.5 text-xs font-medium text-white transition-colors hover:bg-[#27272A] sm:h-8 sm:px-3"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span className="sm:hidden">AI</span>
                <span className="hidden sm:inline">AI Ops Agent</span>
                <kbd className="ml-1 hidden rounded border border-white/20 px-1 py-0.5 font-mono text-[10px] text-white/80 sm:inline">
                  ⌘K
                </kbd>
              </button>
            ) : null}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1320px] flex-1 px-3.5 py-4 pb-24 sm:px-6 sm:py-6 lg:pb-8">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Quick-Nav Bar */}
      <nav
        aria-label="Quick navigation"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-[#E5E5E0] bg-white/95 backdrop-blur lg:hidden"
      >
        <div
          className={cn(
            'grid pt-1',
            quickNavItems.length + (showMoreNav ? 1 : 0) === 5 && 'grid-cols-5',
            quickNavItems.length + (showMoreNav ? 1 : 0) === 4 && 'grid-cols-4',
            quickNavItems.length + (showMoreNav ? 1 : 0) === 3 && 'grid-cols-3',
            quickNavItems.length + (showMoreNav ? 1 : 0) === 2 && 'grid-cols-2',
            quickNavItems.length + (showMoreNav ? 1 : 0) === 1 && 'grid-cols-1',
          )}
        >
          {quickNavItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex min-h-[48px] flex-col items-center justify-center gap-0.5 px-1 py-1 text-[10px] font-medium transition-colors',
                    isActive ? 'text-[#111827]' : 'text-[#71717A] hover:text-[#111827]',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span
                      className={cn(
                        'flex h-6 w-10 items-center justify-center rounded-full transition-colors',
                        isActive ? 'bg-[#18181B] text-white' : 'bg-transparent',
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                    </span>
                    <span className="max-w-full truncate">{item.shortLabel ?? item.label}</span>
                  </>
                )}
              </NavLink>
            );
          })}
          {showMoreNav ? (
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open more navigation items"
              className="flex min-h-[48px] flex-col items-center justify-center gap-0.5 px-1 py-1 text-[10px] font-medium text-[#71717A] transition-colors hover:text-[#111827]"
            >
              <span className="flex h-6 w-10 items-center justify-center rounded-full">
                <Menu className="h-4 w-4 shrink-0" />
              </span>
              <span className="truncate">More</span>
            </button>
          ) : null}
        </div>
      </nav>

      {canUseAgent ? <AgentDrawer open={agentOpen} onClose={() => setAgentOpen(false)} /> : null}
    </div>
  );
}
