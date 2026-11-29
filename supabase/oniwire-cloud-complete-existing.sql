-- For the partially configured test project only; inspect before running.
-- This transaction refuses to alter a populated table or existing policies.
begin;

do $$
begin
  if exists (select 1 from public.oniwire_cloud_projects) then
    raise exception 'Cloud projects table is not empty; inspect its data before migrating.';
  end if;
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'oniwire_cloud_projects'
  ) then
    raise exception 'Cloud project policies already exist; inspect them before migrating.';
  end if;
end $$;

alter table public.oniwire_cloud_projects
  alter column owner_id set not null,
  alter column name set not null,
  alter column revision set not null,
  alter column size_bytes set not null,
  add column object_path text generated always as
    (owner_id::text || '/' || id::text || '/' || revision::text || '.json') stored,
  add constraint oniwire_projects_owner_fkey
    foreign key (owner_id) references auth.users(id) on delete cascade,
  add constraint oniwire_projects_name_check
    check (char_length(btrim(name)) between 1 and 120),
  add constraint oniwire_projects_size_check
    check (size_bytes between 1 and 50000000),
  add constraint oniwire_projects_owner_name_key unique (owner_id, name);

alter table public.oniwire_cloud_projects enable row level security;
revoke all on public.oniwire_cloud_projects from public, anon, authenticated;
grant select, insert, update, delete on public.oniwire_cloud_projects to authenticated;

create policy "Users read their projects" on public.oniwire_cloud_projects
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "Users create their projects" on public.oniwire_cloud_projects
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "Users update their projects" on public.oniwire_cloud_projects
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "Users delete their projects" on public.oniwire_cloud_projects
  for delete to authenticated using ((select auth.uid()) = owner_id);

commit;
