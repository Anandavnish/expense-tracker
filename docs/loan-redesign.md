# Phase 2 Design Specification: Debt & Loan Architecture Redesign

---

## 1. Existing Transaction Types & Constraints
The `public.transactions` table currently enforces:
- **`type` check constraint**: `CHECK (type IN ('income', 'expense', 'borrow_given', 'borrow_taken'))`
- **`source` check constraint**: `CHECK (source IN ('manual', 'screenshot', 'sms'))`
- **`account_id` column**: Nullable (`ALTER COLUMN account_id DROP NOT NULL` applied in `20261003000001_credit_card_cycles_and_friend_expenses.sql`).

**Updated `type` Constraint**:
```sql
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_type_check;
ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_type_check
  CHECK (type IN (
    'income',
    'expense',
    'borrow_given',
    'borrow_taken',
    'loan_repayment_sent',
    'loan_repayment_received'
  ));
```
*(All 4 existing types are preserved; 2 dedicated loan repayment types are added).*

---

## 2. Standalone Migration 1: Trigger Fix & Balance Reconciliation

Shipped **first and independently** before any loan table changes:

### 2.1 Trigger Fix (`update_account_balance`)
Separate guards are placed on the `OLD` and `NEW` branches without an early `RETURN NULL` on `NEW` (so `DELETE` operations and `OLD` reversals on `UPDATE` are never skipped):

```sql
CREATE OR REPLACE FUNCTION public.update_account_balance()
RETURNS TRIGGER AS $$
BEGIN
    -- 1. Handle deletion or old row on update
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

    -- 2. Handle insertion or new row on update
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
$$ LANGUAGE plpgsql SECURITY DEFINER;
```

### 2.2 Balance Reconciliation Strategy
`accounts` does not store an opening balance column; initial balances were set at account creation or edited directly by users. Therefore, total drift cannot be naively calculated as `current_balance - sum(transactions)`.

Instead, drift is computed as:
1. **Defect 1 Trigger Corruption Drift (Deterministic)**:
   The cumulative unauthorized deductions caused by friend-paid expenses:
   ```sql
   SELECT
       a.id AS account_id,
       a.name,
       a.type,
       a.current_balance,
       COALESCE(SUM(t.amount), 0.00) AS defect_1_unauthorized_deductions
   FROM public.accounts a
   LEFT JOIN public.transactions t
       ON t.account_id = a.id
      AND t.paid_by_friend IS TRUE
      AND t.type = 'expense'
   GROUP BY a.id, a.name, a.type, a.current_balance;
   ```
2. **Defect 2 Manual Check Notice**:
   Defect 2 drift (double-debits caused by historical transaction amount mutations during merges/netting in `financeStore.ts:2828-2839`) **cannot be mathematically computed from database logs alone**, because the original amounts before merge were overwritten in-place in `transactions.amount`. The audit report explicitly flags this and instructs the user to compare reported account balances against their real bank statements.
3. **Credit Card Accounts**:
   Credit cards track liability (`current_balance <= 0`). Unauthorized friend-paid deductions inflated this liability (made it more negative). Reconciling credits the card balance by `defect_1_unauthorized_deductions`.
4. **Approval & Repair in Same Migration**:
   The repair function `apply_account_balance_repair(p_approved BOOLEAN)` is deployed in the same migration file, but is execution-gated: running the migration generates the drift audit report; the repair statement only executes when called with `p_approved = true` after explicit user review.

---

## 3. Database Schema

Keeps `NUMERIC(14,2)` for exact precision in PostgreSQL and consistency with existing tables. Client-side math uses integer-paise in `money.ts`. All `DEFAULT CURRENT_DATE` clauses are removed so dates strictly reflect the client's local IST date (`YYYY-MM-DD`).

### 3.1 `public.loans`
```sql
CREATE TABLE public.loans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    person_name TEXT NOT NULL,                          -- Clean, trimmed counterparty name
    type TEXT NOT NULL CHECK (type IN ('lent', 'borrowed')),
    principal NUMERIC(14,2) NOT NULL CHECK (principal > 0),
    date DATE NOT NULL,                                 -- Client-supplied local origination date
    due_date DATE NULL,                                 -- Nullable repayment deadline
    linked_transaction_id UUID NULL REFERENCES public.transactions(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_loans_user_person ON public.loans(user_id, LOWER(TRIM(person_name)));
CREATE INDEX idx_loans_date ON public.loans(user_id, date);
CREATE INDEX idx_loans_linked_tx ON public.loans(linked_transaction_id) WHERE linked_transaction_id IS NOT NULL;
```

### 3.2 `public.loan_payments`
```sql
CREATE TABLE public.loan_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    loan_id UUID NOT NULL REFERENCES public.loans(id) ON DELETE NO ACTION,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    date DATE NOT NULL,                                 -- Client-supplied local payment date
    linked_transaction_id UUID NULL REFERENCES public.transactions(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_loan_payments_loan ON public.loan_payments(loan_id);
CREATE INDEX idx_loan_payments_date ON public.loan_payments(user_id, date);
CREATE INDEX idx_loan_payments_linked_tx ON public.loan_payments(linked_transaction_id) WHERE linked_transaction_id IS NOT NULL;
```

*(Note: `loan_payments.loan_id` uses `ON DELETE NO ACTION`. Deleting a loan with active payments is blocked. When a user account is deleted, PostgreSQL satisfies the foreign key at transaction end because `auth.users` cascades deletions to both `loans` and `loan_payments` simultaneously).*

### 3.3 Row-Level Security (RLS) Policies
```sql
ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own loans" ON public.loans FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own loans" ON public.loans FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own loans" ON public.loans FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete own loans" ON public.loans FOR DELETE USING (auth.uid() = user_id);

ALTER TABLE public.loan_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view own loan payments" ON public.loan_payments FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Users can insert own loan payments" ON public.loan_payments FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "Users can update own loan payments" ON public.loan_payments FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY "Users can delete own loan payments" ON public.loan_payments FOR DELETE USING (auth.uid() = user_id);
```

---

## 4. Integrity Guards & Concurrency Triggers

### 4.1 Payment Limit Check with Row Lock
```sql
CREATE OR REPLACE FUNCTION public.check_loan_payment_limit()
RETURNS TRIGGER AS $$
DECLARE
    v_principal NUMERIC(14,2);
    v_total_paid NUMERIC(14,2);
BEGIN
    SELECT principal INTO v_principal
    FROM public.loans
    WHERE id = NEW.loan_id
    FOR UPDATE;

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
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_check_loan_payment
    BEFORE INSERT OR UPDATE ON public.loan_payments
    FOR EACH ROW EXECUTE FUNCTION public.check_loan_payment_limit();
```

### 4.2 Guard: Principal Cannot Fall Below Total Paid
```sql
CREATE OR REPLACE FUNCTION public.check_loan_principal_reduction()
RETURNS TRIGGER AS $$
DECLARE
    v_total_paid NUMERIC(14,2);
BEGIN
    SELECT COALESCE(SUM(amount), 0.00) INTO v_total_paid
    FROM public.loan_payments
    WHERE loan_id = NEW.id;

    IF NEW.principal < v_total_paid THEN
        RAISE EXCEPTION 'Principal (%) cannot be reduced below total payments already recorded (%)',
            NEW.principal, v_total_paid;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_check_loan_principal_reduction
    BEFORE UPDATE ON public.loans
    FOR EACH ROW EXECUTE FUNCTION public.check_loan_principal_reduction();
```

### 4.3 Guard: Protect Transactions Linked to Loans / Payments
```sql
CREATE OR REPLACE FUNCTION public.prevent_linked_transaction_tampering()
RETURNS TRIGGER AS $$
BEGIN
    IF (OLD.id IN (SELECT linked_transaction_id FROM public.loans WHERE linked_transaction_id IS NOT NULL)
        OR OLD.id IN (SELECT linked_transaction_id FROM public.loan_payments WHERE linked_transaction_id IS NOT NULL))
       AND (NEW.amount <> OLD.amount OR NEW.type <> OLD.type OR NEW.account_id IS DISTINCT FROM OLD.account_id) THEN
        RAISE EXCEPTION 'Cannot edit amount, type, or account on a transaction linked to a loan or payment. Modify via loan workflow.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_prevent_linked_transaction_tampering
    BEFORE UPDATE ON public.transactions
    FOR EACH ROW EXECUTE FUNCTION public.prevent_linked_transaction_tampering();
```

---

## 5. Atomic RPC Functions (SECURITY INVOKER)

All RPC functions are marked `SECURITY INVOKER` so they operate with the calling user's permissions and respect RLS policies.

### 5.1 `create_loan_with_transaction`
```sql
CREATE OR REPLACE FUNCTION public.create_loan_with_transaction(
    p_person_name TEXT,
    p_type TEXT,
    p_principal NUMERIC(14,2),
    p_date DATE,
    p_due_date DATE DEFAULT NULL,
    p_account_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
) RETURNS public.loans AS $$
DECLARE
    v_tx_id UUID := NULL;
    v_loan public.loans;
    v_tx_type TEXT;
BEGIN
    IF p_account_id IS NOT NULL THEN
        v_tx_type := CASE WHEN p_type = 'lent' THEN 'borrow_given' ELSE 'borrow_taken' END;
        INSERT INTO public.transactions (
            user_id, account_id, type, amount, category, note, date, source, paid_by_friend
        ) VALUES (
            auth.uid(), p_account_id, v_tx_type, p_principal,
            'Loan', p_note, p_date, 'manual', false
        ) RETURNING id INTO v_tx_id;
    END IF;

    INSERT INTO public.loans (
        user_id, person_name, type, principal, date, due_date, linked_transaction_id
    ) VALUES (
        auth.uid(), TRIM(p_person_name), p_type, p_principal, p_date, p_due_date, v_tx_id
    ) RETURNING * INTO v_loan;

    RETURN v_loan;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### 5.2 `settle_person_loans_fifo`
Iterates open loans oldest date first; **raises an exception if `p_amount` exceeds total outstanding loans**:
```sql
CREATE OR REPLACE FUNCTION public.settle_person_loans_fifo(
    p_person_name TEXT,
    p_type TEXT,
    p_amount NUMERIC(14,2),
    p_date DATE,
    p_account_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
) RETURNS SETOF public.loan_payments AS $$
DECLARE
    v_total_outstanding NUMERIC(14,2) := 0.00;
    v_remaining NUMERIC(14,2) := p_amount;
    v_loan RECORD;
    v_loan_outstanding NUMERIC(14,2);
    v_pay_amount NUMERIC(14,2);
    v_tx_id UUID := NULL;
    v_payment public.loan_payments;
BEGIN
    IF p_amount <= 0 THEN
        RAISE EXCEPTION 'Settlement amount must be positive';
    END IF;

    -- Compute total outstanding first to strictly reject over-repayment
    SELECT COALESCE(SUM(l.principal - COALESCE(paid.total_paid, 0.00)), 0.00)
    INTO v_total_outstanding
    FROM public.loans l
    LEFT JOIN (
        SELECT loan_id, SUM(amount) AS total_paid
        FROM public.loan_payments
        GROUP BY loan_id
    ) paid ON paid.loan_id = l.id
    WHERE l.user_id = auth.uid()
      AND LOWER(TRIM(l.person_name)) = LOWER(TRIM(p_person_name))
      AND l.type = p_type;

    IF p_amount > v_total_outstanding THEN
        RAISE EXCEPTION 'Settlement amount (%) exceeds total outstanding loans (%) for %',
            p_amount, v_total_outstanding, p_person_name;
    END IF;

    IF p_account_id IS NOT NULL THEN
        INSERT INTO public.transactions (
            user_id, account_id,
            type, amount, category, note, date, source, paid_by_friend
        ) VALUES (
            auth.uid(), p_account_id,
            CASE WHEN p_type = 'lent' THEN 'loan_repayment_received' ELSE 'loan_repayment_sent' END,
            p_amount, 'Repayment', p_note, p_date, 'manual', false
        ) RETURNING id INTO v_tx_id;
    END IF;

    FOR v_loan IN
        SELECT l.id, l.principal,
               COALESCE(SUM(lp.amount), 0.00) AS total_paid
        FROM public.loans l
        LEFT JOIN public.loan_payments lp ON lp.loan_id = l.id
        WHERE l.user_id = auth.uid()
          AND LOWER(TRIM(l.person_name)) = LOWER(TRIM(p_person_name))
          AND l.type = p_type
        GROUP BY l.id, l.principal, l.date
        HAVING l.principal > COALESCE(SUM(lp.amount), 0.00)
        ORDER BY l.date ASC, l.created_at ASC
        FOR UPDATE OF l
    LOOP
        EXIT WHEN v_remaining <= 0;

        v_loan_outstanding := v_loan.principal - v_loan.total_paid;
        v_pay_amount := LEAST(v_remaining, v_loan_outstanding);

        INSERT INTO public.loan_payments (
            loan_id, user_id, amount, date, linked_transaction_id
        ) VALUES (
            v_loan.id, auth.uid(), v_pay_amount, p_date, v_tx_id
        ) RETURNING * INTO v_payment;

        RETURN NEXT v_payment;
        v_remaining := v_remaining - v_pay_amount;
    END LOOP;

    RETURN;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### 5.3 `create_paid_by_friend_expense_and_loan`
```sql
CREATE OR REPLACE FUNCTION public.create_paid_by_friend_expense_and_loan(
    p_friend_name TEXT,
    p_amount NUMERIC(14,2),
    p_category TEXT,
    p_date DATE,
    p_note TEXT DEFAULT NULL
) RETURNS jsonb AS $$
DECLARE
    v_tx public.transactions;
    v_loan public.loans;
BEGIN
    INSERT INTO public.transactions (
        user_id, account_id, type, amount, category,
        note, date, source, paid_by_friend, friend_name
    ) VALUES (
        auth.uid(), NULL, 'expense', p_amount, p_category,
        COALESCE(p_note, 'Paid by ' || TRIM(p_friend_name)),
        p_date, 'manual', true, TRIM(p_friend_name)
    ) RETURNING * INTO v_tx;

    INSERT INTO public.loans (
        user_id, person_name, type, principal, date, linked_transaction_id
    ) VALUES (
        auth.uid(), TRIM(p_friend_name), 'borrowed', p_amount, p_date, v_tx.id
    ) RETURNING * INTO v_loan;

    RETURN jsonb_build_object('transaction', row_to_json(v_tx), 'loan', row_to_json(v_loan));
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### 5.4 `net_settle_person`
Nets mutual lent and borrowed balances without moving bank funds:
```sql
CREATE OR REPLACE FUNCTION public.net_settle_person(
    p_person_name TEXT,
    p_date DATE
) RETURNS jsonb AS $$
DECLARE
    v_lent_outstanding NUMERIC(14,2) := 0.00;
    v_borrowed_outstanding NUMERIC(14,2) := 0.00;
    v_net_amount NUMERIC(14,2);
    v_remaining_lent NUMERIC(14,2);
    v_remaining_borrowed NUMERIC(14,2);
    v_loan RECORD;
    v_pay_amount NUMERIC(14,2);
BEGIN
    SELECT COALESCE(SUM(l.principal - COALESCE(paid.total_paid, 0.00)), 0.00)
    INTO v_lent_outstanding
    FROM public.loans l
    LEFT JOIN (SELECT loan_id, SUM(amount) AS total_paid FROM public.loan_payments GROUP BY loan_id) paid ON paid.loan_id = l.id
    WHERE l.user_id = auth.uid() AND LOWER(TRIM(l.person_name)) = LOWER(TRIM(p_person_name)) AND l.type = 'lent';

    SELECT COALESCE(SUM(l.principal - COALESCE(paid.total_paid, 0.00)), 0.00)
    INTO v_borrowed_outstanding
    FROM public.loans l
    LEFT JOIN (SELECT loan_id, SUM(amount) AS total_paid FROM public.loan_payments GROUP BY loan_id) paid ON paid.loan_id = l.id
    WHERE l.user_id = auth.uid() AND LOWER(TRIM(l.person_name)) = LOWER(TRIM(p_person_name)) AND l.type = 'borrowed';

    v_net_amount := LEAST(v_lent_outstanding, v_borrowed_outstanding);
    IF v_net_amount <= 0 THEN
        RAISE EXCEPTION 'No mutual balances to net for %', p_person_name;
    END IF;

    -- Settle lent side (no transaction link)
    v_remaining_lent := v_net_amount;
    FOR v_loan IN
        SELECT l.id, (l.principal - COALESCE(SUM(lp.amount), 0.00)) AS outstanding
        FROM public.loans l
        LEFT JOIN public.loan_payments lp ON lp.loan_id = l.id
        WHERE l.user_id = auth.uid() AND LOWER(TRIM(l.person_name)) = LOWER(TRIM(p_person_name)) AND l.type = 'lent'
        GROUP BY l.id, l.principal, l.date
        HAVING l.principal > COALESCE(SUM(lp.amount), 0.00)
        ORDER BY l.date ASC
    LOOP
        EXIT WHEN v_remaining_lent <= 0;
        v_pay_amount := LEAST(v_remaining_lent, v_loan.outstanding);
        INSERT INTO public.loan_payments (loan_id, user_id, amount, date, linked_transaction_id)
        VALUES (v_loan.id, auth.uid(), v_pay_amount, p_date, NULL);
        v_remaining_lent := v_remaining_lent - v_pay_amount;
    END LOOP;

    -- Settle borrowed side (no transaction link)
    v_remaining_borrowed := v_net_amount;
    FOR v_loan IN
        SELECT l.id, (l.principal - COALESCE(SUM(lp.amount), 0.00)) AS outstanding
        FROM public.loans l
        LEFT JOIN public.loan_payments lp ON lp.loan_id = l.id
        WHERE l.user_id = auth.uid() AND LOWER(TRIM(l.person_name)) = LOWER(TRIM(p_person_name)) AND l.type = 'borrowed'
        GROUP BY l.id, l.principal, l.date
        HAVING l.principal > COALESCE(SUM(lp.amount), 0.00)
        ORDER BY l.date ASC
    LOOP
        EXIT WHEN v_remaining_borrowed <= 0;
        v_pay_amount := LEAST(v_remaining_borrowed, v_loan.outstanding);
        INSERT INTO public.loan_payments (loan_id, user_id, amount, date, linked_transaction_id)
        VALUES (v_loan.id, auth.uid(), v_pay_amount, p_date, NULL);
        v_remaining_borrowed := v_remaining_borrowed - v_pay_amount;
    END LOOP;

    RETURN jsonb_build_object('person', p_person_name, 'netted_amount', v_net_amount);
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### 5.5 `update_loan`
```sql
CREATE OR REPLACE FUNCTION public.update_loan(
    p_loan_id UUID,
    p_person_name TEXT,
    p_principal NUMERIC(14,2),
    p_date DATE,
    p_due_date DATE DEFAULT NULL
) RETURNS public.loans AS $$
DECLARE
    v_loan public.loans;
BEGIN
    UPDATE public.loans
    SET person_name = TRIM(p_person_name),
        principal = p_principal,
        date = p_date,
        due_date = p_due_date,
        updated_at = now()
    WHERE id = p_loan_id AND user_id = auth.uid()
    RETURNING * INTO v_loan;

    IF v_loan.id IS NULL THEN
        RAISE EXCEPTION 'Loan not found or permission denied';
    END IF;

    RETURN v_loan;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### 5.6 `delete_loan`
Blocked if payments exist (`ON DELETE NO ACTION` on `loan_payments.loan_id` enforces this):
```sql
CREATE OR REPLACE FUNCTION public.delete_loan(
    p_loan_id UUID
) RETURNS BOOLEAN AS $$
BEGIN
    DELETE FROM public.loans
    WHERE id = p_loan_id AND user_id = auth.uid();

    RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### 5.7 `add_loan_payment`
```sql
CREATE OR REPLACE FUNCTION public.add_loan_payment(
    p_loan_id UUID,
    p_amount NUMERIC(14,2),
    p_date DATE,
    p_account_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
) RETURNS public.loan_payments AS $$
DECLARE
    v_loan public.loans;
    v_tx_id UUID := NULL;
    v_payment public.loan_payments;
BEGIN
    SELECT * INTO v_loan FROM public.loans WHERE id = p_loan_id AND user_id = auth.uid();
    IF v_loan.id IS NULL THEN
        RAISE EXCEPTION 'Loan not found or permission denied';
    END IF;

    IF p_account_id IS NOT NULL THEN
        INSERT INTO public.transactions (
            user_id, account_id, type, amount, category, note, date, source, paid_by_friend
        ) VALUES (
            auth.uid(), p_account_id,
            CASE WHEN v_loan.type = 'lent' THEN 'loan_repayment_received' ELSE 'loan_repayment_sent' END,
            p_amount, 'Repayment', p_note, p_date, 'manual', false
        ) RETURNING id INTO v_tx_id;
    END IF;

    INSERT INTO public.loan_payments (
        loan_id, user_id, amount, date, linked_transaction_id
    ) VALUES (
        v_loan.id, auth.uid(), p_amount, p_date, v_tx_id
    ) RETURNING * INTO v_payment;

    RETURN v_payment;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

---

## 6. Cascade & Deletion Semantics

1. **When a repayment transaction is deleted**:
   - `loan_payments.linked_transaction_id` has `ON DELETE CASCADE`. Deleting the transaction in `transactions` automatically removes the corresponding `loan_payments` row.
   - The loan's derived `outstanding` immediately increases back.
   - The account balance trigger automatically reverses the bank debit/credit.
2. **When a loan is deleted**:
   - `loan_payments.loan_id` has `ON DELETE NO ACTION`. A loan with payments cannot be deleted until its payments are explicitly removed first.
   - Initial disbursement transaction has `linked_transaction_id ON DELETE SET NULL`. Bank history remains intact.

---

## 7. Business Logic & Calculations

1. **Derived Status & Outstanding**:
   $$\text{Outstanding} = \text{principal} - \sum(\text{payments.amount})$$
   $$\text{Status} = \begin{cases} \text{'settled'}, & \text{Outstanding} = 0 \\ \text{'pending'}, & \text{Outstanding} > 0 \end{cases}$$
2. **Counterparty Grouping**:
   Grouped strictly by `LOWER(TRIM(person_name))`. Display name takes capitalization from the most recent loan.
3. **Historical Net Worth Snapshots (Fixes Defect 8)**:
   Evaluated at month-end `lastDateStr`:
   - Loan counted if `loan.date <= lastDateStr`.
   - Snapshot balance = $\text{principal} - \sum \{ p.\text{amount} \mid p.\text{date} \le \text{lastDateStr} \}$.
   - If balance $> 0$, counted in that month's assets/liabilities.
4. **Cash Flow & Budgets**:
   - `loan_repayment_sent` and `loan_repayment_received` move bank balances via trigger.
   - Monthly expenses, income, savings rates, and budget summaries filter strictly by `type = 'expense'` and `type = 'income'`. Repayments are excluded.
5. **Due Dates**:
   If `Outstanding > 0` and `due_date < CURRENT_DATE`: Display red **Overdue by $N$ days** badge. No interest applied.
6. **Netting & Merge**:
   - **Netting**: Non-cash offset executed via `net_settle_person()` creating `loan_payments` with `linked_transaction_id = NULL`.
   - **Merge**: **Dropped completely** to preserve immutable bank statement history.

---

## 8. Migration Plan (Strict Precedence & Dry-Run Report)

### 8.1 Legacy Settlement Behavior in Code Map
In the legacy codebase:
- **Full settlement** (`financeStore.ts:2563-2567`, `3042-3052`):
  Updates `status = 'settled'`. `borrows.amount` is **left untouched**.
- **Partial settlement** (`financeStore.ts:3054-3065`):
  ```typescript
  // financeStore.ts lines 3054-3063
  const newAmt = bAmt - remainingToSettle;
  toUpdateBorrows.push({ id: b.id, newAmount: newAmt });
  ...
  updatedBorrows[idx] = { ...updatedBorrows[idx], amount: newAmt, updated_at: nowIso };
  ```
  Mutates `borrows.amount` in-place to `newAmt = bAmt - remainingToSettle`.

### 8.2 Candidate Principal Reconciliation Rule
1. If `borrows.linked_transaction_id` is present, `transactions.amount` is the **authoritative candidate principal** (the original disbursed cash).
2. If real matched repayments sum to $R$, cross-check:
   - Does `transactions.amount == borrows.amount + R`?
   - If yes: `principal = transactions.amount`.
   - If `transactions.amount == borrows.amount` and $R > 0$: The borrow amount was **never reduced**; `principal = borrows.amount` (never add $R$ to an unreduced row).
   - If there is any discrepancy: Flag the loan in the dry-run report.

### 8.3 Migration Sequencing
To prevent constraint violations and tampering trigger blocks:
1. **Step 1**: Reclassify repayment transactions in `transactions` (`type = 'loan_repayment_*'`).
2. **Step 2**: Populate `loans` table.
3. **Step 3**: Populate `loan_payments` and link to reclassified transactions.
4. **Step 4**: Install and enable `prevent_linked_transaction_tampering` trigger **only after all payment links are created**.

### 8.4 Precedence Rule (Preventing Dual Payments)
> **Rule**: Real repayment transactions take strict precedence over synthetic payments. A synthetic payment is created **only if** `borrows.status = 'settled'` AND no real repayment transactions match that borrow. Synthetic payments and real repayment links are never both applied.

### 8.5 Settled Borrows with `amount = 0`
Query:
```sql
SELECT id, person_name, amount, status, linked_transaction_id, date
FROM public.borrows
WHERE amount = 0;
```
For rows with `amount = 0`:
- If `linked_transaction_id` exists: recover the original principal from `transactions.amount`.
- If none exists: output row in the dry-run report for manual user review.

### 8.6 Dry-Run Reconciliation Report
Before applying any migration changes, execute a dry-run query producing:
1. `unreconciled_loans`: Loans where candidate principal, `borrow.amount`, and linked payments disagree.
2. `untagged_borrows`: Borrows without `[BORROWED]` or `[LENT]` prefix.
3. `zero_amount_borrows`: Borrows where `amount = 0`.
4. `unmatched_repayment_transactions`: Transactions categorized as repayment that could not be mapped to any person or loan.

**Apply nothing before explicit user review and approval.**

---

## 9. Rollback Window
> **Honest Rollback Window**:  
> The rollback window is strictly valid **only until the new mobile application writes data** (`loans` or `loan_payments`). Once users create or settle loans in the new system, legacy `borrows` becomes out of sync, making automated rollback impossible without manual reconciliation.
