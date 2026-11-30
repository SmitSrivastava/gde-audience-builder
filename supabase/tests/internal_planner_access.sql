-- Run with: psql -X -v ON_ERROR_STOP=1 -f supabase/tests/internal_planner_access.sql
-- Read-only regression: each selected internal table must be backend-only.
DO $test$
DECLARE
  target text;
  client_role text;
  action text;
  targets constant text[] := ARRAY['reliability_rule','india_pop_cap','intra_overlap_rule','family','modifier_op','join_op','signal_cell','golden_test','dimension_token','layer','nesting_rule','partner_universe','age_bucket','partner_rho','gender_bucket','and_intersect_rho','vertex_config','family_pair_rho','synonym','geo_tier','hard_rule','city_tier','signal','partner','seed_chip','attribute_catalog'];
BEGIN
  IF cardinality(targets) <> 26 THEN
    RAISE EXCEPTION 'Exactly 26 approved internal tables must be covered';
  END IF;
  FOREACH target IN ARRAY targets LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = target AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'Row protection absent on %', target;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = target) THEN
      RAISE EXCEPTION 'Unexpected client access policy on %', target;
    END IF;
    FOREACH action IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
      FOREACH client_role IN ARRAY ARRAY['anon','authenticated'] LOOP
        IF has_table_privilege(client_role, format('public.%I', target), action) THEN
          RAISE EXCEPTION 'Unexpected % permission for % on %', action, client_role, target;
        END IF;
      END LOOP;
      IF NOT has_table_privilege('service_role', format('public.%I', target), action) THEN
        RAISE EXCEPTION 'Trusted service lost % permission on %', action, target;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'PASS: 26 tables protected; 208 client permissions denied; 104 backend permissions retained';
END
$test$;