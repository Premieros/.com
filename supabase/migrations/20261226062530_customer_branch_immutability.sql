-- The customer belongs to its original branch. Moving its master record would
-- invalidate the branch relationship of invoices, receipts and historical reports.
-- Existing data, grants, posting functions, inserts and deletes are unchanged.
CREATE FUNCTION private.guard_customer_branch_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $guard$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'CUSTOMER_BRANCH_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$guard$;

REVOKE ALL ON FUNCTION private.guard_customer_branch_change() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_guard_customer_branch_change
BEFORE UPDATE OF branch_id ON public.customers
FOR EACH ROW EXECUTE FUNCTION private.guard_customer_branch_change();
