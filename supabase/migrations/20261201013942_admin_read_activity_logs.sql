drop policy if exists "Admins can read all activity logs" on public.activity_logs;
create policy "Admins can read all activity logs"
on public.activity_logs for select to authenticated
using ((select auth.jwt()->'app_metadata'->>'role') = 'admin');
