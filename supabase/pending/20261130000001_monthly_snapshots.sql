-- Migration: 20261130000001_monthly_snapshots.sql
-- Description: Immutable frozen monthly snapshots for closed/locked past months.
-- Stores closing account balances, active pending loans, net worth, and income/expense totals
-- so past months never drift or mutate from current-month activity.

BEGIN;

CREATE TABLE IF NOT EXISTS public.monthly_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    month TEXT NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
    net_worth NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    liquid_total NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    total_lent NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    total_borrowed NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    total_credit_debt NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    total_income NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    total_expense NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    accounts_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
    loans_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_finalized BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, month)
);

CREATE INDEX IF NOT EXISTS idx_monthly_snapshots_user_month
    ON public.monthly_snapshots (user_id, month DESC);

ALTER TABLE public.monthly_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own monthly snapshots" ON public.monthly_snapshots;
CREATE POLICY "Users can view their own monthly snapshots"
    ON public.monthly_snapshots
    FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own monthly snapshots" ON public.monthly_snapshots;
CREATE POLICY "Users can insert their own monthly snapshots"
    ON public.monthly_snapshots
    FOR INSERT
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update unfinalized monthly snapshots" ON public.monthly_snapshots;
CREATE POLICY "Users can update unfinalized monthly snapshots"
    ON public.monthly_snapshots
    FOR UPDATE
    USING (auth.uid() = user_id AND is_finalized = false)
    WITH CHECK (auth.uid() = user_id);

-- Immutability guard: once a snapshot is finalized (is_finalized = true),
-- neither updates nor deletes are permitted.
CREATE OR REPLACE FUNCTION public.prevent_finalized_snapshot_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD.is_finalized = true THEN
        RAISE EXCEPTION 'Monthly snapshot for % is finalized and immutable.', OLD.month;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        NEW.updated_at := now();
        RETURN NEW;
    END IF;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_finalized_snapshot_mutation ON public.monthly_snapshots;
CREATE TRIGGER trg_prevent_finalized_snapshot_mutation
    BEFORE UPDATE OR DELETE ON public.monthly_snapshots
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_finalized_snapshot_mutation();

COMMIT;
