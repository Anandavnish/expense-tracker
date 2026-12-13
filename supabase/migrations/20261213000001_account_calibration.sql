-- Migration: 20261213000001_account_calibration.sql
-- Description: Add optional balance calibration anchor columns to public.accounts
--              so users can calibrate an account against real-world bank/card info
--              while tracking remaining unlogged transactions without ledger drift.

BEGIN;

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS calibrated_balance NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS calibrated_at TIMESTAMPTZ NULL;

COMMIT;
