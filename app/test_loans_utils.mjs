// app/test_loans_utils.mjs
// Unit tests for loans utilities (src/utils/loans.ts) using Node.js assert
import assert from 'node:assert';
import {
  toPaise,
  fromPaise,
  outstanding,
  status,
  overdueDays,
  isLoanOverdue,
  groupByPerson,
  formatLocalDate,
} from './src/utils/loans.ts';

console.log('--- RUNNING LOANS UTILITY UNIT TESTS ---');

// 1. Paise Conversion & Float Safety Tests
{
  assert.strictEqual(toPaise(100.5), 10050);
  assert.strictEqual(toPaise(0.1 + 0.2), 30); // 0.30000000000000004 avoided
  assert.strictEqual(toPaise(0), 0);
  assert.strictEqual(fromPaise(10050), 100.5);
  assert.strictEqual(fromPaise(30), 0.3);
  console.log('✅ Test 1 Passed: Paise conversion handles floating point precision');
}

// 2. Outstanding Balance Tests
{
  const loanA = {
    id: 'loan-1',
    user_id: 'user-1',
    person_name: 'Rahul',
    type: 'lent',
    principal: 1000.5,
    date: '2026-10-01',
    due_date: null,
    linked_transaction_id: null,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
  };

  // No payments
  assert.strictEqual(outstanding(loanA, []), 1000.5);

  // Partial payments with float fractions: 300.25 + 200.25 = 500.50
  const paymentsA = [
    { id: 'p-1', loan_id: 'loan-1', user_id: 'user-1', amount: 300.25, date: '2026-10-02', linked_transaction_id: null, created_at: '' },
    { id: 'p-2', loan_id: 'loan-1', user_id: 'user-1', amount: 200.25, date: '2026-10-03', linked_transaction_id: null, created_at: '' },
  ];
  assert.strictEqual(outstanding(loanA, paymentsA), 500);

  // Fully paid
  const paymentsFull = [
    ...paymentsA,
    { id: 'p-3', loan_id: 'loan-1', user_id: 'user-1', amount: 500, date: '2026-10-04', linked_transaction_id: null, created_at: '' },
  ];
  assert.strictEqual(outstanding(loanA, paymentsFull), 0);

  // Over-repayment clamp to 0
  const paymentsOver = [
    ...paymentsFull,
    { id: 'p-4', loan_id: 'loan-1', user_id: 'user-1', amount: 200, date: '2026-10-05', linked_transaction_id: null, created_at: '' },
  ];
  assert.strictEqual(outstanding(loanA, paymentsOver), 0);

  // Unrelated payments for other loans ignored
  const paymentsUnrelated = [
    { id: 'p-x', loan_id: 'loan-OTHER', user_id: 'user-1', amount: 500, date: '2026-10-02', linked_transaction_id: null, created_at: '' },
  ];
  assert.strictEqual(outstanding(loanA, paymentsUnrelated), 1000.5);
  console.log('✅ Test 2 Passed: Outstanding calculation is accurate and filters by loan_id');
}

// 3. Status ('settled' | 'pending') Tests
{
  const loan = {
    id: 'loan-2',
    user_id: 'user-1',
    person_name: 'Priya',
    type: 'borrowed',
    principal: 500,
    date: '2026-10-01',
    due_date: null,
    linked_transaction_id: null,
    created_at: '',
    updated_at: '',
  };

  assert.strictEqual(status(loan, []), 'pending');

  const partial = [{ id: 'p-1', loan_id: 'loan-2', user_id: 'user-1', amount: 499.99, date: '2026-10-02', linked_transaction_id: null, created_at: '' }];
  assert.strictEqual(status(loan, partial), 'pending');

  const full = [{ id: 'p-2', loan_id: 'loan-2', user_id: 'user-1', amount: 500, date: '2026-10-02', linked_transaction_id: null, created_at: '' }];
  assert.strictEqual(status(loan, full), 'settled');
  console.log('✅ Test 3 Passed: Loan status derived correctly');
}

// 4. Overdue Days Tests
{
  const refDate = '2026-10-08';

  // No due date
  assert.strictEqual(overdueDays(null, refDate), 0);
  assert.strictEqual(overdueDays(undefined, refDate), 0);

  // Due today
  assert.strictEqual(overdueDays('2026-10-08', refDate), 0);

  // Due in future
  assert.strictEqual(overdueDays('2026-10-15', refDate), 0);

  // Overdue by 7 days
  assert.strictEqual(overdueDays('2026-10-01', refDate), 7);

  // Overdue by 1 day
  assert.strictEqual(overdueDays('2026-10-07', refDate), 1);

  // Loan overdue check
  const loanOverdue = {
    id: 'loan-od',
    user_id: 'u1',
    person_name: 'Amit',
    type: 'lent',
    principal: 200,
    date: '2026-09-01',
    due_date: '2026-10-01',
    linked_transaction_id: null,
    created_at: '',
    updated_at: '',
  };
  assert.strictEqual(isLoanOverdue(loanOverdue, [], refDate), true);

  // Once settled, no longer overdue even if due_date was in past
  const settledPayment = [{ id: 'p-od', loan_id: 'loan-od', user_id: 'u1', amount: 200, date: '2026-10-02', linked_transaction_id: null, created_at: '' }];
  assert.strictEqual(isLoanOverdue(loanOverdue, settledPayment, refDate), false);
  console.log('✅ Test 4 Passed: Overdue days and overdue status evaluation correct');
}

// 5. Group By Person Tests
{
  const loans = [
    {
      id: 'l-1',
      user_id: 'u1',
      person_name: '  Rahul Sharma  ',
      type: 'lent',
      principal: 1000,
      date: '2026-10-01',
      due_date: '2026-10-05',
      linked_transaction_id: null,
      created_at: '2026-10-01T10:00:00Z',
      updated_at: '2026-10-01T10:00:00Z',
    },
    {
      id: 'l-2',
      user_id: 'u1',
      person_name: 'rahul sharma', // same person, lowercase
      type: 'borrowed',
      principal: 400,
      date: '2026-10-03',
      due_date: null,
      linked_transaction_id: null,
      created_at: '2026-10-03T10:00:00Z',
      updated_at: '2026-10-03T10:00:00Z',
    },
    {
      id: 'l-3',
      user_id: 'u1',
      person_name: 'Anjali',
      type: 'lent',
      principal: 500,
      date: '2026-10-02',
      due_date: null,
      linked_transaction_id: null,
      created_at: '2026-10-02T10:00:00Z',
      updated_at: '2026-10-02T10:00:00Z',
    },
  ];

  const payments = [
    // Rahul paid 200 toward loan l-1
    {
      id: 'p-1',
      loan_id: 'l-1',
      user_id: 'u1',
      amount: 200,
      date: '2026-10-04',
      linked_transaction_id: null,
      created_at: '2026-10-04T10:00:00Z',
    },
  ];

  const groups = groupByPerson(loans, payments, '2026-10-08');
  assert.strictEqual(groups.length, 2);

  const rahul = groups.find((g) => g.key === 'rahul sharma');
  assert.ok(rahul);
  assert.strictEqual(rahul.personName, 'Rahul Sharma');
  assert.strictEqual(rahul.loans.length, 2);
  assert.strictEqual(rahul.payments.length, 1);
  assert.strictEqual(rahul.totalPrincipal, 1400); // 1000 + 400
  assert.strictEqual(rahul.totalPaid, 200);
  assert.strictEqual(rahul.lentOutstanding, 800); // 1000 - 200
  assert.strictEqual(rahul.borrowedOutstanding, 400); // 400 - 0
  assert.strictEqual(rahul.netBalance, 400); // lentOutstanding - borrowedOutstanding = 800 - 400 = 400
  assert.strictEqual(rahul.totalOutstanding, 1200);
  assert.strictEqual(rahul.status, 'pending');
  assert.strictEqual(rahul.hasOverdue, true); // l-1 was due 2026-10-05 and has 800 left
  assert.strictEqual(rahul.overdueCount, 1);

  const anjali = groups.find((g) => g.key === 'anjali');
  assert.ok(anjali);
  assert.strictEqual(anjali.totalPrincipal, 500);
  assert.strictEqual(anjali.totalPaid, 0);
  assert.strictEqual(anjali.lentOutstanding, 500);
  assert.strictEqual(anjali.netBalance, 500);
  assert.strictEqual(anjali.hasOverdue, false);

  console.log('✅ Test 5 Passed: groupByPerson aggregates with paise precision and case-insensitive matching');
}

// 6. formatLocalDate Test
{
  const d = new Date(2026, 9, 8); // month 9 is October (0-indexed)
  assert.strictEqual(formatLocalDate(d), '2026-10-08');
  console.log('✅ Test 6 Passed: formatLocalDate outputs YYYY-MM-DD');
}

console.log('--- ALL LOANS UTILITY TESTS PASSED SUCCESSFULLY! ---');
