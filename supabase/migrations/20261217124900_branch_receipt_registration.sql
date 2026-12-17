-- Optional identifiers printed on the branch's customer receipt. Existing
-- branch_settings permissions and row policies continue to govern these fields.
ALTER TABLE public.branch_settings
  ADD COLUMN receipt_commercial_registration text
    CHECK (char_length(receipt_commercial_registration) <= 48),
  ADD COLUMN receipt_tax_registration text
    CHECK (char_length(receipt_tax_registration) <= 48);

NOTIFY pgrst, 'reload schema';
