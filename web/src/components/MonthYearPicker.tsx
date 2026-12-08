// web/src/components/MonthYearPicker.tsx
import React, { useEffect, useRef, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { formatMonthLabel, getCurrentMonthString } from '@shared/utils/financeMath';

interface MonthYearPickerProps {
  selectedMonth: string; // 'YYYY-MM'
  onChange: (month: string) => void;
  className?: string;
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr',
  'May', 'Jun', 'Jul', 'Aug',
  'Sep', 'Oct', 'Nov', 'Dec',
];

export const MonthYearPicker: React.FC<MonthYearPickerProps> = ({
  selectedMonth,
  onChange,
  className = '',
}) => {
  const currentMonth = getCurrentMonthString();
  const [open, setOpen] = useState(false);
  const [selYear, selMonthNum] = selectedMonth.split('-').map(Number);
  const effectiveSelYear = selYear || new Date().getFullYear();
  const [yearOverride, setYearOverride] = useState<{ forSelYear: number; year: number } | null>(null);
  const pickerYear =
    yearOverride && yearOverride.forSelYear === effectiveSelYear
      ? yearOverride.year
      : effectiveSelYear;
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const shiftMonth = (delta: number) => {
    const d = new Date(selYear, (selMonthNum || 1) - 1 + delta, 1);
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    onChange(next);
  };

  const formattedLabel = formatMonthLabel(selectedMonth, 'long');
  const isDifferentFromCurrent = selectedMonth !== currentMonth;

  return (
    <div ref={containerRef} className={`relative flex flex-wrap items-center justify-end gap-2 ${className}`}>
      {/* Return to Current Month quick button — placed LEFT of calendar so calendar button never shifts */}
      {isDifferentFromCurrent ? (
        <button
          type="button"
          onClick={() => {
            onChange(currentMonth);
            setOpen(false);
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold btn-soft-accent transition cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Current Month</span>
        </button>
      ) : null}

      {/* Capsule Month-Year Selector */}
      <div className="inline-flex items-center gap-1 bg-[var(--surface)] border border-[var(--border)] rounded-2xl px-1.5 py-1 shadow-xs">
        <button
          type="button"
          onClick={() => shiftMonth(-1)}
          aria-label="Previous month"
          className="p-1.5 rounded-xl text-[var(--accent)] hover:bg-[var(--surface-elevated)] transition cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            setYearOverride(null);
            setOpen((v) => !v);
          }}
          aria-expanded={open}
          title="Choose month and year"
          className="flex items-center gap-2 px-3 py-1 rounded-xl text-sm font-bold text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] transition cursor-pointer min-w-[165px] justify-center"
        >
          <Calendar className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>{formattedLabel}</span>
        </button>

        <button
          type="button"
          onClick={() => shiftMonth(1)}
          aria-label="Next month"
          className="p-1.5 rounded-xl text-[var(--accent)] hover:bg-[var(--surface-elevated)] transition cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Popover Calendar Grid */}
      {open ? (
        <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 z-40 w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-[var(--surface)] border border-[var(--border)] shadow-2xl p-3.5">
          {/* Year Header */}
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setYearOverride({ forSelYear: effectiveSelYear, year: pickerYear - 1 })}
              className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] text-[var(--text-secondary)] cursor-pointer"
              aria-label="Previous year"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-extrabold tracking-tight tabular-nums text-[var(--text-primary)]">
              {pickerYear}
            </span>
            <button
              type="button"
              onClick={() => setYearOverride({ forSelYear: effectiveSelYear, year: pickerYear + 1 })}
              className="p-1.5 rounded-lg hover:bg-[var(--surface-elevated)] text-[var(--text-secondary)] cursor-pointer"
              aria-label="Next year"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* 12-Month Grid */}
          <div className="grid grid-cols-3 gap-1.5">
            {SHORT_MONTHS.map((label, idx) => {
              const monthVal = `${pickerYear}-${String(idx + 1).padStart(2, '0')}`;
              const isSelected = monthVal === selectedMonth;
              const isRealCurrent = monthVal === currentMonth;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => {
                    onChange(monthVal);
                    setOpen(false);
                  }}
                  className={`relative py-2 px-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
                    isSelected
                      ? 'btn-primary shadow-sm'
                      : isRealCurrent
                      ? 'bg-[var(--accent-muted)] text-[var(--on-accent-muted)] font-bold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                  {isRealCurrent && !isSelected ? (
                    <span
                      className="absolute top-1 right-1.5 w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--accent)' }}
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          {selectedMonth !== currentMonth ? (
            <button
              type="button"
              onClick={() => {
                onChange(currentMonth);
                setOpen(false);
              }}
              className="mt-3 w-full py-2 rounded-xl text-xs font-semibold btn-soft-accent transition cursor-pointer"
            >
              Jump to {formatMonthLabel(currentMonth, 'long')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
};
