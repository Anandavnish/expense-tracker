-- Add optional transaction_time (HH:MM:SS) to transactions table
-- Stores extracted wall-clock time from attached receipts/messages when available.
ALTER TABLE public.transactions
ADD COLUMN IF NOT EXISTS transaction_time TEXT NULL;
