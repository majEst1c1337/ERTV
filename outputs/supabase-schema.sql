create extension if not exists pgcrypto;

create table if not exists public.site_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.site_data (
  key text primary key check (key in ('teams','matches','events')),
  value jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.predictions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  match_id text not null,
  team_id text not null,
  created_at timestamptz not null default now(),
  unique(user_id, match_id)
);

alter table public.site_admins enable row level security;
alter table public.site_data enable row level security;
alter table public.predictions enable row level security;

create or replace function public.is_ertv_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.site_admins where user_id = auth.uid());
$$;

revoke all on function public.is_ertv_admin() from public;
grant execute on function public.is_ertv_admin() to anon, authenticated;

drop policy if exists "Users can see their own admin row" on public.site_admins;
create policy "Users can see their own admin row" on public.site_admins
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "League data is public" on public.site_data;
create policy "League data is public" on public.site_data
  for select to anon, authenticated using (true);

drop policy if exists "Admins create league data" on public.site_data;
create policy "Admins create league data" on public.site_data
  for insert to authenticated with check (public.is_ertv_admin());

drop policy if exists "Admins update league data" on public.site_data;
create policy "Admins update league data" on public.site_data
  for update to authenticated using (public.is_ertv_admin()) with check (public.is_ertv_admin());

drop policy if exists "Admins delete league data" on public.site_data;
create policy "Admins delete league data" on public.site_data
  for delete to authenticated using (public.is_ertv_admin());

drop policy if exists "Users read own predictions" on public.predictions;
create policy "Users read own predictions" on public.predictions
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "Users create own predictions" on public.predictions;
create policy "Users create own predictions" on public.predictions
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "Users update own predictions" on public.predictions;
create policy "Users update own predictions" on public.predictions
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "Users delete own predictions" on public.predictions;
create policy "Users delete own predictions" on public.predictions
  for delete to authenticated using (user_id = auth.uid() or public.is_ertv_admin());

create or replace function public.delete_match_predictions(p_match_id text)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_ertv_admin() then
    raise exception 'Only ERTV admins can remove match predictions';
  end if;
  delete from public.predictions where match_id = p_match_id;
end;
$$;

revoke all on function public.delete_match_predictions(text) from public;
grant execute on function public.delete_match_predictions(text) to authenticated;

grant select on public.site_data to anon, authenticated;
grant select on public.site_admins to authenticated;
grant select, insert, update, delete on public.predictions to authenticated;

-- Realtime keeps the public site current while the owner edits teams, fixtures, or tournaments.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'site_data'
  ) then
    alter publication supabase_realtime add table public.site_data;
  end if;
end $$;
revoke all on public.site_data from anon, authenticated;
grant select on public.site_data to anon, authenticated;
grant insert, update, delete on public.site_data to authenticated;
create or replace function public.validate_ertv_prediction()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  fixtures jsonb;
  fixture jsonb;
begin
  select value into fixtures from public.site_data where key = 'matches';
  select f.value into fixture from jsonb_array_elements(coalesce(fixtures, '[]'::jsonb)) as f(value)
    where f.value->>'id' = new.match_id limit 1;
  if fixture is null then raise exception 'Match does not exist'; end if;
  if coalesce(fixture->>'winner', '') <> '' then raise exception 'Predictions are closed for this match'; end if;
  if new.team_id not in (fixture->>'home', fixture->>'away') then
    raise exception 'Prediction must select one of the match teams';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_ertv_prediction on public.predictions;
create trigger validate_ertv_prediction before insert or update on public.predictions
  for each row execute function public.validate_ertv_prediction();

-- Player-to-owner direct match requests (independent of tournaments)
create table if not exists public.match_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  requester_name text not null,
  requester_contact text not null default '',
  team_name text not null,
  ready_time text not null,
  format text not null default 'BO3',
  note text not null default '',
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  created_at timestamptz not null default now()
);

alter table public.match_requests enable row level security;

drop policy if exists "Users read own match requests or admin reads all" on public.match_requests;
create policy "Users read own match requests or admin reads all" on public.match_requests
  for select to authenticated using (user_id = auth.uid() or public.is_ertv_admin());

drop policy if exists "Users create own match requests" on public.match_requests;
create policy "Users create own match requests" on public.match_requests
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "Admins update match requests" on public.match_requests;
create policy "Admins update match requests" on public.match_requests
  for update to authenticated using (public.is_ertv_admin()) with check (public.is_ertv_admin());

drop policy if exists "Users or admins delete match requests" on public.match_requests;
create policy "Users or admins delete match requests" on public.match_requests
  for delete to authenticated using (user_id = auth.uid() or public.is_ertv_admin());

grant select, insert, update, delete on public.match_requests to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'match_requests'
  ) then
    alter publication supabase_realtime add table public.match_requests;
  end if;
end $$;
