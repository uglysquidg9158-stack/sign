-- Keep RLS enabled; grant only the SQL privileges the app actually uses.
-- Anonymous requests need SELECT for PostgREST schema access, but have no
-- matching RLS policies and therefore cannot read private rows.
REVOKE ALL PRIVILEGES ON TABLE public.profiles, public.activity_logs FROM anon;
REVOKE ALL PRIVILEGES ON TABLE public.profiles, public.activity_logs FROM authenticated;

GRANT SELECT ON TABLE public.profiles, public.activity_logs TO anon;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT ON TABLE public.activity_logs TO authenticated;

DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.profiles'::regclass) THEN
    RAISE EXCEPTION 'RLS must remain enabled on public.profiles';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.activity_logs'::regclass) THEN
    RAISE EXCEPTION 'RLS must remain enabled on public.activity_logs';
  END IF;
END
$$;
