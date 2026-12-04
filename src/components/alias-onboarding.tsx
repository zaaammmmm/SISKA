"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ShieldCheck, X } from "lucide-react";
import {
  SiskaApiClientError,
  saveMyChatAlias,
  skipChatAliasOnboarding,
} from "@/lib/api-client";
import {
  applyUpdatedUserProfile,
  type CurrentUser,
} from "@/lib/use-current-user";

const REMINDER_DISMISS_PREFIX = "siska-alias-reminder-dismissed:";

function buildReminderSessionKey(user: CurrentUser): string | null {
  if (!user.uid) return null;
  return `${REMINDER_DISMISS_PREFIX}${user.uid}:${user.expiresAt ?? "active"}`;
}

// Pop-up Fokus Onboarding Alias
export function AliasOnboardingModal({
  user,
  onAliasSaved,
}: {
  user: CurrentUser;
  onAliasSaved: (alias: string) => void;
}) {
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const shouldShow =
    user.live &&
    user.role === "reporter" &&
    user.aliasOnboardingStatus === "pending" &&
    !user.chatAlias;

  useEffect(() => {
    if (!shouldShow) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    inputRef.current?.focus();

    const blockEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", blockEscape, { capture: true });

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", blockEscape, { capture: true });
    };
  }, [shouldShow]);

  if (!shouldShow) {
    return null;
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = alias.trim();
    if (trimmed.length < 2 || trimmed.length > 50) {
      setError("Nama samaran harus terdiri dari 2 sampai 50 karakter.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const updated = await saveMyChatAlias(trimmed);
      applyUpdatedUserProfile(updated);
      onAliasSaved(updated.chatAlias ?? trimmed);
    } catch (err) {
      setError(
        err instanceof SiskaApiClientError
          ? err.message
          : "Nama samaran belum dapat disimpan. Silakan coba lagi.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSkip() {
    setBusy(true);
    setError("");
    try {
      const updated = await skipChatAliasOnboarding();
      applyUpdatedUserProfile(updated);
    } catch (err) {
      setError(
        err instanceof SiskaApiClientError
          ? err.message
          : "Permintaan belum dapat diproses. Silakan coba lagi.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-back alias-modal-back" role="presentation">
      <div
        className="modal alias-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="alias-onboarding-title"
        aria-describedby="alias-onboarding-desc"
      >
        <div className="alias-modal-icon" aria-hidden="true">
          <ShieldCheck size={22} />
        </div>
        <h2 id="alias-onboarding-title">Atur nama samaran untuk chat</h2>
        <p id="alias-onboarding-desc" className="help">
          Untuk menjaga privasimu, gunakan nama samaran agar nama asli tidak
          ditampilkan saat berkonsultasi dengan petugas di ruang chat. Kamu dapat
          mengubahnya kapan saja di halaman Profil.
        </p>

        <form className="stack" onSubmit={handleSave}>
          <label className="field">
            <span className="label">
              Nama samaran <em className="opt">2–50 karakter</em>
            </span>
            <input
              ref={inputRef}
              type="text"
              required
              minLength={2}
              maxLength={50}
              disabled={busy}
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              placeholder="Contoh: Melati Senja"
            />
          </label>

          {error && (
            <p className="alert" role="alert" style={{ marginBottom: 0 }}>
              {error}
            </p>
          )}

          <div className="alias-modal-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "Menyimpan…" : "Simpan nama samaran"}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy}
              onClick={() => void handleSkip()}
            >
              Lewati untuk sekarang
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Notifikasi & Pengingat Alias
export function AliasStatusNotice({
  user,
  savedAlias,
  onDismissSaved,
}: {
  user: CurrentUser;
  savedAlias: string | null;
  onDismissSaved: () => void;
}) {
  const reminderKey = buildReminderSessionKey(user);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!reminderKey || typeof window === "undefined") {
      setDismissed(false);
      return;
    }
    try {
      setDismissed(window.sessionStorage.getItem(reminderKey) === "1");
    } catch {
      setDismissed(false);
    }
  }, [reminderKey]);

  if (savedAlias) {
    return (
      <div
        className="alias-notice-banner alias-notice-success"
        role="status"
        aria-live="polite"
      >
        <div className="alias-notice-copy">
          <CheckCircle2 size={20} aria-hidden />
          <div>
            <strong>Nama samaran berhasil dibuat</strong>
            <p>
              Nama samaran <b>{savedAlias}</b> akan digunakan saat kamu
              melakukan chat dengan petugas.
            </p>
          </div>
        </div>
        <div className="alias-notice-actions">
          <button
            type="button"
            className="alias-notice-close"
            onClick={onDismissSaved}
            aria-label="Tutup pemberitahuan nama samaran"
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      </div>
    );
  }

  const showSkippedReminder =
    user.live &&
    user.role === "reporter" &&
    user.aliasOnboardingStatus === "skipped" &&
    !user.chatAlias &&
    !dismissed;

  if (!showSkippedReminder) {
    return null;
  }

  function handleDismissReminder() {
    setDismissed(true);
    if (reminderKey && typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem(reminderKey, "1");
      } catch {
      }
    }
  }

  return (
    <div
      className="alias-notice-banner alias-notice-warn"
      role="status"
      aria-live="polite"
    >
      <div className="alias-notice-copy">
        <AlertTriangle size={20} aria-hidden />
        <div>
          <strong>Nama samaran belum dibuat</strong>
          <p>
            Saat ini nama asli Anda digunakan saat chat dengan petugas. Atur
            nama samaran untuk privasi tambahan.
          </p>
        </div>
      </div>
      <div className="alias-notice-actions">
        <Link href="/user/profile" className="btn btn-outline btn-sm">
          Atur di Profil
        </Link>
        <button
          type="button"
          className="alias-notice-close"
          onClick={handleDismissReminder}
          aria-label="Tutup pengingat nama samaran"
        >
          <X size={16} aria-hidden />
        </button>
      </div>
    </div>
  );
}
