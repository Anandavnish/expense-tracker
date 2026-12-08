// app/src/utils/supabaseSync.ts
// Schema-safe Supabase sync helpers shared between Mobile (`app/`) and Web (`web/`).
// Ensures cross-device sync for account branding/metadata, profile preferences, and AI overviews
// while gracefully falling back if optional migration columns/tables are not yet present.
import type { Account, UserPreferences } from '../types/database';

// Structural client type so both app/ and web/ (separate @supabase/supabase-js installs) are accepted.
export type SupabaseLikeClient = {
  from: (relation: any) => any;
};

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
    bank_preset?: string | null;
    card_issuer?: string | null;
    custom_icon?: string | null;
    custom_color?: string | null;
    display_order?: number | null;
  }
) {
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
  const fullPayload: Record<string, any> = { updated_at: new Date().toISOString() };
  for (const field of fullFields) {
    if (field in updates) fullPayload[field] = (updates as any)[field];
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
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('preferences')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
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
  try {
    const { data, error } = await supabase
      .from('ai_overviews')
      .select('month, content, generated_at')
      .eq('user_id', userId);
    if (error || !data) return {};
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
    return !error;
  } catch {
    return false;
  }
}
