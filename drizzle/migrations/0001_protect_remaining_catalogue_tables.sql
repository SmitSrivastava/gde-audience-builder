CREATE OR REPLACE FUNCTION public.planner_public_metadata()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $metadata$
  SELECT jsonb_build_object(
    'signals', (SELECT count(*) FROM public.signal),
    'partners', (SELECT count(*) FROM public.partner),
    'partner_names', COALESCE((SELECT jsonb_agg(partner_name ORDER BY partner_name) FROM public.partner), '[]'::jsonb),
    'chips', COALESCE((SELECT jsonb_agg(chip_label ORDER BY chip_label) FROM public.seed_chip), '[]'::jsonb),
    'attribute_count', (SELECT count(*) FROM public.attribute_catalog),
    'fields', COALESCE((SELECT jsonb_agg(field ORDER BY field) FROM (SELECT DISTINCT field FROM public.attribute_catalog WHERE field <> '') names), '[]'::jsonb)
  );
$metadata$;
REVOKE ALL ON FUNCTION public.planner_public_metadata() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.planner_public_metadata() TO anon, authenticated, service_role;
COMMENT ON FUNCTION public.planner_public_metadata() IS 'Public read-only catalogue summary: counts, partner names, query examples and attribute names only. No raw signals, values, synonyms or write access.';
DO $protect$
DECLARE
  target text;
  policy_record record;
BEGIN
  FOREACH target IN ARRAY ARRAY['signal','partner','seed_chip','attribute_catalog'] LOOP
    FOR policy_record IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = target LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', policy_record.policyname, target);
    END LOOP;
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM PUBLIC, anon, authenticated', target);
    EXECUTE format('GRANT ALL PRIVILEGES ON TABLE public.%I TO service_role', target);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', target);
  END LOOP;
END
$protect$;