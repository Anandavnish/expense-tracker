// app/test_widget_snapshot.mjs
// Verifies compact/exact INR formatting, current-month isolation, calibrated balances,
// Credit Card Payment exclusion, budget states, and signed-out cleanup for Android widgets.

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
  formatCompactINR,
  formatExactINR,
  formatPreciseINR,
  buildWidgetSnapshotPayload,
} = await import('./src/utils/widgetSnapshot.ts');

console.log('--- RUNNING WIDGET SNAPSHOT TESTS ---');

// Test 1: Compact and exact INR formatting
assert.equal(formatExactINR(142500), '₹1,42,500');
assert.equal(formatExactINR(-3200), '−₹3,200');
assert.equal(formatExactINR(0), '₹0');
assert.equal(formatPreciseINR(7999.8), '₹7,999.8');
assert.equal(formatPreciseINR(0.2), '₹0.2');
assert.equal(formatPreciseINR(8000), '₹8,000');
assert.equal(formatCompactINR(0), '₹0');
assert.equal(formatCompactINR(850), '₹850');
assert.equal(formatCompactINR(12500), '₹12.5K');
assert.equal(formatCompactINR(99990), '₹1L');
assert.equal(formatCompactINR(145000), '₹1.45L');
assert.equal(formatCompactINR(1250000), '₹12.5L');
assert.equal(formatCompactINR(12500000), '₹1.25Cr');
assert.equal(formatCompactINR(-8500), '−₹8.5K');
console.log('✅ Test 1 Passed: Compact & exact Indian Rupee formatting');

// Test 2: Signed-out snapshot returns neutral zeroes
const signedOut = buildWidgetSnapshotPayload({
  isSignedIn: false,
  accounts: [{ id: 'a1', user_id: 'u1', name: 'Bank', type: 'bank', current_balance: 50000 }],
  transactions: [],
  loans: [],
  loanPayments: [],
  budgetSummaries: [],
});
assert.equal(signedOut.isSignedIn, false);
assert.equal(signedOut.netWorthText, '₹0');
assert.equal(signedOut.hasUnloggedGap, false);
console.log('✅ Test 2 Passed: Signed-out state clears balances');

// Test 3: Calibrated balances, Credit Card Payment exclusion, lent/borrowed, and unlogged red badge
const accounts = [
  {
    id: 'bank-1',
    user_id: 'u1',
    name: 'HDFC',
    type: 'bank',
    current_balance: 50000,
    calibrated_balance: 49200, // ₹800 unlogged outflow
  },
  {
    id: 'cash-1',
    user_id: 'u1',
    name: 'Cash',
    type: 'cash',
    current_balance: 2000,
  },
  {
    id: 'cc-1',
    user_id: 'u1',
    name: 'SBI Card',
    type: 'credit_card',
    current_balance: -5000,
    credit_limit: 50000,
  },
];

const loans = [
  {
    id: 'l1',
    user_id: 'u1',
    person_name: 'Rohan',
    principal: 10000,
    type: 'lent',
    date: '2026-12-01',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
  },
  {
    id: 'l2',
    user_id: 'u1',
    person_name: 'Sam',
    principal: 3000,
    type: 'borrowed',
    date: '2026-12-02',
    created_at: '2026-12-02T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
  },
];

const loanPayments = [
  {
    id: 'lp1',
    loan_id: 'l1',
    user_id: 'u1',
    amount: 2000,
    date: '2026-12-05',
    created_at: '2026-12-05T00:00:00Z',
  },
];

const transactions = [
  {
    id: 't1',
    user_id: 'u1',
    account_id: 'bank-1',
    type: 'expense',
    amount: 3500,
    category: 'Food',
    date: '2026-12-03',
  },
  {
    id: 't1b',
    user_id: 'u1',
    account_id: 'bank-1',
    type: 'expense',
    amount: 1500,
    category: 'Travel',
    date: '2026-12-04',
  },
  {
    id: 't1c',
    user_id: 'u1',
    account_id: 'bank-1',
    type: 'expense',
    amount: 700,
    category: 'Bills',
    date: '2026-12-05',
  },
  {
    id: 't1d',
    user_id: 'u1',
    account_id: 'bank-1',
    type: 'expense',
    amount: 300,
    category: 'Snacks',
    date: '2026-12-06',
  },
  {
    id: 't2',
    user_id: 'u1',
    account_id: 'bank-1',
    type: 'expense',
    amount: 5000,
    category: 'Credit Card Payment', // Must be excluded from Monthly Spend
    date: '2026-12-04',
  },
  {
    id: 't3',
    user_id: 'u1',
    account_id: 'cc-1',
    type: 'expense',
    amount: 3000,
    category: 'Shopping',
    date: '2026-11-20', // Previous month expense — excluded from Dec spend
  },
];

// Liquid = 49200 + 2000 = 51200
// Lent remaining = 8000, Borrowed = 3000, Card Dues = 5000
// Net Worth = 51200 + 8000 - 3000 - 5000 = 51200
const snap = buildWidgetSnapshotPayload({
  isSignedIn: true,
  accounts,
  transactions,
  loans,
  loanPayments,
  budgetSummaries: [{ budget_id: 'b1', category: null, monthly_limit: 10000, spent: 6000, remaining: 4000 }],
  selectedMonth: '2026-12',
  currentMonthOverride: '2026-12',
  accentHex: '#6366F1',
});

assert.equal(snap.liquidText, '₹51,200');
assert.equal(snap.liquidCompactText, '₹51.2K');
assert.equal(snap.liquidAccountsCount, 2);
assert.equal(snap.liquidSubtitleText, '₹800 to log');
assert.equal(snap.netWorthText, '₹51,200');
assert.equal(snap.lentText, '+₹8,000');
assert.equal(snap.borrowedText, '−₹3,000');
assert.equal(snap.cardDuesText, '₹5,000');
assert.equal(snap.primaryCardId, 'cc-1');
assert.equal(snap.availCreditText, 'Avail. Credit: ₹45,000 of ₹50,000');
assert.equal(snap.monthSpendText, '₹6,000');
assert.equal(snap.monthSpendCompactText, '₹6K');
assert.equal(snap.spendTopCategories.length, 3);
assert.equal(snap.spendTopCategories[0].name, 'Food');
assert.equal(snap.spendTopCategories[1].name, 'Travel');
assert.equal(snap.spendTopCategories[2].name, 'Bills');
assert.equal(snap.spendChartSlices.length, 4);
assert.equal(snap.spendChartSlices[3].name, 'Others');
assert.equal(snap.spendChartSlices[3].amount, 300);
assert.equal(snap.budgetPct, 60);
assert.equal(snap.budgetStatus, 'normal');
assert.equal(snap.budgetPrimaryValueText, '₹4,000 left');
assert.equal(snap.budgetProgressLabelText, '₹6,000 of ₹10,000');
assert.equal(snap.budgetRemainingCompactText, '₹4K left');
assert.equal(snap.hasUnloggedGap, true);
assert.equal(snap.unloggedGapText, '₹800 to log');
assert.equal(snap.unloggedAccountsCount, 1);
console.log('✅ Test 3 Passed: Calibrated balances, net worth, card payment exclusion & gap pill');

// Test 4: Past-month dashboard selection keeps current month budget cached cleanly
const browsingPast = buildWidgetSnapshotPayload({
  isSignedIn: true,
  accounts,
  transactions,
  loans,
  loanPayments,
  budgetSummaries: [{ budget_id: 'b-nov', category: null, monthly_limit: 25000, spent: 3000, remaining: 22000 }],
  selectedMonth: '2026-11',
  cachedCurrentMonthBudgetLimit: 7500,
  currentMonthOverride: '2026-12',
});
assert.equal(browsingPast.activeMonth, '2026-12');
assert.equal(browsingPast.monthSpendText, '₹6,000');
assert.equal(browsingPast.budgetPct, 80);
assert.equal(browsingPast.budgetStatus, 'warning');
assert.equal(browsingPast.budgetRemainingCompactText, '₹1.5K left');
console.log('✅ Test 4 Passed: Past-month exploration preserves live widget month and cached budget');

// Test 5: Over-budget calculation clamps progress bar to 100 and reports overage
const overBudget = buildWidgetSnapshotPayload({
  isSignedIn: true,
  accounts,
  transactions,
  loans,
  loanPayments,
  budgetSummaries: [{ budget_id: 'b1', category: null, monthly_limit: 4000, spent: 6000, remaining: 0 }],
  selectedMonth: '2026-12',
  currentMonthOverride: '2026-12',
});
assert.equal(overBudget.budgetPct, 100);
assert.equal(overBudget.budgetStatus, 'over');
assert.equal(overBudget.budgetPercentLabel, '150%');
assert.equal(overBudget.budgetRemainingCompactText, '₹2K over');
console.log('✅ Test 5 Passed: Over-budget status and capped progress percentage');

// Test 6: Spending exclusions & Net Worth customization reflected consistently in widgets
const filteredSnap = buildWidgetSnapshotPayload({
  isSignedIn: true,
  accounts,
  transactions: [
    ...transactions,
    {
      id: 't-fee',
      user_id: 'u1',
      account_id: 'bank-1',
      type: 'expense',
      amount: 75000,
      category: 'Academic Fee',
      date: '2026-12-07',
    },
    {
      id: 't-big-other',
      user_id: 'u1',
      account_id: 'bank-1',
      type: 'expense',
      amount: 4000,
      category: 'Food',
      exclude_from_spending: true,
      date: '2026-12-08',
    },
  ],
  loans,
  loanPayments,
  budgetSummaries: [{ budget_id: 'b1', category: null, monthly_limit: 10000, spent: 85000, remaining: 0 }],
  selectedMonth: '2026-12',
  currentMonthOverride: '2026-12',
  spendingFilter: {
    excludedCategories: ['Academic Fee'],
    excludedTxIds: ['t1c'], // Also exclude Bills ₹700 via ID
  },
  netWorthFilter: {
    excludedAccountIds: ['cash-1'], // Excludes Cash ₹2,000
    excludeLent: true,              // Excludes Lent ₹8,000
    excludeBorrowed: false,         // Keeps Borrowed ₹3,000
  },
});
// Liquid in NW: 49200 (HDFC calibrated) only = 49200; Card Dues = 5000; Borrowed = 3000 => NW = 41200
assert.equal(filteredSnap.liquidText, '₹49,200');
assert.equal(filteredSnap.lentText, '₹0');
assert.equal(filteredSnap.borrowedText, '−₹3,000');
assert.equal(filteredSnap.cardDuesText, '₹5,000');
assert.equal(filteredSnap.netWorthText, '₹41,200');
// Spend: 3500 (Food) + 1500 (Travel) + 300 (Snacks) = 5300 (Academic Fee 75k, t-big-other 4k, t1c 700 all excluded!)
assert.equal(filteredSnap.monthSpendText, '₹5,300');
assert.equal(filteredSnap.budgetProgressLabelText, '₹5,300 of ₹10,000');
assert.equal(filteredSnap.budgetPct, 53);
assert.equal(filteredSnap.spendTopCategories.some((c) => c.name === 'Academic Fee'), false);
assert.equal(filteredSnap.spendTopCategories.some((c) => c.name === 'Bills'), false);
console.log('✅ Test 6 Passed: Spending exclusions & Net Worth customization reflected in widgets');

console.log('ALL WIDGET SNAPSHOT TESTS PASSED');
