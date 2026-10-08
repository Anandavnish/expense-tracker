-- Migration: 20261009000002_loans_hardening.sql
-- Description: Hardens check_loan_payment_limit with tenant isolation on parent loan lock
--              and recreates UPDATE RLS policies on loans & loan_payments with both USING and WITH CHECK.
-- Note: Production ref yqopwzkvxdxmomvvlpor is OFF LIMITS. Run nothing against any DB.

BEGIN;

-- ============================================================================
-- 1. HARDEN check_loan_payment_limit() (TENANT ISOLATION + ROW LOCK)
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
    -- Explicit row lock on the parent loan ensuring user_id matches payment user_id
    SELECT principal INTO v_principal
    FROM public.loans
    WHERE id = NEW.loan_id
      AND user_id = NEW.user_id
    FOR UPDATE;

    IF v_principal IS NULL THEN
        RAISE EXCEPTION 'Parent loan % not found or permission denied for user %', NEW.loan_id, NEW.user_id;
    END IF;

    -- Sum existing payments excluding current payment on UPDATE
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

-- ============================================================================
-- 2. HARDEN UPDATE RLS POLICIES (USING + WITH CHECK)
-- ============================================================================

-- A. loans table UPDATE policy
DROP POLICY IF EXISTS "Users can update own loans" ON public.loans;
CREATE POLICY "Users can update own loans"
    ON public.loans FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

-- B. loan_payments table UPDATE policy
DROP POLICY IF EXISTS "Users can update own loan payments" ON public.loan_payments;
CREATE POLICY "Users can update own loan payments"
    ON public.loan_payments FOR UPDATE
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

COMMIT;
