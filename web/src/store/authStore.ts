// web/src/store/authStore.ts
import { create } from 'zustand';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '../services/supabase';
import { useSettingsStore } from './settingsStore';
import { useMerchantRulesStore } from './merchantRulesStore';
import { getErrorMessage } from '../utils/errors';

interface AuthState {
  session: Session | null;
  user: User | null;
  isLoading: boolean;
  error: string | null;

  initializeAuth: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>;
  signInWithGoogle: () => Promise<{ error: Error | null }>;
  setPassword: (password: string) => Promise<{ success: boolean; error?: string }>;
  signOut: () => Promise<void>;
  clearError: () => void;
}

let lastBootstrappedUserId: string | null = null;
let authListenerSubscription: { unsubscribe: () => void } | null = null;

const bootstrapUserModules = (userId: string) => {
  if (lastBootstrappedUserId === userId) return;
  lastBootstrappedUserId = userId;
  useSettingsStore.getState().fetchGeminiApiKey(userId).catch(() => {});
  useMerchantRulesStore.getState().loadRules(userId).catch(() => {});
};

export const useAuthStore = create<AuthState>((set) => ({
  session: null,
  user: null,
  isLoading: true,
  error: null,

  initializeAuth: async () => {
    try {
      set({ isLoading: true, error: null });
      const { data, error } = await supabase.auth.getSession();
      if (error) {
        set({ session: null, user: null, isLoading: false, error: error.message });
        return;
      }
      set({ session: data.session, user: data.session?.user ?? null, isLoading: false });
      if (data.session?.user) {
        bootstrapUserModules(data.session.user.id);
      }

      if (authListenerSubscription) {
        authListenerSubscription.unsubscribe();
        authListenerSubscription = null;
      }
      const { data: listenerData } = supabase.auth.onAuthStateChange((_event, session) => {
        set({ session, user: session?.user ?? null });
        if (session?.user) {
          bootstrapUserModules(session.user.id);
        } else {
          lastBootstrappedUserId = null;
          useSettingsStore.getState().resetForSignOut();
          useMerchantRulesStore.getState().resetForSignOut();
        }
      });
      authListenerSubscription = listenerData.subscription;
    } catch (err: unknown) {
      set({ session: null, user: null, isLoading: false, error: getErrorMessage(err, 'Auth error') });
    }
  },

  signIn: async (email, password) => {
    set({ isLoading: true, error: null });
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) {
        set({ isLoading: false, error: error.message });
        return { error };
      }
      set({ session: data.session, user: data.user, isLoading: false, error: null });
      return { error: null };
    } catch (err: unknown) {
      const errorObj = err instanceof Error ? err : new Error(getErrorMessage(err, 'Sign-in failed'));
      set({ isLoading: false, error: errorObj.message });
      return { error: errorObj };
    }
  },

  signUp: async (email, password) => {
    set({ isLoading: true, error: null });
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
      });
      if (error) {
        set({ isLoading: false, error: error.message });
        return { error };
      }
      set({ session: data.session, user: data.user, isLoading: false, error: null });
      return { error: null };
    } catch (err: unknown) {
      const errorObj = err instanceof Error ? err : new Error(getErrorMessage(err, 'Sign-up failed'));
      set({ isLoading: false, error: errorObj.message });
      return { error: errorObj };
    }
  },

  signInWithGoogle: async () => {
    set({ isLoading: true, error: null });
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}${import.meta.env.BASE_URL}`,
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      if (error) {
        set({ isLoading: false, error: error.message });
        return { error };
      }
      return { error: null };
    } catch (err: unknown) {
      const errorObj = err instanceof Error ? err : new Error(getErrorMessage(err, 'Google Sign-In failed'));
      set({ isLoading: false, error: errorObj.message });
      return { error: errorObj };
    }
  },

  setPassword: async (password) => {
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      return { success: true };
    } catch (err: unknown) {
      return { success: false, error: getErrorMessage(err, 'Failed to update password') };
    }
  },

  signOut: async () => {
    set({ isLoading: true });
    try {
      await supabase.auth.signOut();
      lastBootstrappedUserId = null;
      useSettingsStore.getState().resetForSignOut();
      useMerchantRulesStore.getState().resetForSignOut();
    } finally {
      set({ session: null, user: null, isLoading: false, error: null });
    }
  },

  clearError: () => set({ error: null }),
}));
