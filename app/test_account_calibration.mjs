// app/test_account_calibration.mjs
// Verifies Balance Calibration math, multi-tx gap shrinkage, auto-clear boundaries,
// Credit Card due/available calculations, Net Worth & Historical Snapshot isolation,
// and schema-safe Supabase sync fallbacks.
import assert from 'node:assert/strict';
import { register } from 'node:module';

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
  getEffectiveAccountBalance,
  getAccountCalibrationStatus,
  projectCalibrationRemainingAfterTx,
  calculateNetWorth,
  calculateCreditCardCycleDues,
  getHistoricalAccountBalances,
} = await import('./src/utils/financeMath.ts');

const {
  insertAccountSafe,
  updateAccountSafe,
  mergeAccountMetadataPreferRemote,
  isSchemaCapabilityMissing,
  resetSchemaCapabilitiesCache,
} = await import('./src/utils/supabaseSync.ts');

console.log('--- RUNNING ACCOUNT CALIBRATION TESTS ---');

// 1. Uncalibrated Bank Account
const bankBase = {
  id: 'acc_sbi',
  user_id: 'u1',
  name: 'SBI',
  type: 'bank',
  current_balance: 5000,
  credit_limit: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};
assert.equal(getEffectiveAccountBalance(bankBase), 5000);
const baseStatus = getAccountCalibrationStatus(bankBase);
assert.equal(baseStatus.isCalibratedActive, false);
assert.equal(baseStatus.hasUnloggedGap, false);
assert.equal(baseStatus.unloggedAmount, 0);
assert.equal(baseStatus.neededDirection, null);
console.log('✅ Test 1 Passed: Uncalibrated account baseline');

// 2. Bank calibrated lower than ledger (unlogged expenses: ₹5,000 -> ₹4,200 = ₹800 outflow)
const bankOutflow = {
  ...bankBase,
  calibrated_balance: 4200,
  calibrated_at: '2026-12-13T10:00:00Z',
};
assert.equal(getEffectiveAccountBalance(bankOutflow), 4200);
const outStatus = getAccountCalibrationStatus(bankOutflow);
assert.equal(outStatus.isCalibratedActive, true);
assert.equal(outStatus.hasUnloggedGap, true);
assert.equal(outStatus.signedDiff, -800);
assert.equal(outStatus.unloggedAmount, 800);
assert.equal(outStatus.neededDirection, 'outflow');
assert.equal(outStatus.neededLabel, 'Expense / Outflow');
assert.equal(outStatus.recommendedTxType, 'expense');
console.log('✅ Test 2 Passed: Bank outflow calibration gap (₹800)');

// 3. Multi-transaction partial logging & paise precision (800 -> 649.25 -> 0)
const afterFirst = projectCalibrationRemainingAfterTx({
  status: outStatus,
  txType: 'expense',
  amount: 150.75,
});
assert.equal(afterFirst.projectedRemaining, 649.25);
assert.equal(afterFirst.projectedDirection, 'outflow');
assert.equal(afterFirst.willCloseGap, false);

// Paid-by-friend expense does NOT reduce account gap
const friendPaidProj = projectCalibrationRemainingAfterTx({
  status: outStatus,
  txType: 'expense',
  amount: 800,
  isPaidByFriend: true,
});
assert.equal(friendPaidProj.projectedRemaining, 800);
assert.equal(friendPaidProj.willCloseGap, false);

// Final tx closes exact gap
const step2Acc = { ...bankOutflow, current_balance: 4849.25 };
const step2Status = getAccountCalibrationStatus(step2Acc);
assert.equal(step2Status.unloggedAmount, 649.25);
const closingProj = projectCalibrationRemainingAfterTx({
  status: step2Status,
  txType: 'expense',
  amount: 649.25,
});
assert.equal(closingProj.projectedRemaining, 0);
assert.equal(closingProj.willCloseGap, true);
console.log('✅ Test 3 Passed: Paise-exact multi-entry shrinkage & closing detection');

// 4. Over-logging flips direction cleanly (5000 ledger -> 4200 calibrated, log 900 expense -> 4100 ledger => +100 inflow needed)
const overLoggedProj = projectCalibrationRemainingAfterTx({
  status: outStatus,
  txType: 'expense',
  amount: 900,
});
assert.equal(overLoggedProj.projectedRemaining, 100);
assert.equal(overLoggedProj.projectedDirection, 'inflow');
assert.equal(overLoggedProj.willCloseGap, false);

const overLoggedAcc = { ...bankOutflow, current_balance: 4100 };
const overStatus = getAccountCalibrationStatus(overLoggedAcc);
assert.equal(overStatus.hasUnloggedGap, true);
assert.equal(overStatus.unloggedAmount, 100);
assert.equal(overStatus.neededDirection, 'inflow');
assert.equal(overStatus.neededLabel, 'Income / Inflow');
assert.equal(overStatus.recommendedTxType, 'income');
console.log('✅ Test 4 Passed: Over-logging direction flip');

// 5. Credit Card Calibration (negative balance convention)
// Ledger: -5000 (₹5,000 due). Real app says ₹6,200 due (or Available ₹43,800 out of ₹50,000 limit) => ₹1,200 spend needed
const ccHigherDue = {
  id: 'acc_cc',
  user_id: 'u1',
  name: 'HDFC Millennia',
  type: 'credit_card',
  current_balance: -5000,
  credit_limit: 50000,
  calibrated_balance: -6200,
  calibrated_at: '2026-12-13T10:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};
const ccStatus = getAccountCalibrationStatus(ccHigherDue);
assert.equal(ccStatus.effectiveBalance, -6200);
assert.equal(ccStatus.hasUnloggedGap, true);
assert.equal(ccStatus.unloggedAmount, 1200);
assert.equal(ccStatus.neededDirection, 'outflow');
assert.equal(ccStatus.neededLabel, 'Card Spend / Expense');
assert.equal(ccStatus.recommendedTxType, 'expense');

const ccProj = projectCalibrationRemainingAfterTx({
  status: ccStatus,
  txType: 'expense',
  amount: 1200,
});
assert.equal(ccProj.willCloseGap, true);
assert.equal(ccProj.projectedRemaining, 0);

// Credit card lower due (-3500 calibrated vs -5000 ledger) => ₹1,500 Payment / Refund needed
const ccLowerDue = { ...ccHigherDue, calibrated_balance: -3500 };
const ccLowerStatus = getAccountCalibrationStatus(ccLowerDue);
assert.equal(ccLowerStatus.unloggedAmount, 1500);
assert.equal(ccLowerStatus.neededDirection, 'inflow');
assert.equal(ccLowerStatus.neededLabel, 'Payment / Refund');
assert.equal(ccLowerStatus.recommendedTxType, 'income');
console.log('✅ Test 5 Passed: Credit Card spend & payment/refund calibration');

// 6. Net Worth, CC Cycle Dues, and Historical Month Isolation
const nwCalibrated = calculateNetWorth([bankOutflow, ccHigherDue], [], [], [], []);
// Liquid 4200 - CC debt 6200 = -2000
assert.equal(nwCalibrated, -2000);

const ccCycleCalibrated = calculateCreditCardCycleDues(ccHigherDue, []);
assert.equal(ccCycleCalibrated.totalDues, 6200);

// Past month must strip calibrated_balance and use historical ledger
const historical = getHistoricalAccountBalances([bankOutflow, ccHigherDue], [], '2026-10');
assert.equal(historical[0].current_balance, 5000);
assert.equal(historical[0].calibrated_balance, null);
assert.equal(historical[1].current_balance, -5000);
assert.equal(historical[1].calibrated_balance, null);
console.log('✅ Test 6 Passed: Net Worth, CC Cycle Dues & historical isolation');

// 7. SupabaseSync calibration column fallback & explicit null preservation
function createMockSupabase({ missingCalibrationColumns = false } = {}) {
  const calls = [];
  const client = {
    from(table) {
      return {
        update(payload) {
          return {
            eq(col, val) {
              calls.push({ op: 'update', table, payload, col, val });
              if (
                missingCalibrationColumns &&
                ('calibrated_balance' in payload || 'calibrated_at' in payload)
              ) {
                return Promise.resolve({
                  data: null,
                  error: { code: 'PGRST204', message: "Could not find the 'calibrated_balance' column of 'accounts' in the schema cache" },
                });
              }
              return Promise.resolve({ data: null, error: null });
            },
          };
        },
        insert(payload) {
          return {
            select() {
              return {
                single() {
                  calls.push({ op: 'insert', table, payload });
                  if (
                    missingCalibrationColumns &&
                    ('calibrated_balance' in payload || 'calibrated_at' in payload)
                  ) {
                    return Promise.resolve({
                      data: null,
                      error: { code: '42703', message: 'column "calibrated_balance" does not exist' },
                    });
                  }
                  return Promise.resolve({ data: { id: 'new_acc', ...payload }, error: null });
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, calls };
}

const mockOldSchema = createMockSupabase({ missingCalibrationColumns: true });
resetSchemaCapabilitiesCache(mockOldSchema.client);

// Updating name + calibrated_balance when calibration columns don't exist yet must STILL update name & bank_preset!
const res1 = await updateAccountSafe(mockOldSchema.client, 'acc_1', {
  name: 'SBI • Main',
  bank_preset: 'SBI',
  calibrated_balance: 4200,
  calibrated_at: '2026-12-13T10:00:00Z',
});
assert.equal(res1.error, null);
assert.equal(isSchemaCapabilityMissing(mockOldSchema.client, 'accounts.calibration'), true);
assert.equal(mockOldSchema.calls.length, 2);
assert.equal(mockOldSchema.calls[1].payload.name, 'SBI • Main');
assert.equal(mockOldSchema.calls[1].payload.bank_preset, 'SBI');
assert.equal('calibrated_balance' in mockOldSchema.calls[1].payload, false);

// Updating ONLY calibration fields when capability is already marked missing is a clean no-op
const res2 = await updateAccountSafe(mockOldSchema.client, 'acc_1', {
  calibrated_balance: null,
  calibrated_at: null,
});
assert.equal(res2.error, null);
assert.equal(mockOldSchema.calls.length, 2);

// Insert fallback
const insRes = await insertAccountSafe(mockOldSchema.client, {
  user_id: 'u1',
  name: 'HDFC',
  type: 'bank',
  current_balance: 1000,
  calibrated_balance: 900,
  calibrated_at: '2026-12-13T10:00:00Z',
});
assert.equal(insRes.error, null);
assert.equal(insRes.data.id, 'new_acc');

// mergeAccountMetadataPreferRemote explicit null handling
const mergedNull = mergeAccountMetadataPreferRemote(
  {
    id: 'acc_1',
    user_id: 'u1',
    name: 'SBI',
    type: 'bank',
    current_balance: 4200,
    credit_limit: null,
    calibrated_balance: null,
    calibrated_at: null,
    created_at: '',
    updated_at: '',
  },
  { calibrated_balance: 4200, calibrated_at: '2026-12-13T10:00:00Z' },
  null
);
assert.equal(mergedNull.calibrated_balance, null);
assert.equal(mergedNull.calibrated_at, null);
console.log('✅ Test 7 Passed: Schema-safe sync fallbacks & explicit null preservation');

console.log('ALL ACCOUNT CALIBRATION TESTS PASSED');
