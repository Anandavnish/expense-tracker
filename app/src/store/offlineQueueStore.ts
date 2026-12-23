// src/store/offlineQueueStore.ts
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../services/supabase';
import {
  insertAccountSafe,
  updateAccountSafe,
  insertTransactionSafe,
  updateTransactionSafe,
  isSchemaCapabilityMissing,
} from '../utils/supabaseSync';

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
  payload: Record<string, any>;
  createdAt: string;
  retryCount: number;
  lastError?: string | null;
}

export interface OfflineStorageAdapter {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

const defaultStorageAdapter: OfflineStorageAdapter = {
  getItem: (k) => AsyncStorage.getItem(k),
  setItem: (k, v) => AsyncStorage.setItem(k, v),
  removeItem: (k) => AsyncStorage.removeItem(k),
};

export const getOfflineQueueKey = (userId: string) =>
  `@offline_mutation_queue_${userId || 'default'}_v1`;

export const getTempIdMapKey = (userId: string) =>
  `@offline_temp_id_map_${userId || 'default'}_v1`;

export const isNetworkError = (err: any): boolean => {
  if (!err) return false;
  // Explicit Postgres / PostgREST validation or RLS errors are NOT network errors
  const code = String(err.code || '');
  if (
    code.startsWith('23') || // integrity constraint violation
    code.startsWith('42') || // syntax/permission error
    code.startsWith('PGRST')
  ) {
    return false;
  }
  const msg = String(err.message || err.error_description || err || '').toLowerCase();
  return (
    msg.includes('network request failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('fetch failed') ||
    msg.includes('err_network') ||
    msg.includes('internet') ||
    msg.includes('offline') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('load failed') ||
    msg.includes('unable to resolve host') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('socket')
  );
};

export interface QueueFlushCallbacks {
  onTempIdResolved?: (
    entity: OfflineEntity,
    tempId: string,
    realRow: Record<string, any>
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
  loadQueue: (userId: string, storage?: OfflineStorageAdapter) => Promise<void>;
  enqueue: (
    item: Omit<OfflineQueueItem, 'id' | 'createdAt' | 'retryCount' | 'lastError'>,
    storage?: OfflineStorageAdapter
  ) => Promise<void>;
  flushQueue: (
    userId?: string,
    callbacks?: QueueFlushCallbacks,
    storage?: OfflineStorageAdapter
  ) => Promise<{ synced: number; remaining: number; error?: string }>;
  clearQueue: (userId?: string, storage?: OfflineStorageAdapter) => Promise<void>;
  resolveId: (id: string | null | undefined) => string | null | undefined;
}

const persistQueue = async (
  userId: string,
  queue: OfflineQueueItem[],
  tempIdMap: Record<string, string>,
  storage: OfflineStorageAdapter = defaultStorageAdapter
) => {
  try {
    await Promise.all([
      storage.setItem(getOfflineQueueKey(userId), JSON.stringify(queue)),
      storage.setItem(getTempIdMapKey(userId), JSON.stringify(tempIdMap)),
    ]);
  } catch {
    // non-fatal storage error
  }
};

const resolvePayloadIds = (
  payload: Record<string, any>,
  tempIdMap: Record<string, string>
): Record<string, any> => {
  const next = { ...payload };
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
): Promise<{ realRow?: Record<string, any>; realToRow?: Record<string, any> }> => {
  const resolvedTargetId =
    item.targetId && tempIdMap[item.targetId] ? tempIdMap[item.targetId] : item.targetId;
  const payload = resolvePayloadIds(item.payload, tempIdMap);

  switch (item.entity) {
    case 'account': {
      if (item.action === 'create') {
        const { data, error } = await insertAccountSafe(supabase, {
          user_id: payload.user_id,
          name: payload.name,
          type: payload.type,
          current_balance: payload.current_balance,
          credit_limit: payload.credit_limit ?? null,
          billing_cycle_day: payload.billing_cycle_day ?? null,
          payment_due_day: payload.payment_due_day ?? null,
          current_statement_billed_due: payload.current_statement_billed_due ?? null,
          current_statement_date: payload.current_statement_date ?? null,
          bank_preset: payload.bank_preset ?? null,
          card_issuer: payload.card_issuer ?? null,
          custom_icon: payload.custom_icon ?? null,
          custom_color: payload.custom_color ?? null,
        });
        if (error) throw error;
        return { realRow: data };
      }
      if (item.action === 'update' && resolvedTargetId) {
        const { error } = await updateAccountSafe(supabase, resolvedTargetId, payload);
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
        let finalNote = payload.note ?? null;
        if (payload.paid_by_friend === true) {
          const prefix = `[Paid by ${cleanFriend}]`;
          finalNote = finalNote
            ? /^\[Paid by /i.test(String(finalNote))
              ? finalNote
              : `${prefix} ${finalNote}`
            : prefix;
        }
        const { data, error } = await insertTransactionSafe(supabase, {
          user_id: payload.user_id,
          account_id: payload.account_id ?? null,
          type: payload.type,
          amount: payload.amount,
          category: payload.category,
          note: finalNote,
          date: payload.date,
          source: payload.source || 'manual',
          transaction_time: payload.transaction_time ?? null,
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
        const { data: existing } = await supabase
          .from('budgets')
          .select('id')
          .eq('user_id', payload.user_id)
          .eq('month', payload.month)
          .is('category', payload.category ?? null)
          .maybeSingle();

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
      const targetDestId = payload.toAccountId || payload.creditCardId;
      const transferCategory =
        payload.category ||
        (item.entity === 'cc_payment' ? 'Credit Card Payment' : 'Self Transfer');
      const isCardBill = transferCategory === 'Credit Card Payment';

      if (item.action === 'update') {
        const fromId = payload.fromTxId || resolvedTargetId;
        const toId = payload.toTxId;
        const promises: Promise<any>[] = [];
        if (fromId && !String(fromId).startsWith('temp_')) {
          promises.push(
            updateTransactionSafe(supabase, fromId, {
              account_id: payload.fromAccountId,
              amount: payload.amount,
              category: transferCategory,
              note: payload.fromNote ?? payload.note ?? null,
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
              note: payload.toNote ?? payload.note ?? null,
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
        const idsToDelete = [payload.fromTxId || resolvedTargetId, payload.toTxId].filter(
          (id): id is string => typeof id === 'string' && !id.startsWith('temp_')
        );
        if (idsToDelete.length > 0) {
          const { error } = await supabase.from('transactions').delete().in('id', idsToDelete);
          if (error) throw error;
        }
        return {};
      }

      const [expRes, incRes] = await Promise.all([
        insertTransactionSafe(supabase, {
          user_id: payload.userId,
          account_id: payload.fromAccountId,
          type: 'expense',
          amount: payload.amount,
          category: transferCategory,
          note: payload.fromNote || payload.note || (isCardBill ? 'CC Bill Payment' : 'Self Transfer'),
          date: payload.date,
          source: 'manual',
          transaction_time: payload.transactionTime ?? null,
        }),
        insertTransactionSafe(supabase, {
          user_id: payload.userId,
          account_id: targetDestId,
          type: 'income',
          amount: payload.amount,
          category: transferCategory,
          note: payload.toNote || payload.note || (isCardBill ? 'Payment received' : 'Transfer received'),
          date: payload.date,
          source: 'manual',
          transaction_time: payload.transactionTime ?? null,
        }),
      ]);
      if (expRes.error) throw expRes.error;
      if (incRes.error) throw incRes.error;
      return { realRow: expRes.data, realToRow: incRes.data };
    }

    case 'borrow': {
      if (item.action === 'delete' && resolvedTargetId) {
        if (payload.deleteLinkedTx && payload.linked_transaction_id) {
          const linkedId = tempIdMap[payload.linked_transaction_id] || payload.linked_transaction_id;
          await supabase.from('transactions').delete().eq('id', linkedId);
        }
        const { error } = await supabase.from('borrows').delete().eq('id', resolvedTargetId);
        if (error) throw error;
        return {};
      }
      return {};
    }
  }
};

export const useOfflineQueueStore = create<OfflineQueueState>((set, get) => ({
  queue: [],
  tempIdMap: {},
  isOnline: true,
  isFlushing: false,
  lastFlushAt: null,
  lastSyncError: null,
  activeUserId: null,

  setOnline: (online: boolean) => {
    set({ isOnline: online });
  },

  resolveId: (id) => {
    if (!id) return id;
    return get().tempIdMap[id] || id;
  },

  loadQueue: async (userId: string, storage = defaultStorageAdapter) => {
    if (!userId || userId === 'guest_local_user') {
      set({ queue: [], tempIdMap: {}, activeUserId: userId || null });
      return;
    }
    try {
      const [rawQueue, rawMap] = await Promise.all([
        storage.getItem(getOfflineQueueKey(userId)),
        storage.getItem(getTempIdMapKey(userId)),
      ]);
      const queue: OfflineQueueItem[] = rawQueue ? JSON.parse(rawQueue) : [];
      const tempIdMap: Record<string, string> = rawMap ? JSON.parse(rawMap) : {};
      set({ queue, tempIdMap, activeUserId: userId });
    } catch {
      set({ queue: [], tempIdMap: {}, activeUserId: userId });
    }
  },

  enqueue: async (item, storage = defaultStorageAdapter) => {
    const userId = item.userId;
    if (!userId || userId === 'guest_local_user') return;

    const currentQueue = [...get().queue];

    // Coalesce operations on temp items or duplicate updates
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
        await persistQueue(userId, currentQueue, get().tempIdMap, storage);
        return;
      }

      const existingUpdateIdx = currentQueue.findIndex(
        (q) => q.entity === item.entity && q.action === 'update' && q.targetId === item.targetId
      );
      if (existingUpdateIdx !== -1) {
        currentQueue[existingUpdateIdx] = {
          ...currentQueue[existingUpdateIdx],
          payload: { ...currentQueue[existingUpdateIdx].payload, ...item.payload },
        };
        set({ queue: currentQueue, activeUserId: userId });
        await persistQueue(userId, currentQueue, get().tempIdMap, storage);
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
            pairTarget.payload?.tempFromTxId,
            pairTarget.payload?.tempToTxId,
          ].filter(Boolean)
        );
        const filtered = currentQueue.filter((q) => {
          if (q.id === pairTarget.id) return false;
          if (q.entity === item.entity || (isPairEntity && (q.entity === 'account_transfer' || q.entity === 'cc_payment'))) {
            if ((q.tempId && pairIds.has(q.tempId)) || (q.targetId && pairIds.has(q.targetId))) {
              return false;
            }
          }
          return true;
        });
        set({ queue: filtered, activeUserId: userId });
        await persistQueue(userId, filtered, get().tempIdMap, storage);
        return;
      }
      // Drop any pending updates for this entity before queuing delete
      const pruned = currentQueue.filter(
        (q) => !(q.entity === item.entity && q.action === 'update' && q.targetId === item.targetId)
      );
      currentQueue.length = 0;
      currentQueue.push(...pruned);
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
    await persistQueue(userId, nextQueue, get().tempIdMap, storage);
  },

  flushQueue: async (targetUserId, callbacks, storage = defaultStorageAdapter) => {
    const userId = targetUserId || get().activeUserId;
    if (!userId || userId === 'guest_local_user') {
      return { synced: 0, remaining: 0 };
    }
    if (get().isFlushing || !get().isOnline) {
      return { synced: 0, remaining: get().queue.length };
    }

    const userItems = get().queue.filter((q) => q.userId === userId);
    if (userItems.length === 0) {
      return { synced: 0, remaining: 0 };
    }

    set({ isFlushing: true, lastSyncError: null });
    let syncedCount = 0;
    let currentQueue = [...get().queue];
    const nextTempIdMap = { ...get().tempIdMap };

    try {
      for (const item of userItems) {
        try {
          const result = await executeQueueItem(item, nextTempIdMap);
          if (item.tempId && result.realRow?.id) {
            nextTempIdMap[item.tempId] = result.realRow.id;
            callbacks?.onTempIdResolved?.(item.entity, item.tempId, result.realRow);
          }
          if (item.payload?.tempFromTxId && result.realRow?.id) {
            nextTempIdMap[item.payload.tempFromTxId] = result.realRow.id;
            callbacks?.onTempIdResolved?.(item.entity, item.payload.tempFromTxId, result.realRow);
          }
          if (item.payload?.tempToTxId && result.realToRow?.id) {
            nextTempIdMap[item.payload.tempToTxId] = result.realToRow.id;
            callbacks?.onTempIdResolved?.(item.entity, item.payload.tempToTxId, result.realToRow);
          }
          currentQueue = currentQueue.filter((q) => q.id !== item.id);
          syncedCount += 1;
          set({ queue: currentQueue, tempIdMap: nextTempIdMap });
          await persistQueue(userId, currentQueue, nextTempIdMap, storage);
        } catch (err: any) {
          if (isNetworkError(err)) {
            // Stop flushing on network drop; keep remaining items in queue
            set({
              isFlushing: false,
              lastSyncError: err?.message || 'Network unavailable',
            });
            return {
              synced: syncedCount,
              remaining: currentQueue.filter((q) => q.userId === userId).length,
              error: err?.message,
            };
          }
          // Non-network error (e.g. validation/RLS): increment retryCount and drop after 3 attempts or keep annotated
          currentQueue = currentQueue.map((q) =>
            q.id === item.id
              ? { ...q, retryCount: q.retryCount + 1, lastError: err?.message || 'Sync error' }
              : q
          );
          // Remove permanently failing items after 3 validation failures to avoid blocking queue forever
          currentQueue = currentQueue.filter((q) => q.retryCount < 3);
          set({ queue: currentQueue, lastSyncError: err?.message || 'Sync error' });
          await persistQueue(userId, currentQueue, nextTempIdMap, storage);
        }
      }

      const now = new Date().toISOString();
      set({ isFlushing: false, lastFlushAt: now });
      if (syncedCount > 0) {
        await callbacks?.onSyncComplete?.(userId, syncedCount);
      }
      return {
        synced: syncedCount,
        remaining: currentQueue.filter((q) => q.userId === userId).length,
      };
    } catch (err: any) {
      set({ isFlushing: false, lastSyncError: err?.message || 'Flush failed' });
      return {
        synced: syncedCount,
        remaining: currentQueue.filter((q) => q.userId === userId).length,
        error: err?.message,
      };
    }
  },

  clearQueue: async (targetUserId, storage = defaultStorageAdapter) => {
    const userId = targetUserId || get().activeUserId;
    set({ queue: [], tempIdMap: {}, lastSyncError: null });
    if (userId) {
      await Promise.all([
        storage.removeItem(getOfflineQueueKey(userId)),
        storage.removeItem(getTempIdMapKey(userId)),
      ]).catch(() => {});
    }
  },
}));
