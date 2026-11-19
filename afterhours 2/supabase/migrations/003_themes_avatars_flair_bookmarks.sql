-- AFTERHOURS themes, controlled image avatars, custom flair, distinct staff roles,
-- and private saved discussions. Run after migrations 001 and 002.

-- Keep staff roles separate in stored profile data. Only existing admins can
-- assign moderator status through the checked RPC; the public client cannot edit role.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('owner','admin','moderator','member'));

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.profiles where id=auth.uid() and role in ('owner','admin','moderator'))
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.profiles where id=auth.uid() and role in ('owner','admin'))
$$;
revoke all on function public.is_staff(), public.is_admin() from public, anon;
grant execute on function public.is_staff(), public.is_admin() to authenticated;

-- Give the existing site owner an explicit owner label, regardless of the
-- earlier client-facing role value. The server-side staff checks below grant
-- owner the intended administrative powers.
update public.profiles set role = 'owner'
where username = 'yatharthtn' and role <> 'owner';

-- Keep the role ladder enforceable even when someone calls the RPC directly.
-- Admins can manage member/moderator roles; only the owner can remove admins.
create or replace function public.set_member_role(target uuid,new_role text) returns void
language plpgsql security definer set search_path=public as $$
declare target_role text;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if new_role not in ('member','moderator') then raise exception 'Invalid role'; end if;
  if target=auth.uid() then raise exception 'Cannot change your own role'; end if;
  select role into target_role from public.profiles where id=target for update;
  if not found then raise exception 'Member not found'; end if;
  if target_role in ('owner','admin') then raise exception 'Higher staff roles cannot be changed here'; end if;
  update public.profiles set role=new_role where id=target;
end; $$;

create or replace function public.remove_member(target uuid) returns void
language plpgsql security definer set search_path=public,auth as $$
declare target_role text;
begin
  if not public.is_admin() then raise exception 'Admin access required'; end if;
  if target=auth.uid() then raise exception 'Cannot remove yourself'; end if;
  select role into target_role from public.profiles where id=target for update;
  if not found then raise exception 'Member not found'; end if;
  if target_role='owner' then raise exception 'The owner account cannot be removed'; end if;
  if target_role='admin' and not exists(select 1 from public.profiles where id=auth.uid() and role='owner') then
    raise exception 'Only the owner can remove an admin';
  end if;
  delete from auth.users where id=target;
end; $$;
revoke all on function public.set_member_role(uuid,text),public.remove_member(uuid) from public,anon;
grant execute on function public.set_member_role(uuid,text),public.remove_member(uuid) to authenticated;

alter table public.profiles add column if not exists flair text;
alter table public.profiles add column if not exists avatar_path text;
alter table public.profiles drop constraint if exists profiles_avatar_style_check;
alter table public.profiles add constraint profiles_avatar_style_check
  check (avatar_style in ('monogram','moon','flame','rose','mirror','star','key','eclipse','custom'));
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_flair_safe_check') then
    alter table public.profiles add constraint profiles_flair_safe_check check (
      flair is null or (
        char_length(flair) between 1 and 32
        and flair = btrim(flair)
        and flair !~ '[[:cntrl:]]'
        and lower(flair) not in ('owner','admin','administrator','moderator','staff','member')
      )
    );
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_avatar_path_own_folder_check') then
    alter table public.profiles add constraint profiles_avatar_path_own_folder_check check (
      avatar_path is null or avatar_path ~ ('^' || id::text || '/[A-Za-z0-9_-]+[.](png|jpg|jpeg)$')
    );
  end if;
end $$;
revoke update on public.profiles from authenticated;
grant update(display_name,bio,avatar_style,avatar_path,flair) on public.profiles to authenticated;

-- Create the public bucket in Supabase Storage UI before running this migration:
-- id: afterhours-profile-pics-v1; max size: 2 MB; allowed types: image/png,image/jpeg.
-- Public URLs are downloadable by anyone; RLS policies below still restrict writes.
do $$ begin
  if not exists (select 1 from storage.buckets where id='afterhours-profile-pics-v1' and public=true and file_size_limit=2097152 and allowed_mime_types=array['image/png','image/jpeg']) then
    raise exception 'Create the public AFTERHOURS avatar bucket with the required 2 MB PNG/JPG limits before running this migration';
  end if;
end $$;
drop policy if exists "members upload own AFTERHOURS avatar" on storage.objects;
create policy "members upload own AFTERHOURS avatar" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'afterhours-profile-pics-v1' and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists "members update own AFTERHOURS avatar" on storage.objects;
create policy "members update own AFTERHOURS avatar" on storage.objects
  for update to authenticated using (
    bucket_id = 'afterhours-profile-pics-v1' and (storage.foldername(name))[1] = auth.uid()::text
  ) with check (
    bucket_id = 'afterhours-profile-pics-v1' and (storage.foldername(name))[1] = auth.uid()::text
  );
drop policy if exists "members delete own AFTERHOURS avatar" on storage.objects;
create policy "members delete own AFTERHOURS avatar" on storage.objects
  for delete to authenticated using (
    bucket_id = 'afterhours-profile-pics-v1' and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Bookmarks are private to their owner.
create table if not exists public.saved_discussions (
  user_id uuid not null references public.profiles(id) on delete cascade,
  discussion_id uuid not null references public.discussions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, discussion_id)
);
alter table public.saved_discussions enable row level security;
revoke all on public.saved_discussions from public, anon, authenticated;
grant select, insert, delete on public.saved_discussions to authenticated;
drop policy if exists "members read own saved discussions" on public.saved_discussions;
create policy "members read own saved discussions" on public.saved_discussions
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "members save discussions as self" on public.saved_discussions;
create policy "members save discussions as self" on public.saved_discussions
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "members remove own saved discussions" on public.saved_discussions;
create policy "members remove own saved discussions" on public.saved_discussions
  for delete to authenticated using (user_id = auth.uid());
