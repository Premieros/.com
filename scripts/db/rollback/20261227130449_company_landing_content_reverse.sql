-- Do not discard owner-published content. A later reversal needs explicit review.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.company_landing_content WHERE revision<>0) THEN
    RAISE EXCEPTION 'LANDING_CONTENT_ROLLBACK_REVIEW_REQUIRED';
  END IF;
END $$;
DROP FUNCTION public.publish_company_landing_content(jsonb,integer);
DROP FUNCTION private.publish_company_landing_content(jsonb,integer);
DROP FUNCTION public.get_company_landing_content();
DROP TABLE public.company_landing_content;
DROP FUNCTION private.guard_company_landing_revision();
DROP FUNCTION private.valid_company_landing_content(jsonb);
