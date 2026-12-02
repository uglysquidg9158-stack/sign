DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.profiles'::regclass AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must remain enabled on public.profiles';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.activity_logs'::regclass AND relrowsecurity
  ) THEN
    RAISE EXCEPTION 'RLS must remain enabled on public.activity_logs';
  END IF;
END
$migration$;

-- PostgREST needs SQL SELECT privileges even when a request arrives with
-- only the publishable key. No anon policies exist on these private tables,
-- so anonymous requests can execute safely but cannot see any rows.
GRANT SELECT ON TABLE public.profiles, public.activity_logs TO anon;
