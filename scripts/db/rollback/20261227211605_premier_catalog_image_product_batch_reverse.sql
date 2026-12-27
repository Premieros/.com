-- Remove only the new catalogue image import RPC. No existing product rows,
-- stock, accounts, or audit history are removed or changed.
DROP FUNCTION IF EXISTS public.create_catalog_image_product_batch(uuid,uuid,jsonb);
NOTIFY pgrst,'reload schema';
