// web/src/services/geminiService.ts
// Web port of app/src/services/geminiService.ts using the exact same Edge Function + Dynamic Model Discovery Cascade
import { supabase } from './supabase';
import {
  SPENDING_OVERVIEW_SYSTEM_PROMPT,
  cleanAndCapOverviewText,
  normalizeSuggestedType,
} from '@shared/utils/aiOverview';
import type { TransactionType } from '@shared/types/database';
import { getErrorMessage } from '../utils/errors';

export { SPENDING_OVERVIEW_SYSTEM_PROMPT, cleanAndCapOverviewText, normalizeSuggestedType };

interface GeminiModelEntry {
  name?: string;
  supportedGenerationMethods?: string[];
}

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } };

export interface ParsedReceiptData {
  amount?: number;
  merchant?: string;
  category?: string;
  type?: string;
  date?: string;
}

export interface WorkingModelConfig {
  model: string;
  apiVersion: 'v1beta' | 'v1';
}

let cachedWorkingModel: WorkingModelConfig | null = null;
let cachedKeyForModel: string | null = null;

const FALLBACK_MODEL_CANDIDATES = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
];

async function resolveWorkingGeminiModel(rawApiKey: string): Promise<WorkingModelConfig> {
  const apiKey = rawApiKey.trim().replace(/^["']|["']$/g, '');
  if (cachedKeyForModel === apiKey && cachedWorkingModel) return cachedWorkingModel;

  for (const apiVersion of ['v1beta', 'v1'] as const) {
    try {
      let res = await fetch(
        `https://generativelanguage.googleapis.com/${apiVersion}/models?key=${encodeURIComponent(apiKey)}`
      );
      if (!res.ok) {
        res = await fetch(`https://generativelanguage.googleapis.com/${apiVersion}/models`, {
          headers: { 'x-goog-api-key': apiKey },
        });
      }
      if (res.ok) {
        const body = (await res.json()) as { models?: GeminiModelEntry[] };
        const models = body.models || [];
        const supported = models.filter(
          (m) =>
            Array.isArray(m.supportedGenerationMethods) &&
            m.supportedGenerationMethods.includes('generateContent')
        );
        if (supported.length > 0) {
          const flashLite = supported.find((m) => {
            const n = (m.name || '').toLowerCase();
            return (n.includes('3.5') || n.includes('3.1') || n.includes('latest')) && n.includes('flash-lite');
          });
          const flash38 = supported.find((m) => (m.name || '').toLowerCase().includes('3.8-flash'));
          const flash35 = supported.find((m) => (m.name || '').toLowerCase().includes('3.5-flash'));
          const anyFlash = supported.find((m) => (m.name || '').toLowerCase().includes('flash'));
          const chosen = flashLite || flash38 || flash35 || anyFlash || supported[0];
          const cleanModelName = (chosen.name || '').replace(/^models\//, '');
          if (cleanModelName) {
            const config: WorkingModelConfig = { model: cleanModelName, apiVersion };
            cachedWorkingModel = config;
            cachedKeyForModel = apiKey;
            return config;
          }
        }
      }
    } catch {
      // continue
    }
  }
  return { model: 'gemini-3.5-flash-lite', apiVersion: 'v1beta' };
}

async function callGeminiDirect<T = unknown>(
  apiKey: string,
  prompt: string,
  inlineData?: { mimeType: string; data: string },
  isJson: boolean = false
): Promise<{ success: boolean; data?: T; error?: string; message?: string }> {
  const cleanedKey = apiKey.trim().replace(/^["']|["']$/g, '');
  const parts: GeminiPart[] = [{ text: prompt }];
  if (inlineData) {
    parts.push({ inlineData });
  }

  const requestBody: Record<string, unknown> = {
    contents: [{ parts }],
    generationConfig: {
      temperature: 0.2,
      ...(isJson ? { responseMimeType: 'application/json' } : {}),
    },
  };

  const modelConfig = await resolveWorkingGeminiModel(cleanedKey);
  const attempts: WorkingModelConfig[] = [modelConfig];
  for (const m of FALLBACK_MODEL_CANDIDATES) {
    if (m !== modelConfig.model) {
      attempts.push({ model: m, apiVersion: 'v1beta' });
      attempts.push({ model: m, apiVersion: 'v1' });
    }
  }

  let lastStatus: number | null = null;
  let lastMessage = '';

  for (const attempt of attempts) {
    try {
      const url = `https://generativelanguage.googleapis.com/${attempt.apiVersion}/models/${attempt.model}:generateContent?key=${encodeURIComponent(
        cleanedKey
      )}`;
      let res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      if (res.status === 401 || res.status === 403) {
        const retryRes = await fetch(
          `https://generativelanguage.googleapis.com/${attempt.apiVersion}/models/${attempt.model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cleanedKey },
            body: JSON.stringify(requestBody),
          }
        );
        if (retryRes.ok || retryRes.status !== 404) res = retryRes;
      }

      if (res.ok) {
        cachedWorkingModel = attempt;
        cachedKeyForModel = cleanedKey;
        const json = await res.json();
        const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) return { success: false, error: 'GENERIC_ERROR', message: 'Empty Gemini response.' };
        if (isJson) {
          const cleaned = text.replace(/^```json/, '').replace(/^```/, '').replace(/```$/, '').trim();
          return { success: true, data: JSON.parse(cleaned) as T };
        }
        return { success: true, data: text as T };
      }

      lastStatus = res.status;
      const errJson = await res.json().catch(() => null);
      lastMessage = errJson?.error?.message || '';
      const lower = lastMessage.toLowerCase();
      if ((res.status === 401 || res.status === 403) && lower.includes('api key')) {
        return { success: false, error: 'INVALID_KEY', message: lastMessage };
      }
      if (res.status === 429 && lower.includes('quota')) {
        return { success: false, error: 'RATE_LIMIT', message: lastMessage };
      }
    } catch (err: unknown) {
      lastMessage = getErrorMessage(err, 'Network error');
    }
  }

  return {
    success: false,
    error: 'GENERIC_ERROR',
    message: lastMessage || `Gemini request failed (${lastStatus || 'network'}).`,
  };
}

export async function getSpendingOverviewWithGeminiWeb(
  summary: Record<string, unknown>,
  apiKey?: string | null
): Promise<{ success: boolean; data?: string; error?: string; message?: string }> {
  if (
    typeof summary.transactionCount === 'number' &&
    typeof summary.distinctCategoriesCount === 'number' &&
    (summary.transactionCount < 5 || summary.distinctCategoriesCount < 2)
  ) {
    return {
      success: false,
      error: 'INSUFFICIENT_DATA',
      message: 'Log a few more transactions this month to unlock an overview',
    };
  }

  // 1. Try Supabase Edge Function ask-gemini first
  try {
    const { data, error } = await supabase.functions.invoke('ask-gemini', {
      body: { action: 'spending_overview', summary },
    });
    if (!error && data?.success && data?.data) {
      return { success: true, data: cleanAndCapOverviewText(String(data.data), 50) };
    }
  } catch {
    // fallback to direct Gemini call
  }

  // 2. Direct Gemini BYOK call
  if (!apiKey || !apiKey.trim()) {
    return {
      success: false,
      error: 'MISSING_KEY',
      message: 'Set up your Gemini API key in Settings to unlock AI insights.',
    };
  }

  const prompt = `${SPENDING_OVERVIEW_SYSTEM_PROMPT}\n\nAggregated Monthly Financial Data (JSON):\n${JSON.stringify(
    summary,
    null,
    2
  )}`;
  const directRes = await callGeminiDirect<string>(apiKey, prompt, undefined, false);
  if (directRes.success && directRes.data) {
    return { success: true, data: cleanAndCapOverviewText(String(directRes.data), 50) };
  }
  return directRes;
}

export async function parseReceiptWithGeminiVisionWeb(
  apiKey: string,
  file: File,
  categories: string[]
): Promise<{
  amount?: number;
  merchant?: string;
  category?: string;
  type?: TransactionType;
  date?: string;
}> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.split(',')[1] || '');
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const prompt = `Extract transaction details from this receipt/payment screenshot.
Return ONLY valid JSON with keys: amount (number), merchant (string), category (one of: ${categories.join(
    ', '
  )}), type ("expense" or "income" or "borrow_given" or "borrow_taken"), date ("YYYY-MM-DD" or null).`;

  const res = await callGeminiDirect<ParsedReceiptData>(
    apiKey,
    prompt,
    { mimeType: file.type || 'image/jpeg', data: base64 },
    true
  );
  if (!res.success || !res.data) {
    throw new Error(res.message || 'Gemini Vision request failed');
  }
  return {
    amount: res.data.amount,
    merchant: res.data.merchant,
    category: res.data.category,
    type: normalizeSuggestedType(res.data.type),
    date: res.data.date,
  };
}
