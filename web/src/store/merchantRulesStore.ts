// web/src/store/merchantRulesStore.ts
import { create } from 'zustand';
import { supabase } from '../services/supabase';
import {
  isSchemaCapabilityMissing,
  isSchemaColumnOrTableMissingError,
  markSchemaCapabilityMissing,
} from '@shared/utils/supabaseSync';
import type { LearnedMerchantRule, TransactionType } from '@shared/types/database';

const getRulesKey = (userId?: string | null) => `@merchant_rules_${userId || 'default'}_v1`;

interface MerchantRulesState {
  rules: LearnedMerchantRule[];
  isLoading: boolean;
  loadRules: (userId: string) => Promise<void>;
  recordManualRule: (userId: string, merchant: string, category: string, type: TransactionType) => Promise<void>;
  updateRuleCategory: (oldCategory: string, newCategory: string) => Promise<void>;
  deleteRule: (userId: string, ruleId: string) => Promise<void>;
  resetForSignOut: () => void;
}

export const useMerchantRulesStore = create<MerchantRulesState>((set, get) => ({
  rules: [],
  isLoading: false,

  loadRules: async (userId: string) => {
    if (!userId) return;
    try {
      const cached = localStorage.getItem(getRulesKey(userId));
      if (cached) {
        set({ rules: JSON.parse(cached) });
      }
      set({ isLoading: true });
      if (isSchemaCapabilityMissing(supabase, 'user_merchant_rules')) {
        set({ isLoading: false });
        return;
      }
      const { data, error } = await supabase
        .from('user_merchant_rules')
        .select('*')
        .eq('user_id', userId)
        .order('usage_count', { ascending: false });
      if (error) {
        if (isSchemaColumnOrTableMissingError(error)) {
          markSchemaCapabilityMissing(supabase, 'user_merchant_rules');
        }
        set({ isLoading: false });
      } else if (data) {
        localStorage.setItem(getRulesKey(userId), JSON.stringify(data));
        set({ rules: data as LearnedMerchantRule[], isLoading: false });
      } else {
        set({ isLoading: false });
      }
    } catch {
      set({ isLoading: false });
    }
  },

  recordManualRule: async (userId, merchant, category, type) => {
    const cleanMerchant = merchant.trim().toLowerCase();
    if (!cleanMerchant || !category) return;
    const existing = get().rules.find((r) => r.merchant_name === cleanMerchant);
    const optimistic: LearnedMerchantRule = {
      ...(existing || {}),
      user_id: userId,
      merchant_name: cleanMerchant,
      category,
      transaction_type: type,
      source: 'user_manual',
      confidence: 1,
      usage_count: (existing?.usage_count || 0) + 1,
    };
    const nextRules = existing
      ? get().rules.map((r) => (r.merchant_name === cleanMerchant ? optimistic : r))
      : [optimistic, ...get().rules];
    set({ rules: nextRules });
    localStorage.setItem(getRulesKey(userId), JSON.stringify(nextRules));

    if (isSchemaCapabilityMissing(supabase, 'user_merchant_rules')) return;

    try {
      const { error } = await supabase.from('user_merchant_rules').upsert(
        {
          user_id: userId,
          merchant_name: cleanMerchant,
          category,
          transaction_type: type,
          source: 'user_manual',
          confidence: 1,
          usage_count: optimistic.usage_count,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,merchant_name' }
      );
      if (error && isSchemaColumnOrTableMissingError(error)) {
        markSchemaCapabilityMissing(supabase, 'user_merchant_rules');
      }
    } catch {
      // non-fatal offline
    }
  },

  updateRuleCategory: async (oldCategory, newCategory) => {
    const cleanOld = oldCategory.trim().toLowerCase();
    const cleanNew = newCategory.trim();
    if (!cleanOld || !cleanNew || cleanOld === cleanNew.toLowerCase()) return;
    const current = get().rules;
    const affected = current.filter((r) => r.category.trim().toLowerCase() === cleanOld);
    if (affected.length === 0) return;

    const uid = affected[0]?.user_id;
    const nextRules = current.map((r) =>
      r.category.trim().toLowerCase() === cleanOld ? { ...r, category: cleanNew } : r
    );
    set({ rules: nextRules });
    if (uid) {
      localStorage.setItem(getRulesKey(uid), JSON.stringify(nextRules));
      if (isSchemaCapabilityMissing(supabase, 'user_merchant_rules')) return;
      try {
        const { error } = await supabase
          .from('user_merchant_rules')
          .update({ category: cleanNew, updated_at: new Date().toISOString() })
          .eq('user_id', uid)
          .ilike('category', oldCategory.trim());
        if (error && isSchemaColumnOrTableMissingError(error)) {
          markSchemaCapabilityMissing(supabase, 'user_merchant_rules');
        }
      } catch {
        // non-fatal offline
      }
    }
  },

  deleteRule: async (userId, ruleId) => {
    const next = get().rules.filter((r) => r.id !== ruleId);
    set({ rules: next });
    localStorage.setItem(getRulesKey(userId), JSON.stringify(next));
    if (isSchemaCapabilityMissing(supabase, 'user_merchant_rules')) return;
    try {
      const { error } = await supabase.from('user_merchant_rules').delete().eq('id', ruleId);
      if (error && isSchemaColumnOrTableMissingError(error)) {
        markSchemaCapabilityMissing(supabase, 'user_merchant_rules');
      }
    } catch {
      // non-fatal
    }
  },

  resetForSignOut: () => set({ rules: [], isLoading: false }),
}));
