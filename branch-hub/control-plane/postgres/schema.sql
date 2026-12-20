-- REVIEW COPY ONLY. Apply to an isolated registry database, not Premier production.
-- Prerequisite: an administrator creates the dedicated NOLOGIN group role
-- premier_hub_issuer and a narrowly scoped login member; never use service_role,
-- postgres/superuser or a browser client for the issuer.
BEGIN;
CREATE SCHEMA premier_hub_registry;
REVOKE ALL ON SCHEMA premier_hub_registry FROM PUBLIC;
SET LOCAL search_path TO premier_hub_registry, pg_catalog;

CREATE TABLE issuer_state (
  singleton integer PRIMARY KEY CHECK (singleton=1),
  key_fingerprint text NOT NULL CHECK (key_fingerprint ~ '^[a-f0-9]{64}$'),
  clock_ms bigint NOT NULL CHECK (clock_ms BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE hubs (
  branch_id text PRIMARY KEY CHECK (branch_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  org_id text NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  hub_id text NOT NULL UNIQUE CHECK (hub_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  fingerprint text NOT NULL UNIQUE CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  epoch integer NOT NULL CHECK (epoch=1),
  issued_at bigint NOT NULL CHECK (issued_at >= 0),
  expires_at bigint NOT NULL CHECK (expires_at > issued_at AND expires_at-issued_at <= 86400000),
  snapshot_sequence bigint NOT NULL DEFAULT 0 CHECK (snapshot_sequence BETWEEN 0 AND 9007199254740991),
  registered_by text NOT NULL CHECK (registered_by ~ '^[A-Za-z0-9_-]{3,80}$')
);
CREATE TABLE devices (
  device_id text PRIMARY KEY CHECK (device_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  branch_id text NOT NULL REFERENCES hubs(branch_id) ON DELETE RESTRICT,
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  public_key text NOT NULL UNIQUE CHECK (length(public_key) BETWEEN 1 AND 344 AND public_key ~ '^[A-Za-z0-9_-]+$'),
  revoked integer NOT NULL DEFAULT 0 CHECK (revoked IN (0,1))
);
CREATE INDEX devices_branch_user_idx ON devices(branch_id,user_id);
CREATE TABLE blocked_users (
  branch_id text NOT NULL REFERENCES hubs(branch_id) ON DELETE RESTRICT,
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  PRIMARY KEY(branch_id,user_id)
);
CREATE TABLE challenges (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{3,80}$'),
  kind text NOT NULL CHECK (kind IN ('hub','device')),
  org_id text NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  branch_id text NOT NULL CHECK (branch_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  public_key text NOT NULL CHECK (length(public_key) BETWEEN 1 AND 344 AND public_key ~ '^[A-Za-z0-9_-]+$'),
  expires_at bigint NOT NULL CHECK (expires_at > 0)
);
CREATE INDEX challenges_expiry_idx ON challenges(expires_at);
CREATE INDEX challenges_branch_user_idx ON challenges(branch_id,user_id);
-- Pairing decisions are append-only, including requests made before the
-- branch's first hub exists. No direct grant is issued from a pairing row.
CREATE TABLE pairing_requests (
  request_id text PRIMARY KEY CHECK (request_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  kind text NOT NULL CHECK (kind IN ('hub','device')),
  org_id text NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  branch_id text NOT NULL CHECK (branch_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  public_key text NOT NULL CHECK (length(public_key) BETWEEN 1 AND 344 AND public_key ~ '^[A-Za-z0-9_-]+$'),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  requested_at bigint NOT NULL CHECK (requested_at >= 0),
  expires_at bigint NOT NULL CHECK (expires_at > requested_at AND expires_at-requested_at <= 900000)
);
CREATE INDEX pairing_scope_idx ON pairing_requests(branch_id,org_id,user_id,kind,fingerprint);
CREATE INDEX pairing_expiry_idx ON pairing_requests(branch_id,org_id,expires_at);
CREATE TABLE pairing_decisions (
  request_id text PRIMARY KEY REFERENCES pairing_requests(request_id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('approve','deny')),
  decided_by text NOT NULL CHECK (decided_by ~ '^[A-Za-z0-9_-]{3,80}$'),
  decided_at bigint NOT NULL CHECK (decided_at >= 0)
);
CREATE TABLE pairing_consumptions (
  request_id text PRIMARY KEY REFERENCES pairing_decisions(request_id) ON DELETE RESTRICT,
  consumed_at bigint NOT NULL CHECK (consumed_at >= 0)
);
-- Explicit irreversible stop of this registered key/epoch. No automatic
-- resumption or hub replacement; a separate approved protocol is required.
CREATE TABLE hub_suspensions (
  branch_id text PRIMARY KEY REFERENCES hubs(branch_id) ON DELETE RESTRICT,
  suspension_id text NOT NULL UNIQUE CHECK (suspension_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  decided_by text NOT NULL CHECK (decided_by ~ '^[A-Za-z0-9_-]{3,80}$'),
  at_ms bigint NOT NULL CHECK (at_ms >= 0)
);
-- First-link public requests carry only proof of a provisional key. No branch
-- is selected until an authenticated manager approves the precise fingerprint.
CREATE TABLE hub_link_requests (
  link_id text PRIMARY KEY CHECK(link_id ~ '^[a-f0-9]{64}$'),
  origin text NOT NULL CHECK(length(origin) BETWEEN 1 AND 255),
  public_key text NOT NULL CHECK(length(public_key)=59 AND public_key ~ '^[A-Za-z0-9_-]+$'),
  fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
  requested_at bigint NOT NULL CHECK(requested_at>=0),
  expires_at bigint NOT NULL CHECK(expires_at>requested_at AND expires_at-requested_at<=600000)
);
CREATE INDEX hub_link_expiry_idx ON hub_link_requests(expires_at);
CREATE TABLE hub_link_approvals (
  link_id text PRIMARY KEY REFERENCES hub_link_requests(link_id) ON DELETE RESTRICT,
  branch_id text NOT NULL REFERENCES hubs(branch_id) ON DELETE RESTRICT,
  owner_id text NOT NULL CHECK(owner_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  approved_at bigint NOT NULL CHECK(approved_at>=0),
  result_json text NOT NULL CHECK(length(result_json)<=262144)
);
CREATE TABLE hub_link_polls (
  link_id text NOT NULL REFERENCES hub_link_requests(link_id) ON DELETE RESTRICT,
  nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{32}$'),
  at_ms bigint NOT NULL CHECK(at_ms>=0),
  PRIMARY KEY(link_id,nonce)
);
CREATE INDEX hub_link_poll_time_idx ON hub_link_polls(link_id,at_ms);
CREATE TABLE hub_suspension_receipts (
  branch_id text PRIMARY KEY REFERENCES hub_suspensions(branch_id) ON DELETE RESTRICT,
  suspension_id text NOT NULL CHECK(suspension_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  at_ms bigint NOT NULL CHECK(at_ms>=0)
);
CREATE TABLE hub_suspension_ack_nonces (
  branch_id text NOT NULL REFERENCES hub_suspensions(branch_id) ON DELETE RESTRICT,
  nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{32}$'),
  at_ms bigint NOT NULL CHECK(at_ms>=0),
  PRIMARY KEY(branch_id,nonce)
);
-- Append-only request receipt: a captured signed maintenance request cannot
-- be used a second time, even across restart or concurrent issuer processes.
CREATE TABLE hub_maintenance_requests (
  branch_id text NOT NULL REFERENCES hubs(branch_id) ON DELETE RESTRICT,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{32}$'),
  operation text NOT NULL CHECK (operation IN ('refresh','renew')),
  at_ms bigint NOT NULL CHECK (at_ms >= 0),
  PRIMARY KEY(branch_id,nonce)
);
CREATE INDEX hub_maintenance_time_idx ON hub_maintenance_requests(branch_id,at_ms);
CREATE TABLE audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id text NOT NULL REFERENCES hubs(branch_id) ON DELETE RESTRICT,
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  action text NOT NULL CHECK (action IN ('hub-registered','hub-renewed','hub-refreshed','hub-suspended','hub-suspension-received','device-grant-issued','revoke-device','revoke-user')),
  target_id text NOT NULL CHECK (target_id ~ '^[A-Za-z0-9_-]{3,80}$'),
  at_ms bigint NOT NULL CHECK (at_ms >= 0)
);
CREATE INDEX audit_branch_time_idx ON audit(branch_id,at_ms,id);

-- Registry is deliberately not an exposed PostgREST schema. Even if someone
-- adds it to exposed schemas later, browser roles have neither ACLs nor RLS
-- policies. The dedicated issuer is cross-branch and trusted; verified scope
-- checks remain in the issuer logic, not arbitrary client-controlled GUCs.
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['issuer_state','hubs','devices','blocked_users','challenges','pairing_requests','pairing_decisions','pairing_consumptions','hub_maintenance_requests','hub_suspensions','hub_suspension_receipts','hub_suspension_ack_nonces','hub_link_requests','hub_link_approvals','hub_link_polls','audit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY issuer_only ON %I TO premier_hub_issuer USING (true) WITH CHECK (true)',t);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA premier_hub_registry FROM %I',r);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA premier_hub_registry FROM %I',r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA premier_hub_registry FROM %I',r);
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA premier_hub_registry FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA premier_hub_registry FROM PUBLIC;
GRANT USAGE ON SCHEMA premier_hub_registry TO premier_hub_issuer;
GRANT SELECT, INSERT ON issuer_state, hubs, devices, blocked_users, challenges TO premier_hub_issuer;
GRANT SELECT, INSERT ON pairing_requests,pairing_decisions,pairing_consumptions,hub_maintenance_requests,hub_suspensions,hub_suspension_receipts,hub_suspension_ack_nonces,hub_link_requests,hub_link_approvals,hub_link_polls TO premier_hub_issuer;
GRANT UPDATE(clock_ms) ON issuer_state TO premier_hub_issuer;
GRANT UPDATE(issued_at,expires_at,snapshot_sequence) ON hubs TO premier_hub_issuer;
GRANT UPDATE(revoked) ON devices TO premier_hub_issuer;
GRANT DELETE ON challenges TO premier_hub_issuer;
GRANT INSERT ON audit TO premier_hub_issuer;
GRANT USAGE ON SEQUENCE audit_id_seq TO premier_hub_issuer;
COMMIT;
