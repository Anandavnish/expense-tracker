-- Migration: 20261008000001_trigger_fix_and_reconcile_audit.sql
-- Description: Stage 1 - Patch update_account_balance trigger (separate OLD/NEW guards, SET search_path = public)
--              and apply idempotent friend-paid balance repair with audit logging in one transaction.

BEGIN;

-- 1. Balance repair audit log table (RLS enabled, no policies)
CREATE TABLE IF NOT EXISTS public.balance_repair_log (
    account_id UUID PRIMARY KEY,
    adjustment NUMERIC(14,2) NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.balance_repair_log ENABLE ROW LEVEL SECURITY;

-- 2. Patch balance trigger (update_account_balance)
CREATE OR REPLACE FUNCTION public.update_account_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Handle deletion or old row on update
    IF (TG_OP = 'DELETE' OR TG_OP = 'UPDATE') THEN
        IF OLD.account_id IS NOT NULL AND OLD.paid_by_friend IS NOT TRUE THEN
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
        IF NEW.account_id IS NOT NULL AND NEW.paid_by_friend IS NOT TRUE THEN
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

-- 3. Record repair and adjust account balances in one step, skipping accounts already logged
WITH drift_data AS (
    SELECT
        t.account_id,
        COALESCE(SUM(t.amount), 0.00)::NUMERIC(14,2) AS drift
    FROM public.transactions t
    WHERE t.account_id IS NOT NULL
      AND t.paid_by_friend IS TRUE
      AND t.type = 'expense'
      AND t.account_id NOT IN (SELECT account_id FROM public.balance_repair_log)
    GROUP BY t.account_id
    HAVING COALESCE(SUM(t.amount), 0.00) > 0
),
logged AS (
    INSERT INTO public.balance_repair_log (account_id, adjustment)
    SELECT account_id, drift
    FROM drift_data
    RETURNING account_id, adjustment
)
UPDATE public.accounts a
SET current_balance = a.current_balance + l.adjustment,
    updated_at = now()
FROM logged l
WHERE a.id = l.account_id;

COMMIT;
