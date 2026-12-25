-- ONLY for the disposable native PostgreSQL posting parity harness.
-- Not a Premier production migration, not a deployed local service.
DO $$ BEGIN
 IF current_database() NOT IN ('premier_local_posting_lab','premier_central_posting_lab') THEN
  RAISE EXCEPTION 'LOCAL_POSTING_LAB_DATABASE_REQUIRED';
 END IF;
END $$;
CREATE SCHEMA local_posting_lab;
REVOKE ALL ON SCHEMA local_posting_lab FROM PUBLIC, anon, authenticated;
CREATE TABLE local_posting_lab.marker(singleton boolean PRIMARY KEY CHECK(singleton), version integer NOT NULL CHECK(version=1));
INSERT INTO local_posting_lab.marker VALUES(true,1);
CREATE TABLE local_posting_lab.outbox(
 posting_sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 branch_id uuid NOT NULL REFERENCES public.branches(id),
 operation_key text NOT NULL CHECK(length(operation_key) BETWEEN 16 AND 128),
 kind text NOT NULL CHECK(kind IN ('normal','split')),
 actor_id uuid NOT NULL REFERENCES public.users(id),
 request_hash text NOT NULL CHECK(length(request_hash)=64),
 payload jsonb NOT NULL,
 sale_id uuid UNIQUE NOT NULL REFERENCES public.sales(id),
 response jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 acknowledged_at timestamptz,
 central_sale_id uuid,
 CHECK ((acknowledged_at IS NULL) = (central_sale_id IS NULL)),
 PRIMARY KEY(branch_id,operation_key)
);
REVOKE ALL ON ALL TABLES IN SCHEMA local_posting_lab FROM PUBLIC, anon, authenticated;
