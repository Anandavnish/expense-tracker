// web/src/store/offlineQueueStore.ts
import { create } from 'zustand';
import { supabase } from '../services/supabase';
import {
  insertAccountSafe,
  updateAccountSafe,
  insertTransactionSafe,
  updateTransactionSafe,
  isSchemaCapabilityMissing,
} from '@shared/utils/supabaseSync';
import type { Account } from '@shared/types/database';
import { getErrorMessage } from '../utils/errors';

export type OfflineEntity =
  | 'transaction'
  | 'account'
  | 'budget'
  | 'loan'
  | 'borrow'
  | 'cc_payment'
  | 'account_transfer'
  | 'loan_settlement';

export type OfflineAction = 'create' | 'update' | 'delete';

export interface OfflineQueueItem {
  id: string;
  userId: string;
  entity: OfflineEntity;
  action: OfflineAction;
  tempId?: string;
  targetId?: string;
  payload: Record<string, unknown>;
  createdAt: string;
  retryCount: number;
  lastError?: string | null;
}

const getQueueKey = (userId: string) => `@web_offline_queue_${userId || 'default'}_v1`;
const getTempMapKey = (userId: string) => `@web_offline_temp_map_${userId || 'default'}_v1`;

export const isNetworkError = (err: unknown): boolean => {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!err) return false;
  const errObj =
    typeof err === 'object'
      ? (err as { code?: unknown; message?: unknown; error_description?: unknown })
      : null;
  const code = String(errObj?.code || '');
  if (code.startsWith('23') || code.startsWith('42') || code.startsWith('PGRST')) {
    return false;
  }
  const msg = String(errObj?.message || errObj?.error_description || err || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('fetch failed') ||
    msg.includes('err_network') ||
    msg.includes('offline') ||
    msg.includes('timeout') ||
    msg.includes('load failed')
  );
};

export interface QueueFlushCallbacks {
  onTempIdResolved?: (
    entity: OfflineEntity,
    tempId: string,
    realRow: Record<string, unknown>
  ) => void;
  onSyncComplete?: (userId: string, syncedCount: number) => Promise<void> | void;
}

interface OfflineQueueState {
  queue: OfflineQueueItem[];
  tempIdMap: Record<string, string>;
  isOnline: boolean;
  isFlushing: boolean;
  lastFlushAt: string | null;
  lastSyncError: string | null;
  activeUserId: string | null;

  setOnline: (online: boolean) => void;
  loadQueue: (userId: string) => void;
  enqueue: (
    item: Omit<OfflineQueueItem, 'id' | 'createdAt' | 'retryCount' | 'lastError'>
  ) => void;
  flushQueue: (
    userId?: string,
    callbacks?: QueueFlushCallbacks
  ) => Promise<{ synced: number; remaining: number; error?: string }>;
  clearQueue: (userId?: string) => void;
}

const persistQueue = (
  userId: string,
  queue: OfflineQueueItem[],
  tempIdMap: Record<string, string>
) => {
  try {
    localStorage.setItem(getQueueKey(userId), JSON.stringify(queue));
    localStorage.setItem(getTempMapKey(userId), JSON.stringify(tempIdMap));
  } catch {
    // ignore quota errors
  }
};

const resolvePayloadIds = (
  payload: Record<string, unknown>,
  tempIdMap: Record<string, string>
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...payload };
  const idFields = [
    'account_id',
    'creditCardId',
    'fromAccountId',
    'toAccountId',
    'fromTxId',
    'toTxId',
    'linked_transaction_id',
    'loan_id',
    'id',
  ];
  for (const field of idFields) {
    const val = next[field];
    if (typeof val === 'string' && tempIdMap[val]) {
      next[field] = tempIdMap[val];
    }
  }
  return next;
};

const executeQueueItem = async (
  item: OfflineQueueItem,
  tempIdMap: Record<string, string>
): Promise<{ realRow?: Record<string, unknown>; realToRow?: Record<string, unknown> }> => {
  const resolvedTargetId =
    item.targetId && tempIdMap[item.targetId] ? tempIdMap[item.targetId] : item.targetId;
  const payload = resolvePayloadIds(item.payload, tempIdMap);

  switch (item.entity) {
    case 'account': {
      if (item.action === 'create') {
        const { data, error } = await insertAccountSafe(supabase, {
          user_id: String(payload.user_id),
          name: String(payload.name),
          type: payload.type as Account['type'],
          current_balance: Number(payload.current_balance),
          credit_limit: (payload.credit_limit as number | null | undefined) ?? null,
          billing_cycle_day: (payload.billing_cycle_day as number | null | undefined) ?? null,
          payment_due_day: (payload.payment_due_day as number | null | undefined) ?? null,
          current_statement_billed_due:
            (payload.current_statement_billed_due as number | null | undefined) ?? null,
          current_statement_date:
            (payload.current_statement_date as string | null | undefined) ?? null,
          bank_preset: (payload.bank_preset as string | null | undefined) ?? null,
          card_issuer: (payload.card_issuer as string | null | undefined) ?? null,
          custom_icon: (payload.custom_icon as string | null | undefined) ?? null,
          custom_color: (payload.custom_color as string | null | undefined) ?? null,
        });
        if (error) throw error;
        return { realRow: data as Record<string, unknown> };
      }
      if (item.action === 'update' && resolvedTargetId) {
        const { error } = await updateAccountSafe(
          supabase,
          resolvedTargetId,
          payload as Partial<Account>
        );
        if (error) throw error;
        return {};
      }
      if (item.action === 'delete' && resolvedTargetId) {
        const { error } = await supabase
          .from('accounts')
          .delete()
          .eq('id', resolvedTargetId);
        if (error) throw error;
        return {};
      }
      return {};
    }

    case 'transaction': {
      if (item.action === 'create') {
        const cleanFriend =
          payload.paid_by_friend && typeof payload.friend_name === 'string' && payload.friend_name.trim()
            ? payload.friend_name.trim()
            : 'Friend';
        let finalNote = (payload.note as string | null | undefined) ?? null;
        if (payload.paid_by_friend === true) {
          const prefix = `[Paid by ${cleanFriend}]`;
          finalNote = finalNote
            ? /^\[Paid by /i.test(finalNote)
              ? finalNote
              : `${prefix} ${finalNote}`
            : prefix;
        }
        const { data, error } = await insertTransactionSafe(supabase, {
          user_id: String(payload.user_id),
          account_id: (payload.account_id as string | null | undefined) ?? null,
          type: String(payload.type),
          amount: Number(payload.amount),
          category: String(payload.category),
          note: finalNote,
          date: String(payload.date),
          source: (payload.source as string | null | undefined) || 'manual',
          transaction_time: (payload.transaction_time as string | null | undefined) ?? null,
          paid_by_friend: payload.paid_by_friend === true ? true : undefined,
          friend_name: payload.paid_by_friend === true ? cleanFriend : undefined,
          exclude_from_spending: payload.exclude_from_spending === true ? true : undefined,
        });
        if (error) throw error;
        if (payload.paid_by_friend === true && data?.id && !isSchemaCapabilityMissing(supabase, 'loans')) {
          await supabase
            .from('loans')
            .insert({
              user_id: payload.user_id,
              person_name: cleanFriend,
              type: 'borrowed',
              principal: Number(payload.amount),
              date: payload.date,
              due_date: null,
              linked_transaction_id: data.id,
            })
            .then(() => {}, () => {});
        }
        return { realRow: data };
      }
      if (item.action === 'update' && resolvedTargetId) {
        const { error } = await updateTransactionSafe(supabase, resolvedTargetId, payload);
        if (error) throw error;
        return {};
      }
      if (item.action === 'delete' && resolvedTargetId) {
        await supabase
          .from('borrows')
          .delete()
          .eq('linked_transaction_id', resolvedTargetId);
        const { error } = await supabase
          .from('transactions')
          .delete()
          .eq('id', resolvedTargetId);
        if (error) throw error;
        return {};
      }
      return {};
    }

    case 'budget': {
      if (item.action === 'create' || item.action === 'update') {
        let q = supabase
          .from('budgets')
          .select('id')
          .eq('user_id', payload.user_id)
          .eq('month', payload.month);
        if (payload.category === null || payload.category === undefined) {
          q = q.is('category', null);
        } else {
          q = q.eq('category', payload.category);
        }
        const { data: existing } = await q.maybeSingle();

        if (existing?.id) {
          const { data, error } = await supabase
            .from('budgets')
            .update({ monthly_limit: payload.monthly_limit })
            .eq('id', existing.id)
            .select()
            .single();
          if (error) throw error;
          return { realRow: data };
        }
        const { data, error } = await supabase
          .from('budgets')
          .insert({
            user_id: payload.user_id,
            category: payload.category ?? null,
            monthly_limit: payload.monthly_limit,
            month: payload.month,
          })
          .select()
          .single();
        if (error) throw error;
        return { realRow: data };
      }
      if (item.action === 'delete') {
        let query = supabase.from('budgets').delete();
        if (resolvedTargetId && !resolvedTargetId.startsWith('temp_')) {
          query = query.eq('id', resolvedTargetId);
        } else if (payload.month && payload.userId) {
          query = query.eq('user_id', payload.userId).eq('month', payload.month);
          if (payload.category === null || payload.category === undefined) {
            query = query.is('category', null);
          } else {
            query = query.eq('category', payload.category);
          }
        }
        const { error } = await query;
        if (error) throw error;
        return {};
      }
      return {};
    }

    case 'loan': {
      if (item.action === 'create') {
        const { data, error } = await supabase.rpc('create_loan', {
          p_person_name: payload.person_name,
          p_type: payload.type,
          p_principal: payload.principal,
          p_date: payload.date,
          p_due_date: payload.due_date ?? null,
          p_account_id: payload.account_id ?? null,
        });
        if (error) throw error;
        return { realRow: data };
      }
      if (item.action === 'update' && resolvedTargetId) {
        const { data, error } = await supabase.rpc('update_loan', {
          p_loan_id: resolvedTargetId,
          p_person_name: payload.person_name ?? null,
          p_principal: payload.principal ?? null,
          p_date: payload.date ?? null,
          p_due_date: payload.due_date ?? null,
        });
        if (error) throw error;
        return { realRow: data };
      }
      if (item.action === 'delete' && resolvedTargetId) {
        const { error } = await supabase.rpc('delete_loan', {
          p_loan_id: resolvedTargetId,
        });
        if (error) throw error;
        return {};
      }
      return {};
    }

    case 'loan_settlement': {
      const { data, error } = await supabase.rpc('settle_person_loans', {
        p_person_name: payload.person_name,
        p_type: payload.type,
        p_amount: payload.amount,
        p_date: payload.date,
        p_account_id: payload.account_id ?? null,
      });
      if (error) throw error;
      return { realRow: data };
    }

    case 'cc_payment':
    case 'account_transfer': {
      const targetDestId = String(payload.toAccountId || payload.creditCardId || '');
      const transferCategory = String(
        payload.category ||
          (item.entity === 'cc_payment' ? 'Credit Card Payment' : 'Self Transfer')
      );
      const isCardBill = transferCategory === 'Credit Card Payment';

      if (item.action === 'update') {
        const fromId = (payload.fromTxId as string | undefined) || resolvedTargetId;
        const toId = payload.toTxId as string | undefined;
        const promises: Promise<{ error: unknown }>[] = [];
        if (fromId && !String(fromId).startsWith('temp_')) {
          promises.push(
            updateTransactionSafe(supabase, fromId, {
              account_id: payload.fromAccountId,
              amount: payload.amount,
              category: transferCategory,
              note: (payload.fromNote ?? payload.note ?? null) as string | null,
              date: payload.date,
            })
          );
        }
        if (toId && !String(toId).startsWith('temp_')) {
          promises.push(
            updateTransactionSafe(supabase, toId, {
              account_id: targetDestId,
              amount: payload.amount,
              category: transferCategory,
              note: (payload.toNote ?? payload.note ?? null) as string | null,
              date: payload.date,
            })
          );
        }
        const results = await Promise.all(promises);
        for (const r of results) {
          if (r?.error) throw r.error;
        }
        return {};
      }

      if (item.action === 'delete') {
        const idsToDelete = [
          (payload.fromTxId as string | undefined) || resolvedTargetId,
          payload.toTxId as string | undefined,
        ].filter((id): id is string => typeof id === 'string' && !id.startsWith('temp_'));
        if (idsToDelete.length > 0) {
          const { error } = await supabase.from('transactions').delete().in('id', idsToDelete);
          if (error) throw error;
        }
        return {};
      }

      const [expRes, incRes] = await Promise.all([
        insertTransactionSafe(supabase, {
          user_id: String(payload.userId),
          account_id: String(payload.fromAccountId),
          type: 'expense',
          amount: Number(payload.amount),
          category: transferCategory,
          note: String(
            payload.fromNote || payload.note || (isCardBill ? 'CC Bill Payment' : 'Self Transfer')
          ),
          date: String(payload.date),
          source: 'manual',
          transaction_time: (payload.transactionTime as string | null | undefined) ?? null,
        }),
        insertTransactionSafe(supabase, {
          user_id: String(payload.userId),
          account_id: targetDestId,
          type: 'income',
          amount: Number(payload.amount),
          category: transferCategory,
          note: String(
            payload.toNote ||
              payload.note ||
              (isCardBill ? 'Payment received' : 'Transfer received')
          ),
          date: String(payload.date),
          source: 'manual',
          transaction_time: (payload.transactionTime as string | null | undefined) ?? null,
        }),
      ]);
      if (expRes.error) throw expRes.error;
      if (incRes.error) throw incRes.error;
      return {
        realRow: expRes.data as Record<string, unknown>,
        realToRow: incRes.data as Record<string, unknown>,
      };
    }

    case 'borrow': {
      if (item.action === 'delete' && resolvedTargetId) {
        const { error } = await supabase.from('borrows').delete().eq('id', resolvedTargetId);
        if (error) throw error;
      }
      return {};
    }
  }
};

export const useOfflineQueueStore = create<OfflineQueueState>((set, get) => ({
  queue: [],
  tempIdMap: {},
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  isFlushing: false,
  lastFlushAt: null,
  lastSyncError: null,
  activeUserId: null,

  setOnline: (online) => set({ isOnline: online }),

  loadQueue: (userId) => {
    if (!userId) return;
    try {
      const rawQueue = localStorage.getItem(getQueueKey(userId));
      const rawMap = localStorage.getItem(getTempMapKey(userId));
      set({
        queue: rawQueue ? JSON.parse(rawQueue) : [],
        tempIdMap: rawMap ? JSON.parse(rawMap) : {},
        activeUserId: userId,
      });
    } catch {
      set({ queue: [], tempIdMap: {}, activeUserId: userId });
    }
  },

  enqueue: (item) => {
    const userId = item.userId;
    if (!userId) return;
    const currentQueue = [...get().queue];

    if (item.action === 'update' && item.targetId) {
      const isPairEntity = item.entity === 'account_transfer' || item.entity === 'cc_payment';
      const tempCreateIdx = currentQueue.findIndex(
        (q) =>
          (q.entity === item.entity ||
            (isPairEntity && (q.entity === 'account_transfer' || q.entity === 'cc_payment'))) &&
          q.action === 'create' &&
          (q.tempId === item.targetId ||
            q.payload?.tempFromTxId === item.targetId ||
            q.payload?.tempToTxId === item.targetId)
      );
      if (tempCreateIdx !== -1) {
        currentQueue[tempCreateIdx] = {
          ...currentQueue[tempCreateIdx],
          entity: item.entity,
          payload: { ...currentQueue[tempCreateIdx].payload, ...item.payload },
        };
        set({ queue: currentQueue, activeUserId: userId });
        persistQueue(userId, currentQueue, get().tempIdMap);
        return;
      }
    }

    if (item.action === 'delete' && item.targetId) {
      const isPairEntity = item.entity === 'account_transfer' || item.entity === 'cc_payment';
      const tempCreateIdx = currentQueue.findIndex(
        (q) =>
          (q.entity === item.entity ||
            (isPairEntity && (q.entity === 'account_transfer' || q.entity === 'cc_payment'))) &&
          q.action === 'create' &&
          (q.tempId === item.targetId ||
            q.payload?.tempFromTxId === item.targetId ||
            q.payload?.tempToTxId === item.targetId)
      );
      if (tempCreateIdx !== -1) {
        const pairTarget = currentQueue[tempCreateIdx];
        const pairIds = new Set(
          [
            item.targetId,
            pairTarget.tempId,
            pairTarget.payload?.tempFromTxId as string | undefined,
            pairTarget.payload?.tempToTxId as string | undefined,
          ].filter(Boolean)
        );
        const filtered = currentQueue.filter((q) => {
          if (q.id === pairTarget.id) return false;
          if (
            q.entity === item.entity ||
            (isPairEntity && (q.entity === 'account_transfer' || q.entity === 'cc_payment'))
          ) {
            if ((q.tempId && pairIds.has(q.tempId)) || (q.targetId && pairIds.has(q.targetId))) {
              return false;
            }
          }
          return true;
        });
        set({ queue: filtered, activeUserId: userId });
        persistQueue(userId, filtered, get().tempIdMap);
        return;
      }
    }

    const newItem: OfflineQueueItem = {
      ...item,
      id: `oq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date().toISOString(),
      retryCount: 0,
      lastError: null,
    };

    const nextQueue = [...currentQueue, newItem];
    set({ queue: nextQueue, activeUserId: userId });
    persistQueue(userId, nextQueue, get().tempIdMap);
  },

  flushQueue: async (targetUserId, callbacks) => {
    const userId = targetUserId || get().activeUserId;
    if (!userId) return { synced: 0, remaining: 0 };
    if (get().isFlushing || !get().isOnline) {
      return { synced: 0, remaining: get().queue.length };
    }

    const userItems = get().queue.filter((q) => q.userId === userId);
    if (userItems.length === 0) return { synced: 0, remaining: 0 };

    set({ isFlushing: true, lastSyncError: null });
    let syncedCount = 0;
    let currentQueue = [...get().queue];
    const nextTempIdMap = { ...get().tempIdMap };

    try {
      for (const item of userItems) {
        try {
          const result = await executeQueueItem(item, nextTempIdMap);
          if (item.tempId && typeof result.realRow?.id === 'string') {
            nextTempIdMap[item.tempId] = result.realRow.id;
            callbacks?.onTempIdResolved?.(item.entity, item.tempId, result.realRow);
          }
          const tempFromTxId = item.payload?.tempFromTxId;
          if (typeof tempFromTxId === 'string' && typeof result.realRow?.id === 'string') {
            nextTempIdMap[tempFromTxId] = result.realRow.id;
            callbacks?.onTempIdResolved?.(item.entity, tempFromTxId, result.realRow);
          }
          const tempToTxId = item.payload?.tempToTxId;
          if (typeof tempToTxId === 'string' && typeof result.realToRow?.id === 'string') {
            nextTempIdMap[tempToTxId] = result.realToRow.id;
            callbacks?.onTempIdResolved?.(item.entity, tempToTxId, result.realToRow);
          }
          currentQueue = currentQueue.filter((q) => q.id !== item.id);
          syncedCount += 1;
          set({ queue: currentQueue, tempIdMap: nextTempIdMap });
          persistQueue(userId, currentQueue, nextTempIdMap);
        } catch (err: unknown) {
          const errMsg = getErrorMessage(err, 'Sync error');
          if (isNetworkError(err)) {
            set({ isFlushing: false, lastSyncError: getErrorMessage(err, 'Offline') });
            return {
              synced: syncedCount,
              remaining: currentQueue.filter((q) => q.userId === userId).length,
              error: errMsg,
            };
          }
          currentQueue = currentQueue
            .map((q) =>
              q.id === item.id
                ? { ...q, retryCount: q.retryCount + 1, lastError: errMsg }
                : q
            )
            .filter((q) => q.retryCount < 3);
          set({ queue: currentQueue, lastSyncError: errMsg });
          persistQueue(userId, currentQueue, nextTempIdMap);
        }
      }

      set({ isFlushing: false, lastFlushAt: new Date().toISOString() });
      if (syncedCount > 0) {
        await callbacks?.onSyncComplete?.(userId, syncedCount);
      }
      return {
        synced: syncedCount,
        remaining: currentQueue.filter((q) => q.userId === userId).length,
      };
    } catch (err: unknown) {
      const errMsg = getErrorMessage(err, 'Flush failed');
      set({ isFlushing: false, lastSyncError: errMsg });
      return {
        synced: syncedCount,
        remaining: currentQueue.filter((q) => q.userId === userId).length,
        error: errMsg,
      };
    }
  },

  clearQueue: (targetUserId) => {
    const userId = targetUserId || get().activeUserId;
    set({ queue: [], tempIdMap: {}, lastSyncError: null });
    if (userId) {
      localStorage.removeItem(getQueueKey(userId));
      localStorage.removeItem(getTempMapKey(userId));
    }
  },
}));
