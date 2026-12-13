-- Nullable branch media/design overrides; existing branch defaults remain intact.
-- The existing organization-aware branch_settings RLS policies continue to apply.
ALTER TABLE public.branch_settings
  ADD COLUMN customer_receipt_width_mm smallint CHECK (customer_receipt_width_mm IN (58, 80)),
  ADD COLUMN customer_receipt_layout text CHECK (customer_receipt_layout IN ('standard', 'compact')),
  ADD COLUMN kitchen_receipt_width_mm smallint CHECK (kitchen_receipt_width_mm IN (58, 80)),
  ADD COLUMN kitchen_receipt_heading text CHECK (char_length(kitchen_receipt_heading) <= 80);

NOTIFY pgrst, 'reload schema';
