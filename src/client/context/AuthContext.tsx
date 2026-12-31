import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ClerkProvider, SignIn, useAuth, useClerk } from '@clerk/react';
import type { PermissionKey } from '../../shared/permissions';
import type { MeResponse } from '../../shared/types';
import {
  apiFetch,
  getStoredDevRole,
  registerTokenGetter,
  setStoredDevRole,
} from '../lib/api';

const CLERK_PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;

export interface AuthContextValue {
  me: MeResponse | null;
  loading: boolean;
  error: string | null;
  can: (perm: PermissionKey) => boolean;
  canAny: (perms: readonly PermissionKey[]) => boolean;
  devRole: string | null;
  setDevRole: (role: string | null) => void;
  refreshMe: () => Promise<void>;
  signOut: () => Promise<void>;
  clerkEnabled: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function CoreAuthStateProvider({
  children,
  clerkEnabled,
  authReady,
  isSignedIn,
  onSignOut,
}: {
  children: ReactNode;
  clerkEnabled: boolean;
  authReady: boolean;
  isSignedIn: boolean;
  onSignOut?: () => Promise<void>;
}) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [devRole, setDevRoleState] = useState<string | null>(() => getStoredDevRole());

  const refreshMe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<MeResponse>('/api/v1/me');
      setMe(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to load workspace session.';
      setError(message);
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    if (clerkEnabled && !isSignedIn) {
      setLoading(false);
      setMe(null);
      return;
    }
    void refreshMe();
  }, [authReady, clerkEnabled, isSignedIn, devRole, refreshMe]);

  const setDevRole = useCallback((role: string | null) => {
    setStoredDevRole(role);
    setDevRoleState(role);
  }, []);

  const signOut = useCallback(async () => {
    if (onSignOut) {
      await onSignOut();
      return;
    }
    setStoredDevRole(null);
    setDevRoleState(null);
    window.location.reload();
  }, [onSignOut]);

  const permissionSet = useMemo<ReadonlySet<PermissionKey>>(() => {
    return new Set(me?.permissions ?? []);
  }, [me]);

  const can = useCallback(
    (perm: PermissionKey) => {
      if (!me) return false;
      if (me.member.isOwner) return true;
      return permissionSet.has(perm);
    },
    [me, permissionSet],
  );

  const canAny = useCallback(
    (perms: readonly PermissionKey[]) => {
      if (!me) return false;
      if (me.member.isOwner) return true;
      return perms.some((p) => permissionSet.has(p));
    },
    [me, permissionSet],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      me,
      loading,
      error,
      can,
      canAny,
      devRole,
      setDevRole,
      refreshMe,
      signOut,
      clerkEnabled,
    }),
    [me, loading, error, can, canAny, devRole, setDevRole, refreshMe, signOut, clerkEnabled],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function ClerkAuthBridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { signOut: clerkSignOut } = useClerk();

  const handleSignOut = useCallback(async () => {
    await clerkSignOut();
  }, [clerkSignOut]);

  useEffect(() => {
    registerTokenGetter(() => getToken());
    return () => {
      registerTokenGetter(null);
    };
  }, [getToken]);

  if (!isLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F7F5] text-sm text-[#52525B]">
        Initializing session…
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F7F7F5] px-4 py-12">
        <div className="mb-6 text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#52525B]">
            Avunor Studio
          </p>
          <h1 className="studio-heading mt-1 text-2xl font-semibold text-[#111827]">
            Operations Console
          </h1>
          <p className="mt-1 text-sm text-[#52525B]">
            Sign in with your studio account to continue.
          </p>
        </div>
        <SignIn routing="hash" />
      </div>
    );
  }

  return (
    <CoreAuthStateProvider
      clerkEnabled
      authReady={isLoaded}
      isSignedIn={Boolean(isSignedIn)}
      onSignOut={handleSignOut}
    >
      {children}
    </CoreAuthStateProvider>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  if (CLERK_PUBLISHABLE_KEY) {
    return (
      <ClerkProvider publishableKey={CLERK_PUBLISHABLE_KEY}>
        <ClerkAuthBridge>{children}</ClerkAuthBridge>
      </ClerkProvider>
    );
  }

  return (
    <CoreAuthStateProvider clerkEnabled={false} authReady isSignedIn>
      {children}
    </CoreAuthStateProvider>
  );
}

export function usePermissions(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('usePermissions must be used inside <AuthProvider>');
  }
  return ctx;
}

export function Can({
  perm,
  anyOf,
  fallback = null,
  children,
}: {
  perm?: PermissionKey;
  anyOf?: readonly PermissionKey[];
  fallback?: ReactNode;
  children: ReactNode;
}) {
  const { can, canAny } = usePermissions();
  const allowed = perm ? can(perm) : anyOf ? canAny(anyOf) : true;
  return <>{allowed ? children : fallback}</>;
}
