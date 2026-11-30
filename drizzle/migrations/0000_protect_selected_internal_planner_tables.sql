DO $protect$
DECLARE
  target text;
  policy_record record;
  targets constant text[] := ARRAY['reliability_rule','india_pop_cap','intra_overlap_rule','family','modifier_op','join_op','signal_cell','golden_test','dimension_token','layer','nesting_rule','partner_universe','age_bucket','partner_rho','gender_bucket','and_intersect_rho','vertex_config','family_pair_rho','synonym','geo_tier','hard_rule','city_tier'];
BEGIN
  FOREACH target IN ARRAY targets LOOP
    FOR policy_record IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = target LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', policy_record.policyname, target);
    END LOOP;
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', target);
    EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', target);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
  END LOOP;
END
$protect$;