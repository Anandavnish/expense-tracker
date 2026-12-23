// app/test_web_mobile_sync.mjs
// Verifies shared Mobile + Web domain modules: bankPresets, financeMath, aiOverview, supabaseSync, logos, and WCAG theme contrasts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';

// Register lightweight ESM hook so Node v24 resolves extensionless `./foo` -> `./foo.ts` cleanly.
const loaderCode = `
  import fs from 'node:fs';
  import { fileURLToPath } from 'node:url';
  export async function resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[a-zA-Z0-9]+$/.test(specifier) && context.parentURL) {
      const candidate = new URL(specifier + '.ts', context.parentURL);
      if (candidate.protocol === 'file:' && fs.existsSync(fileURLToPath(candidate))) {
        return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  }
`;
register(`data:text/javascript,${encodeURIComponent(loaderCode)}`);

const {
  BANK_PRESETS_DATA,
  CARD_ISSUERS_DATA,
  getAccountDisplay,
  inferPresetFromText,
  resolveAccountPreset,
  resolveAccountBrandColor,
  buildFormattedAccountName,
  normalizePresetId,
} = await import('./src/constants/bankPresets.ts');

const {
  formatMonthLabel,
  calculateNetWorth,
  calculateCreditCardCycleDues,
  parseBorrowDetails,
  isCreditCardPaymentTx,
  mergeIncomeCategoriesWithDefaults,
  collapseCreditCardPaymentPairs,
  findPairedCreditCardPayment,
  getCreditCardPaymentDisplayInfo,
  computeCashflowTotals,
  computeMonthSpendingBreakdown,
  isTxExcludedFromSpending,
  isCategoryExcludedFromSpending,
  recomputeBudgetSummariesWithFilters,
  calculateSnapshotNetWorth,
  filterAccountsForNetWorth,
  isNetWorthFilterActive,
  calculateHistoricalNetWorth,
} = await import('./src/utils/financeMath.ts');

const {
  checkAiOverviewGate,
  cleanAndCapOverviewText,
  buildSpendingOverviewSummary,
} = await import('./src/utils/aiOverview.ts');

const {
  insertAccountSafe,
  updateAccountSafe,
  insertTransactionSafe,
  updateTransactionSafe,
  patchProfilePreferencesSafe,
  fetchAiOverviewsSafe,
  upsertAiOverviewSafe,
  mergeAccountMetadataPreferRemote,
  isSchemaColumnOrTableMissingError,
  isSchemaCapabilityMissing,
  resetSchemaCapabilitiesCache,
} = await import('./src/utils/supabaseSync.ts');

const { THEME_STYLES, getContrastTextColor } = await import('./src/theme/tokens.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function hexToRgb(hex) {
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map((ch) => ch + ch).join('');
  return [
    parseInt(c.slice(0, 2), 16),
    parseInt(c.slice(2, 4), 16),
    parseInt(c.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex) {
  const rgb = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

console.log('--- RUNNING MOBILE + WEB SHARED SYNC TESTS ---');

// 1. Bank presets & logo files
assert.equal(normalizePresetId('India_Post'), 'india post');
assert.equal(normalizePresetId('SBI-Card'), 'sbi card');
assert.equal(normalizePresetId('   '), '');
assert.equal(inferPresetFromText('State Bank of India'), 'SBI');
assert.equal(inferPresetFromText('Fino Payments Bank'), 'Fino');
assert.equal(inferPresetFromText('OneCard'), 'OneCard');
assert.equal(inferPresetFromText('Slice Super Card 0817'), 'Slice');

const sbiDisplay = getAccountDisplay({
  id: '1',
  user_id: 'u1',
  name: 'SBI • 0186',
  type: 'bank',
  current_balance: 5000,
  credit_limit: null,
  created_at: '',
  updated_at: '',
});
assert.equal(sbiDisplay.title, 'SBI • 0186');

const formattedSbi = buildFormattedAccountName('bank', 'SBI', '0186');
assert.equal(formattedSbi, 'SBI • 0186');
assert.equal(buildFormattedAccountName('bank', 'Custom', '   '), 'Bank Account');
assert.equal(buildFormattedAccountName('cash', '', ''), 'Cash Wallet');

const sliceInferred = inferPresetFromText('Slice Super Card 0817');
assert.equal(sliceInferred, 'Slice');

const fAcc = {
  id: 'a1',
  user_id: 'u1',
  name: 'Fino • 2624',
  type: 'bank',
  current_balance: 1200,
  credit_limit: null,
  bank_preset: null,
  custom_color: '#123456',
  created_at: '',
  updated_at: '',
};
assert.equal(resolveAccountPreset(fAcc), 'Fino');
assert.equal(resolveAccountBrandColor(fAcc), '#123456');

const expectedLogoFiles = {
  SBI: 'sbi.png',
  'India Post': 'ippb.png',
  HDFC: 'hdfc.png',
  Canara: 'canara.png',
  PNB: 'pnb.png',
  BOB: 'bob.png',
  Fino: 'fino.png',
  'SBI Card': 'sbi_card.png',
  ICICI: 'icici.png',
  Axis: 'axis.png',
  Kotak: 'kotak.png',
  Slice: 'slice.png',
  OneCard: 'onecard.png',
};
const logosDir = path.join(__dirname, 'assets', 'logos');
for (const p of [...BANK_PRESETS_DATA, ...CARD_ISSUERS_DATA]) {
  if (p.code !== 'Custom') {
    const fileName = expectedLogoFiles[p.code];
    assert.ok(fileName, `Unexpected preset code without logo mapping: ${p.code}`);
    const pngPath = path.join(logosDir, fileName);
    assert.ok(fs.existsSync(pngPath), `Missing PNG logo file: ${pngPath}`);
  }
}
console.log('✅ Test 1 Passed: Bank/card presets, formatting, and all PNG logo assets verified');

// 2. Finance Math
assert.equal(formatMonthLabel('2026-12', 'long'), 'December 2026');
assert.equal(formatMonthLabel('2026-01', 'short'), 'Jan 2026');

const nw = calculateNetWorth(
  [
    { id: 'b1', user_id: 'u', name: 'SBI', type: 'bank', current_balance: 10000, credit_limit: null, created_at: '', updated_at: '' },
    { id: 'c1', user_id: 'u', name: 'Cash', type: 'cash', current_balance: 500, credit_limit: null, created_at: '', updated_at: '' },
    // Credit card debt is stored as negative balance (-2000 = ₹2,000 owed)
    { id: 'cc1', user_id: 'u', name: 'Slice CC', type: 'credit_card', current_balance: -2000, credit_limit: 20000, created_at: '', updated_at: '' },
  ],
  [],
  [],
  [
    { id: 'l1', user_id: 'u', person_name: 'Amit', type: 'lent', principal: 1500, date: '2026-12-01', due_date: null, linked_transaction_id: null, created_at: '', updated_at: '' },
    { id: 'l2', user_id: 'u', person_name: 'Neha', type: 'borrowed', principal: 400, date: '2026-12-01', due_date: null, linked_transaction_id: null, created_at: '', updated_at: '' },
  ],
  []
);
// 10000 + 500 + 1500 - 2000 - 400 = 9600
assert.equal(nw, 9600);

const ccDues = calculateCreditCardCycleDues(
  {
    id: 'cc1',
    user_id: 'u',
    name: 'HDFC CC',
    type: 'credit_card',
    current_balance: -3000,
    credit_limit: 50000,
    billing_cycle_day: 20,
    payment_due_day: 5,
    current_statement_billed_due: 1200,
    current_statement_date: '2026-11-20',
    created_at: '',
    updated_at: '',
  },
  [
    { id: 't1', user_id: 'u', account_id: 'cc1', type: 'expense', amount: 1800, category: 'Food', note: 'Dinner', date: '2026-12-01', source: 'manual', created_at: '' },
  ],
  '2026-12-08'
);
assert.equal(ccDues.totalDues, 3000);
assert.ok(ccDues.billedDues >= 0 && ccDues.unbilledDues >= 0);

const borrowParsed = parseBorrowDetails({
  id: 'l_b',
  user_id: 'u',
  person_name: 'Rohan',
  amount: 250,
  status: 'pending',
  type: 'lent',
  linked_transaction_id: null,
  date: '2026-12-02',
  created_at: '',
  updated_at: '',
});
assert.equal(borrowParsed.displayName, 'Rohan');
assert.equal(borrowParsed.type, 'lent');
console.log('✅ Test 2 Passed: Finance math (net worth, CC dues, borrow parsing) verified');

// 3. AI Overview helpers
const sampleTxs = [
  { id: '1', user_id: 'u', type: 'expense', amount: 1500, category: 'Food', note: 'Swiggy', date: '2026-12-05', source: 'manual', created_at: '' },
  { id: '2', user_id: 'u', type: 'expense', amount: 400, category: 'Food', note: 'Cafe', date: '2026-12-05', source: 'manual', created_at: '' },
  { id: '3', user_id: 'u', type: 'expense', amount: 600, category: 'Travel', note: 'Uber', date: '2026-12-06', source: 'manual', created_at: '' },
  { id: '4', user_id: 'u', type: 'expense', amount: 500, category: 'Shopping', note: 'Amazon', date: '2026-12-07', source: 'manual', created_at: '' },
];
assert.equal(checkAiOverviewGate(sampleTxs, '2026-12').isGated, true); // only 4 txs
assert.equal(checkAiOverviewGate(sampleTxs.map((t) => ({ ...t, category: 'Food' })).concat({ ...sampleTxs[0], id: '5', category: 'Food' }), '2026-12').isGated, true); // only 1 category
const unlockedGate = checkAiOverviewGate(sampleTxs.concat({ ...sampleTxs[0], id: '5', category: 'Food' }), '2026-12');
assert.equal(unlockedGate.isGated, false);

const capped = cleanAndCapOverviewText(Array.from({ length: 140 }, (_, i) => `w${i}`).join(' '), 120);
assert.ok(capped.split(/\s+/).length <= 121); // 120 words with trailing ellipsis

const summary = buildSpendingOverviewSummary({
  selectedMonth: '2026-12',
  formattedMonthLabel: 'December 2026',
  monthTransactions: unlockedGate.monthTransactions,
  distinctCategoriesCount: unlockedGate.distinctCategoriesCount,
  isHistorical: false,
  fullNetWorth: 9600,
  liquidTotal: 10500,
  totalLent: 1500,
  pendingLentCount: 1,
  totalBorrowed: 400,
  pendingBorrowedCount: 1,
  totalCreditDebt: 2000,
  creditCardBilledDue: 1200,
  creditCardUnbilledDue: 800,
  totalCreditLimit: 20000,
  totalAvailCredit: 18000,
  budgetLimit: 5000,
  budgetSpent: 3000,
});
assert.equal(summary.budgetLimit, 5000);
assert.equal(summary.budgetSpent, 3000);
assert.equal(summary.transactionCount, 5);
const summaryNoBudget = buildSpendingOverviewSummary({
  selectedMonth: '2026-12',
  formattedMonthLabel: 'December 2026',
  monthTransactions: unlockedGate.monthTransactions,
  distinctCategoriesCount: unlockedGate.distinctCategoriesCount,
  isHistorical: true,
  fullNetWorth: 9600,
  liquidTotal: 10500,
  totalLent: 1500,
  pendingLentCount: 1,
  totalBorrowed: 400,
  pendingBorrowedCount: 1,
  totalCreditDebt: 2000,
  creditCardBilledDue: 1200,
  creditCardUnbilledDue: 800,
  totalCreditLimit: 0,
  totalAvailCredit: 0,
  budgetLimit: 0,
  budgetSpent: 0,
});
assert.equal('budgetLimit' in summaryNoBudget, false);
console.log('✅ Test 3 Passed: AI overview gating, summary, and capping verified');

// 4. Schema-safe Supabase sync fallback tests
assert.equal(isSchemaColumnOrTableMissingError({ code: '42703' }), true);
assert.equal(isSchemaColumnOrTableMissingError({ code: 'PGRST204', message: "Could not find the 'bank_preset' column" }), true);
assert.equal(isSchemaColumnOrTableMissingError({ code: '23505', message: 'duplicate key' }), false);

const attemptedPayloads = [];
const mockSupabaseMissingCols = {
  from(table) {
    return {
      insert(payload) {
        attemptedPayloads.push({ table, op: 'insert', payload });
        return {
          select() {
            return {
              single: async () => {
                if ('bank_preset' in payload || 'billing_cycle_day' in payload) {
                  return { data: null, error: { code: '42703', message: 'column does not exist' } };
                }
                return { data: { id: 'acc_new', ...payload }, error: null };
              },
            };
          },
        };
      },
      update(payload) {
        attemptedPayloads.push({ table, op: 'update', payload });
        return {
          eq: async () => {
            if ('bank_preset' in payload || 'billing_cycle_day' in payload) {
              return { error: { code: 'PGRST204', message: 'Could not find column' } };
            }
            return { error: null };
          },
        };
      },
      select() {
        return {
          eq() {
            return {
              maybeSingle: async () => ({ data: { preferences: { account_meta: { existing: { bank_preset: 'sbi' } } } }, error: null }),
              then: (resolve) => resolve({ data: [{ month: '2026-12', content: 'Overview synced', generated_at: '2026-12-08T00:00:00Z' }], error: null }),
            };
          },
        };
      },
      upsert: async (payload) => {
        attemptedPayloads.push({ table, op: 'upsert', payload });
        return { error: null };
      },
    };
  },
};

const insertRes = await insertAccountSafe(mockSupabaseMissingCols, {
  user_id: 'u1',
  name: 'SBI • 0186',
  type: 'bank',
  current_balance: 1000,
  bank_preset: 'sbi',
  billing_cycle_day: 20,
});
assert.equal(insertRes.error, null);
assert.equal(insertRes.data.id, 'acc_new');
// Should have attempted full -> cycle -> core (3 attempts)
assert.equal(attemptedPayloads.filter((x) => x.op === 'insert').length, 3);

const updRes = await updateAccountSafe(mockSupabaseMissingCols, 'acc_new', {
  name: 'SBI • 0186',
  bank_preset: 'sbi',
  billing_cycle_day: 15,
});
assert.equal(updRes.error, null);
assert.equal(attemptedPayloads.filter((x) => x.op === 'update').length, 3);

await patchProfilePreferencesSafe(mockSupabaseMissingCols, 'u1', {
  theme_mode: 'light',
  theme_style: 'warm_executive',
  account_meta: { acc_new: { bank_preset: 'fino' } },
});
const prefUpdate = attemptedPayloads.find((x) => x.table === 'profiles' && x.op === 'update');
assert.ok(prefUpdate, 'Expected profiles update');
assert.equal(prefUpdate.payload.preferences.account_meta.existing.bank_preset, 'sbi');
assert.equal(prefUpdate.payload.preferences.account_meta.acc_new.bank_preset, 'fino');

await upsertAiOverviewSafe(mockSupabaseMissingCols, 'u1', '2026-12', 'Test insight.', '2026-12-08T01:00:00Z');
const fetchedOverviews = await fetchAiOverviewsSafe(mockSupabaseMissingCols, 'u1');
assert.equal(fetchedOverviews['2026-12']?.text, 'Overview synced');

// Test missing table resilience
const missingTableSupabase = {
  from() {
    return {
      select() { return { eq: async () => ({ data: null, error: { code: '42P01', message: 'relation does not exist' } }) }; },
      upsert: async () => { throw new Error('table missing'); },
    };
  },
};
const emptyOverviews = await fetchAiOverviewsSafe(missingTableSupabase, 'u1');
assert.deepEqual(emptyOverviews, {});
const upsertFailed = await upsertAiOverviewSafe(missingTableSupabase, 'u1', '2026-12', 'Test', '2026-12-08T00:00:00Z');
assert.equal(upsertFailed, false);

// Regression test: transient read error in patchProfilePreferencesSafe must NOT overwrite existing prefs
let updateCalledOnReadErr = false;
const transientReadErrorSupabase = {
  from() {
    return {
      select() {
        return {
          eq() {
            return {
              maybeSingle: async () => ({ data: null, error: { message: 'network timeout' } }),
            };
          },
        };
      },
      update() {
        updateCalledOnReadErr = true;
        return { eq: async () => ({ error: null }) };
      },
    };
  },
};
await patchProfilePreferencesSafe(transientReadErrorSupabase, 'u1', { theme_mode: 'dark' });
assert.equal(updateCalledOnReadErr, false, 'patchProfilePreferencesSafe must abort on transient read error');

// Regression test: deep merge per accountId inside account_meta
const deepMergePayloads = [];
const deepMergeSupabase = {
  from() {
    return {
      select() {
        return {
          eq() {
            return {
              maybeSingle: async () => ({
                data: {
                  preferences: {
                    account_meta: {
                      acc1: { bank_preset: 'HDFC', billing_cycle_day: 20 },
                    },
                  },
                },
                error: null,
              }),
            };
          },
        };
      },
      update(payload) {
        deepMergePayloads.push(payload);
        return { eq: async () => ({ error: null }) };
      },
    };
  },
};
await patchProfilePreferencesSafe(deepMergeSupabase, 'u1', {
  account_meta: { acc1: { custom_color: '#10B981' } },
});
assert.equal(deepMergePayloads[0].preferences.account_meta.acc1.bank_preset, 'HDFC');
assert.equal(deepMergePayloads[0].preferences.account_meta.acc1.billing_cycle_day, 20);
assert.equal(deepMergePayloads[0].preferences.account_meta.acc1.custom_color, '#10B981');

// Regression test: mergeAccountMetadataPreferRemote prefers remote Realtime update over stale local metadata
const mergedAcc = mergeAccountMetadataPreferRemote(
  {
    id: 'acc1',
    user_id: 'u1',
    name: 'HDFC • 4412',
    type: 'bank',
    current_balance: 5000,
    credit_limit: null,
    bank_preset: 'HDFC',
    custom_color: null,
    created_at: '',
    updated_at: '',
  },
  { bank_preset: 'SBI', custom_color: '#EF4444' },
  { bank_preset: 'SBI', custom_color: '#EF4444' }
);
assert.equal(mergedAcc.bank_preset, 'HDFC');
assert.equal(mergedAcc.custom_color, null);

// Regression test: insertTransactionSafe + updateTransactionSafe with missing optional columns + source constraint + session capability cache
const txAttemptLogs = [];
const mockTxClient = {
  from(table) {
    return {
      insert(payload) {
        txAttemptLogs.push({ table, op: 'insert', payload });
        return {
          select() {
            return {
              single: async () => {
                if ('friend_name' in payload) {
                  return { data: null, error: { code: 'PGRST204', message: "Could not find the 'friend_name' column of 'transactions' in the schema cache" } };
                }
                if ('paid_by_friend' in payload) {
                  return { data: null, error: { code: 'PGRST204', message: "Could not find the 'paid_by_friend' column of 'transactions' in the schema cache" } };
                }
                if ('transaction_time' in payload) {
                  return { data: null, error: { code: 'PGRST204', message: "Could not find the 'transaction_time' column of 'transactions' in the schema cache" } };
                }
                if (payload.source === 'sms') {
                  return { data: null, error: { code: '23514', message: 'violates check constraint "transactions_source_check"' } };
                }
                return { data: { id: 'tx_saved_1', ...payload }, error: null };
              },
            };
          },
        };
      },
      update(payload) {
        txAttemptLogs.push({ table, op: 'update', payload });
        return {
          eq: () => ({
            select: () => ({
              single: async () => {
                if ('transaction_time' in payload) {
                  return { data: null, error: { code: 'PGRST204', message: "Could not find the 'transaction_time' column of 'transactions'" } };
                }
                return { data: { id: 'tx_saved_1', ...payload }, error: null };
              },
            }),
          }),
        };
      },
      select() {
        txAttemptLogs.push({ table, op: 'select' });
        return {
          eq: async () => ({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.ai_overviews' in the schema cache" } }),
        };
      },
    };
  },
};

// First friend-paid SMS insert probes & strips unsupported columns cleanly
const txRes1 = await insertTransactionSafe(mockTxClient, {
  user_id: 'u1',
  account_id: null,
  type: 'expense',
  amount: 25,
  category: 'Food',
  note: '[Paid by Rahul] Tea',
  date: '2026-12-08',
  source: 'sms',
  transaction_time: '18:30:00',
  paid_by_friend: true,
  friend_name: 'Rahul',
});
assert.equal(txRes1.error, null);
assert.equal(txRes1.data.id, 'tx_saved_1');
assert.equal(txRes1.data.source, 'manual');
assert.equal(isSchemaCapabilityMissing(mockTxClient, 'transactions.friend_name'), true);
assert.equal(isSchemaCapabilityMissing(mockTxClient, 'transactions.transaction_time'), true);
assert.equal(isSchemaCapabilityMissing(mockTxClient, 'transactions.source_sms'), true);

// Second insert with cached missing capabilities should succeed in a single insert attempt!
const beforeCount = txAttemptLogs.filter((x) => x.op === 'insert').length;
const txRes2 = await insertTransactionSafe(mockTxClient, {
  user_id: 'u1',
  account_id: 'acc1',
  type: 'expense',
  amount: 40,
  category: 'Food',
  note: 'Snacks',
  date: '2026-12-08',
  source: 'sms',
  transaction_time: '19:00:00',
  paid_by_friend: false,
  friend_name: null,
});
assert.equal(txRes2.error, null);
assert.equal(txAttemptLogs.filter((x) => x.op === 'insert').length, beforeCount + 1);

const txUpdRes = await updateTransactionSafe(mockTxClient, 'tx_saved_1', {
  amount: 50,
  transaction_time: '19:15:00',
}, { returnRow: true });
assert.equal(txUpdRes.error, null);
assert.equal(txUpdRes.data.amount, 50);

// Missing table check caches after first 404/PGRST205
await fetchAiOverviewsSafe(mockTxClient, 'u1');
await fetchAiOverviewsSafe(mockTxClient, 'u1');
assert.equal(txAttemptLogs.filter((x) => x.op === 'select').length, 1);
resetSchemaCapabilitiesCache(mockTxClient);
await fetchAiOverviewsSafe(mockTxClient, 'u1');
assert.equal(txAttemptLogs.filter((x) => x.op === 'select').length, 2);

console.log('✅ Test 4 Passed: Schema-safe Supabase fallbacks, deep merges & Realtime precedence verified');

// 5. WCAG contrast verification across all 6 Theme Styles (Dark + Light)
for (const [styleName, styleObj] of Object.entries(THEME_STYLES)) {
  for (const mode of ['dark', 'light']) {
    const tokens = styleObj[mode];
    const primaryRatio = contrastRatio(tokens.primary, tokens.onPrimary);
    const containerRatio = contrastRatio(tokens.primaryContainer, tokens.onPrimaryContainer);
    const bgRatio = contrastRatio(tokens.background, tokens.onBackground);
    const surfaceRatio = contrastRatio(tokens.surface, tokens.onSurface);
    assert.ok(primaryRatio >= 3.0, `${styleName}.${mode} primary vs onPrimary contrast too low: ${primaryRatio.toFixed(2)}`);
    assert.ok(containerRatio >= 4.5, `${styleName}.${mode} primaryContainer vs onPrimaryContainer contrast too low: ${containerRatio.toFixed(2)}`);
    assert.ok(bgRatio >= 7.0, `${styleName}.${mode} bg vs onBackground contrast too low: ${bgRatio.toFixed(2)}`);
    assert.ok(surfaceRatio >= 7.0, `${styleName}.${mode} surface vs onSurface contrast too low: ${surfaceRatio.toFixed(2)}`);
    assert.ok(getContrastTextColor(tokens.primary));
  }
}
console.log('✅ Test 5 Passed: All 6 theme palettes pass WCAG AA/AAA text & button contrast');

// 6. Credit Card Bill Pairing, Cashflow Totals Exclusion, and Pocket Money Income Categories
const bankAcc = {
  id: 'acc_sbi',
  user_id: 'u1',
  name: 'SBI',
  type: 'bank',
  current_balance: 15000,
  credit_limit: null,
  created_at: '',
  updated_at: '',
};
const cardAcc = {
  id: 'acc_hdfc_cc',
  user_id: 'u1',
  name: 'HDFC Card',
  type: 'credit_card',
  current_balance: -5000,
  credit_limit: 50000,
  created_at: '',
  updated_at: '',
};
const cardAcc2 = {
  id: 'acc_axis_cc',
  user_id: 'u1',
  name: 'Axis Card',
  type: 'credit_card',
  current_balance: -2000,
  credit_limit: 30000,
  created_at: '',
  updated_at: '',
};

const ccPairTxs = [
  // Card leg slightly newer timestamp than bank leg (sequential DB insert order)
  {
    id: 'tx_card_1',
    user_id: 'u1',
    account_id: 'acc_hdfc_cc',
    type: 'income',
    amount: 5000,
    category: 'Credit Card Payment',
    note: 'Bill payment from SBI',
    date: '2026-12-10',
    source: 'manual',
    created_at: '2026-12-10T10:00:01.000Z',
  },
  {
    id: 'tx_bank_1',
    user_id: 'u1',
    account_id: 'acc_sbi',
    type: 'expense',
    amount: 5000,
    category: 'Credit Card Payment',
    note: 'Bill payment to HDFC Card',
    date: '2026-12-10',
    source: 'manual',
    created_at: '2026-12-10T10:00:00.000Z',
  },
  // Second payment same day & same amount to a different card
  {
    id: 'tx_card_2',
    user_id: 'u1',
    account_id: 'acc_axis_cc',
    type: 'income',
    amount: 5000,
    category: 'Credit Card Payment',
    note: 'Bill payment from SBI',
    date: '2026-12-10',
    source: 'manual',
    created_at: '2026-12-10T10:05:01.000Z',
  },
  {
    id: 'tx_bank_2',
    user_id: 'u1',
    account_id: 'acc_sbi',
    type: 'expense',
    amount: 5000,
    category: 'Credit Card Payment',
    note: 'Bill payment to Axis Card',
    date: '2026-12-10',
    source: 'manual',
    created_at: '2026-12-10T10:05:00.000Z',
  },
  // Real Pocket Money income and Food expense
  {
    id: 'tx_inc_1',
    user_id: 'u1',
    account_id: 'acc_sbi',
    type: 'income',
    amount: 3000,
    category: 'Pocket Money',
    note: 'Monthly pocket money',
    date: '2026-12-01',
    source: 'manual',
    created_at: '2026-12-01T09:00:00.000Z',
  },
  {
    id: 'tx_exp_1',
    user_id: 'u1',
    account_id: 'acc_hdfc_cc',
    type: 'expense',
    amount: 800,
    category: 'Food',
    note: 'Dinner',
    date: '2026-12-02',
    source: 'manual',
    created_at: '2026-12-02T20:00:00.000Z',
  },
];

assert.equal(isCreditCardPaymentTx(ccPairTxs[0]), true);
assert.equal(isCreditCardPaymentTx(ccPairTxs[4]), false);

const collapsed = collapseCreditCardPaymentPairs(ccPairTxs, [bankAcc, cardAcc, cardAcc2]);
// 2 pairs (4 raw CC rows) -> 2 collapsed rows + 1 income + 1 expense = 4 total rows
assert.equal(collapsed.length, 4);
assert.equal(collapsed[0].transaction.id, 'tx_bank_1');
assert.equal(collapsed[0].pairedTransaction?.id, 'tx_card_1');
assert.equal(collapsed[1].transaction.id, 'tx_bank_2');
assert.equal(collapsed[1].pairedTransaction?.id, 'tx_card_2');

const paired1 = findPairedCreditCardPayment(ccPairTxs[0], ccPairTxs, [bankAcc, cardAcc, cardAcc2]);
assert.equal(paired1?.id, 'tx_bank_1');
const paired2 = findPairedCreditCardPayment(ccPairTxs[3], ccPairTxs, [bankAcc, cardAcc, cardAcc2]);
assert.equal(paired2?.id, 'tx_card_2');

const displayInfo1 = getCreditCardPaymentDisplayInfo(
  collapsed[0].transaction,
  collapsed[0].pairedTransaction,
  [bankAcc, cardAcc, cardAcc2]
);
assert.equal(displayInfo1.routeLabel, 'SBI → HDFC Card');
assert.equal(displayInfo1.title, 'Card Bill • HDFC Card');

// Cashflow totals MUST exclude Credit Card Payment from BOTH totalIncome and totalExpense
const cashflow = computeCashflowTotals(ccPairTxs);
assert.equal(cashflow.totalIncome, 3000);
assert.equal(cashflow.totalExpense, 800);

// Customizable income categories include Pocket Money by default and exclude Credit Card Payment
const defaultIncCats = mergeIncomeCategoriesWithDefaults(null, []);
assert.equal(defaultIncCats[0], 'Pocket Money');
assert.equal(defaultIncCats.includes('Allowance'), false);
assert.equal(defaultIncCats.includes('Credit Card Payment'), false);
assert.equal(defaultIncCats.includes('Other'), true);

const customIncCats = mergeIncomeCategoriesWithDefaults(
  ['Stipend', 'Pocket Money', 'Credit Card Payment', 'Freelance'],
  ['freelance']
);
assert.deepEqual(customIncCats, ['Stipend', 'Pocket Money', 'Other']);

console.log('✅ Test 6 Passed: Credit card bill pairing, income exclusion, and Pocket Money category defaults verified');

// 7. Spending Exclusions, Budget Filtering, Net Worth Customization & Safe Sync Fallback
const nwAccounts = [
  { id: 'nw_bank', user_id: 'u1', name: 'SBI', type: 'bank', current_balance: 85000, calibrated_balance: null },
  { id: 'nw_cash', user_id: 'u1', name: 'Cash', type: 'cash', current_balance: 5000, calibrated_balance: null },
  { id: 'nw_cc', user_id: 'u1', name: 'HDFC Card', type: 'credit_card', current_balance: -4000, credit_limit: 50000, calibrated_balance: null },
];
const nwLoans = [
  { id: 'nwl1', user_id: 'u1', person_name: 'Amit', principal: 6000, type: 'lent', status: 'pending', date: '2026-12-01', created_at: '', updated_at: '' },
  { id: 'nwl2', user_id: 'u1', person_name: 'Neha', principal: 2000, type: 'borrowed', status: 'pending', date: '2026-12-02', created_at: '', updated_at: '' },
];
// Full NW = 85000 + 5000 - 4000 + 6000 - 2000 = 90000
assert.equal(calculateNetWorth(nwAccounts, [], [], nwLoans, []), 90000);
assert.equal(isNetWorthFilterActive({}), false);

const nwFilter = {
  excludedAccountIds: ['nw_bank'],
  excludeLent: true,
  excludeBorrowed: false,
};
assert.equal(isNetWorthFilterActive(nwFilter), true);
assert.equal(filterAccountsForNetWorth(nwAccounts, nwFilter).length, 2);
// Filtered NW = 5000 (cash) - 4000 (cc) + 0 (lent excluded) - 2000 (borrowed) = -1000
assert.equal(calculateNetWorth(nwAccounts, [], [], nwLoans, [], nwFilter), -1000);

// Snapshot Net Worth filter respects per-account + lent/borrowed toggles
const sampleSnap = {
  id: 'snap-dec',
  user_id: 'u1',
  month: '2026-11',
  net_worth: 90000,
  accounts_snapshot: [
    { id: 'nw_bank', name: 'SBI', type: 'bank', current_balance: 85000 },
    { id: 'nw_cash', name: 'Cash', type: 'cash', current_balance: 5000 },
    { id: 'nw_cc', name: 'HDFC Card', type: 'credit_card', current_balance: -4000 },
  ],
  loans_snapshot: [
    { id: 'nwl1', person_name: 'Amit', type: 'lent', amount: 6000, date: '2026-11-05' },
    { id: 'nwl2', person_name: 'Neha', type: 'borrowed', amount: 2000, date: '2026-11-06' },
  ],
};
assert.equal(calculateSnapshotNetWorth(sampleSnap, nwFilter), -1000);
assert.equal(calculateSnapshotNetWorth(sampleSnap, {}), 90000);

// Spending exclusions (per-category + per-transaction)
const exclusionFilter = {
  excludedCategories: ['navneet allen fee'],
  excludedTxIds: ['tx_other_big'],
};
assert.equal(isCategoryExcludedFromSpending('Navneet Allen fee', exclusionFilter.excludedCategories), true);
assert.equal(isCategoryExcludedFromSpending('Food', exclusionFilter.excludedCategories), false);

const spendingTxs = [
  { id: 'tx_fee', user_id: 'u1', account_id: 'nw_bank', type: 'expense', amount: 75200, category: 'Navneet Allen fee', note: 'Semester fee', date: '2026-12-03', source: 'manual', created_at: '' },
  { id: 'tx_food', user_id: 'u1', account_id: 'nw_bank', type: 'expense', amount: 2361, category: 'Food', note: 'Tiffin', date: '2026-12-04', source: 'manual', created_at: '' },
  { id: 'tx_other_big', user_id: 'u1', account_id: 'nw_bank', type: 'expense', amount: 5000, category: 'Other', note: 'Exam laptop repair', date: '2026-12-05', source: 'manual', created_at: '' },
  { id: 'tx_other_small', user_id: 'u1', account_id: 'nw_bank', type: 'expense', amount: 400, category: 'Other', note: 'Stationery', date: '2026-12-06', source: 'manual', created_at: '' },
  { id: 'tx_flag', user_id: 'u1', account_id: 'nw_bank', type: 'expense', amount: 1500, category: 'Shopping', note: 'Dad shirt', date: '2026-12-07', source: 'manual', exclude_from_spending: true, created_at: '' },
];
assert.equal(isTxExcludedFromSpending(spendingTxs[0], exclusionFilter), true);
assert.equal(isTxExcludedFromSpending(spendingTxs[4], exclusionFilter), true);
assert.equal(isTxExcludedFromSpending(spendingTxs[1], exclusionFilter), false);

const breakdownHidden = computeMonthSpendingBreakdown({
  transactions: spendingTxs,
  categories: ['Food', 'Other', 'Shopping', 'Navneet Allen fee'],
  month: '2026-12',
  filter: exclusionFilter,
  includeExcluded: false,
});
assert.equal(breakdownHidden.includedExpenseTotal, 2761); // 2361 (Food) + 400 (Other)
assert.equal(breakdownHidden.excludedTotal, 81700); // 75200 + 5000 + 1500
assert.equal(breakdownHidden.excludedTxCount, 3);
assert.equal(breakdownHidden.categorySpendingMap['Food'], 2361);
assert.equal(breakdownHidden.categorySpendingMap['Other'], 400);
assert.equal(breakdownHidden.categorySpendingMap['Shopping'], 0);
assert.equal(breakdownHidden.categorySpendingMap['Navneet Allen fee'] || 0, 0);
assert.equal(breakdownHidden.excludedCategorySpendingMap['Navneet Allen fee'], 75200);
assert.equal(breakdownHidden.excludedCategoryNames.includes('Navneet Allen fee'), true);

const breakdownShownAll = computeMonthSpendingBreakdown({
  transactions: spendingTxs,
  categories: ['Food', 'Other', 'Shopping', 'Navneet Allen fee'],
  month: '2026-12',
  filter: exclusionFilter,
  includeExcluded: true,
});
assert.equal(breakdownShownAll.categorySpendingMap['Navneet Allen fee'], 75200);
assert.equal(breakdownShownAll.categorySpendingMap['Other'], 5400);
assert.equal(breakdownShownAll.categorySpendingMap['Shopping'], 1500);
assert.equal(breakdownShownAll.includedExpenseTotal, 2761); // Overall budget metric stays filtered

// Budget summary recalculation: Overall excludes both category + per-tx; category budget keeps category total minus manual per-tx exclusions
const recomputedBudgets = recomputeBudgetSummariesWithFilters(
  [
    { budget_id: 'b_all', user_id: 'u1', category: null, monthly_limit: 10000, spent: 84461, remaining: 0, spent_percentage: 845, month: '2026-12' },
    { budget_id: 'b_fee', user_id: 'u1', category: 'Navneet Allen fee', monthly_limit: 80000, spent: 75200, remaining: 4800, spent_percentage: 94, month: '2026-12' },
    { budget_id: 'b_other', user_id: 'u1', category: 'Other', monthly_limit: 2000, spent: 5400, remaining: 0, spent_percentage: 270, month: '2026-12' },
  ],
  spendingTxs,
  '2026-12',
  exclusionFilter
);
assert.equal(recomputedBudgets[0].spent, 2761);
assert.equal(recomputedBudgets[0].remaining, 7239);
assert.equal(recomputedBudgets[1].spent, 75200); // Explicit category budget still tracks Navneet Allen fee
assert.equal(recomputedBudgets[2].spent, 400); // Manual tx excluded from Other budget

// AI overview respects spendingFilter
const aiSummaryFiltered = buildSpendingOverviewSummary({
  selectedMonth: '2026-12',
  formattedMonthLabel: 'December 2026',
  monthTransactions: spendingTxs,
  distinctCategoriesCount: 4,
  isHistorical: false,
  fullNetWorth: -1000,
  liquidTotal: 5000,
  totalLent: 0,
  pendingLentCount: 0,
  totalBorrowed: 2000,
  pendingBorrowedCount: 1,
  totalCreditDebt: 4000,
  creditCardBilledDue: 4000,
  creditCardUnbilledDue: 0,
  totalCreditLimit: 50000,
  totalAvailCredit: 46000,
  budgetLimit: 10000,
  budgetSpent: 2761,
  spendingFilter: exclusionFilter,
});
assert.equal(aiSummaryFiltered.totalExpense, 2761);
assert.equal(aiSummaryFiltered.topSpendingCategories.some((c) => c.category === 'Navneet Allen fee'), false);

// insertTransactionSafe strips exclude_from_spending if DB schema does not have column yet
resetSchemaCapabilitiesCache();
const txFallbackPayloads = [];
const mockSupabaseMissingExcludeCol = {
  from() {
    return {
      insert(payload) {
        txFallbackPayloads.push(payload);
        return {
          select() {
            return {
              single: async () => {
                if ('exclude_from_spending' in payload) {
                  return { data: null, error: { code: 'PGRST204', message: "Could not find the 'exclude_from_spending' column of 'transactions'" } };
                }
                return { data: { id: 'tx_saved', ...payload }, error: null };
              },
            };
          },
        };
      },
    };
  },
};
const safeTxRes = await insertTransactionSafe(mockSupabaseMissingExcludeCol, {
  user_id: 'u1',
  account_id: 'nw_bank',
  type: 'expense',
  amount: 500,
  category: 'Other',
  note: 'Test',
  date: '2026-12-08',
  exclude_from_spending: true,
});
assert.equal(safeTxRes.error, null);
assert.equal('exclude_from_spending' in txFallbackPayloads[0], true);
assert.equal('exclude_from_spending' in txFallbackPayloads[1], false);

console.log('✅ Test 7 Passed: Spending exclusions, budget filtering, net worth customization & safe sync fallback verified');

console.log('\n🎉 ALL MOBILE + WEB SHARED SYNC TESTS PASSED!');
