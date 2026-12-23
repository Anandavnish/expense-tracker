// app/test_transfers.mjs
// Verifies Self Transfer & Credit Card Payment pairing, cashflow/category/widget/AI exclusions,
// historical balance replay, Net Worth invariance, and Balance Calibration gap closure.
import assert from 'node:assert/strict';
import { register } from 'node:module';

const loaderCode = `
  import fs from 'node:fs';
  export async function resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[a-zA-Z0-9]+$/.test(specifier) && context.parentURL) {
      const candidate = new URL(specifier + '.ts', context.parentURL);
      if (candidate.protocol === 'file:' && fs.existsSync(new URL(candidate.href))) {
        return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  }
`;
register(`data:text/javascript,${encodeURIComponent(loaderCode)}`);

const {
  CREDIT_CARD_PAYMENT_CATEGORY,
  SELF_TRANSFER_CATEGORY,
  isCreditCardPaymentTx,
  isSelfTransferTx,
  isInternalTransferTx,
  isReservedTransferCategory,
  buildInternalTransferPairIndex,
  findPairedInternalTransfer,
  collapseInternalTransferPairs,
  getInternalTransferDisplayInfo,
  computeCashflowTotals,
  calculateNetWorth,
  getHistoricalAccountBalances,
  getAccountCalibrationStatus,
  projectCalibrationRemainingAfterTx,
} = await import('./src/utils/financeMath.ts');

const { buildWidgetSnapshotPayload } = await import('./src/utils/widgetSnapshot.ts');
const { buildSpendingOverviewSummary } = await import('./src/utils/aiOverview.ts');

console.log('--- RUNNING TRANSFER BETWEEN SOURCES TESTS ---');

const sbiAcc = {
  id: 'acc_sbi',
  user_id: 'u1',
  name: 'SBI',
  type: 'bank',
  current_balance: 15000,
  credit_limit: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
};

const hdfcAcc = {
  id: 'acc_hdfc',
  user_id: 'u1',
  name: 'HDFC',
  type: 'bank',
  current_balance: 8000,
  credit_limit: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
};

const cashAcc = {
  id: 'acc_cash',
  user_id: 'u1',
  name: 'Cash',
  type: 'cash',
  current_balance: 3000,
  credit_limit: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
};

const cardAcc = {
  id: 'acc_card',
  user_id: 'u1',
  name: 'Axis Card',
  type: 'credit_card',
  current_balance: -4000,
  credit_limit: 50000,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
};

const accounts = [sbiAcc, hdfcAcc, cashAcc, cardAcc];

// 1. Category predicates & reservation
assert.equal(isSelfTransferTx({ category: 'Self Transfer' }), true);
assert.equal(isSelfTransferTx({ category: ' self transfer ' }), true);
assert.equal(isCreditCardPaymentTx({ category: 'Credit Card Payment' }), true);
assert.equal(isInternalTransferTx({ category: SELF_TRANSFER_CATEGORY }), true);
assert.equal(isInternalTransferTx({ category: CREDIT_CARD_PAYMENT_CATEGORY }), true);
assert.equal(isInternalTransferTx({ category: 'Transfer' }), false);
assert.equal(isReservedTransferCategory('Self Transfer'), true);
assert.equal(isReservedTransferCategory('Credit Card Payment'), true);
assert.equal(isReservedTransferCategory('Food'), false);
console.log('✅ Test 1 Passed: Transfer predicates & category reservation');

// 2. Pairing & isolation between Self Transfer and Credit Card Payment on same day + same amount
const selfOut = {
  id: 'tx_self_out',
  user_id: 'u1',
  account_id: 'acc_sbi',
  type: 'expense',
  amount: 2000,
  category: SELF_TRANSFER_CATEGORY,
  note: 'Transfer to Cash',
  date: '2026-12-16',
  source: 'manual',
  created_at: '2026-12-16T10:00:00.000Z',
};
const selfIn = {
  id: 'tx_self_in',
  user_id: 'u1',
  account_id: 'acc_cash',
  type: 'income',
  amount: 2000,
  category: SELF_TRANSFER_CATEGORY,
  note: 'Transfer from SBI',
  date: '2026-12-16',
  source: 'manual',
  created_at: '2026-12-16T10:00:00.500Z',
};
const ccOut = {
  id: 'tx_cc_out',
  user_id: 'u1',
  account_id: 'acc_hdfc',
  type: 'expense',
  amount: 2000,
  category: CREDIT_CARD_PAYMENT_CATEGORY,
  note: 'Bill payment to Axis Card',
  date: '2026-12-16',
  source: 'manual',
  created_at: '2026-12-16T10:00:01.000Z',
};
const ccIn = {
  id: 'tx_cc_in',
  user_id: 'u1',
  account_id: 'acc_card',
  type: 'income',
  amount: 2000,
  category: CREDIT_CARD_PAYMENT_CATEGORY,
  note: 'Bill payment from HDFC',
  date: '2026-12-16',
  source: 'manual',
  created_at: '2026-12-16T10:00:01.500Z',
};
const customSelfOut = {
  id: 'tx_custom_out',
  user_id: 'u1',
  account_id: 'acc_sbi',
  type: 'expense',
  amount: 5000,
  category: SELF_TRANSFER_CATEGORY,
  note: 'ATM withdrawal',
  date: '2026-12-16',
  source: 'manual',
  created_at: '2026-12-16T12:00:00.000Z',
};
const customSelfIn = {
  id: 'tx_custom_in',
  user_id: 'u1',
  account_id: 'acc_cash',
  type: 'income',
  amount: 5000,
  category: SELF_TRANSFER_CATEGORY,
  note: 'ATM withdrawal',
  date: '2026-12-16',
  source: 'manual',
  created_at: '2026-12-16T12:00:01.000Z',
};
const normalIncome = {
  id: 'tx_salary',
  user_id: 'u1',
  account_id: 'acc_sbi',
  type: 'income',
  amount: 25000,
  category: 'Salary',
  note: 'Dec salary',
  date: '2026-12-05',
  source: 'manual',
  created_at: '2026-12-05T09:00:00.000Z',
};
const normalExpense = {
  id: 'tx_food',
  user_id: 'u1',
  account_id: 'acc_cash',
  type: 'expense',
  amount: 450,
  category: 'Food',
  note: 'Dinner',
  date: '2026-12-10',
  source: 'manual',
  created_at: '2026-12-10T20:00:00.000Z',
};

const allTxs = [selfOut, selfIn, ccOut, ccIn, customSelfOut, customSelfIn, normalIncome, normalExpense];

assert.equal(findPairedInternalTransfer(selfOut, allTxs, accounts)?.id, 'tx_self_in');
assert.equal(findPairedInternalTransfer(selfIn, allTxs, accounts)?.id, 'tx_self_out');
assert.equal(findPairedInternalTransfer(ccOut, allTxs, accounts)?.id, 'tx_cc_in');

const collapsed = collapseInternalTransferPairs(allTxs, accounts);
assert.equal(collapsed.length, 5); // 3 collapsed pairs + 2 normal txs

const selfEntry = collapsed.find((c) => c.transaction.id === 'tx_self_out');
assert(selfEntry && selfEntry.pairedTransaction?.id === 'tx_self_in');
const selfInfo = getInternalTransferDisplayInfo(selfEntry.transaction, selfEntry.pairedTransaction, accounts);
assert.equal(selfInfo.isCardBill, false);
assert.equal(selfInfo.routeLabel, 'SBI → Cash');
assert.equal(selfInfo.customNote, null);
assert.equal(selfInfo.title, 'Self Transfer');

const customEntry = collapsed.find((c) => c.transaction.id === 'tx_custom_out');
const customInfo = getInternalTransferDisplayInfo(customEntry.transaction, customEntry.pairedTransaction, accounts);
assert.equal(customInfo.customNote, 'ATM withdrawal');
assert.equal(customInfo.title, 'ATM withdrawal');
assert.equal(customInfo.routeLabel, 'SBI → Cash');

const ccEntry = collapsed.find((c) => c.transaction.id === 'tx_cc_out');
const ccInfo = getInternalTransferDisplayInfo(ccEntry.transaction, ccEntry.pairedTransaction, accounts);
assert.equal(ccInfo.isCardBill, true);
assert.equal(ccInfo.title, 'Card Bill • Axis Card');
assert.equal(ccInfo.routeLabel, 'HDFC → Axis Card');

const { pairs } = buildInternalTransferPairIndex(allTxs, accounts);
assert.equal(pairs.length, 3);
console.log('✅ Test 2 Passed: Deterministic pairing, bucket isolation & display info');

// 3. Operating cashflow totals, Widget snapshot, and AI overview exclude internal transfers
const cashflow = computeCashflowTotals(allTxs);
assert.equal(cashflow.totalIncome, 25000);
assert.equal(cashflow.totalExpense, 450);

const widget = buildWidgetSnapshotPayload({
  accounts,
  transactions: allTxs,
  loans: [],
  loanPayments: [],
  budgetSummaries: [],
  currentMonthOverride: '2026-12',
  selectedMonth: '2026-12',
  isSignedIn: true,
});
assert.equal(widget.monthSpendText, '₹450');
assert.equal(widget.spendTopCategories.length, 1);
assert.equal(widget.spendTopCategories[0].name, 'Food');
assert.equal(widget.spendTopCategories[0].amount, 450);

const aiSummary = buildSpendingOverviewSummary({
  selectedMonth: '2026-12',
  formattedMonthLabel: 'December 2026',
  monthTransactions: allTxs,
  distinctCategoriesCount: 2,
  isHistorical: false,
  fullNetWorth: 22000,
  liquidTotal: 26000,
  totalLent: 0,
  pendingLentCount: 0,
  totalBorrowed: 0,
  pendingBorrowedCount: 0,
  totalCreditDebt: 4000,
  creditCardBilledDue: 0,
  creditCardUnbilledDue: 4000,
  totalCreditLimit: 50000,
  totalAvailCredit: 46000,
  budgetLimit: 10000,
  budgetSpent: 450,
});
assert.equal(aiSummary.totalIncome, 25000);
assert.equal(aiSummary.totalExpense, 450);
assert.equal(aiSummary.topSpendingCategories.length, 1);
assert.equal(aiSummary.topSpendingCategories[0].category, 'Food');
console.log('✅ Test 3 Passed: Cashflow, widget & AI overview exclude transfers');

// 4. Net Worth invariance & Historical Account Balance reconstruction
// Current NW = 15000 + 8000 + 3000 - 4000 = 22000
assert.equal(calculateNetWorth(accounts, [], allTxs, [], []), 22000);

// Replay back to 2026-11 (reversing all 2026-12 txs):
// SBI: 15000 + 2000(selfOut) + 5000(customOut) - 25000(salary) = -3000
// Cash: 3000 - 2000(selfIn) - 5000(customIn) + 450(food) = -3550
// HDFC: 8000 + 2000(ccOut) = 10000
// Card: -4000 - 2000(ccIn) = -6000
const hist = getHistoricalAccountBalances(accounts, allTxs, '2026-11');
assert.equal(hist.find((a) => a.id === 'acc_sbi').current_balance, -3000);
assert.equal(hist.find((a) => a.id === 'acc_cash').current_balance, -3550);
assert.equal(hist.find((a) => a.id === 'acc_hdfc').current_balance, 10000);
assert.equal(hist.find((a) => a.id === 'acc_card').current_balance, -6000);
console.log('✅ Test 4 Passed: Historical balance replay & Net Worth invariance');

// 5. Calibration projection when transferring between accounts
const calSbi = {
  ...sbiAcc,
  current_balance: 15000,
  calibrated_balance: 13000,
  calibrated_at: '2026-12-16T08:00:00Z',
};
const calCash = {
  ...cashAcc,
  current_balance: 3000,
  calibrated_balance: 5000,
  calibrated_at: '2026-12-16T08:00:00Z',
};
const sbiCalStatus = getAccountCalibrationStatus(calSbi);
const cashCalStatus = getAccountCalibrationStatus(calCash);
const sbiAfter = projectCalibrationRemainingAfterTx({ status: sbiCalStatus, txType: 'expense', amount: 2000 });
const cashAfter = projectCalibrationRemainingAfterTx({ status: cashCalStatus, txType: 'income', amount: 2000 });
assert.equal(sbiAfter.willCloseGap, true);
assert.equal(cashAfter.willCloseGap, true);
console.log('✅ Test 5 Passed: Transfer closes both outflow & inflow calibration gaps');

console.log('ALL TRANSFER TESTS PASSED SUCCESSFULLY!');
