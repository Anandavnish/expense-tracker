-- ============================================================================
-- WARNING: RUN THIS SCRIPT ONLY RIGHT BEFORE THE MOBILE APP SWITCHES TO
-- THE NEW loans AND loan_payments TABLES.
-- 
-- Any new borrows written to the legacy borrows table after this script runs
-- will NOT be reflected in the loans table.
-- Production ref yqopwzkvxdxmomvvlpor is OFF LIMITS. Run nothing against any DB.
-- ============================================================================

BEGIN;

-- 1. Truncate existing loan payments, then loans (clean idempotent state)
DELETE FROM public.loan_payments;
DELETE FROM public.loans;

-- 2. Copy ALL rows from borrows into loans
-- Direction resolution order:
--   1. [BORROWED] / [LENT] prefix in person_name
--   2. Linked transaction type (borrow_taken -> borrowed, borrow_given -> lent)
--   3. Fallback: 'lent'
INSERT INTO public.loans (
    id,
    user_id,
    person_name,
    type,
    principal,
    date,
    due_date,
    linked_transaction_id,
    created_at,
    updated_at
)
SELECT
    b.id,
    b.user_id,
    TRIM(REGEXP_REPLACE(b.person_name, '^\[(BORROWED|LENT)\]\s*', '', 'i')) AS person_name,
    CASE
        WHEN b.person_name ILIKE '[BORROWED]%' THEN 'borrowed'
        WHEN b.person_name ILIKE '[LENT]%' THEN 'lent'
        WHEN t.type = 'borrow_taken' THEN 'borrowed'
        WHEN t.type = 'borrow_given' THEN 'lent'
        ELSE 'lent'
    END AS type,
    CASE
        WHEN b.amount > 0 THEN b.amount
        ELSE COALESCE(NULLIF(t.amount, 0), 0.01)
    END AS principal,
    b.date,
    NULL AS due_date,
    CASE
        WHEN b.linked_transaction_id IS NOT NULL AND t.id IS NOT NULL
        THEN b.linked_transaction_id
        ELSE NULL
    END AS linked_transaction_id,
    b.created_at,
    b.updated_at
FROM public.borrows b
LEFT JOIN public.transactions t ON t.id = b.linked_transaction_id;

-- 3. For every settled borrow, insert one payment equal to principal
INSERT INTO public.loan_payments (
    loan_id,
    user_id,
    amount,
    date,
    linked_transaction_id,
    created_at
)
SELECT
    l.id AS loan_id,
    l.user_id,
    l.principal AS amount,
    COALESCE(b.updated_at::date, l.date) AS date,
    NULL AS linked_transaction_id,
    b.updated_at AS created_at
FROM public.borrows b
JOIN public.loans l ON l.id = b.id
WHERE b.status = 'settled';

COMMIT;
