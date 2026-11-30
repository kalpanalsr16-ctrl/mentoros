-- Milestone B (demo privacy and cost protection): marks which profiles are
-- public demo accounts, and adds a safe, aggregate-only way to read total
-- demo usage across every such account for the current UTC day.
--
-- Mirrors 0028_showcase_access.sql's pattern exactly: a boolean flag on
-- `profiles`, defaulting false, settable only by service_role or a direct
-- database session -- never from a signed-in user's own session, so a demo
-- account can never grant itself a non-demo identity or vice versa.

alter table public.profiles
  add column is_demo boolean not null default false;

comment on column public.profiles.is_demo is
  'Marks a pre-provisioned, isolated public-demo account. Settable only by service_role or a direct database session, never from a user session (see prevent_is_demo_self_grant). Used to apply demo-specific usage caps and to compute the cross-account global demo usage ceiling.';

create function public.prevent_is_demo_self_grant()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.is_demo is distinct from old.is_demo
     and auth.role() is not null
     and auth.role() <> 'service_role' then
    raise exception 'is_demo cannot be changed from a user session';
  end if;
  return new;
end;
$$;

create trigger profiles_is_demo_immutable
  before update on public.profiles
  for each row execute procedure public.prevent_is_demo_self_grant();

-- Every demo account's own `messages`/`events` rows stay self-read-scoped
-- (0001_init.sql, 0006_events_self_read.sql) -- a signed-in demo account
-- still can't read another demo account's rows directly. This function is
-- the one safe exception: `security definer` lets it read across accounts,
-- but it returns only two aggregate numbers for the current UTC day, never
-- a row. Granted to `authenticated` generally, not just demo accounts,
-- since an aggregate count is not another visitor's information.
create or replace function public.get_demo_usage_today()
returns table (message_count bigint, voice_ms bigint)
language sql
security definer
set search_path = public
stable
as $$
  select
    (
      select count(*)
      from public.messages m
      join public.profiles p on p.id = m.student_id
      where p.is_demo = true
        and m.role = 'user'
        and m.created_at >= date_trunc('day', now() at time zone 'utc')
    ) as message_count,
    (
      select coalesce(sum((e.payload ->> 'durationMs')::bigint), 0)
      from public.events e
      join public.profiles p on p.id = e.student_id
      where p.is_demo = true
        and e.event_name = 'avatar_session_ended'
        and e.created_at >= date_trunc('day', now() at time zone 'utc')
    ) as voice_ms;
$$;

grant execute on function public.get_demo_usage_today() to authenticated;
