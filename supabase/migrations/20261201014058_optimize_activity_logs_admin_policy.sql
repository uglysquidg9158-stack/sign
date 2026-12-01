drop policy if exists "Users and admins can read activity logs" on public.activity_logs;
create policy "Users and admins can read activity logs"
on public.activity_logs for select to authenticated
using (
  (select auth.uid()) = user_id
  or ((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin'
);
