-- CaliTracker database schema for Supabase (Postgres).
-- Run this once in the Supabase dashboard: SQL Editor → New query → paste → Run.
--
-- Every table carries user_id (filled in automatically from the logged-in user)
-- and row-level security, so each user can only read and write their own rows.
-- Ids are UUIDs generated in the app, so rows can be created offline and
-- upserted later without clashes.

-- ---------- settings (one row per user) ----------
create table public.user_settings (
  user_id           uuid primary key default auth.uid() references auth.users on delete cascade,
  rest_seconds      integer not null default 90,
  rest_on           boolean not null default true,
  history_view      text    not null default 'list',
  active_session_id uuid
);

-- ---------- resistance bands ----------
create table public.bands (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  name       text not null,
  color      text not null default '#888888',
  width_mm   real,
  min_kg     real,
  max_kg     real
);

-- ---------- exercises (skills with a progression ladder) ----------
create table public.exercises (
  id            uuid primary key,
  user_id       uuid not null default auth.uid() references auth.users on delete cascade,
  position      integer not null default 0,
  name          text not null,
  kind          text not null check (kind in ('static', 'reps')),
  muscle_group  text not null default 'Other',
  equipment     text not null default 'none',
  allow_bands   boolean not null default true,
  allow_weight  boolean not null default true,
  goal          real not null default 1,
  levels        text[] not null default '{}',
  current_level integer not null default 0,
  archived      boolean not null default false
);

-- ---------- training sessions ----------
create table public.sessions (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  started_at timestamptz not null,
  ended_at   timestamptz
);

-- Exercises picked for a session, in order, with an optional plan ("3x10").
create table public.session_exercises (
  session_id  uuid not null references public.sessions on delete cascade,
  exercise_id uuid not null references public.exercises on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  position    integer not null default 0,
  plan        text,
  primary key (session_id, exercise_id)
);

-- ---------- logged sets ----------
create table public.sets (
  id           uuid primary key,
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  session_id   uuid not null references public.sessions on delete cascade,
  exercise_id  uuid not null references public.exercises on delete cascade,
  position     integer not null default 0,
  level        integer not null,
  level_name   text,
  value        real not null default 0,      -- hold seconds or reps
  band_ids     uuid[] not null default '{}',
  band_mode    text not null default 'assist' check (band_mode in ('assist', 'resist')),
  added_kg     real not null default 0,
  tempo        text,                          -- null = standard
  equipment    text,
  cluster      integer[],                     -- mini-sets of a cluster set, e.g. {4,3,3}
  cluster_rest integer,
  logged_at    timestamptz not null default now()
);

-- ---------- personal records logged by hand ----------
create table public.manual_prs (
  id          uuid primary key,
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  exercise_id uuid not null references public.exercises on delete cascade,
  level       integer not null,
  level_name  text,
  value       real not null default 0,
  band_ids    uuid[] not null default '{}',
  band_mode   text not null default 'assist' check (band_mode in ('assist', 'resist')),
  added_kg    real not null default 0,
  tempo       text,
  achieved_at timestamptz not null,
  note        text not null default ''
);

-- ---------- saved workouts ----------
create table public.workouts (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

create table public.workout_items (
  workout_id  uuid not null references public.workouts on delete cascade,
  position    integer not null,
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  exercise_id uuid not null references public.exercises on delete cascade,
  plan        text,
  primary key (workout_id, position)
);

-- ---------- indexes for the per-user / per-parent lookups ----------
create index on public.bands (user_id);
create index on public.exercises (user_id);
create index on public.sessions (user_id, started_at);
create index on public.session_exercises (user_id);
create index on public.session_exercises (exercise_id);
create index on public.sets (user_id);
create index on public.sets (session_id);
create index on public.sets (exercise_id);
create index on public.manual_prs (user_id);
create index on public.manual_prs (exercise_id);
create index on public.workouts (user_id);
create index on public.workout_items (user_id);
create index on public.workout_items (exercise_id);

-- ---------- row-level security: each user sees only their own rows ----------
do $$
declare t text;
begin
  foreach t in array array['user_settings', 'bands', 'exercises', 'sessions', 'session_exercises',
                           'sets', 'manual_prs', 'workouts', 'workout_items']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy "own rows" on public.%I for all to authenticated
         using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
  end loop;
end $$;

-- Child rows must point at a parent the same user owns (foreign keys alone
-- don't check ownership).
create function public.check_parent_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb := to_jsonb(new);
begin
  if r ? 'session_id' and not exists (
       select 1 from public.sessions where id = (r->>'session_id')::uuid and user_id = new.user_id) then
    raise exception 'session % not found', r->>'session_id';
  end if;
  if r ? 'workout_id' and not exists (
       select 1 from public.workouts where id = (r->>'workout_id')::uuid and user_id = new.user_id) then
    raise exception 'workout % not found', r->>'workout_id';
  end if;
  if not exists (
       select 1 from public.exercises where id = (r->>'exercise_id')::uuid and user_id = new.user_id) then
    raise exception 'exercise % not found', r->>'exercise_id';
  end if;
  return new;
end $$;

create trigger check_owner before insert or update on public.session_exercises
  for each row execute function public.check_parent_owner();
create trigger check_owner before insert or update on public.sets
  for each row execute function public.check_parent_owner();
create trigger check_owner before insert or update on public.manual_prs
  for each row execute function public.check_parent_owner();
create trigger check_owner before insert or update on public.workout_items
  for each row execute function public.check_parent_owner();

-- ---------- live updates (Supabase Realtime) ----------
alter publication supabase_realtime add table
  public.user_settings, public.bands, public.exercises, public.sessions, public.session_exercises,
  public.sets, public.manual_prs, public.workouts, public.workout_items;
