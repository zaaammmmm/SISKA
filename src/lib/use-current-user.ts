"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { signInWithCustomToken, signOut } from "firebase/auth";
import {
  fetchAuthSession,
  requestFirebaseBridgeToken,
  setActiveApiSessionContext,
  triggerSessionRevokedCleanup,
} from "@/lib/api-client";
import { auth } from "@/lib/firebase";
import type {
  SerializedUserProfile,
  SessionActivityResponse,
  SessionInfoResponse,
} from "@/types/api";
import type {
  AliasOnboardingStatus,
  AuthSource,
  UserRole,
} from "@/types/domain";

export interface ServerSessionState {
  authenticated: boolean;
  authSource: AuthSource | null;
  profile: SerializedUserProfile | null;
  idleTimeoutSeconds: number;
  warningBeforeSeconds: number;
  remainingIdleSeconds: number | null;
  expiresAt: string | null;
  portalDashboardUrl: string;
  loading: boolean;
  initialized: boolean;
  syncedAtMs: number;
  rollout: {
    allowLocalReporterRegistration: boolean;
    allowLocalReporterLogin: boolean;
  };
}

export type CurrentUser = {
  name: string;
  email: string;
  username: string;
  initial: string;
  live: boolean;
  uid: string | null;
  role: UserRole | null;
  authSource: AuthSource | null;
  photoUrl: string | null;
  nimNip: string | null;
  faculty: string | null;
  department: string | null;
  chatAlias: string | null;
  aliasOnboardingStatus: AliasOnboardingStatus | null;
  idleTimeoutSeconds: number;
  warningBeforeSeconds: number;
  remainingIdleSeconds: number | null;
  expiresAt: string | null;
  portalDashboardUrl: string;
  loading: boolean;
  syncedAtMs: number;
  rollout: {
    allowLocalReporterRegistration: boolean;
    allowLocalReporterLogin: boolean;
  };
};

const DEFAULT_PORTAL_DASHBOARD_URL = "https://mysuka.web.id/dashboard";

const INITIAL_SESSION_STATE: ServerSessionState = {
  authenticated: false,
  authSource: null,
  profile: null,
  idleTimeoutSeconds: 1800,
  warningBeforeSeconds: 120,
  remainingIdleSeconds: null,
  expiresAt: null,
  portalDashboardUrl: DEFAULT_PORTAL_DASHBOARD_URL,
  loading: true,
  initialized: false,
  syncedAtMs: 0,
  rollout: {
    allowLocalReporterRegistration: false,
    allowLocalReporterLogin: false,
  },
};

let state: ServerSessionState = INITIAL_SESSION_STATE;
const listeners = new Set<() => void>();
let inflightSessionPromise: Promise<SessionInfoResponse | null> | null = null;
let inflightBridgePromise: Promise<string | null> | null = null;
let windowEventsAttached = false;

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

function setSessionState(next: ServerSessionState): void {
  state = next;
  setActiveApiSessionContext(
    next.authenticated ? (next.profile?.uid ?? null) : null,
    next.authenticated ? next.authSource : null,
  );
  notifyListeners();
}

export function applyServerSessionInfo(
  info: SessionInfoResponse,
  options?: { fallbackExpiredReason?: string },
): ServerSessionState {
  const wasAuthenticated = state.authenticated;
  const previousUid = state.profile?.uid ?? null;
  const next: ServerSessionState = {
    authenticated: info.authenticated,
    authSource: info.authenticated ? info.authSource : null,
    profile: info.authenticated ? info.profile : null,
    idleTimeoutSeconds: info.idleTimeoutSeconds || 1800,
    warningBeforeSeconds: info.warningBeforeSeconds || 120,
    remainingIdleSeconds: info.authenticated ? info.remainingIdleSeconds : null,
    expiresAt: info.authenticated ? info.expiresAt : null,
    portalDashboardUrl: info.portalDashboardUrl || DEFAULT_PORTAL_DASHBOARD_URL,
    loading: false,
    initialized: true,
    syncedAtMs: Date.now(),
    rollout: info.rollout ?? {
      allowLocalReporterRegistration: false,
      allowLocalReporterLogin: false,
    },
  };
  setSessionState(next);

  if (
    !info.authenticated &&
    (wasAuthenticated || Boolean(info.sessionStatus))
  ) {
    const expiryReason =
      info.sessionStatus || options?.fallbackExpiredReason || 'session_expired';
    triggerSessionRevokedCleanup(expiryReason, {
      uid: previousUid,
      redirectIfPrivate: true,
    });
  }

  return next;
}

export function updateSessionIdleFromActivity(
  activity: SessionActivityResponse,
): void {
  if (!state.authenticated) return;
  setSessionState({
    ...state,
    idleTimeoutSeconds: activity.idleTimeoutSeconds || state.idleTimeoutSeconds,
    warningBeforeSeconds:
      activity.warningBeforeSeconds || state.warningBeforeSeconds,
    remainingIdleSeconds: activity.remainingIdleSeconds,
    expiresAt: activity.expiresAt || state.expiresAt,
    syncedAtMs: Date.now(),
  });
}

export function applyUpdatedUserProfile(profile: SerializedUserProfile): void {
  if (!state.authenticated) return;
  setSessionState({
    ...state,
    profile,
  });
}

export function clearClientSessionState(): void {
  setSessionState({
    ...INITIAL_SESSION_STATE,
    loading: false,
    initialized: true,
    portalDashboardUrl: state.portalDashboardUrl,
    rollout: state.rollout,
  });
}

function handleSessionRevokedEvent(): void {
  clearClientSessionState();
  if (auth?.currentUser) {
    void signOut(auth).catch(() => undefined);
  }
}

function handleActivityExtendedEvent(): void {
  if (!state.authenticated || state.authSource !== "mysuka") {
    return;
  }

  let nextRemaining = state.idleTimeoutSeconds;
  if (state.expiresAt) {
    const expiresMs = new Date(state.expiresAt).getTime();
    if (Number.isFinite(expiresMs)) {
      const absRemaining = Math.max(
        0,
        Math.floor((expiresMs - Date.now()) / 1000),
      );
      nextRemaining = Math.min(nextRemaining, absRemaining);
    }
  }

  setSessionState({
    ...state,
    remainingIdleSeconds: nextRemaining,
    syncedAtMs: Date.now(),
  });
}

function ensureWindowEventListeners(): void {
  if (typeof window === "undefined" || windowEventsAttached) {
    return;
  }
  window.addEventListener("siska:session-revoked", handleSessionRevokedEvent);
  window.addEventListener(
    "siska:activity-extended",
    handleActivityExtendedEvent,
  );
  windowEventsAttached = true;
}

function teardownWindowEventListeners(): void {
  if (typeof window === "undefined" || !windowEventsAttached) {
    return;
  }
  window.removeEventListener(
    "siska:session-revoked",
    handleSessionRevokedEvent,
  );
  window.removeEventListener(
    "siska:activity-extended",
    handleActivityExtendedEvent,
  );
  windowEventsAttached = false;
}

export async function refreshServerSession(
  options: { silent?: boolean; fallbackExpiredReason?: string } = { silent: true },
): Promise<SessionInfoResponse | null> {
  if (inflightSessionPromise) {
    return inflightSessionPromise;
  }

  inflightSessionPromise = fetchAuthSession({ silent: options.silent ?? true })
    .then((info) => {
      applyServerSessionInfo(info, {
        fallbackExpiredReason: options.fallbackExpiredReason,
      });
      return info;
    })
    .catch(() => {
      setSessionState({
        ...state,
        loading: false,
        initialized: true,
      });
      return null;
    })
    .finally(() => {
      inflightSessionPromise = null;
    });

  return inflightSessionPromise;
}

/**
 * Opsi A Bridge: Menginisialisasi sesi Firebase Client Auth untuk kebutuhan listener `onSnapshot` chat
 * menggunakan custom token singkat yang terikat ke `siskaSid` sesi server aktif.
 */
export async function ensureFirebaseBridgeAuth(): Promise<string | null> {
  if (inflightBridgePromise) {
    return inflightBridgePromise;
  }

  inflightBridgePromise = (async () => {
    let current = state;
    if (!current.initialized) {
      await refreshServerSession({ silent: true });
      current = state;
    }

    if (!current.authenticated || !current.profile?.uid) {
      return null;
    }

    if (!auth) {
      return null;
    }

    await auth.authStateReady();
    if (auth.currentUser?.uid === current.profile.uid) {
      try {
        const tokenResult = await auth.currentUser.getIdTokenResult(true);
        const roleMatches = tokenResult.claims?.role === current.profile.role;
        const sourceMatches =
          current.authSource !== "mysuka" ||
          tokenResult.claims?.authSource === "mysuka";
        if (roleMatches && sourceMatches) {
          return auth.currentUser.uid;
        }
      } catch {
        // Token Firebase lama sudah dicabut atau kedaluwarsa — lanjutkan minta bridge token baru.
      }
    }

    const bridge = await requestFirebaseBridgeToken();
    const credential = await signInWithCustomToken(auth, bridge.customToken);
    return credential.user.uid;
  })().finally(() => {
    inflightBridgePromise = null;
  });

  return inflightBridgePromise;
}

export function subscribeServerSession(listener: () => void): () => void {
  listeners.add(listener);
  ensureWindowEventListeners();
  if (typeof window !== "undefined" && !state.initialized) {
    void refreshServerSession({ silent: true });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      teardownWindowEventListeners();
    }
  };
}

export function getServerSessionSnapshot(): ServerSessionState {
  return state;
}

function getServerSideSessionSnapshot(): ServerSessionState {
  return INITIAL_SESSION_STATE;
}

/** Pengguna aktif berdasar sesi server (`GET /api/v1/auth/session`) sebagai sumber kebenaran `authSource`, profil, & peran lokal. */
export function useCurrentUser(
  fallbackName = "Pengguna",
  fallbackEmail = "",
): CurrentUser {
  const snapshot = useSyncExternalStore(
    subscribeServerSession,
    getServerSessionSnapshot,
    getServerSideSessionSnapshot,
  );

  useEffect(() => {
    if (!snapshot.initialized) {
      void refreshServerSession({ silent: true });
    }
  }, [snapshot.initialized]);

  return useMemo(() => {
    const cleanFallback = fallbackName.trim() || "Pengguna";
    if (!snapshot.authenticated || !snapshot.profile) {
      return {
        name: cleanFallback,
        email: fallbackEmail,
        username: cleanFallback.toLowerCase().replace(/\s+/g, "_"),
        initial: cleanFallback.charAt(0).toUpperCase(),
        live: false,
        uid: null,
        role: null,
        authSource: null,
        photoUrl: null,
        nimNip: null,
        faculty: null,
        department: null,
        chatAlias: null,
        aliasOnboardingStatus: null,
        idleTimeoutSeconds: snapshot.idleTimeoutSeconds,
        warningBeforeSeconds: snapshot.warningBeforeSeconds,
        remainingIdleSeconds: null,
        expiresAt: null,
        portalDashboardUrl: snapshot.portalDashboardUrl,
        loading: snapshot.loading,
        syncedAtMs: snapshot.syncedAtMs,
        rollout: snapshot.rollout,
      };
    }

    const p = snapshot.profile;
    const displayName =
      p.displayName || p.email?.split("@")[0] || cleanFallback;

    return {
      name: displayName,
      email: p.email || fallbackEmail,
      username: displayName,
      initial: displayName.charAt(0).toUpperCase(),
      live: true,
      uid: p.uid,
      role: p.role,
      authSource: snapshot.authSource ?? p.authSource ?? null,
      photoUrl: p.photoUrl ?? null,
      nimNip: p.nimNip ?? null,
      faculty: p.faculty ?? null,
      department: p.department ?? null,
      chatAlias: p.chatAlias ?? null,
      aliasOnboardingStatus: p.aliasOnboardingStatus ?? null,
      idleTimeoutSeconds: snapshot.idleTimeoutSeconds,
      warningBeforeSeconds: snapshot.warningBeforeSeconds,
      remainingIdleSeconds: snapshot.remainingIdleSeconds,
      expiresAt: snapshot.expiresAt,
      portalDashboardUrl: snapshot.portalDashboardUrl,
      loading: snapshot.loading,
      syncedAtMs: snapshot.syncedAtMs,
      rollout: snapshot.rollout,
    };
  }, [snapshot, fallbackName, fallbackEmail]);
}
