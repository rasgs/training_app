-- Fix: the ownership check referred to columns a table doesn't have (e.g.
-- workout_id on sets), so inserts into session_exercises, sets and manual_prs
-- failed. Reading the row as JSON avoids referencing missing columns.
-- Run once in the SQL Editor (safe to run again).
create or replace function public.check_parent_owner() returns trigger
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
