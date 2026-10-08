-- Read-only Defect 1 balance drift report
SELECT
    a.id AS account_id,
    a.name,
    a.type AS account_type,
    a.current_balance,
    COALESCE(SUM(t.amount), 0.00)::NUMERIC(14,2) AS defect_1_unauthorized_deductions,
    (a.current_balance + COALESCE(SUM(t.amount), 0.00))::NUMERIC(14,2) AS proposed_repaired_balance,
    CASE
        WHEN COALESCE(SUM(t.amount), 0.00) > 0 THEN
            'Defect 1 confirmed: friend-paid expenses were deducted from this account. ' ||
            'Note: Defect 2 drift (from merge/netting) cannot be computed automatically because historical amounts were overwritten; compare with your real bank statement.'
        ELSE
            'No Defect 1 drift found. Note: Defect 2 drift from merge/netting requires manual comparison with your real bank statement.'
    END AS reconciliation_notes
FROM public.accounts a
LEFT JOIN public.transactions t
    ON t.account_id = a.id
   AND t.paid_by_friend IS TRUE
   AND t.type = 'expense'
GROUP BY a.id, a.name, a.type, a.current_balance
ORDER BY defect_1_unauthorized_deductions DESC, a.name ASC;
