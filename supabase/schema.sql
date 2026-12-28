-- Run once in the Supabase SQL editor. Safe to run again.
-- Each person can read, add and delete only their own training records.

create table if not exists public.sessions (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  at bigint not null check (at > 0),                                   -- finished, ms since 1970
  count integer not null check (count between 1 and 100000),
  target integer not null check (target between 1 and 100000),
  seconds numeric(9, 1) not null check (seconds >= 0),
  average smallint check (average between 0 and 1000),                 -- swings per minute
  paces smallint[] check (cardinality(paces) <= 40),
  file boolean not null default false,                                 -- from a recording
  primary key (user_id, at)
);

alter table public.sessions enable row level security;

revoke all on table public.sessions from public, anon, authenticated;
grant select, insert, delete on table public.sessions to authenticated;

drop policy if exists "read own" on public.sessions;
create policy "read own" on public.sessions for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "add own" on public.sessions;
create policy "add own" on public.sessions for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "delete own" on public.sessions;
create policy "delete own" on public.sessions for delete to authenticated
  using ((select auth.uid()) = user_id);

-- One account cannot fill the free database.
create or replace function public.limit_sessions() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.sessions where user_id = (select auth.uid())) > 20000 then
    raise exception 'Too many records' using errcode = 'check_violation';
  end if;
  return null;
end $$;
revoke all on function public.limit_sessions() from public, anon, authenticated;

drop trigger if exists limit_sessions on public.sessions;
create trigger limit_sessions after insert on public.sessions
  for each statement execute function public.limit_sessions();

-- Deletes the caller's own account. The records go with it (on delete cascade).
create or replace function public.delete_account() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  delete from auth.users where id = auth.uid();
end $$;
revoke all on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;
