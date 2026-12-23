// src/types/database.ts

export type AccountType = 'cash' | 'bank' | 'credit_card';
export type BankPresetCode = 'SBI' | 'India Post' | 'HDFC' | 'Canara' | 'PNB' | 'BOB' | 'Fino' | 'Slice' | 'Custom';
export type BankPreset = BankPresetCode;
export type CreditCardIssuerCode = 'HDFC' | 'SBI Card' | 'ICICI' | 'Axis' | 'Kotak' | 'Slice' | 'OneCard' | 'Custom';

export interface Account {
  id: string;
  user_id: string;
  name: string;
  type: AccountType;
  current_balance: number;
  credit_limit: number | null;
  bank_preset?: string | null;
  card_issuer?: string | null;
  billing_cycle_day?: number | null;
  payment_due_day?: number | null;
  current_statement_billed_due?: number | null;
  current_statement_date?: string | null;
  calibrated_balance?: number | null;
  calibrated_at?: string | null;
  custom_icon?: string | null;
  custom_color?: string | null;
  display_order?: number;
  created_at: string;
  updated_at: string;
}

export type TransactionType =
  | 'income'
  | 'expense'
  | 'borrow_given'
  | 'borrow_taken'
  | 'loan_repayment_received'
  | 'loan_repayment_sent';
export type TransactionSource = 'manual' | 'screenshot' | 'sms';

export interface Transaction {
  id: string;
  user_id: string;
  account_id?: string | null;
  type: TransactionType;
  amount: number;
  category: string;
  note: string | null;
  date: string; // YYYY-MM-DD
  transaction_time?: string | null; // HH:MM:SS (24h, from receipt/message or null for entry time)
  source: TransactionSource;
  paid_by_friend?: boolean | null;
  friend_name?: string | null;
  exclude_from_spending?: boolean | null;
  created_at: string;
}

export type BorrowStatus = 'pending' | 'settled';
export type BorrowType = 'lent' | 'borrowed';

export interface Borrow {
  id: string;
  user_id: string;
  person_name: string;
  amount: number;
  status: BorrowStatus;
  type?: BorrowType;
  linked_transaction_id: string | null;
  date: string;
  created_at: string;
  updated_at: string;
}

export type LoanType = 'lent' | 'borrowed';
export type LoanStatus = 'pending' | 'settled';

export interface Loan {
  id: string;
  user_id: string;
  person_name: string;
  type: LoanType;
  principal: number;
  date: string; // YYYY-MM-DD
  due_date: string | null; // YYYY-MM-DD | null
  linked_transaction_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoanPayment {
  id: string;
  loan_id: string;
  user_id: string;
  amount: number;
  date: string; // YYYY-MM-DD
  linked_transaction_id: string | null;
  created_at: string;
}

export interface Budget {
  id: string;
  user_id: string;
  category: string | null; // null represents overall monthly budget
  monthly_limit: number;
  month: string; // YYYY-MM
  created_at: string;
  updated_at: string;
}

export interface UserPreferences {
  categories?: string[];
  deleted_categories?: string[];
  income_categories?: string[];
  deleted_income_categories?: string[];
  account_order?: string[];
  account_meta?: Record<
    string,
    {
      bank_preset?: string | null;
      card_issuer?: string | null;
      custom_icon?: string | null;
      custom_color?: string | null;
      billing_cycle_day?: number | null;
      payment_due_day?: number | null;
      current_statement_billed_due?: number | null;
      current_statement_date?: string | null;
      calibrated_balance?: number | null;
      calibrated_at?: string | null;
    }
  >;
  theme_mode?: 'dark' | 'light' | 'system';
  theme_style?: 'precision_obsidian' | 'warm_executive' | 'swiss_minimal' | 'system_wallpaper';
  show_ai_overview?: boolean;
  excluded_spending_categories?: string[];
  excluded_spending_tx_ids?: string[];
  net_worth_excluded_account_ids?: string[];
  net_worth_exclude_lent?: boolean;
  net_worth_exclude_borrowed?: boolean;
}

export interface Profile {
  id: string;
  gemini_api_key: string | null;
  preferences?: UserPreferences | null;
  created_at: string;
  updated_at: string;
}

export interface AiOverview {
  id?: string;
  user_id: string;
  month: string; // YYYY-MM
  content: string;
  generated_at: string;
  updated_at?: string;
}

export interface BudgetSummary {
  budget_id: string;
  user_id: string;
  category: string | null;
  monthly_limit: number;
  month: string;
  spent: number;
  remaining: number;
  spent_percentage: number;
  created_at: string;
  updated_at: string;
}

export interface AccountOverview {
  account_id: string;
  user_id: string;
  name: string;
  type: AccountType;
  current_balance: number;
  credit_limit: number | null;
  total_income: number;
  total_expense: number;
  transaction_count: number;
  updated_at: string;
}

export type RuleSource = 'gemini' | 'user_manual';

export interface LearnedMerchantRule {
  id?: string;
  user_id: string;
  merchant_name: string; // Stored already normalized (lowercase, clean)
  category: string;
  transaction_type: TransactionType;
  source: RuleSource;
  confidence: number;
  usage_count: number;
  created_at?: string;
  updated_at?: string;
}

export interface MonthlySnapshotAccount {
  id: string;
  name: string;
  type: AccountType;
  current_balance: number;
  credit_limit: number | null;
}

export interface MonthlySnapshotLoan {
  id: string;
  person_name: string;
  type: LoanType;
  amount: number;
  date: string;
  linked_transaction_id: string | null;
}

export interface MonthlySnapshot {
  id?: string;
  user_id: string;
  month: string; // YYYY-MM
  net_worth: number;
  liquid_total: number;
  total_lent: number;
  total_borrowed: number;
  total_credit_debt: number;
  total_income: number;
  total_expense: number;
  accounts_snapshot: MonthlySnapshotAccount[];
  loans_snapshot: MonthlySnapshotLoan[];
  is_finalized: boolean;
  created_at?: string;
  updated_at?: string;
}

