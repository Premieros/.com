-- Test-only, recreate the exact observed CRLF formatting of the seven known
-- production preimages from the unmodified repo's native LF bodies. No live SQL.
DO $production_format$
DECLARE e record; p record; original_def text; formatted text;
BEGIN
 FOR e IN SELECT * FROM (VALUES
  ('qr_private.branch_customer_history(uuid)'::regprocedure,'f3dde827feb3952255d3e707311577f8','ef07131d2f98de75dbf927784e0e0c94'),
  ('qr_private.configure(uuid,uuid[])'::regprocedure,'68901df2ae0f5ce100978ebb4caf8a1a','1ec4564204f559aa78fc2811a1312c3c'),
  ('qr_private.decide_delivery(uuid,boolean)'::regprocedure,'2d4b1b2dbeb09da32c5b6f0e293b729b','bcdc4e318c13bde60d3ea97152c57d71'),
  ('qr_private.decide(uuid,boolean)'::regprocedure,'797fa770c5ba50f3d973b2f2b6d85868','031fad23f45ad7a595af7a3fa9d463da'),
  ('qr_private.guest_place(text,text,uuid,jsonb,uuid)'::regprocedure,'b0a95ce17c06b89296bbb99ee216b32d','8f2f7c509c39e45827e3a4506ad7c84b'),
  ('qr_private.save_settings(uuid,boolean,jsonb,text[])'::regprocedure,'c5b23b595a65892abcf0deaa846c4da3','ea19c25a8ff9804c19d979f58faab6da'),
  ('qr_private.submit_selected_core(text,uuid,jsonb,uuid)'::regprocedure,'390350b9c41f5410b4b14f39c0d5e065','e82eb6f379641b8975b7cb785dc3b4c2')
 ) AS expected(fn,lf_digest,production_digest) LOOP
  SELECT prosrc,proacl::text acl,proowner,prosecdef,proconfig INTO STRICT p FROM pg_proc WHERE oid=e.fn;
  IF md5(p.prosrc) IS DISTINCT FROM e.lf_digest THEN RAISE EXCEPTION 'QR_FORMAT_FIXTURE_BASELINE_DRIFT'; END IF;
  original_def:=pg_get_functiondef(e.fn);
  formatted:=replace(p.prosrc,E'\n',E'\r\n');
  IF md5(formatted) IS DISTINCT FROM e.production_digest OR
      length(original_def)-length(replace(original_def,p.prosrc,''))<>length(p.prosrc)
  THEN RAISE EXCEPTION 'QR_FORMAT_FIXTURE_SOURCE_MISMATCH'; END IF;
  EXECUTE replace(original_def,p.prosrc,formatted);
  IF NOT EXISTS (SELECT 1 FROM pg_proc f WHERE f.oid=e.fn
      AND md5(f.prosrc)=e.production_digest AND f.proacl::text IS NOT DISTINCT FROM p.acl
      AND f.proowner=p.proowner AND f.prosecdef=p.prosecdef AND f.proconfig IS NOT DISTINCT FROM p.proconfig)
  THEN RAISE EXCEPTION 'QR_FORMAT_FIXTURE_METADATA_DRIFT'; END IF;
 END LOOP;
END $production_format$;
