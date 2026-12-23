// app/src/utils/supabaseSync.ts
// Schema-safe Supabase sync helpers shared between Mobile (`app/`) and Web (`web/`).
// Ensures cross-device sync for account branding/metadata, profile preferences, and AI overviews
// while gracefully falling back if optional migration columns/tables are not yet present.
import type { Account, UserPreferences } from '../types/database';

// Structural client type so both app/ and web/ (separate @supabase/supabase-js installs) are accepted.
export type SupabaseLikeClient = {
  from: (relation: any) => any;
};

const missingSchemaByClient = new WeakMap<object, Set<string>>();

function getClientMissingSet(supabase: SupabaseLikeClient): Set<string> {
  let set = missingSchemaByClient.get(supabase);
  if (!set) {
    set = new Set<string>();
    missingSchemaByClient.set(supabase, set);
  }
  return set;
}

export function isSchemaCapabilityMissing(supabase: SupabaseLikeClient, key: string): boolean {
  return getClientMissingSet(supabase).has(key);
}

export function markSchemaCapabilityMissing(supabase: SupabaseLikeClient, key: string): void {
  getClientMissingSet(supabase).add(key);
}

export function resetSchemaCapabilitiesCache(supabase?: SupabaseLikeClient): void {
  if (supabase) {
    missingSchemaByClient.delete(supabase);
  }
}

export function isSchemaColumnOrTableMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  if (code === '42703' || code === '42P01' || code === 'PGRST204' || code === 'PGRST205') {
    return true;
  }
  const msg = String(err.message || err.details || err.hint || '').toLowerCase();
  return (
    msg.includes('schema cache') ||
    msg.includes('does not exist') ||
    msg.includes('could not find the') ||
    msg.includes('column')
  );
}

const OPTIONAL_TX_COLUMNS = ['transaction_time', 'paid_by_friend', 'friend_name', 'exclude_from_spending'] as const;

function stripUnsupportedTxColumnsFromError(
  supabase: SupabaseLikeClient,
  payload: Record<string, any>,
  error: any
): boolean {
  let changed = false;
  const code = String(error?.code || '');
  const msg = String(error?.message || error?.details || error?.hint || '').toLowerCase();

  if (code === '23514' || msg.includes('transactions_source_check')) {
    markSchemaCapabilityMissing(supabase, 'transactions.source_sms');
    if (payload.source && payload.source !== 'manual' && payload.source !== 'screenshot') {
      payload.source = 'manual';
      changed = true;
    }
  }

  if (isSchemaColumnOrTableMissingError(error)) {
    let matchedSpecific = false;
    for (const col of OPTIONAL_TX_COLUMNS) {
      if (msg.includes(col)) {
        markSchemaCapabilityMissing(supabase, `transactions.${col}`);
        if (col in payload) {
          delete payload[col];
          changed = true;
        }
        matchedSpecific = true;
      }
    }
    if (!matchedSpecific) {
      for (const col of OPTIONAL_TX_COLUMNS) {
        markSchemaCapabilityMissing(supabase, `transactions.${col}`);
        if (col in payload) {
          delete payload[col];
          changed = true;
        }
      }
    }
  }

  return changed;
}

export async function insertTransactionSafe(
  supabase: SupabaseLikeClient,
  txData: {
    user_id: string;
    account_id?: string | null;
    type: string;
    amount: number;
    category: string;
    note?: string | null;
    date: string;
    source?: string | null;
    transaction_time?: string | null;
    paid_by_friend?: boolean | null;
    friend_name?: string | null;
    exclude_from_spending?: boolean | null;
  }
) {
  const rawSource = txData.source || 'manual';
  const safeSource =
    isSchemaCapabilityMissing(supabase, 'transactions.source_sms') &&
    rawSource !== 'manual' &&
    rawSource !== 'screenshot'
      ? 'manual'
      : rawSource;

  const payload: Record<string, any> = {
    user_id: txData.user_id,
    account_id: txData.account_id ?? null,
    type: txData.type,
    amount: txData.amount,
    category: txData.category,
    note: txData.note ?? null,
    date: txData.date,
    source: safeSource,
  };

  if (txData.transaction_time && !isSchemaCapabilityMissing(supabase, 'transactions.transaction_time')) {
    payload.transaction_time = txData.transaction_time;
  }
  if (txData.paid_by_friend === true) {
    if (!isSchemaCapabilityMissing(supabase, 'transactions.paid_by_friend')) {
      payload.paid_by_friend = true;
    }
    if (txData.friend_name && !isSchemaCapabilityMissing(supabase, 'transactions.friend_name')) {
      payload.friend_name = txData.friend_name;
    }
  }
  if (
    txData.exclude_from_spending === true &&
    !isSchemaCapabilityMissing(supabase, 'transactions.exclude_from_spending')
  ) {
    payload.exclude_from_spending = true;
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await supabase.from('transactions').insert({ ...payload }).select().single();
    if (!res.error) return res;
    if (!stripUnsupportedTxColumnsFromError(supabase, payload, res.error)) {
      return res;
    }
  }
  return supabase.from('transactions').insert({ ...payload }).select().single();
}

export async function updateTransactionSafe(
  supabase: SupabaseLikeClient,
  transactionId: string,
  updates: Record<string, any>,
  options?: { returnRow?: boolean }
) {
  const allowedFields = [
    'account_id',
    'type',
    'amount',
    'category',
    'note',
    'date',
    'source',
    'transaction_time',
    'paid_by_friend',
    'friend_name',
    'exclude_from_spending',
  ];
  const payload: Record<string, any> = {};
  for (const field of allowedFields) {
    if (!(field in updates)) continue;
    if (
      (field === 'transaction_time' ||
        field === 'paid_by_friend' ||
        field === 'friend_name' ||
        field === 'exclude_from_spending') &&
      isSchemaCapabilityMissing(supabase, `transactions.${field}`)
    ) {
      continue;
    }
    if (field === 'paid_by_friend' && updates[field] !== true && updates[field] === false) {
      // Only send paid_by_friend if explicitly supported or true; avoid failing older schemas
      if (isSchemaCapabilityMissing(supabase, 'transactions.paid_by_friend')) continue;
    }
    if (field === 'friend_name' && updates[field] == null) {
      continue;
    }
    payload[field] = updates[field];
  }
  if (
    payload.source &&
    isSchemaCapabilityMissing(supabase, 'transactions.source_sms') &&
    payload.source !== 'manual' &&
    payload.source !== 'screenshot'
  ) {
    payload.source = 'manual';
  }

  if (Object.keys(payload).length === 0) {
    return { data: null, error: null };
  }

  const runUpdate = async (body: Record<string, any>) => {
    const q = supabase.from('transactions').update({ ...body }).eq('id', transactionId);
    if (options?.returnRow) {
      return q.select().single();
    }
    return q;
  };

  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await runUpdate(payload);
    if (!res.error) return res;
    if (!stripUnsupportedTxColumnsFromError(supabase, payload, res.error)) {
      return res;
    }
    if (Object.keys(payload).length === 0) {
      return { data: null, error: null };
    }
  }
  return runUpdate(payload);
}

export async function insertAccountSafe(
  supabase: SupabaseLikeClient,
  accData: {
    user_id: string;
    name: string;
    type: Account['type'];
    current_balance: number;
    credit_limit?: number | null;
    billing_cycle_day?: number | null;
    payment_due_day?: number | null;
    current_statement_billed_due?: number | null;
    current_statement_date?: string | null;
    calibrated_balance?: number | null;
    calibrated_at?: string | null;
    bank_preset?: string | null;
    card_issuer?: string | null;
    custom_icon?: string | null;
    custom_color?: string | null;
    display_order?: number | null;
  }
) {
  const hasCalibrationFields =
    (accData.calibrated_balance !== undefined && accData.calibrated_balance !== null) ||
    (accData.calibrated_at !== undefined && accData.calibrated_at !== null);

  if (hasCalibrationFields && !isSchemaCapabilityMissing(supabase, 'accounts.calibration')) {
    const withCalibrationPayload = {
      user_id: accData.user_id,
      name: accData.name,
      type: accData.type,
      current_balance: accData.current_balance,
      credit_limit: accData.credit_limit ?? null,
      billing_cycle_day: accData.billing_cycle_day ?? null,
      payment_due_day: accData.payment_due_day ?? null,
      current_statement_billed_due: accData.current_statement_billed_due ?? null,
      current_statement_date: accData.current_statement_date ?? null,
      calibrated_balance: accData.calibrated_balance ?? null,
      calibrated_at: accData.calibrated_at ?? null,
      bank_preset: accData.bank_preset ?? null,
      card_issuer: accData.card_issuer ?? null,
      custom_icon: accData.custom_icon ?? null,
      custom_color: accData.custom_color ?? null,
      ...(accData.display_order !== undefined ? { display_order: accData.display_order } : {}),
    };
    const calRes = await supabase.from('accounts').insert(withCalibrationPayload).select().single();
    if (!calRes.error) return calRes;
    if (!isSchemaColumnOrTableMissingError(calRes.error)) return calRes;
    markSchemaCapabilityMissing(supabase, 'accounts.calibration');
  }

  const fullPayload = {
    user_id: accData.user_id,
    name: accData.name,
    type: accData.type,
    current_balance: accData.current_balance,
    credit_limit: accData.credit_limit ?? null,
    billing_cycle_day: accData.billing_cycle_day ?? null,
    payment_due_day: accData.payment_due_day ?? null,
    current_statement_billed_due: accData.current_statement_billed_due ?? null,
    current_statement_date: accData.current_statement_date ?? null,
    bank_preset: accData.bank_preset ?? null,
    card_issuer: accData.card_issuer ?? null,
    custom_icon: accData.custom_icon ?? null,
    custom_color: accData.custom_color ?? null,
    ...(accData.display_order !== undefined ? { display_order: accData.display_order } : {}),
  };

  const fullRes = await supabase.from('accounts').insert(fullPayload).select().single();
  if (!fullRes.error) return fullRes;
  if (!isSchemaColumnOrTableMissingError(fullRes.error)) return fullRes;

  const cyclePayload = {
    user_id: accData.user_id,
    name: accData.name,
    type: accData.type,
    current_balance: accData.current_balance,
    credit_limit: accData.credit_limit ?? null,
    billing_cycle_day: accData.billing_cycle_day ?? null,
    payment_due_day: accData.payment_due_day ?? null,
  };
  const cycleRes = await supabase.from('accounts').insert(cyclePayload).select().single();
  if (!cycleRes.error) return cycleRes;
  if (!isSchemaColumnOrTableMissingError(cycleRes.error)) return cycleRes;

  const corePayload = {
    user_id: accData.user_id,
    name: accData.name,
    type: accData.type,
    current_balance: accData.current_balance,
    credit_limit: accData.credit_limit ?? null,
  };
  return supabase.from('accounts').insert(corePayload).select().single();
}

export async function updateAccountSafe(
  supabase: SupabaseLikeClient,
  accountId: string,
  updates: Partial<Account>
) {
  const calibrationFields = [
    'name',
    'type',
    'current_balance',
    'credit_limit',
    'billing_cycle_day',
    'payment_due_day',
    'current_statement_billed_due',
    'current_statement_date',
    'calibrated_balance',
    'calibrated_at',
    'bank_preset',
    'card_issuer',
    'custom_icon',
    'custom_color',
    'display_order',
  ];
  const fullFields = [
    'name',
    'type',
    'current_balance',
    'credit_limit',
    'billing_cycle_day',
    'payment_due_day',
    'current_statement_billed_due',
    'current_statement_date',
    'bank_preset',
    'card_issuer',
    'custom_icon',
    'custom_color',
    'display_order',
  ];

  const buildPayload = (fields: string[]) => {
    const payload: Record<string, any> = { updated_at: new Date().toISOString() };
    let hasEntityField = false;
    for (const field of fields) {
      if (field in updates) {
        payload[field] = (updates as any)[field];
        hasEntityField = true;
      }
    }
    return { payload, hasEntityField };
  };

  const hasCalibrationUpdate =
    'calibrated_balance' in updates || 'calibrated_at' in updates;

  if (hasCalibrationUpdate && !isSchemaCapabilityMissing(supabase, 'accounts.calibration')) {
    const { payload } = buildPayload(calibrationFields);
    const calRes = await supabase.from('accounts').update(payload).eq('id', accountId);
    if (!calRes.error) return calRes;
    if (!isSchemaColumnOrTableMissingError(calRes.error)) return calRes;
    markSchemaCapabilityMissing(supabase, 'accounts.calibration');
  }

  const { payload: fullPayload, hasEntityField: hasFullField } = buildPayload(fullFields);
  if (!hasFullField) {
    // Only calibration fields were requested and calibration columns aren't in Postgres yet;
    // profile preferences + local cache persist them, so treat table update as a clean no-op.
    return { data: null, error: null };
  }

  const fullRes = await supabase.from('accounts').update(fullPayload).eq('id', accountId);
  if (!fullRes.error) return fullRes;
  if (!isSchemaColumnOrTableMissingError(fullRes.error)) return fullRes;

  const cycleFields = ['name', 'type', 'current_balance', 'credit_limit', 'billing_cycle_day', 'payment_due_day'];
  const cyclePayload: Record<string, any> = { updated_at: new Date().toISOString() };
  for (const field of cycleFields) {
    if (field in updates) cyclePayload[field] = (updates as any)[field];
  }
  const cycleRes = await supabase.from('accounts').update(cyclePayload).eq('id', accountId);
  if (!cycleRes.error) return cycleRes;
  if (!isSchemaColumnOrTableMissingError(cycleRes.error)) return cycleRes;

  const coreFields = ['name', 'type', 'current_balance', 'credit_limit'];
  const corePayload: Record<string, any> = { updated_at: new Date().toISOString() };
  for (const field of coreFields) {
    if (field in updates) corePayload[field] = (updates as any)[field];
  }
  return supabase.from('accounts').update(corePayload).eq('id', accountId);
}

export function mergeAccountMetadataPreferRemote(
  remoteAcc: Account,
  fallbackMeta?: Partial<Account> | null,
  existingAcc?: Partial<Account> | null
): Account {
  const fields = [
    'billing_cycle_day',
    'payment_due_day',
    'current_statement_billed_due',
    'current_statement_date',
    'calibrated_balance',
    'calibrated_at',
    'bank_preset',
    'card_issuer',
    'custom_icon',
    'custom_color',
    'display_order',
  ] as const;

  const merged: Record<string, any> = { ...(existingAcc || {}), ...remoteAcc };
  for (const field of fields) {
    const hasRemoteField = Object.prototype.hasOwnProperty.call(remoteAcc, field);
    if (hasRemoteField && (remoteAcc as any)[field] !== undefined) {
      merged[field] = (remoteAcc as any)[field];
    } else if (fallbackMeta && (fallbackMeta as any)[field] !== undefined) {
      merged[field] = (fallbackMeta as any)[field];
    } else if (existingAcc && (existingAcc as any)[field] !== undefined) {
      merged[field] = (existingAcc as any)[field];
    }
  }
  return merged as Account;
}

export async function fetchProfilePreferencesSafeWithStatus(
  supabase: SupabaseLikeClient,
  userId: string
): Promise<{ prefs: UserPreferences | null; safeToPatch: boolean }> {
  if (isSchemaCapabilityMissing(supabase, 'profiles.preferences')) {
    return { prefs: null, safeToPatch: false };
  }
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('preferences')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      if (isSchemaColumnOrTableMissingError(error)) {
        markSchemaCapabilityMissing(supabase, 'profiles.preferences');
      }
      // If column or table doesn't exist yet, patch is a no-op; if transient error, do NOT clobber!
      return { prefs: null, safeToPatch: false };
    }
    if (!data || !data.preferences || typeof data.preferences !== 'object') {
      return { prefs: null, safeToPatch: true };
    }
    return { prefs: data.preferences as UserPreferences, safeToPatch: true };
  } catch {
    return { prefs: null, safeToPatch: false };
  }
}

export async function fetchProfilePreferencesSafe(
  supabase: SupabaseLikeClient,
  userId: string
): Promise<UserPreferences | null> {
  const { prefs } = await fetchProfilePreferencesSafeWithStatus(supabase, userId);
  return prefs;
}

const prefPatchQueues = new Map<string, Promise<void>>();

export async function patchProfilePreferencesSafe(
  supabase: SupabaseLikeClient,
  userId: string,
  patch: Partial<UserPreferences>
): Promise<void> {
  const prev = prefPatchQueues.get(userId) || Promise.resolve();
  const nextTask = prev
    .catch(() => {})
    .then(async () => {
      try {
        const { prefs: fetchedExisting, safeToPatch } = await fetchProfilePreferencesSafeWithStatus(
          supabase,
          userId
        );
        if (!safeToPatch) {
          return;
        }
        const existing = fetchedExisting || {};

        let mergedAccountMeta = existing.account_meta;
        if (patch.account_meta) {
          const baseMeta = { ...(existing.account_meta || {}) };
          for (const [accId, accPatch] of Object.entries(patch.account_meta)) {
            baseMeta[accId] = { ...(baseMeta[accId] || {}), ...(accPatch || {}) };
          }
          mergedAccountMeta = baseMeta;
        }

        const nextPrefs: UserPreferences = {
          ...existing,
          ...patch,
          ...(mergedAccountMeta !== undefined ? { account_meta: mergedAccountMeta } : {}),
        };
        const { error } = await supabase
          .from('profiles')
          .update({ preferences: nextPrefs, updated_at: new Date().toISOString() })
          .eq('id', userId);

        if (error && !isSchemaColumnOrTableMissingError(error)) {
          await supabase
            .from('profiles')
            .upsert({ id: userId, preferences: nextPrefs, updated_at: new Date().toISOString() });
        }
      } catch {
        // non-fatal if offline or preferences column pending migration
      }
    });

  prefPatchQueues.set(userId, nextTask);
  await nextTask;
}

export interface SyncedAiOverviewEntry {
  text: string;
  generatedAt: string;
}

export async function fetchAiOverviewsSafe(
  supabase: SupabaseLikeClient,
  userId: string
): Promise<Record<string, SyncedAiOverviewEntry>> {
  if (isSchemaCapabilityMissing(supabase, 'ai_overviews')) {
    return {};
  }
  try {
    const { data, error } = await supabase
      .from('ai_overviews')
      .select('month, content, generated_at')
      .eq('user_id', userId);
    if (error) {
      if (isSchemaColumnOrTableMissingError(error)) {
        markSchemaCapabilityMissing(supabase, 'ai_overviews');
      }
      return {};
    }
    if (!data) return {};
    const map: Record<string, SyncedAiOverviewEntry> = {};
    for (const row of data as any[]) {
      if (row.month && row.content) {
        map[row.month] = {
          text: row.content,
          generatedAt: row.generated_at || new Date().toISOString(),
        };
      }
    }
    return map;
  } catch {
    return {};
  }
}

export async function upsertAiOverviewSafe(
  supabase: SupabaseLikeClient,
  userId: string,
  month: string,
  content: string,
  generatedAt: string
): Promise<boolean> {
  if (isSchemaCapabilityMissing(supabase, 'ai_overviews')) {
    return false;
  }
  try {
    const { error } = await supabase
      .from('ai_overviews')
      .upsert(
        {
          user_id: userId,
          month,
          content,
          generated_at: generatedAt,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,month' }
      );
    if (error && isSchemaColumnOrTableMissingError(error)) {
      markSchemaCapabilityMissing(supabase, 'ai_overviews');
    }
    return !error;
  } catch {
    return false;
  }
}
