"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { CustomSelect } from "@/components/custom-select";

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

const WEEKDAYS_ID = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"] as const;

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
  const [viewYear, setViewYear] = useState(() => parsed?.year ?? now.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => parsed?.month ?? now.getMonth());

  const yearOptions = useMemo(() => {
    const currentYear = now.getFullYear();
    const minYear = Math.min(currentYear - 15, parsed?.year ?? currentYear);
    const maxYear = Math.max(currentYear + 1, parsed?.year ?? currentYear);
    const list: Array<{ value: string; label: string }> = [];
    for (let y = maxYear; y >= minYear; y -= 1) {
      list.push({ value: String(y), label: String(y) });
    }
    return list;
  }, [now, parsed?.year]);

  const monthOptions = useMemo(
    () => MONTHS_ID.map((label, idx) => ({ value: String(idx), label })),
    [],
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
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const openPicker = () => {
    if (disabled) return;
    if (parsed) {
      setViewYear(parsed.year);
      setViewMonth(parsed.month);
    } else {
      const today = new Date();
      setViewYear(today.getFullYear());
      setViewMonth(today.getMonth());
    }
    setOpen(true);
  };

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();

  const cells: Array<number | null> = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) cells.push(d);

  const activeHour = parsed ? parsed.hour : now.getHours();
  const activeMinute = parsed ? parsed.minute : now.getMinutes();

  const selectDay = (day: number) => {
    onChange(formatDateTimeLocal(viewYear, viewMonth, day, activeHour, activeMinute));
  };

  const updateTime = (hour: number, minute: number) => {
    const baseYear = parsed?.year ?? viewYear;
    const baseMonth = parsed?.month ?? viewMonth;
    const baseDay = parsed?.day ?? Math.min(now.getDate(), new Date(baseYear, baseMonth + 1, 0).getDate());
    onChange(formatDateTimeLocal(baseYear, baseMonth, baseDay, hour, minute));
  };

  const displayValue = formatDisplay(value);
  const todayY = now.getFullYear();
  const todayM = now.getMonth();
  const todayD = now.getDate();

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
          <div className="cdt-head">
            <button
              type="button"
              className="cdt-nav-btn"
              onClick={() => shiftMonth(-1)}
              aria-label="Bulan sebelumnya"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <div className="cdt-month-year">
              <CustomSelect
                className="cs-compact"
                value={String(viewMonth)}
                onChange={(v) => setViewMonth(Number(v))}
                options={monthOptions}
                ariaLabel="Pilih bulan"
              />
              <CustomSelect
                className="cs-compact cdt-year-select"
                value={String(viewYear)}
                onChange={(v) => setViewYear(Number(v))}
                options={yearOptions}
                ariaLabel="Pilih tahun"
              />
            </div>
            <button
              type="button"
              className="cdt-nav-btn"
              onClick={() => shiftMonth(1)}
              aria-label="Bulan berikutnya"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="cdt-weekdays" aria-hidden="true">
            {WEEKDAYS_ID.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          <div className="cdt-grid" role="grid" aria-label={`${MONTHS_ID[viewMonth]} ${viewYear}`}>
            {cells.map((day, idx) => {
              if (day === null) {
                return <span key={`empty-${idx}`} className="cdt-day-empty" aria-hidden="true" />;
              }
              const isSelected =
                parsed?.year === viewYear && parsed?.month === viewMonth && parsed?.day === day;
              const isToday = todayY === viewYear && todayM === viewMonth && todayD === day;
              return (
                <button
                  key={day}
                  type="button"
                  className={`cdt-day ${isSelected ? "is-selected" : ""} ${isToday ? "is-today" : ""}`}
                  aria-pressed={isSelected}
                  onClick={() => selectDay(day)}
                >
                  {day}
                </button>
              );
            })}
          </div>

          <div className="cdt-time-row">
            <span className="cdt-time-label">Waktu</span>
            <div className="cdt-time-selects">
              <CustomSelect
                className="cs-compact cdt-time-select"
                value={pad2(activeHour)}
                onChange={(v) => updateTime(Number(v), activeMinute)}
                options={HOUR_OPTIONS}
                ariaLabel="Pilih jam"
              />
              <span className="cdt-time-sep" aria-hidden="true">:</span>
              <CustomSelect
                className="cs-compact cdt-time-select"
                value={pad2(activeMinute)}
                onChange={(v) => updateTime(activeHour, Number(v))}
                options={MINUTE_OPTIONS}
                ariaLabel="Pilih menit"
              />
            </div>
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
              onClick={() => setOpen(false)}
            >
              Selesai
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
