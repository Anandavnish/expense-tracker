-- Migration: 20261009000001_loans.sql
-- Description: Creates loans and loan_payments tables with triggers, RLS, indexes,
--              extends transactions_type_check constraint, patches update_account_balance(),
--              and copies qualifying records from borrows.
-- Note: Production ref yqopwzkvxdxmomvvlpor is OFF LIMITS. Run nothing against any DB.

BEGIN;

-- ============================================================================
-- 1. CREATE TABLES: loans AND loan_payments
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.loans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    person_name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('lent', 'borrowed')),
    principal NUMERIC(14,2) NOT NULL CHECK (principal > 0),
    date DATE NOT NULL,
    due_date DATE NULL,
    linked_transaction_id UUID NULL REFERENCES public.transactions(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.loan_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    loan_id UUID NOT NULL REFERENCES public.loans(id) ON DELETE NO ACTION,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    date DATE NOT NULL,
    linked_transaction_id UUID NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for performance and foreign key lookups
CREATE INDEX IF NOT EXISTS idx_loans_user_id ON public.loans(user_id);
CREATE INDEX IF NOT EXISTS idx_loans_user_person ON public.loans(user_id, LOWER(TRIM(person_name)));
CREATE INDEX IF NOT EXISTS idx_loans_date ON public.loans(user_id, date);
CREATE INDEX IF NOT EXISTS idx_loans_linked_tx ON public.loans(linked_transaction_id) WHERE linked_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_loan_payments_loan_id ON public.loan_payments(loan_id);
CREATE INDEX IF NOT EXISTS idx_loan_payments_user_id ON public.loan_payments(user_id);
CREATE INDEX IF NOT EXISTS idx_loan_payments_date ON public.loan_payments(user_id, date);
CREATE INDEX IF NOT EXISTS idx_loan_payments_linked_tx ON public.loan_payments(linked_transaction_id) WHERE linked_transaction_id IS NOT NULL;

-- Enable Row-Level Security (RLS)
ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_payments ENABLE ROW LEVEL SECURITY;

-- RLS Policies: loans (all four operations: own rows only)
DROP POLICY IF EXISTS "Users can view own loans" ON public.loans;
CREATE POLICY "Users can view own loans"
    ON public.loans FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own loans" ON public.loans;
CREATE POLICY "Users can insert own loans"
    ON public.loans FOR INSERT
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own loans" ON public.loans;
CREATE POLICY "Users can update own loans"
    ON public.loans FOR UPDATE
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own loans" ON public.loans;
CREATE POLICY "Users can delete own loans"
    ON public.loans FOR DELETE
    USING (auth.uid() = user_id);

-- RLS Policies: loan_payments (all four operations: own rows only)
DROP POLICY IF EXISTS "Users can view own loan payments" ON public.loan_payments;
CREATE POLICY "Users can view own loan payments"
    ON public.loan_payments FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own loan payments" ON public.loan_payments;
CREATE POLICY "Users can insert own loan payments"
    ON public.loan_payments FOR INSERT
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own loan payments" ON public.loan_payments;
CREATE POLICY "Users can update own loan payments"
    ON public.loan_payments FOR UPDATE
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own loan payments" ON public.loan_payments;
CREATE POLICY "Users can delete own loan payments"
    ON public.loan_payments FOR DELETE
    USING (auth.uid() = user_id);

-- ============================================================================
-- 2. TRIGGER: ENFORCE PAYMENT TOTAL <= PRINCIPAL (LOCK PARENT LOAN ROW)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.check_loan_payment_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_principal NUMERIC(14,2);
    v_total_paid NUMERIC(14,2);
BEGIN
    -- Explicit row lock on the parent loan to prevent concurrency races
    SELECT principal INTO v_principal
    FROM public.loans
    WHERE id = NEW.loan_id
    FOR UPDATE;

    IF v_principal IS NULL THEN
        RAISE EXCEPTION 'Parent loan % not found', NEW.loan_id;
    END IF;

    -- Sum existing payments excluding the current one on update
    SELECT COALESCE(SUM(amount), 0.00) INTO v_total_paid
    FROM public.loan_payments
    WHERE loan_id = NEW.loan_id
      AND id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid);

    IF (v_total_paid + NEW.amount) > v_principal THEN
        RAISE EXCEPTION 'Payment of % exceeds remaining loan balance of %',
            NEW.amount, (v_principal - v_total_paid);
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_loan_payment ON public.loan_payments;
CREATE TRIGGER trg_check_loan_payment
    BEFORE INSERT OR UPDATE ON public.loan_payments
    FOR EACH ROW EXECUTE FUNCTION public.check_loan_payment_limit();

-- ============================================================================
-- 3. EXTEND TRANSACTIONS_TYPE_CHECK CONSTRAINT
-- ============================================================================
-- Preserves existing 4 types ('income', 'expense', 'borrow_given', 'borrow_taken')
-- and appends 'loan_repayment_sent', 'loan_repayment_received'.

ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_type_check;
ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_type_check
    CHECK (type IN (
        'income',
        'expense',
        'borrow_given',
        'borrow_taken',
        'loan_repayment_sent',
        'loan_repayment_received'
    ));

-- ============================================================================
-- 4. PATCH update_account_balance()
-- ============================================================================
-- Handles loan_repayment_received (like income) and loan_repayment_sent (like expense).
-- Keeps SET search_path = public.
-- Does NOT reference paid_by_friend (matches live schema facts).

CREATE OR REPLACE FUNCTION public.update_account_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Handle deletion or old row on update
    IF (TG_OP = 'DELETE' OR TG_OP = 'UPDATE') THEN
        IF OLD.account_id IS NOT NULL THEN
            IF OLD.type IN ('income', 'borrow_taken', 'loan_repayment_received') THEN
                UPDATE public.accounts
                SET current_balance = current_balance - OLD.amount,
                    updated_at = now()
                WHERE id = OLD.account_id;
            ELSIF OLD.type IN ('expense', 'borrow_given', 'loan_repayment_sent') THEN
                UPDATE public.accounts
                SET current_balance = current_balance + OLD.amount,
                    updated_at = now()
                WHERE id = OLD.account_id;
            END IF;
        END IF;
    END IF;

    -- Handle insertion or new row on update
    IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') THEN
        IF NEW.account_id IS NOT NULL THEN
            IF NEW.type IN ('income', 'borrow_taken', 'loan_repayment_received') THEN
                UPDATE public.accounts
                SET current_balance = current_balance + NEW.amount,
                    updated_at = now()
                WHERE id = NEW.account_id;
            ELSIF NEW.type IN ('expense', 'borrow_given', 'loan_repayment_sent') THEN
                UPDATE public.accounts
                SET current_balance = current_balance - NEW.amount,
                    updated_at = now()
                WHERE id = NEW.account_id;
            END IF;
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

-- ============================================================================
-- 5. COPY QUALIFYING BORROWS INTO LOANS AND LOAN_PAYMENTS
-- ============================================================================
-- Rules:
-- 1. Rows must have prefix [BORROWED] or [LENT] AND amount > 0.
-- 2. Strip prefix for type and clean person_name.
-- 3. principal = current amount. date = borrows.date.
-- 4. For status = 'settled', insert one payment equal to principal (date = COALESCE(updated_at::date, date)).
-- 5. Rows with no prefix or amount = 0 are NOT copied.
-- 6. Borrows and transactions data remain untouched.

-- A. Insert into loans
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
        ELSE 'lent'
    END AS type,
    b.amount AS principal,
    b.date,
    NULL AS due_date,
    CASE
        WHEN b.linked_transaction_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = b.linked_transaction_id)
        THEN b.linked_transaction_id
        ELSE NULL
    END AS linked_transaction_id,
    b.created_at,
    b.updated_at
FROM public.borrows b
WHERE b.amount > 0
  AND (b.person_name ILIKE '[BORROWED]%' OR b.person_name ILIKE '[LENT]%')
ON CONFLICT (id) DO NOTHING;

-- B. Insert synthetic payments for settled loans
INSERT INTO public.loan_payments (
    loan_id,
    user_id,
    amount,
    date,
    linked_transaction_id,
    created_at
)
SELECT
    b.id AS loan_id,
    b.user_id,
    b.amount AS amount,
    COALESCE(b.updated_at::date, b.date) AS date,
    NULL AS linked_transaction_id,
    b.updated_at AS created_at
FROM public.borrows b
WHERE b.status = 'settled'
  AND b.amount > 0
  AND (b.person_name ILIKE '[BORROWED]%' OR b.person_name ILIKE '[LENT]%')
  AND EXISTS (SELECT 1 FROM public.loans l WHERE l.id = b.id)
ON CONFLICT DO NOTHING;

-- ============================================================================
-- AUDIT QUERY: ROWS NOT COPIED (Run manually to review skipped records)
-- ============================================================================
/*
SELECT
    id,
    user_id,
    person_name,
    amount,
    status,
    date,
    linked_transaction_id,
    created_at,
    CASE
        WHEN amount <= 0 AND (person_name NOT ILIKE '[BORROWED]%' AND person_name NOT ILIKE '[LENT]%')
            THEN 'Zero amount AND un-prefixed name'
        WHEN amount <= 0
            THEN 'Zero amount (violates principal > 0)'
        WHEN person_name NOT ILIKE '[BORROWED]%' AND person_name NOT ILIKE '[LENT]%'
            THEN 'Un-prefixed person_name (direction ambiguous)'
    END AS reason_not_copied
FROM public.borrows
WHERE amount <= 0
   OR (person_name NOT ILIKE '[BORROWED]%' AND person_name NOT ILIKE '[LENT]%')
ORDER BY date DESC, created_at DESC;
*/

COMMIT;
