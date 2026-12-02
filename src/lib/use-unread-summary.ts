"use client";

import { useSyncExternalStore } from "react";
import { fetchUnreadNotificationCount } from "@/lib/api-client";
import { NOTIFICATIONS_CHANGED_EVENT } from "@/lib/notification-events";
import {
  getServerSessionSnapshot,
  subscribeServerSession,
} from "@/lib/use-current-user";

/**
 * Sumber tunggal badge belum dibaca untuk lonceng dan sidebar.
 * Satu poller + satu request bersama (bukan satu per komponen), dan langsung
 * menyegarkan diri saat ada aksi baca (event), tab kembali aktif, atau fokus.
 */
export type UnreadSummary = {
  /** Total badge lonceng: laporan unik + pengguna unik + notifikasi lain. */
  total: number;
  /** Jumlah laporan berbeda yang punya pembaruan belum dibaca. */
  reports: number;
  /** Jumlah PENGGUNA berbeda yang pesannya belum dibaca (bukan jumlah pesan). */
  chats: number;
};

const EMPTY: UnreadSummary = { total: 0, reports: 0, chats: 0 };
const POLL_MS = 20_000;

let state: UnreadSummary = EMPTY;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let stopSession: (() => void) | undefined;
let lastObservedUid: string | null = null;
let inflight = false;
let queued = false;

function setState(next: UnreadSummary) {
  if (next.total === state.total && next.reports === state.reports && next.chats === state.chats) return;
  state = next;
  listeners.forEach((listener) => listener());
}

function getAuthenticatedUid(): string | null {
  const snap = getServerSessionSnapshot();
  return snap.authenticated ? (snap.profile?.uid ?? null) : null;
}

export async function refreshUnreadSummary(): Promise<void> {
  const uid = getAuthenticatedUid();
  if (!uid) {
    setState(EMPTY);
    return;
  }
  // Gabungkan refresh yang datang beruntun menjadi satu request susulan.
  if (inflight) {
    queued = true;
    return;
  }
  inflight = true;
  try {
    const result = await fetchUnreadNotificationCount();
    if (getAuthenticatedUid() !== uid) return; // sesi berganti saat request berjalan
    setState({
      total: result.unreadCount ?? 0,
      reports: result.unreadReportCount ?? 0,
      chats: result.unreadConversationCount ?? 0,
    });
  } catch {
    // Pertahankan nilai terakhir bila API sementara gagal.
  } finally {
    inflight = false;
    if (queued) {
      queued = false;
      void refreshUnreadSummary();
    }
  }
}

const onVisible = () => {
  if (document.visibilityState === "visible") void refreshUnreadSummary();
};
const onFocusOrEvent = () => void refreshUnreadSummary();
const onSessionEnded = () => {
  if (timer) clearInterval(timer);
  timer = undefined;
  lastObservedUid = null;
  setState(EMPTY);
};

function syncSessionPolling() {
  const uid = getAuthenticatedUid();
  if (uid === lastObservedUid) return;
  lastObservedUid = uid;
  if (timer) clearInterval(timer);
  timer = undefined;

  if (!uid) {
    setState(EMPTY);
    return;
  }

  void refreshUnreadSummary();
  timer = setInterval(() => {
    if (document.visibilityState === "visible") void refreshUnreadSummary();
  }, POLL_MS);
}

function start() {
  if (typeof window === "undefined") return;
  stopSession = subscribeServerSession(syncSessionPolling);
  syncSessionPolling();
  window.addEventListener("focus", onFocusOrEvent);
  window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onFocusOrEvent);
  window.addEventListener("siska:before-logout", onSessionEnded);
  window.addEventListener("siska:session-revoked", onSessionEnded);
  document.addEventListener("visibilitychange", onVisible);
}

function stop() {
  stopSession?.();
  stopSession = undefined;
  onSessionEnded();
  if (typeof window === "undefined") return;
  window.removeEventListener("focus", onFocusOrEvent);
  window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onFocusOrEvent);
  window.removeEventListener("siska:before-logout", onSessionEnded);
  window.removeEventListener("siska:session-revoked", onSessionEnded);
  document.removeEventListener("visibilitychange", onVisible);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

export function useUnreadSummary(): UnreadSummary {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}
