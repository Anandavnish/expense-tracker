// Re-exports pure local parser core and adds Tier 2/3 Gemini escalation pipeline
import {
  TransactionParserInput,
  ParsedTransactionResult,
  parseTransaction,
  normalizeMerchantName,
  matchAccountToSource,
  normalizeDateToIso,
  extractTransactionDate,
  extractTransactionTime,
} from './transactionParserCore';
import { TransactionType } from '../types/database';
import { normalizeTimeTo24h } from '../utils/transactionSort';

export * from './transactionParserCore';


export interface PipelineOptions {
  imageUri?: string;
  base64?: string;
  mimeType?: string;
  enableGeminiEscalation?: boolean;
  onTeachRule?: (merchant: string, category: string, type: TransactionType) => void;
}

/**
 * Full unified pipeline:
 * 1. Executes deterministic OCR / text extraction and rule classification locally (0ms, 0 AI calls).
 * 2. If OCR produced completely empty/corrupt text, falls back to Tier 3 (Multimodal Vision Fallback).
 * 3. If Tier 1 confidence is high (amount known, recognized merchant, matched account), prefill directly (Tier 1).
 * 4. If Tier 1 confidence is low (needsGeminiAmount, needsGeminiMerchant, or unmatched bank), escalates via
 *    Tier 2: Structured Text + Bounding Box Coordinates (Gemini) — without transmitting raw pixels!
 */
export async function parseTransactionWithPipeline(
  input: TransactionParserInput,
  options?: PipelineOptions
): Promise<ParsedTransactionResult> {
  const rawTextTrimmed = (input.rawText || '').trim();
  const hasBlocks = Boolean(input.ocrBlocks && input.ocrBlocks.length > 0);
  const isCorruptedOrBlank = rawTextTrimmed.length < 15 && !hasBlocks;

  // TIER 3: Multimodal Vision Fallback — Strictly invoked ONLY when Tier 1 returns empty or near-empty text
  if (isCorruptedOrBlank && options?.imageUri && options?.enableGeminiEscalation) {
    try {
      const { parseReceiptWithGemini } = await import('./geminiService');
      const fullVisionRes = await parseReceiptWithGemini({
        imageUri: options.imageUri,
        base64: options.base64,
        mimeType: options.mimeType,
        availableCategories: input.availableCategories,
      });

      if (fullVisionRes.success && fullVisionRes.data) {
        const vData = fullVisionRes.data;
        const normMerchant =
          vData.merchant_or_person && vData.merchant_or_person !== 'Unknown'
            ? normalizeMerchantName(vData.merchant_or_person)
            : '';

        let matchedAccountId: string | undefined;
        let accountHint: string | undefined;
        if (input.userAccounts && input.userAccounts.length > 0) {
          const bankQuery = `${vData.detected_bank_or_source || ''} ${rawTextTrimmed}`.trim();
          matchedAccountId = matchAccountToSource(bankQuery, input.userAccounts);
          if (matchedAccountId) {
            const foundAcc = input.userAccounts.find((a) => a.id === matchedAccountId);
            if (foundAcc) accountHint = foundAcc.name;
          }
        }

        const tier3Result: ParsedTransactionResult = {
          amount: vData.amount,
          amountConfidence: vData.amount !== null ? 'high' : 'low',
          amountExtractionMethod: vData.amount !== null ? 'currency_regex' : 'none',
          upiRef: null,
          date: normalizeDateToIso(vData.date_if_present) || normalizeDateToIso('today'),
          time: normalizeTimeTo24h(vData.time_if_present) || extractTransactionTime(rawTextTrimmed),
          merchant: vData.merchant_or_person || 'Unknown',
          normalizedMerchant: normMerchant,
          merchantConfidence: vData.merchant_or_person !== 'Unknown' ? 'high' : 'low',
          suggestedCategory: vData.suggested_category || 'Uncategorized',
          suggestedType: vData.suggested_type || 'expense',
          isCategoryLearned: false,
          classificationSource: 'gemini_rule',
          accountHint,
          matchedAccountId,
          detectedBankOrSource: vData.detected_bank_or_source || undefined,
          rawText: rawTextTrimmed,
          needsGeminiAmount: vData.amount === null,
          needsGeminiMerchant: vData.merchant_or_person === 'Unknown',
          resolutionTier: 'tier3_vision_fallback',
        };

        if (options?.onTeachRule && vData.merchant_or_person && vData.merchant_or_person !== 'Unknown') {
          options.onTeachRule(vData.merchant_or_person, vData.suggested_category, vData.suggested_type);
        }

        console.log('[Boundary 2: transactionParser] Tier 3 Multimodal Vision completed:', {
          resolutionTier: tier3Result.resolutionTier,
          amount: tier3Result.amount,
          merchant: tier3Result.merchant,
          category: tier3Result.suggestedCategory,
          type: tier3Result.suggestedType,
          date: tier3Result.date,
          matchedAccountId: tier3Result.matchedAccountId,
        });

        return tier3Result;
      }
    } catch (e) {
      console.warn('[Boundary 2: transactionParser] Tier 3 full vision fallback failed:', e);
    }
  }

  // TIER 1: Run deterministic on-device parser (0ms, 0 network, 0 API calls)
  const result = parseTransaction(input);
  result.resolutionTier = 'tier1_local';

  // If Gemini escalation is disabled or not requested, return Tier 1 result
  if (!options?.enableGeminiEscalation) {
    console.log('[Boundary 2: transactionParser] Tier 1 deterministic completed (Escalation disabled):', {
      resolutionTier: result.resolutionTier,
      amount: result.amount,
      merchant: result.merchant,
      category: result.suggestedCategory,
      type: result.suggestedType,
      date: result.date,
      matchedAccountId: result.matchedAccountId,
    });
    return result;
  }

  // Tier 1 High Confidence check:
  // - Valid amount found
  // - Known merchant / classification source is not unrecognized
  // - Source account matched (or no user accounts configured)
  const isTier1HighConfidence =
    result.amount !== null &&
    (result.amountConfidence === 'high' || result.amountConfidence === 'medium') &&
    result.merchant !== 'Unknown' &&
    !result.needsGeminiMerchant &&
    (!input.userAccounts?.length || Boolean(result.matchedAccountId));

  if (isTier1HighConfidence) {
    console.log('[Boundary 2: transactionParser] Tier 1 High Confidence match resolved locally (0 API calls):', {
      resolutionTier: result.resolutionTier,
      amount: result.amount,
      merchant: result.merchant,
      category: result.suggestedCategory,
      type: result.suggestedType,
      date: result.date,
      matchedAccountId: result.matchedAccountId,
    });
    return result;
  }

  // TIER 2: Structured Text + Coordinate Escalation via Gemini
  // Triggered when local confidence is low (needsGeminiAmount, needsGeminiMerchant, or unmatched bank/source).
  // Sends structured JSON array of text blocks with spatial coordinates (y-pos, width, height) — NEVER raw pixels!
  try {
    const { escalateWithSpatialHierarchyGemini } = await import('./geminiService');
    const spatialRes = await escalateWithSpatialHierarchyGemini({
      blocks: input.ocrBlocks,
      rawText: input.rawText,
      availableCategories: input.availableCategories,
      userAccounts: input.userAccounts,
    });

    if (spatialRes.success && spatialRes.data) {
      const sData = spatialRes.data;
      result.resolutionTier = 'tier2_gemini_spatial';

      if (sData.amount !== null) {
        result.amount = sData.amount;
        result.amountConfidence = 'high';
        result.needsGeminiAmount = false;
        result.amountExtractionMethod = 'prominence_heuristic';
      }

      if (sData.merchant_or_person && sData.merchant_or_person !== 'Unknown') {
        result.merchant = sData.merchant_or_person;
        result.normalizedMerchant = normalizeMerchantName(sData.merchant_or_person);
        result.merchantConfidence = 'high';
      }

      if (sData.direction) {
        result.suggestedType = sData.direction === 'received' ? 'income' : 'expense';
      }

      if (sData.transaction_datetime) {
        const normDate = normalizeDateToIso(sData.transaction_datetime);
        if (normDate) {
          result.date = normDate;
        }
        const normTime = extractTransactionTime(sData.transaction_datetime);
        if (normTime) {
          result.time = normTime;
        }
      }
      if (!result.date) {
        result.date = extractTransactionDate(input.rawText) || normalizeDateToIso('today');
      }

      if (sData.suggested_category) {
        result.suggestedCategory = sData.suggested_category;
        result.classificationSource = 'gemini_rule';
        result.needsGeminiMerchant = false;

        if (options?.onTeachRule && result.merchant !== 'Unknown') {
          options.onTeachRule(result.merchant, sData.suggested_category, result.suggestedType);
        }
      }

      if (sData.detected_bank_or_source) {
        result.detectedBankOrSource = sData.detected_bank_or_source;
      }
      if (input.userAccounts && input.userAccounts.length > 0) {
        const bankQuery = `${sData.detected_bank_or_source || ''} ${input.rawText || ''}`.trim();
        const matched = matchAccountToSource(bankQuery, input.userAccounts);
        if (matched) {
          result.matchedAccountId = matched;
        }
      }
    }
  } catch (err) {
    console.warn('[Boundary 2: transactionParser] Tier 2 spatial escalation failed:', err);
  }

  console.log('[Boundary 2: transactionParser] parseTransactionWithPipeline completed:', {
    resolutionTier: result.resolutionTier,
    amount: result.amount,
    amountConfidence: result.amountConfidence,
    merchant: result.merchant,
    category: result.suggestedCategory,
    type: result.suggestedType,
    date: result.date,
    matchedAccountId: result.matchedAccountId,
    detectedBankOrSource: result.detectedBankOrSource,
  });

  return result;
}

