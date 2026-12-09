"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronDown } from "lucide-react";

const ITEM_HEIGHT = 40;

const MONTHS_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

const MONTHS_SHORT_ID = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
] as const;

const WEEKDAYS_SHORT_ID = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"] as const;

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => {
  const v = String(i).padStart(2, "0");
  return { value: v, label: v };
});

const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => {
  const v = String(i).padStart(2, "0");
  return { value: v, label: v };
});

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function dateKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month + 1)}-${pad2(day)}`;
}

function parseDateKey(key: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) };
}

function parseDateTimeLocal(value: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (month < 0 || month > 11 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return { year, month, day, hour, minute };
}

function formatDateTimeLocal(y: number, m: number, d: number, h: number, min: number): string {
  return `${y}-${pad2(m + 1)}-${pad2(d)}T${pad2(h)}:${pad2(min)}`;
}

function formatDisplay(value: string): string {
  const parsed = parseDateTimeLocal(value);
  if (!parsed) return "";
  return `${parsed.day} ${MONTHS_SHORT_ID[parsed.month]} ${parsed.year}, ${pad2(parsed.hour)}.${pad2(parsed.minute)}`;
}

interface WheelOption {
  value: string;
  label: string;
}

interface WheelColumnProps {
  options: readonly WheelOption[];
  value: string;
  onChange: (value: string) => void;
  onActiveClick?: () => void;
  ariaLabel: string;
  align?: "left" | "center" | "right";
  showActiveCaret?: boolean;
}

function WheelColumn({
  options,
  value,
  onChange,
  onActiveClick,
  ariaLabel,
  align = "center",
  showActiveCaret = false,
}: WheelColumnProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCommittedRef = useRef<string | null>(null);
  const isAnimatingClickRef = useRef(false);

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  // Sinkronkan posisi scroll hanya saat mount atau saat nilai berubah dari luar (bukan dari scroll kolom ini sendiri)
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (lastCommittedRef.current === value) {
      return;
    }
    const targetTop = selectedIndex * ITEM_HEIGHT;
    lastCommittedRef.current = value;
    el.scrollTop = targetTop;
  }, [selectedIndex, value, options.length]);

  useEffect(() => {
    return () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    };
  }, []);

  const commitFromScroll = useCallback(() => {
    const el = listRef.current;
    if (!el || !options.length || isAnimatingClickRef.current) return;
    const idx = Math.min(
      options.length - 1,
      Math.max(0, Math.round(el.scrollTop / ITEM_HEIGHT)),
    );
    const next = options[idx];
    if (next && next.value !== value) {
      lastCommittedRef.current = next.value;
      onChange(next.value);
    }
  }, [onChange, options, value]);

  const handleScroll = useCallback(() => {
    if (isAnimatingClickRef.current) return;
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(commitFromScroll, 120);
  }, [commitFromScroll]);

  const handleItemClick = (opt: WheelOption, idx: number) => {
    if (opt.value === value) {
      onActiveClick?.();
      return;
    }
    const el = listRef.current;
    lastCommittedRef.current = opt.value;
    onChange(opt.value);
    if (el) {
      isAnimatingClickRef.current = true;
      el.scrollTo({ top: idx * ITEM_HEIGHT, behavior: "smooth" });
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(() => {
        isAnimatingClickRef.current = false;
      }, 320);
    }
  };

  return (
    <div
      ref={listRef}
      className={`cdt-wheel-col align-${align}`}
      role="listbox"
      aria-label={ariaLabel}
      onScroll={handleScroll}
    >
      <div className="cdt-wheel-spacer" aria-hidden="true" />
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="option"
            aria-selected={active}
            className={`cdt-wheel-item ${active ? "is-active" : ""} ${active && onActiveClick ? "is-clickable" : ""}`}
            onClick={() => handleItemClick(opt, idx)}
          >
            <span>{opt.label}</span>
            {active && showActiveCaret && (
              <ChevronDown className="cdt-active-caret" size={14} aria-hidden="true" />
            )}
          </button>
        );
      })}
      <div className="cdt-wheel-spacer" aria-hidden="true" />
    </div>
  );
}

interface DraftDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface CustomDateTimePickerProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}

export function CustomDateTimePicker({
  id,
  value,
  onChange,
  placeholder = "Pilih tanggal dan waktu",
  disabled = false,
}: CustomDateTimePickerProps) {
  const autoId = useId();
  const triggerId = id ?? `cdt-${autoId}`;
  const rootRef = useRef<HTMLDivElement>(null);

  const now = useMemo(() => new Date(), []);
  const parsed = useMemo(() => parseDateTimeLocal(value), [value]);

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"main" | "detail">("main");
  const [draft, setDraft] = useState<DraftDateTime>(() => ({
    year: parsed?.year ?? now.getFullYear(),
    month: parsed?.month ?? now.getMonth(),
    day: parsed?.day ?? now.getDate(),
    hour: parsed?.hour ?? now.getHours(),
    minute: parsed?.minute ?? now.getMinutes(),
  }));
  const draftRef = useRef<DraftDateTime>(draft);
  draftRef.current = draft;

  const [anchorKey, setAnchorKey] = useState(() =>
    dateKey(
      parsed?.year ?? now.getFullYear(),
      parsed?.month ?? now.getMonth(),
      parsed?.day ?? now.getDate(),
    ),
  );

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (mode === "detail") {
          setMode("main");
        } else {
          setOpen(false);
        }
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, mode]);

  const openPicker = () => {
    if (disabled) return;
    const base: DraftDateTime = parsed ?? {
      year: new Date().getFullYear(),
      month: new Date().getMonth(),
      day: new Date().getDate(),
      hour: new Date().getHours(),
      minute: new Date().getMinutes(),
    };
    draftRef.current = base;
    setDraft(base);
    setAnchorKey(dateKey(base.year, base.month, base.day));
    setMode("main");
    setOpen(true);
  };

  const updateDraft = useCallback(
    (updater: (prev: DraftDateTime) => DraftDateTime) => {
      const next = updater(draftRef.current);
      draftRef.current = next;
      setDraft(next);
      onChange(formatDateTimeLocal(next.year, next.month, next.day, next.hour, next.minute));
    },
    [onChange],
  );

  const todayKey = dateKey(now.getFullYear(), now.getMonth(), now.getDate());
  const currentYear = now.getFullYear();

  const mainDateOptions = useMemo<WheelOption[]>(() => {
    const anchor = parseDateKey(anchorKey) ?? {
      year: currentYear,
      month: now.getMonth(),
      day: now.getDate(),
    };
    const baseDate = new Date(anchor.year, anchor.month, anchor.day);
    const list: WheelOption[] = [];
    for (let offset = -30; offset <= 30; offset += 1) {
      const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + offset);
      const y = d.getFullYear();
      const m = d.getMonth();
      const day = d.getDate();
      const k = dateKey(y, m, day);
      let label: string;
      if (k === todayKey) {
        label = "Hari ini";
      } else if (y !== currentYear) {
        label = `${day} ${MONTHS_SHORT_ID[m]} ${y}`;
      } else {
        label = `${WEEKDAYS_SHORT_ID[d.getDay()]}, ${day} ${MONTHS_SHORT_ID[m]}`;
      }
      list.push({ value: k, label });
    }
    return list;
  }, [anchorKey, currentYear, now, todayKey]);

  const daysInDraftMonth = new Date(draft.year, draft.month + 1, 0).getDate();

  const dayOptions = useMemo<WheelOption[]>(
    () =>
      Array.from({ length: daysInDraftMonth }, (_, i) => {
        const d = i + 1;
        return { value: String(d), label: pad2(d) };
      }),
    [daysInDraftMonth],
  );

  const monthOptions = useMemo<WheelOption[]>(
    () => MONTHS_ID.map((label, idx) => ({ value: String(idx), label })),
    [],
  );

  const yearOptions = useMemo<WheelOption[]>(() => {
    const minYear = Math.min(currentYear - 25, draft.year);
    const maxYear = Math.max(currentYear + 1, draft.year);
    const list: WheelOption[] = [];
    for (let y = maxYear; y >= minYear; y -= 1) {
      list.push({ value: String(y), label: String(y) });
    }
    return list;
  }, [currentYear, draft.year]);

  const activeDateKey = dateKey(draft.year, draft.month, draft.day);
  const displayValue = formatDisplay(value);

  const handleMainDateChange = useCallback(
    (key: string) => {
      const d = parseDateKey(key);
      if (!d) return;
      updateDraft((prev) => ({ ...prev, year: d.year, month: d.month, day: d.day }));
    },
    [updateDraft],
  );

  const handleDetailChange = useCallback(
    (partial: { year?: number; month?: number; day?: number }) => {
      updateDraft((prev) => {
        const nextYear = partial.year ?? prev.year;
        const nextMonth = partial.month ?? prev.month;
        const maxDay = new Date(nextYear, nextMonth + 1, 0).getDate();
        const nextDay = Math.min(partial.day ?? prev.day, maxDay);
        return { ...prev, year: nextYear, month: nextMonth, day: nextDay };
      });
    },
    [updateDraft],
  );

  const returnToMainMode = () => {
    setAnchorKey(dateKey(draftRef.current.year, draftRef.current.month, draftRef.current.day));
    setMode("main");
  };

  return (
    <div ref={rootRef} className={`cs-wrap ${open ? "open" : ""}`}>
      <button
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`cs-trigger ${displayValue ? "" : "is-placeholder"}`}
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <span className="cs-value">{displayValue || placeholder}</span>
        <ChevronDown className="cs-chevron" size={18} aria-hidden="true" />
      </button>

      {open && (
        <div className="cs-menu cdt-menu" role="dialog" aria-label="Pilih tanggal dan waktu">
          {mode === "main" ? (
            <>
              <div className="cdt-wheel-head">
                <span>Tanggal</span>
                <span>Jam</span>
                <span>Menit</span>
              </div>
              <div className="cdt-wheel-stage cdt-wheel-main">
                <div className="cdt-wheel-highlight" aria-hidden="true" />
                <WheelColumn
                  options={mainDateOptions}
                  value={activeDateKey}
                  onChange={handleMainDateChange}
                  onActiveClick={() => setMode("detail")}
                  ariaLabel="Pilih tanggal (ketuk tanggal aktif untuk pilih bulan dan tahun)"
                  align="left"
                  showActiveCaret
                />
                <WheelColumn
                  options={HOUR_OPTIONS}
                  value={pad2(draft.hour)}
                  onChange={(h) => updateDraft((prev) => ({ ...prev, hour: Number(h) }))}
                  ariaLabel="Pilih jam"
                />
                <WheelColumn
                  options={MINUTE_OPTIONS}
                  value={pad2(draft.minute)}
                  onChange={(m) => updateDraft((prev) => ({ ...prev, minute: Number(m) }))}
                  ariaLabel="Pilih menit"
                />
              </div>
              <p className="cdt-wheel-hint">
                Ketuk tanggal yang terpilih di tengah untuk memilih bulan &amp; tahun lain.
              </p>
              <div className="cdt-foot">
                <button
                  type="button"
                  className="cdt-clear-btn"
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  Kosongkan
                </button>
                <button
                  type="button"
                  className="cdt-done-btn"
                  onClick={() => {
                    if (!value) updateDraft((prev) => prev);
                    setOpen(false);
                  }}
                >
                  Selesai
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="cdt-detail-bar">
                <button
                  type="button"
                  className="cdt-back-btn"
                  onClick={returnToMainMode}
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>Kembali ke waktu</span>
                </button>
              </div>
              <div className="cdt-wheel-head cdt-wheel-head-detail">
                <span>Tgl</span>
                <span>Bulan</span>
                <span>Tahun</span>
              </div>
              <div className="cdt-wheel-stage cdt-wheel-detail">
                <div className="cdt-wheel-highlight" aria-hidden="true" />
                <WheelColumn
                  options={dayOptions}
                  value={String(draft.day)}
                  onChange={(d) => handleDetailChange({ day: Number(d) })}
                  ariaLabel="Pilih tanggal"
                />
                <WheelColumn
                  options={monthOptions}
                  value={String(draft.month)}
                  onChange={(m) => handleDetailChange({ month: Number(m) })}
                  ariaLabel="Pilih bulan"
                />
                <WheelColumn
                  options={yearOptions}
                  value={String(draft.year)}
                  onChange={(y) => handleDetailChange({ year: Number(y) })}
                  ariaLabel="Pilih tahun"
                />
              </div>
              <div className="cdt-foot">
                <button
                  type="button"
                  className="cdt-clear-btn"
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                >
                  Kosongkan
                </button>
                <button
                  type="button"
                  className="cdt-done-btn"
                  onClick={returnToMainMode}
                >
                  Atur waktu
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
