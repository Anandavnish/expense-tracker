// src/utils/transactionSort.ts
import type { Transaction } from '../types/database';

/**
 * Normalizes a time string (e.g. "8:46 PM", "14:32:05", "09:15") to 24-hour "HH:MM:SS".
 * Returns null if the input cannot be parsed as a valid wall-clock time.
 */
export function normalizeTimeTo24h(rawTime: string | null | undefined): string | null {
  if (!rawTime) return null;
  const trimmed = rawTime.trim();
  if (!trimmed) return null;

  // 12-hour format with AM/PM: "8:46 PM", "08:46:12 am", "9:15 p.m."
  const ampmMatch = trimmed.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (ampmMatch) {
    let hour = parseInt(ampmMatch[1], 10);
    const minute = parseInt(ampmMatch[2], 10);
    const second = ampmMatch[3] ? parseInt(ampmMatch[3], 10) : 0;
    const meridiem = ampmMatch[4].replace(/\./g, '').toLowerCase();

    if (hour < 1 || hour > 12 || minute < 0 || minute > 59 || second < 0 || second > 59) {
      return null;
    }
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;

    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  }

  // 24-hour format: "14:32:05" or "20:46"
  const h24Match = trimmed.match(/\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b/);
  if (h24Match) {
    const hour = parseInt(h24Match[1], 10);
    const minute = parseInt(h24Match[2], 10);
    const second = h24Match[3] ? parseInt(h24Match[3], 10) : 0;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
  }

  return null;
}

function parseTimeSeconds(timeStr: string | null | undefined): number | null {
  const norm = normalizeTimeTo24h(timeStr);
  if (!norm) return null;
  const [h, m, s] = norm.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

/**
 * Returns the effective time-of-day in seconds [0, 86399] for a transaction:
 * prefers the extracted receipt/message time (`transaction_time`),
 * falling back to the local time of `created_at` (entry time).
 */
export function getTransactionEffectiveTimeSeconds(tx: Transaction): number {
  const explicitSeconds = parseTimeSeconds(tx.transaction_time);
  if (explicitSeconds !== null) {
    return explicitSeconds;
  }

  if (tx.created_at) {
    const created = new Date(tx.created_at);
    if (!isNaN(created.getTime())) {
      return created.getHours() * 3600 + created.getMinutes() * 60 + created.getSeconds();
    }
  }

  return 0;
}

/**
 * Comparator that orders transactions newest-to-oldest:
 * 1. Date descending (YYYY-MM-DD)
 * 2. Effective time descending (receipt/message time if available, else entry time from created_at)
 * 3. created_at timestamp descending as tie-breaker
 */
export function compareTransactionsNewestFirst(a: Transaction, b: Transaction): number {
  const dateA = a.date || '';
  const dateB = b.date || '';
  if (dateA !== dateB) {
    return dateB.localeCompare(dateA);
  }

  const timeA = getTransactionEffectiveTimeSeconds(a);
  const timeB = getTransactionEffectiveTimeSeconds(b);
  if (timeA !== timeB) {
    return timeB - timeA;
  }

  const createdA = a.created_at ? new Date(a.created_at).getTime() : 0;
  const createdB = b.created_at ? new Date(b.created_at).getTime() : 0;
  const safeA = isNaN(createdA) ? 0 : createdA;
  const safeB = isNaN(createdB) ? 0 : createdB;
  return safeB - safeA;
}

/**
 * Returns a new array of transactions sorted newest-to-oldest.
 */
export function sortTransactionsNewestFirst(transactions: Transaction[]): Transaction[] {
  return [...transactions].sort(compareTransactionsNewestFirst);
}

/**
 * Formats a transaction's effective time (receipt/message time if present, else entry time)
 * into a compact 12-hour string like "8:46 PM".
 */
export function formatTransactionDisplayTime(tx: Transaction): string | null {
  const norm = normalizeTimeTo24h(tx.transaction_time);
  let hours: number | null = null;
  let minutes: number | null = null;

  if (norm) {
    const parts = norm.split(':').map(Number);
    hours = parts[0];
    minutes = parts[1];
  } else if (tx.created_at) {
    const created = new Date(tx.created_at);
    if (!isNaN(created.getTime())) {
      hours = created.getHours();
      minutes = created.getMinutes();
    }
  }

  if (hours === null || minutes === null) return null;

  const period = hours >= 12 ? 'PM' : 'AM';
  const h12 = hours % 12 || 12;
  return `${h12}:${String(minutes).padStart(2, '0')} ${period}`;
}
