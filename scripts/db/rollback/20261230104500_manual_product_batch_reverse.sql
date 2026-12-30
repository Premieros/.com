-- Remove entry point only. Keep operation receipts for reconciliation; never
-- delete created products or drop history merely to roll back the UI feature.
DROP FUNCTION IF EXISTS public.create_manual_product_batch(uuid,uuid,jsonb);
DROP FUNCTION IF EXISTS private.create_manual_product_batch(uuid,uuid,jsonb);
DROP FUNCTION IF EXISTS private.manual_batch_barcode_exists(uuid,text);
NOTIFY pgrst,'reload schema';
