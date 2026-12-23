-- Update v_budget_summary to exclude internal transfers ('Credit Card Payment' and 'Self Transfer')
-- from budget spending calculations (especially Overall Budget where b.category IS NULL).

CREATE OR REPLACE VIEW public.v_budget_summary
WITH (security_invoker = true) AS
SELECT
    b.id AS budget_id,
    b.user_id,
    b.category,
    b.monthly_limit,
    b.month,
    COALESCE(SUM(t.amount), 0.00) AS spent,
    (b.monthly_limit - COALESCE(SUM(t.amount), 0.00)) AS remaining,
    CASE
        WHEN b.monthly_limit > 0 THEN
            ROUND((COALESCE(SUM(t.amount), 0.00) / b.monthly_limit) * 100, 1)
        ELSE 0.0
    END AS spent_percentage,
    b.created_at,
    b.updated_at
FROM public.budgets b
LEFT JOIN public.transactions t
    ON t.user_id = b.user_id
    AND to_char(t.date, 'YYYY-MM') = b.month
    AND t.type = 'expense'
    AND COALESCE(lower(trim(t.category)), '') NOT IN ('credit card payment', 'self transfer')
    AND (b.category IS NULL OR t.category = b.category)
GROUP BY b.id, b.user_id, b.category, b.monthly_limit, b.month, b.created_at, b.updated_at;
