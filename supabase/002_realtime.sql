-- Live updates: let the app hear about changes to its tables (Supabase Realtime).
-- Run once in the SQL Editor on a project created from an older schema.sql.
-- Row-level security still applies: a signed-in user only receives their own rows.
alter publication supabase_realtime add table
  public.user_settings, public.bands, public.exercises, public.sessions, public.session_exercises,
  public.sets, public.manual_prs, public.workouts, public.workout_items;
