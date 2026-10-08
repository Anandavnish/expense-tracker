-- Migration: 20261009000003_loan_rpcs.sql
-- Description: Core atomic RPC functions for loan lifecycle management.
-- All functions are SECURITY INVOKER, SET search_path = public, and use auth.uid().
-- Note: Production ref yqopwzkvxdxmomvvlpor is OFF LIMITS. Run nothing against any DB.

BEGIN;

-- ============================================================================
-- 1. create_loan
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_loan(
    p_person_name TEXT,
    p_type TEXT,                         -- 'lent' | 'borrowed'
    p_principal NUMERIC(14,2),
    p_date DATE,
    p_due_date DATE DEFAULT NULL,
    p_account_id UUID DEFAULT NULL
) RETURNS public.loans
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_clean_name TEXT := TRIM(p_person_name);
    v_tx_id UUID := NULL;
    v_loan public.loans;
    v_tx_type TEXT;
BEGIN
    -- Validation
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;
    IF v_clean_name IS NULL OR v_clean_name = '' THEN
        RAISE EXCEPTION 'Person name cannot be empty';
    END IF;
    IF p_type NOT IN ('lent', 'borrowed') THEN
        RAISE EXCEPTION 'Invalid loan type: % (must be "lent" or "borrowed")', p_type;
    END IF;
    IF p_principal IS NULL OR p_principal <= 0 THEN
        RAISE EXCEPTION 'Principal must be greater than zero';
    END IF;
    IF p_date IS NULL THEN
        RAISE EXCEPTION 'Date must be provided';
    END IF;

    -- If account specified, verify ownership and create linked cash disbursement transaction
    IF p_account_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = v_user_id
        ) THEN
            RAISE EXCEPTION 'Account % not found or permission denied', p_account_id;
        END IF;

        v_tx_type := CASE WHEN p_type = 'lent' THEN 'borrow_given' ELSE 'borrow_taken' END;
        INSERT INTO public.transactions (
            user_id,
            account_id,
            type,
            amount,
            category,
            note,
            date,
            source
        ) VALUES (
            v_user_id,
            p_account_id,
            v_tx_type,
            p_principal,
            'Loan',
            v_clean_name,
            p_date,
            'manual'
        ) RETURNING id INTO v_tx_id;
    END IF;

    -- Insert loan
    INSERT INTO public.loans (
        user_id,
        person_name,
        type,
        principal,
        date,
        due_date,
        linked_transaction_id
    ) VALUES (
        v_user_id,
        v_clean_name,
        p_type,
        p_principal,
        p_date,
        p_due_date,
        v_tx_id
    ) RETURNING * INTO v_loan;

    RETURN v_loan;
END;
$$;

-- ============================================================================
-- 2. settle_person_loans
-- ============================================================================
CREATE OR REPLACE FUNCTION public.settle_person_loans(
    p_person_name TEXT,
    p_type TEXT,                         -- 'lent' | 'borrowed'
    p_amount NUMERIC(14,2),
    p_date DATE,
    p_account_id UUID DEFAULT NULL
) RETURNS SETOF public.loan_payments
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_clean_name TEXT := TRIM(p_person_name);
    v_total_outstanding NUMERIC(14,2) := 0.00;
    v_remaining NUMERIC(14,2);
    v_loan RECORD;
    v_total_paid NUMERIC(14,2);
    v_loan_outstanding NUMERIC(14,2);
    v_pay_amount NUMERIC(14,2);
    v_tx_id UUID := NULL;
    v_tx_type TEXT;
    v_payment public.loan_payments;
BEGIN
    -- Validation
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;
    IF v_clean_name IS NULL OR v_clean_name = '' THEN
        RAISE EXCEPTION 'Person name cannot be empty';
    END IF;
    IF p_type NOT IN ('lent', 'borrowed') THEN
        RAISE EXCEPTION 'Invalid loan type: % (must be "lent" or "borrowed")', p_type;
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'Settlement amount must be greater than zero';
    END IF;
    IF p_date IS NULL THEN
        RAISE EXCEPTION 'Date must be provided';
    END IF;

    -- (a) First lock the person's loans of that type with a plain SELECT ... ORDER BY date, created_at FOR UPDATE (no aggregates)
    PERFORM 1
    FROM public.loans l
    WHERE l.user_id = v_user_id
      AND LOWER(TRIM(l.person_name)) = LOWER(v_clean_name)
      AND l.type = p_type
    ORDER BY l.date ASC, l.created_at ASC
    FOR UPDATE;

    -- (b) THEN compute total outstanding
    SELECT COALESCE(SUM(l.principal - COALESCE(paid.total_paid, 0.00)), 0.00)
    INTO v_total_outstanding
    FROM public.loans l
    LEFT JOIN (
        SELECT loan_id, SUM(amount) AS total_paid
        FROM public.loan_payments
        WHERE user_id = v_user_id
        GROUP BY loan_id
    ) paid ON paid.loan_id = l.id
    WHERE l.user_id = v_user_id
      AND LOWER(TRIM(l.person_name)) = LOWER(v_clean_name)
      AND l.type = p_type;

    IF v_total_outstanding <= 0 THEN
        RAISE EXCEPTION 'No open loans found for % with type %', v_clean_name, p_type;
    END IF;

    -- (c) Raise if p_amount > outstanding
    IF p_amount > v_total_outstanding THEN
        RAISE EXCEPTION 'Settlement amount (%) exceeds total outstanding (%) for %',
            p_amount, v_total_outstanding, v_clean_name;
    END IF;

    -- Verify account ownership if provided, and create single repayment transaction
    IF p_account_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.accounts WHERE id = p_account_id AND user_id = v_user_id
        ) THEN
            RAISE EXCEPTION 'Account % not found or permission denied', p_account_id;
        END IF;

        v_tx_type := CASE WHEN p_type = 'lent' THEN 'loan_repayment_received' ELSE 'loan_repayment_sent' END;
        INSERT INTO public.transactions (
            user_id,
            account_id,
            type,
            amount,
            category,
            note,
            date,
            source
        ) VALUES (
            v_user_id,
            p_account_id,
            v_tx_type,
            p_amount,
            'Repayment',
            CASE WHEN p_type = 'lent' THEN 'Repayment from ' || v_clean_name ELSE 'Repayment to ' || v_clean_name END,
            p_date,
            'manual'
        ) RETURNING id INTO v_tx_id;
    END IF;

    -- (d) Loop the locked loans in FIFO order, computing each loan's paid amount with a subquery inside the loop
    v_remaining := p_amount;
    FOR v_loan IN
        SELECT
            l.id,
            l.principal
        FROM public.loans l
        WHERE l.user_id = v_user_id
          AND LOWER(TRIM(l.person_name)) = LOWER(v_clean_name)
          AND l.type = p_type
        ORDER BY l.date ASC, l.created_at ASC
    LOOP
        EXIT WHEN v_remaining <= 0;

        SELECT COALESCE(SUM(amount), 0.00) INTO v_total_paid
        FROM public.loan_payments
        WHERE loan_id = v_loan.id AND user_id = v_user_id;

        v_loan_outstanding := v_loan.principal - v_total_paid;

        IF v_loan_outstanding > 0 THEN
            v_pay_amount := LEAST(v_remaining, v_loan_outstanding);

            INSERT INTO public.loan_payments (
                loan_id,
                user_id,
                amount,
                date,
                linked_transaction_id
            ) VALUES (
                v_loan.id,
                v_user_id,
                v_pay_amount,
                p_date,
                v_tx_id
            ) RETURNING * INTO v_payment;

            RETURN NEXT v_payment;
            v_remaining := v_remaining - v_pay_amount;
        END IF;
    END LOOP;

    RETURN;
END;
$$;

-- ============================================================================
-- 3. update_loan
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_loan(
    p_loan_id UUID,
    p_person_name TEXT,
    p_principal NUMERIC(14,2),
    p_date DATE,
    p_due_date DATE DEFAULT NULL
) RETURNS public.loans
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_clean_name TEXT := TRIM(p_person_name);
    v_loan public.loans;
    v_total_paid NUMERIC(14,2) := 0.00;
BEGIN
    -- Validation
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;
    IF v_clean_name IS NULL OR v_clean_name = '' THEN
        RAISE EXCEPTION 'Person name cannot be empty';
    END IF;
    IF p_principal IS NULL OR p_principal <= 0 THEN
        RAISE EXCEPTION 'Principal must be greater than zero';
    END IF;
    IF p_date IS NULL THEN
        RAISE EXCEPTION 'Date must be provided';
    END IF;

    -- Verify existence, ownership, and lock loan row
    SELECT * INTO v_loan
    FROM public.loans
    WHERE id = p_loan_id AND user_id = v_user_id
    FOR UPDATE;

    IF v_loan.id IS NULL THEN
        RAISE EXCEPTION 'Loan % not found or permission denied', p_loan_id;
    END IF;

    -- Check total payments already recorded
    SELECT COALESCE(SUM(amount), 0.00) INTO v_total_paid
    FROM public.loan_payments
    WHERE loan_id = p_loan_id AND user_id = v_user_id;

    IF p_principal < v_total_paid THEN
        RAISE EXCEPTION 'New principal (%) cannot be less than total payments already recorded (%)',
            p_principal, v_total_paid;
    END IF;

    -- Update loan
    UPDATE public.loans
    SET person_name = v_clean_name,
        principal = p_principal,
        date = p_date,
        due_date = p_due_date,
        updated_at = now()
    WHERE id = p_loan_id AND user_id = v_user_id
    RETURNING * INTO v_loan;

    RETURN v_loan;
END;
$$;

-- ============================================================================
-- 4. delete_loan
-- ============================================================================
CREATE OR REPLACE FUNCTION public.delete_loan(
    p_loan_id UUID
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
    v_user_id UUID := auth.uid();
    v_has_payments BOOLEAN;
BEGIN
    -- Validation
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    -- Verify existence and ownership
    IF NOT EXISTS (SELECT 1 FROM public.loans WHERE id = p_loan_id AND user_id = v_user_id) THEN
        RAISE EXCEPTION 'Loan % not found or permission denied', p_loan_id;
    END IF;

    -- Raise error if payments exist
    SELECT EXISTS (
        SELECT 1 FROM public.loan_payments WHERE loan_id = p_loan_id AND user_id = v_user_id
    ) INTO v_has_payments;

    IF v_has_payments THEN
        RAISE EXCEPTION 'Cannot delete loan % because it has recorded payments. Remove all payments first.', p_loan_id;
    END IF;

    -- Delete loan
    DELETE FROM public.loans
    WHERE id = p_loan_id AND user_id = v_user_id;

    RETURN true;
END;
$$;

COMMIT;
