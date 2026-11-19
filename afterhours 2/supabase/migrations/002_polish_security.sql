-- AFTERHOURS account polish and server-side hardening.
-- Run after 001_forum.sql in Supabase SQL Editor.

alter table public.profiles
  add column if not exists avatar_style text not null default 'monogram';

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_avatar_style_check') then
    alter table public.profiles add constraint profiles_avatar_style_check
      check (avatar_style in ('monogram','moon','flame','rose','mirror','star','key','eclipse'));
  end if;
end $$;

-- Only allow the safe account fields to be changed through the public client.
revoke update on public.profiles from authenticated;
grant update(display_name,bio,avatar_style) on public.profiles to authenticated;

-- Authors may edit their writing, but pins and locks are restricted to the staff RPC.
revoke update on public.discussions from authenticated;
grant update(title,body,category) on public.discussions to authenticated;

-- Report state and resolution metadata are changed only through resolve_report().
revoke update on public.reports from authenticated;

-- A public, read-only reputation score. It is a community signal, not a permission.
create or replace view public.member_reputation
with (security_invoker = true) as
select p.id,
       coalesce(d.thread_count, 0)::integer * 3
         + coalesce(r.reply_count, 0)::integer
         + coalesce(l.likes_received, 0)::integer * 2 as reputation,
       case
         when coalesce(d.thread_count, 0) * 3 + coalesce(r.reply_count, 0) + coalesce(l.likes_received, 0) * 2 >= 500 then 'Luminary'
         when coalesce(d.thread_count, 0) * 3 + coalesce(r.reply_count, 0) + coalesce(l.likes_received, 0) * 2 >= 150 then 'Established'
         when coalesce(d.thread_count, 0) * 3 + coalesce(r.reply_count, 0) + coalesce(l.likes_received, 0) * 2 >= 40 then 'Regular'
         else 'Newcomer'
       end as tier
from public.profiles p
left join (select author_id, count(*) as thread_count from public.discussions group by author_id) d on d.author_id = p.id
left join (select author_id, count(*) as reply_count from public.replies group by author_id) r on r.author_id = p.id
left join (
  select discussions.author_id, count(*) as likes_received
  from public.likes join public.discussions on discussions.id = likes.discussion_id
  group by discussions.author_id
) l on l.author_id = p.id;
grant select on public.member_reputation to anon, authenticated;

-- Small per-account write limits reduce spam floods. Upsert locking makes the limits
-- effective when several requests arrive at once. Limits are enforced in PostgreSQL.
create table if not exists public.user_write_limits (
  user_id uuid not null references auth.users(id) on delete cascade,
  action_key text not null,
  window_started_at timestamptz not null,
  hit_count integer not null check (hit_count > 0),
  primary key (user_id, action_key)
);
alter table public.user_write_limits enable row level security;
revoke all on public.user_write_limits from public, anon, authenticated;

create or replace function public.enforce_write_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  actor_id uuid := auth.uid();
  action_name text;
  allowed_hits integer;
  window_size interval;
  used_hits integer;
begin
  if actor_id is null then
    raise exception 'Sign in required';
  end if;
  if tg_table_name = 'discussions' then
    action_name := 'discussion'; allowed_hits := 5; window_size := interval '1 hour';
    if new.author_id <> actor_id then raise exception 'Cannot post as another member'; end if;
  elsif tg_table_name = 'replies' then
    action_name := 'reply'; allowed_hits := 12; window_size := interval '10 minutes';
    if new.author_id <> actor_id then raise exception 'Cannot reply as another member'; end if;
  elsif tg_table_name = 'messages' then
    action_name := 'message'; allowed_hits := 20; window_size := interval '10 minutes';
    if new.sender_id <> actor_id or new.recipient_id = actor_id then raise exception 'Invalid message sender or recipient'; end if;
  elsif tg_table_name = 'reports' then
    action_name := 'report'; allowed_hits := 5; window_size := interval '1 hour';
    if new.reporter_id <> actor_id then raise exception 'Cannot report as another member'; end if;
  else
    raise exception 'Unsupported write action';
  end if;

  insert into public.user_write_limits(user_id, action_key, window_started_at, hit_count)
  values (actor_id, action_name, clock_timestamp(), 1)
  on conflict (user_id, action_key) do update
    set window_started_at = case
          when public.user_write_limits.window_started_at <= clock_timestamp() - window_size
          then clock_timestamp() else public.user_write_limits.window_started_at end,
        hit_count = case
          when public.user_write_limits.window_started_at <= clock_timestamp() - window_size
          then 1 else public.user_write_limits.hit_count + 1 end
  returning hit_count into used_hits;

  if used_hits > allowed_hits then
    raise exception 'You are doing that too often. Please wait and try again.';
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_write_rate_limit() from public, anon, authenticated;

drop trigger if exists limit_discussion_writes on public.discussions;
create trigger limit_discussion_writes before insert on public.discussions
for each row execute function public.enforce_write_rate_limit();
drop trigger if exists limit_reply_writes on public.replies;
create trigger limit_reply_writes before insert on public.replies
for each row execute function public.enforce_write_rate_limit();
drop trigger if exists limit_message_writes on public.messages;
create trigger limit_message_writes before insert on public.messages
for each row execute function public.enforce_write_rate_limit();
drop trigger if exists limit_report_writes on public.reports;
create trigger limit_report_writes before insert on public.reports
for each row execute function public.enforce_write_rate_limit();

-- Replace broad policies with explicit recipient and actor checks.
drop policy if exists "send message as self" on public.messages;
create policy "send message as self" on public.messages for insert to authenticated
  with check (sender_id = auth.uid() and recipient_id <> auth.uid());
drop policy if exists "submit report as self" on public.reports;
create policy "submit report as self" on public.reports for insert to authenticated
  with check (reporter_id = auth.uid() and length(trim(reason)) between 4 and 1000);
