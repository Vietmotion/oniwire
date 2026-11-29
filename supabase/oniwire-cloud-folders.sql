-- Apply once to an existing Oniwire cloud project; existing projects remain in the root.
begin;

create table public.oniwire_cloud_folders (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  unique (owner_id, id),
  unique (owner_id, name)
);

alter table public.oniwire_cloud_folders enable row level security;
revoke all on public.oniwire_cloud_folders from public, anon, authenticated;
grant select, insert, update, delete on public.oniwire_cloud_folders to authenticated;

create policy "Users read their folders" on public.oniwire_cloud_folders
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "Users create their folders" on public.oniwire_cloud_folders
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "Users update their folders" on public.oniwire_cloud_folders
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "Users delete their folders" on public.oniwire_cloud_folders
  for delete to authenticated using ((select auth.uid()) = owner_id);

alter table public.oniwire_cloud_projects
  add column folder_id uuid,
  add constraint oniwire_projects_owner_folder_fkey
    foreign key (owner_id, folder_id)
    references public.oniwire_cloud_folders (owner_id, id);

commit;
