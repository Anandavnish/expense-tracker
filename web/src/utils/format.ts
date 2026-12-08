// web/src/utils/format.ts
import type { Transaction, Account } from '@shared/types/database';
import { getAccountDisplay } from '@shared/constants/bankPresets';

export const formatCurrency = (amount: number): string => {
  const num = Number(amount || 0);
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${num < 0 ? '-' : ''}₹${formatted}`;
};

export const exportTransactionsCsv = (
  transactions: Transaction[],
  accounts: Account[],
  filename = 'transactions.csv'
) => {
  const accMap = new Map(accounts.map((a) => [a.id, getAccountDisplay(a).title]));
  const headers = ['Date', 'Time', 'Type', 'Category', 'Amount', 'Account', 'Note', 'Source'];
  const rows = transactions.map((t) => [
    t.date,
    t.transaction_time || '',
    t.type,
    t.category,
    String(t.amount),
    t.paid_by_friend ? `Paid by ${t.friend_name || 'Friend'}` : accMap.get(t.account_id || '') || '',
    (t.note || '').replace(/"/g, '""'),
    t.source,
  ]);
  const csv = [headers, ...rows]
    .map((r) => r.map((cell) => `"${cell}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};
