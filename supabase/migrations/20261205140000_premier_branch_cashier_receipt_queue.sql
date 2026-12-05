-- Branch administrators opt in after configuring the cashier's print agent.
-- Existing branch_settings policies control who may read or change this flag.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.branch_settings
  ADD COLUMN IF NOT EXISTS cashier_receipt_queue_enabled boolean NOT NULL DEFAULT false;
