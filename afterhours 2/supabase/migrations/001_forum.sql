-- AFTERHOURS forum schema. Run in Supabase SQL Editor as project owner.
create extension if not exists pgcrypto;
create table if not exists public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 username text not null unique check (username ~ '^[a-zA-Z0-9_]{3,24}$'),
 display_name text not null default 'Member' check (char_length(display_name) between 1 and 48),
 bio text not null default '' check (char_length(bio) <= 500),
 role text not null default 'member' check (role in ('member','moderator','admin')),
 created_at timestamptz not null default now()
);
create table if not exists public.discussions (
 id uuid primary key default gen_random_uuid(), author_id uuid not null references public.profiles(id) on delete cascade,
 title text not null check (char_length(title) between 4 and 180),
 body text not null check (char_length(body) between 1 and 12000),
 category text not null default 'General', pinned boolean not null default false, locked boolean not null default false,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.replies (
 id uuid primary key default gen_random_uuid(), discussion_id uuid not null references public.discussions(id) on delete cascade,
 author_id uuid not null references public.profiles(id) on delete cascade, body text not null check (char_length(body) between 1 and 6000), created_at timestamptz not null default now()
);
create table if not exists public.likes (
 user_id uuid not null references public.profiles(id) on delete cascade,
 discussion_id uuid not null references public.discussions(id) on delete cascade,
 created_at timestamptz not null default now(), primary key(user_id,discussion_id)
);
create table if not exists public.messages (
 id uuid primary key default gen_random_uuid(), sender_id uuid not null references public.profiles(id) on delete cascade,
 recipient_id uuid not null references public.profiles(id) on delete cascade,
 body text not null check (char_length(body) between 1 and 4000), created_at timestamptz not null default now(),
 check (sender_id <> recipient_id)
);
create table if not exists public.reports (
 id uuid primary key default gen_random_uuid(), reporter_id uuid not null references public.profiles(id) on delete cascade,
 discussion_id uuid references public.discussions(id) on delete cascade,
 reply_id uuid references public.replies(id) on delete cascade,
 reason text not null check (char_length(reason) between 4 and 1000), status text not null default 'open' check (status in ('open','resolved','dismissed')),
 created_at timestamptz not null default now(), resolved_by uuid references public.profiles(id), resolved_at timestamptz,
 check ((discussion_id is not null)::int + (reply_id is not null)::int = 1)
);
create index if not exists discussions_created_idx on public.discussions(pinned desc,created_at desc);
create index if not exists replies_discussion_idx on public.replies(discussion_id,created_at);
create index if not exists messages_parties_idx on public.messages(sender_id,recipient_id,created_at desc);
create index if not exists reports_status_idx on public.reports(status,created_at desc);
create or replace function public.is_staff() returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.profiles where id=auth.uid() and role in ('admin','moderator')) $$;
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.profiles where id=auth.uid() and role='admin') $$;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_admin() to authenticated;
create or replace function public.create_profile_for_new_user() returns trigger language plpgsql security definer set search_path=public as $$
declare uname text; dname text;
begin
 uname := coalesce(nullif(new.raw_user_meta_data->>'username',''), 'member_'||substr(new.id::text,1,8));
 dname := coalesce(nullif(new.raw_user_meta_data->>'display_name',''), uname);
 insert into public.profiles(id,username,display_name) values(new.id,uname,dname);
 return new;
exception when unique_violation then raise exception 'That username is already taken';
end; $$;
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile after insert on auth.users for each row execute procedure public.create_profile_for_new_user();

alter table public.profiles enable row level security;
alter table public.discussions enable row level security;
alter table public.replies enable row level security;
alter table public.likes enable row level security;
alter table public.messages enable row level security;
alter table public.reports enable row level security;

grant select on public.profiles,public.discussions,public.replies,public.likes to anon,authenticated;
grant insert,update on public.profiles to authenticated;
grant insert,update,delete on public.discussions to authenticated;
grant insert,update,delete on public.replies to authenticated;
grant insert,delete on public.likes to authenticated;
grant select,insert on public.messages to authenticated;
grant select,insert,update on public.reports to authenticated;
create policy "profiles readable" on public.profiles for select using(true);
create policy "profile owner edits safe fields" on public.profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());
-- Column grants ensure users cannot change their role or username after registration.
revoke update on public.profiles from authenticated;
grant update(display_name,bio) on public.profiles to authenticated;
create policy "discussions readable" on public.discussions for select using(true);
create policy "signed in creates discussion" on public.discussions for insert to authenticated with check(author_id=auth.uid());
create policy "author or staff edits discussion" on public.discussions for update to authenticated using(author_id=auth.uid() or public.is_staff()) with check(author_id=auth.uid() or public.is_staff());
create policy "author or staff deletes discussion" on public.discussions for delete to authenticated using(author_id=auth.uid() or public.is_staff());
create policy "replies readable" on public.replies for select using(true);
create policy "signed in replies to open thread" on public.replies for insert to authenticated with check(author_id=auth.uid() and exists(select 1 from public.discussions d where d.id=discussion_id and not d.locked));
create policy "author or staff edits reply" on public.replies for update to authenticated using(author_id=auth.uid() or public.is_staff()) with check(author_id=auth.uid() or public.is_staff());
create policy "author or staff deletes reply" on public.replies for delete to authenticated using(author_id=auth.uid() or public.is_staff());
create policy "likes readable" on public.likes for select using(true);
create policy "member likes as self" on public.likes for insert to authenticated with check(user_id=auth.uid());
create policy "member removes own like" on public.likes for delete to authenticated using(user_id=auth.uid());
create policy "private messages visible to parties" on public.messages for select to authenticated using(sender_id=auth.uid() or recipient_id=auth.uid());
create policy "send message as self" on public.messages for insert to authenticated with check(sender_id=auth.uid());
create policy "reports visible to reporter or staff" on public.reports for select to authenticated using(reporter_id=auth.uid() or public.is_staff());
create policy "submit report as self" on public.reports for insert to authenticated with check(reporter_id=auth.uid());
create policy "staff resolves reports" on public.reports for update to authenticated using(public.is_staff()) with check(public.is_staff());

-- Only an existing admin can grant/revoke moderator access or remove members.
create or replace function public.set_member_role(target uuid,new_role text) returns void language plpgsql security definer set search_path=public as $$
begin
 if not public.is_admin() then raise exception 'Admin access required'; end if;
 if new_role not in ('member','moderator') then raise exception 'Invalid role'; end if;
 if target=auth.uid() then raise exception 'Cannot change your own role'; end if;
 update public.profiles set role=new_role where id=target;
 if not found then raise exception 'Member not found'; end if;
end; $$;
create or replace function public.remove_member(target uuid) returns void language plpgsql security definer set search_path=public as $$
begin
 if not public.is_admin() then raise exception 'Admin access required'; end if;
 if target=auth.uid() then raise exception 'Cannot remove yourself'; end if;
 delete from auth.users where id=target;
end; $$;
create or replace function public.resolve_report(target uuid,new_status text) returns void language plpgsql security definer set search_path=public as $$
begin
 if not public.is_staff() then raise exception 'Moderator access required'; end if;
 if new_status not in ('resolved','dismissed') then raise exception 'Invalid status'; end if;
 update public.reports set status=new_status,resolved_by=auth.uid(),resolved_at=now() where id=target;
end; $$;
create or replace function public.set_discussion_state(target uuid,is_pinned boolean,is_locked boolean) returns void language plpgsql security definer set search_path=public as $$
begin
 if not public.is_staff() then raise exception 'Moderator access required'; end if;
 update public.discussions set pinned=is_pinned,locked=is_locked,updated_at=now() where id=target;
end; $$;
revoke all on function public.set_member_role(uuid,text),public.remove_member(uuid),public.resolve_report(uuid,text),public.set_discussion_state(uuid,boolean,boolean) from public,anon;
grant execute on function public.set_member_role(uuid,text),public.remove_member(uuid),public.resolve_report(uuid,text),public.set_discussion_state(uuid,boolean,boolean) to authenticated;
