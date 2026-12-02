"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Clock } from "lucide-react";
import { reportMeaningfulActivity } from "@/lib/api-client";
import { withBasePath } from "@/lib/base-path";
import {
  refreshServerSession,
  updateSessionIdleFromActivity,
  type CurrentUser,
} from "@/lib/use-current-user";

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function computeSecondsLeft(user: CurrentUser, nowMs: number): number | null {
  if (
    !user.live ||
    user.authSource !== "mysuka" ||
    user.remainingIdleSeconds === null
  ) {
    return null;
  }
  const elapsedSeconds = Math.max(
    0,
    Math.floor((nowMs - (user.syncedAtMs || nowMs)) / 1000),
  );
  return Math.max(0, user.remainingIdleSeconds - elapsedSeconds);
}

export function IdleWarningBanner({ user }: { user: CurrentUser }) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(() =>
    computeSecondsLeft(user, Date.now()),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkedExpiry, setCheckedExpiry] = useState(false);
  const [expiryCheckFailed, setExpiryCheckFailed] = useState(false);

  useEffect(() => {
    setCheckedExpiry(false);
    setExpiryCheckFailed(false);
    setSecondsLeft(computeSecondsLeft(user, Date.now()));
    if (
      !user.live ||
      user.authSource !== "mysuka" ||
      user.remainingIdleSeconds === null
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      const next = computeSecondsLeft(user, Date.now());
      setSecondsLeft(next);
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    user.live,
    user.authSource,
    user.remainingIdleSeconds,
    user.syncedAtMs,
    user.expiresAt,
  ]);

  useEffect(() => {
    if (
      secondsLeft === 0 &&
      !checkedExpiry &&
      user.live &&
      user.authSource === "mysuka"
    ) {
      setCheckedExpiry(true);
      void refreshServerSession({
        silent: true,
        fallbackExpiredReason: "session_idle_expired",
      }).then((info) => {
        if (!info) {
          setExpiryCheckFailed(true);
        }
      });
    }
  }, [secondsLeft, checkedExpiry, user.live, user.authSource]);

  if (
    !user.live ||
    user.authSource !== "mysuka" ||
    secondsLeft === null ||
    secondsLeft > user.warningBeforeSeconds
  ) {
    return null;
  }

  if (secondsLeft === 0) {
    return (
      <div
        className="idle-warning-banner"
        role="alertdialog"
        aria-live="assertive"
        aria-label="Sesi berakhir karena tidak aktif"
      >
        <div className="idle-warning-copy">
          <Clock size={20} aria-hidden />
          <div>
            <strong>
              {expiryCheckFailed
                ? "Sesi My-SUKA Anda telah berakhir"
                : "Sesi berakhir — memeriksa status sesi…"}
            </strong>
            <p>
              {expiryCheckFailed
                ? "Batas waktu tidak aktif telah tercapai. Silakan masuk kembali melalui portal My-SUKA."
                : "Mengakhiri sesi lokal dan mengarahkan Anda ke halaman masuk…"}
            </p>
          </div>
        </div>
        {expiryCheckFailed && (
          <div className="idle-warning-actions">
            <a
              href={withBasePath("/login?sso_error=session_idle_expired")}
              className="btn btn-primary btn-sm"
            >
              Masuk kembali
            </a>
            <a
              href={user.portalDashboardUrl}
              className="btn btn-outline btn-sm"
            >
              <ArrowLeft size={16} aria-hidden /> Kembali ke My-SUKA
            </a>
          </div>
        )}
      </div>
    );
  }

  async function handleExtendSession() {
    setBusy(true);
    setError("");
    try {
      const updated = await reportMeaningfulActivity();
      updateSessionIdleFromActivity(updated);
    } catch {
      setError("Gagal memperbarui sesi. Silakan muat ulang atau masuk kembali.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="idle-warning-banner"
      role="alertdialog"
      aria-live="assertive"
      aria-label="Peringatan batas waktu tidak aktif"
    >
      <div className="idle-warning-copy">
        <Clock size={20} aria-hidden />
        <div>
          <strong>
            Sesi My-SUKA akan berakhir dalam {formatCountdown(secondsLeft)}
          </strong>
          <p>
            Tidak ada aktivitas tercatat menjelang batas waktu 30 menit. Klik
            Lanjutkan Sesi agar tetap masuk.
          </p>
          {error && <p className="error-text">{error}</p>}
        </div>
      </div>
      <div className="idle-warning-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => void handleExtendSession()}
          disabled={busy}
        >
          {busy ? "Memproses…" : "Lanjutkan Sesi"}
        </button>
        <a
          href={user.portalDashboardUrl}
          className="btn btn-outline btn-sm"
        >
          <ArrowLeft size={16} aria-hidden /> Kembali ke My-SUKA
        </a>
      </div>
    </div>
  );
}
