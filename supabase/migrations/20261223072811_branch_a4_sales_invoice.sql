-- Extend the existing branch-local format; keep all existing rows unchanged.
-- A4 selection is explicitly saved per branch by an authorized manager.
ALTER TABLE public.branch_settings
  DROP CONSTRAINT branch_settings_customer_receipt_layout_check,
  ADD CONSTRAINT branch_settings_customer_receipt_layout_check
    CHECK (customer_receipt_layout IN ('standard', 'compact', 'a4_invoice'));
