// Mapping between the app's in-memory state and the database tables
// (see supabase/schema.sql). Pure functions, no DOM or network.
//
// toRows(state)  -> { table: { key: row } }   (key = primary key as a string)
// fromRows(rows) -> state                     (rows = { table: [row, ...] } from the server)
// diff(cur, snap) -> { upserts: { table: [row] }, deletes: { table: [key] } }

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const ms = (ts) => (ts == null ? null : new Date(ts).getTime());
const num = (v) => (v == null || v === '' ? null : Number(v));

// Parents before children, so foreign keys exist when a child is upserted.
// Deletes run in the reverse order.
export const TABLES = ['bands', 'exercises', 'sessions', 'workouts',
  'session_exercises', 'sets', 'manual_prs', 'workout_items', 'user_settings'];

/** Primary-key columns for each table. */
export const KEYS = {
  user_settings: [],
  bands: ['id'],
  exercises: ['id'],
  sessions: ['id'],
  session_exercises: ['session_id', 'exercise_id'],
  sets: ['id'],
  manual_prs: ['id'],
  workouts: ['id'],
  workout_items: ['workout_id', 'position'],
};

export const keyOf = (table, row) => KEYS[table].map((k) => row[k]).join('|') || 'me';

const entryRow = (x) => ({
  level: x.level,
  level_name: x.levelName ?? null,
  value: Number(x.value) || 0,
  band_ids: [...(x.bands || [])],
  band_mode: x.bandMode === 'resist' ? 'resist' : 'assist',
  added_kg: Number(x.addedKg) || 0,
  tempo: x.tempo || null,
});

const entryFromRow = (r) => ({
  exId: r.exercise_id,
  level: r.level,
  levelName: r.level_name,
  value: Number(r.value) || 0,
  bands: [...(r.band_ids || [])],
  bandMode: r.band_mode,
  addedKg: Number(r.added_kg) || 0,
  tempo: r.tempo || null,
});

export function toRows(s) {
  const out = Object.fromEntries(TABLES.map((t) => [t, {}]));
  const put = (table, row) => { out[table][keyOf(table, row)] = row; };
  const exIds = new Set(s.exercises.map((e) => e.id));
  const sessIds = new Set(s.sessions.map((x) => x.id));

  put('user_settings', {
    rest_seconds: Number(s.restSeconds) || 90,
    rest_on: s.restOn !== false,
    history_view: s.historyView === 'calendar' ? 'calendar' : 'list',
    active_session_id: sessIds.has(s.activeSessionId) ? s.activeSessionId : null,
  });
  for (const b of s.bands) {
    put('bands', { id: b.id, name: b.name, color: b.color || '#888888',
      width_mm: num(b.widthMm), min_kg: num(b.minKg), max_kg: num(b.maxKg) });
  }
  s.exercises.forEach((e, i) => put('exercises', {
    id: e.id, position: i, name: e.name, kind: e.kind === 'reps' ? 'reps' : 'static',
    muscle_group: e.group || 'Other', equipment: e.equipment || 'none',
    allow_bands: e.allowBands !== false, allow_weight: e.allowWeight !== false,
    goal: Number(e.goal) || 1, levels: [...e.levels], current_level: e.currentLevel || 0,
    archived: !!e.archived,
  }));
  for (const x of s.sessions) {
    put('sessions', { id: x.id, started_at: iso(x.startedAt), ended_at: iso(x.endedAt) });
    // Rows pointing at a deleted exercise are left out (the server would reject them).
    x.exerciseIds.filter((id) => exIds.has(id)).forEach((exId, i) => put('session_exercises', {
      session_id: x.id, exercise_id: exId, position: i, plan: x.plans?.[exId] || null,
    }));
    x.sets.forEach((set, i) => {
      if (!exIds.has(set.exId)) return;
      put('sets', {
        id: set.id, session_id: x.id, exercise_id: set.exId, position: i, ...entryRow(set),
        equipment: set.equipment || null,
        cluster: Array.isArray(set.cluster) ? set.cluster.map(Number) : null,
        cluster_rest: set.cluster ? Number(set.clusterRest) || 0 : null,
        logged_at: iso(set.at || x.startedAt),
      });
    });
  }
  for (const p of s.manualPRs || []) {
    if (!exIds.has(p.exId)) continue;
    put('manual_prs', { id: p.id, exercise_id: p.exId, ...entryRow(p),
      achieved_at: iso(p.date), note: p.note || '' });
  }
  for (const w of s.workouts || []) {
    put('workouts', { id: w.id, name: w.name, created_at: iso(w.createdAt || Date.now()) });
    w.items.forEach((it, i) => {
      if (exIds.has(it.exId)) put('workout_items', { workout_id: w.id, position: i, exercise_id: it.exId, plan: it.plan || null });
    });
  }
  return out;
}

export function fromRows(r) {
  const by = (field) => (a, b) => (a[field] ?? 0) - (b[field] ?? 0);
  const settings = r.user_settings?.[0] || {};
  const group = (rows, field) => {
    const m = new Map();
    for (const row of rows || []) (m.get(row[field]) || m.set(row[field], []).get(row[field])).push(row);
    return m;
  };
  const sessEx = group(r.session_exercises, 'session_id');
  const sets = group(r.sets, 'session_id');
  const items = group(r.workout_items, 'workout_id');

  return {
    version: 1,
    restSeconds: settings.rest_seconds ?? 90,
    restOn: settings.rest_on ?? true,
    historyView: settings.history_view || 'list',
    activeSessionId: settings.active_session_id || null,
    bands: [...(r.bands || [])].sort((a, b) => (a.width_mm ?? 0) - (b.width_mm ?? 0)).map((b) => ({ id: b.id, name: b.name, color: b.color,
      widthMm: num(b.width_mm), minKg: num(b.min_kg), maxKg: num(b.max_kg) })),
    exercises: [...(r.exercises || [])].sort(by('position')).map((e) => ({
      id: e.id, name: e.name, kind: e.kind, group: e.muscle_group, equipment: e.equipment,
      allowBands: e.allow_bands, allowWeight: e.allow_weight, goal: Number(e.goal),
      levels: [...e.levels], currentLevel: e.current_level, archived: e.archived,
    })),
    sessions: (r.sessions || []).map((x) => {
      const ex = [...(sessEx.get(x.id) || [])].sort(by('position'));
      return {
        id: x.id,
        startedAt: ms(x.started_at),
        endedAt: ms(x.ended_at),
        exerciseIds: ex.map((e) => e.exercise_id),
        plans: Object.fromEntries(ex.filter((e) => e.plan).map((e) => [e.exercise_id, e.plan])),
        sets: [...(sets.get(x.id) || [])].sort(by('position')).map((y) => ({
          id: y.id, ...entryFromRow(y), equipment: y.equipment || 'none',
          ...(y.cluster ? { cluster: [...y.cluster], clusterRest: y.cluster_rest || 0 } : {}),
          at: ms(y.logged_at),
        })),
      };
    }).sort(by('startedAt')),
    manualPRs: [...(r.manual_prs || [])].sort((a, b) => ms(a.achieved_at) - ms(b.achieved_at)).map((p) => ({ id: p.id, ...entryFromRow(p), date: ms(p.achieved_at), note: p.note || '' })),
    workouts: [...(r.workouts || [])].sort((a, b) => ms(a.created_at) - ms(b.created_at)).map((w) => ({
      id: w.id, name: w.name, createdAt: ms(w.created_at),
      items: [...(items.get(w.id) || [])].sort(by('position')).map((it) => ({ exId: it.exercise_id, plan: it.plan || '' })),
    })),
  };
}

/** What has to change on the server to go from `snap` (last synced) to `cur`. */
export function diff(cur, snap) {
  const upserts = {}, deletes = {};
  for (const t of TABLES) {
    const c = cur[t] || {}, p = snap[t] || {};
    const up = Object.entries(c).filter(([k, row]) => JSON.stringify(row) !== JSON.stringify(p[k])).map(([, row]) => row);
    const del = Object.keys(p).filter((k) => !(k in c));
    if (up.length) upserts[t] = up;
    if (del.length) deletes[t] = del;
  }
  return { upserts, deletes };
}
