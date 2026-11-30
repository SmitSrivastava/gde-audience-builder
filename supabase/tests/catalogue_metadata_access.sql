-- Run with: psql -X -v ON_ERROR_STOP=1 -f supabase/tests/catalogue_metadata_access.sql
DO $test$
DECLARE
  client_role text;
  target text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'planner_public_metadata'
      AND p.pronargs = 0 AND p.provolatile = 's' AND p.prosecdef
      AND p.proconfig @> ARRAY['search_path=pg_catalog']
  ) THEN
    RAISE EXCEPTION 'Metadata must be a fixed, read-only function with a restricted search path';
  END IF;
  FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_function_privilege(client_role, 'public.set_signal_embeddings(jsonb)', 'EXECUTE') THEN
      RAISE EXCEPTION 'Client must not be able to overwrite signal embeddings';
    END IF;
    IF NOT has_function_privilege(client_role, 'public.planner_public_metadata()', 'EXECUTE') THEN
      RAISE EXCEPTION 'Approved metadata unavailable for %', client_role;
    END IF;
    FOREACH target IN ARRAY ARRAY['signal','partner','seed_chip','attribute_catalog'] LOOP
      IF has_table_privilege(client_role, format('public.%I', target), 'SELECT') THEN
        RAISE EXCEPTION 'Raw table read unexpectedly allowed for % on %', client_role, target;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'PASS: public summaries preserved; raw reads and embedding writes blocked for both client roles';
END
$test$;