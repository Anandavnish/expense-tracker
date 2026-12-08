-- Migration: 20261208000002_web_mobile_sync.sql
-- Description: Cross-platform sync for account branding/metadata, user preferences (categories, theme, account order),
--              and AI spending overviews across Phone & Web in real time.

BEGIN;

-- 1. Ensure accounts table has branding, cycle snapshot, and ordering columns
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS bank_preset TEXT NULL,
  ADD COLUMN IF NOT EXISTS card_issuer TEXT NULL,
  ADD COLUMN IF NOT EXISTS custom_icon TEXT NULL,
  ADD COLUMN IF NOT EXISTS custom_color TEXT NULL,
  ADD COLUMN IF NOT EXISTS current_statement_billed_due NUMERIC(14,2) NULL,
  ADD COLUMN IF NOT EXISTS current_statement_date TEXT NULL,
  ADD COLUMN IF NOT EXISTS display_order INTEGER NULL;

-- 2. Ensure profiles table has preferences JSONB for cross-device synced settings (categories, order, theme, AI toggle)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 3. Create ai_overviews table for cross-device synced monthly AI spending summaries
CREATE TABLE IF NOT EXISTS public.ai_overviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  month TEXT NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  content TEXT NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, month)
);

CREATE INDEX IF NOT EXISTS idx_ai_overviews_user_month
  ON public.ai_overviews (user_id, month DESC);

ALTER TABLE public.ai_overviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own ai overviews" ON public.ai_overviews;
CREATE POLICY "Users can view own ai overviews"
  ON public.ai_overviews FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own ai overviews" ON public.ai_overviews;
CREATE POLICY "Users can insert own ai overviews"
  ON public.ai_overviews FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own ai overviews" ON public.ai_overviews;
CREATE POLICY "Users can update own ai overviews"
  ON public.ai_overviews FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own ai overviews" ON public.ai_overviews;
CREATE POLICY "Users can delete own ai overviews"
  ON public.ai_overviews FOR DELETE
  USING (auth.uid() = user_id);

-- 4. Enable Realtime on ai_overviews and profiles (safe idempotent publication add)
ALTER TABLE public.ai_overviews REPLICA IDENTITY FULL;
ALTER TABLE public.profiles REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'ai_overviews'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ai_overviews;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
END $$;

COMMIT;
