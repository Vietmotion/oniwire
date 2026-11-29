-- Run only in a new, dedicated Supabase test project.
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

create table public.oniwire_cloud_projects (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  revision uuid not null,
  object_path text generated always as
    (owner_id::text || '/' || id::text || '/' || revision::text || '.json') stored,
  size_bytes integer not null check (size_bytes between 1 and 50000000),
  folder_id uuid,
  updated_at timestamptz not null default now(),
  unique (owner_id, name),
  foreign key (owner_id, folder_id) references public.oniwire_cloud_folders (owner_id, id)
);

alter table public.oniwire_cloud_projects enable row level security;
revoke all on public.oniwire_cloud_projects from anon;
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

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('oniwire-projects-private', 'oniwire-projects-private', false, 50000000, array['application/json']);

create policy "Users read their project files" on storage.objects
  for select to authenticated using (
    bucket_id = 'oniwire-projects-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "Users create their project files" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'oniwire-projects-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "Users delete their project files" on storage.objects
  for delete to authenticated using (
    bucket_id = 'oniwire-projects-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

commit;
