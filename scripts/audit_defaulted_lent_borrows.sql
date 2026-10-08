-- Read-only query: lists borrows rows where direction was defaulted to 'lent'
-- (no [BORROWED]/[LENT] prefix and no linked transaction indicating direction)
-- Production ref yqopwzkvxdxmomvvlpor is OFF LIMITS. Run nothing against any DB.

SELECT
    b.id,
    b.user_id,
    b.person_name,
    b.amount,
    b.status,
    b.date,
    b.linked_transaction_id,
    t.type AS linked_transaction_type,
    b.created_at
FROM public.borrows b
LEFT JOIN public.transactions t ON t.id = b.linked_transaction_id
WHERE b.person_name NOT ILIKE '[BORROWED]%'
  AND b.person_name NOT ILIKE '[LENT]%'
  AND (
      b.linked_transaction_id IS NULL
      OR t.type IS NULL
      OR t.type NOT IN ('borrow_taken', 'borrow_given')
  )
ORDER BY b.date DESC, b.created_at DESC;
