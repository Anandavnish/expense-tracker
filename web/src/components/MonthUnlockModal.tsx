// web/src/components/MonthUnlockModal.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Lock, ShieldCheck, RefreshCw, Unlock, X } from 'lucide-react';
import { getMonthLockStatus, useFinanceStore } from '../store/financeStore';
import { formatMonthLabel } from '@shared/utils/financeMath';

interface MonthUnlockModalProps {
  isOpen: boolean;
  month: string;
  onClose: () => void;
  onUnlockSuccess?: () => void;
}

const generateRandom4DigitCode = () => String(Math.floor(1000 + Math.random() * 9000));

export const MonthUnlockModal: React.FC<MonthUnlockModalProps> = ({
  isOpen,
  month,
  onClose,
  onUnlockSuccess,
}) => {
  if (!isOpen) return null;
  return <MonthUnlockDialog key={month} month={month} onClose={onClose} onUnlockSuccess={onUnlockSuccess} />;
};

const MonthUnlockDialog: React.FC<{
  month: string;
  onClose: () => void;
  onUnlockSuccess?: () => void;
}> = ({ month, onClose, onUnlockSuccess }) => {
  const { unlockMonth } = useFinanceStore();
  const lockStatus = useMemo(() => getMonthLockStatus(month), [month]);
  const monthLabel = useMemo(() => formatMonthLabel(month, 'long'), [month]);

  const [challengeCode, setChallengeCode] = useState(() => generateRandom4DigitCode());
  const [enteredCode, setEnteredCode] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleVerify = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (enteredCode === challengeCode) {
      unlockMonth(month, 30);
      onUnlockSuccess?.();
      onClose();
    } else {
      setErrorMessage('Incorrect 4-digit code. Please enter the code shown above.');
      setEnteredCode('');
    }
  };

  const handleCodeChange = (val: string) => {
    const clean = val.replace(/[^0-9]/g, '').slice(0, 4);
    setEnteredCode(clean);
    setErrorMessage(null);
    if (clean.length === 4) {
      if (clean === challengeCode) {
        unlockMonth(month, 30);
        onUnlockSuccess?.();
        onClose();
      } else {
        setErrorMessage('Incorrect 4-digit code. Please try again.');
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
              style={{
                backgroundColor: lockStatus.isFullyClosed ? 'var(--lent-muted)' : 'var(--accent-muted)',
                color: lockStatus.isFullyClosed ? 'var(--lent)' : 'var(--on-accent-muted)',
              }}
            >
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-[var(--text-primary)]">
                {lockStatus.isFullyClosed ? `${monthLabel} is Closed` : `Unlock ${monthLabel}`}
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                {lockStatus.isFullyClosed
                  ? `Closed on ${lockStatus.deadlineLabel}`
                  : `Editable until ${lockStatus.deadlineLabel}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-elevated)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {lockStatus.isFullyClosed ? (
          <>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              Past months become permanently closed after the 4th of the following month. Historical
              transactions, budgets, and categories remain locked to preserve authentic history.
            </p>
            <div className="p-3.5 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] flex items-center gap-2.5 text-xs text-[var(--text-secondary)]">
              <ShieldCheck className="w-5 h-5 text-[var(--accent)] shrink-0" />
              <span>Net worth, credit card dues, money sources, and historical categories are preserved.</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 rounded-xl text-xs font-semibold btn-primary cursor-pointer"
            >
              Understood
            </button>
          </>
        ) : (
          <form onSubmit={handleVerify} className="space-y-4">
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {monthLabel} is in view-only lock mode. Enter the 4-digit security code below to
              temporarily unlock editing for 30 minutes.
            </p>

            <div className="p-3.5 rounded-xl bg-[var(--surface-elevated)] border border-[var(--border)] flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wider">
                Security Code
              </span>
              <div className="flex items-center gap-2">
                <span className="text-lg font-extrabold tracking-[0.25em] tabular-nums text-[var(--text-primary)]">
                  {challengeCode}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setChallengeCode(generateRandom4DigitCode());
                    setEnteredCode('');
                    setErrorMessage(null);
                  }}
                  className="p-1.5 rounded-lg hover:bg-[var(--surface)] text-[var(--text-secondary)] cursor-pointer"
                  title="Generate new code"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div>
              <input
                type="text"
                inputMode="numeric"
                autoFocus
                value={enteredCode}
                onChange={(e) => handleCodeChange(e.target.value)}
                placeholder="Enter 4-digit code"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-center text-base font-bold tracking-[0.35em] outline-none focus:border-[var(--accent)]"
              />
              {errorMessage ? (
                <p className="text-xs text-[var(--lent)] mt-1.5">{errorMessage}</p>
              ) : null}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold border border-[var(--border)] text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold btn-primary cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5" /> Unlock for 30m
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
