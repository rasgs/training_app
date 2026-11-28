// State, local persistence (localStorage cache) and the progression logic.
// The server copy lives in Supabase; js/sync.js keeps the two in step.
import { DEFAULT_BANDS, TEMPLATES } from './data.js';

/** RFC 4122 v4 UUID. crypto.randomUUID only exists on https/localhost, so fall back. */
export const uid = () => crypto.randomUUID?.()
  ?? '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CURRENT_VERSION = 1;

const fromTemplate = (t) => ({
  id: uid(),
  name: t.name,
  kind: t.kind,
  group: t.group,
  equipment: t.equipment || 'none',
  allowBands: t.bands !== false,
  allowWeight: t.weight !== false,
  goal: t.goal,
  levels: [...t.levels],
  currentLevel: 0,
  archived: false,
});

export function seed() {
  return {
    version: CURRENT_VERSION,
    bands: DEFAULT_BANDS.map((b) => ({ id: uid(), ...b })),
    exercises: TEMPLATES.map(fromTemplate),
    sessions: [],
    activeSessionId: null,
    restSeconds: 90,
    restOn: true,
    historyView: 'list',
    manualPRs: [],
    workouts: [],
  };
}

/** Fill in fields missing from older saved data or imported backups. */
export function migrate(s) {
  s.version = CURRENT_VERSION;
  s.historyView ??= 'list';
  s.manualPRs ??= [];
  s.workouts ??= [];
  s.restSeconds = Number(s.restSeconds) || 90;
  s.restOn ??= true;
  s.activeSessionId ??= null;
  for (const e of s.exercises) {
    e.equipment ||= TEMPLATES.find((t) => t.name === e.name)?.equipment || 'none';
    e.allowBands ??= true;
    e.allowWeight ??= true;
  }
  for (const x of s.sessions) { x.plans ||= {}; x.exerciseIds ||= []; }
  remapIds(s);
  return s;
}

/** Backups from before the database used short ids; the database needs UUIDs. */
function remapIds(s) {
  const map = new Map();
  const fix = (id) => {
    if (id == null || UUID_RE.test(id)) return id;
    if (!map.has(id)) map.set(id, uid());
    return map.get(id);
  };
  for (const b of s.bands) b.id = fix(b.id);
  for (const e of s.exercises) e.id = fix(e.id);
  const fixEntry = (x) => { x.id = fix(x.id); x.exId = fix(x.exId); x.bands = (x.bands || []).map(fix); };
  for (const x of s.sessions) {
    x.id = fix(x.id);
    x.exerciseIds = x.exerciseIds.map(fix);
    x.plans = Object.fromEntries(Object.entries(x.plans).map(([k, v]) => [fix(k), v]));
    x.sets.forEach(fixEntry);
  }
  s.manualPRs.forEach(fixEntry);
  for (const w of s.workouts) { w.id = fix(w.id); for (const it of w.items) it.exId = fix(it.exId); }
  s.activeSessionId = fix(s.activeSessionId);
}

export function isValidState(s) {
  return s && Array.isArray(s.bands) && Array.isArray(s.exercises) && Array.isArray(s.sessions);
}

// The live state object. Its identity never changes (the UI holds a reference);
// loadLocal / replaceState swap its contents.
export const state = {};

let cacheKey = null;
const saveListeners = [];

/** Called after every save (the sync layer uses it to push changes). */
export const onSave = (fn) => saveListeners.push(fn);

/**
 * Load the cached state stored under `key` (one cache per signed-in user).
 * Returns false when there was nothing cached and a fresh seed was used.
 */
export function loadLocal(key) {
  cacheKey = key;
  let s = null;
  try {
    const raw = localStorage.getItem(key);
    if (raw) { const p = JSON.parse(raw); if (isValidState(p)) s = migrate(p); }
  } catch { /* storage unavailable or corrupt: fall back to seed */ }
  const found = !!s;
  replaceState(s || seed(), { silent: true });
  // A session with no exercises and no sets is a leftover (e.g. the picker was
  // closed right after "Start session"); drop it so no clock runs for nothing.
  const a = state.sessions.find((x) => x.id === state.activeSessionId);
  if (a && !a.sets.length && !a.exerciseIds.length) {
    state.sessions = state.sessions.filter((x) => x !== a);
    state.activeSessionId = null;
  }
  save({ silent: true });
  return found;
}

export function save({ silent = false } = {}) {
  try { if (cacheKey) localStorage.setItem(cacheKey, JSON.stringify(state)); } catch { /* ignore */ }
  if (!silent) for (const fn of saveListeners) fn();
}

export function replaceState(next, opts) {
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, next);
  save(opts);
}

export function resetState() { replaceState(seed()); }

// Another tab of the app saved: take its copy, so tabs never hold different
// data (the sync layer would otherwise treat what this tab lacks as deleted).
const externalListeners = [];
export const onExternalChange = (fn) => externalListeners.push(fn);
addEventListener('storage', (e) => {
  if (!cacheKey || e.key !== cacheKey || !e.newValue) return;
  try {
    const next = JSON.parse(e.newValue);
    if (!isValidState(next)) return;
    for (const k of Object.keys(state)) delete state[k];
    Object.assign(state, next);
    for (const fn of externalListeners) fn();
  } catch { /* ignore */ }
});

// ---------- lookups ----------
export const exById = (id) => state.exercises.find((e) => e.id === id);
export const bandById = (id) => state.bands.find((b) => b.id === id);
export const activeSession = () => state.sessions?.find((s) => s.id === state.activeSessionId) || null;

// ---------- sessions ----------
export function startSession() {
  const s = { id: uid(), startedAt: Date.now(), endedAt: null, exerciseIds: [], sets: [], plans: {} };
  state.sessions.push(s);
  state.activeSessionId = s.id;
  save();
  return s;
}

/** Plan text for an exercise in the active session ("3x10"), or ''. */
export const planFor = (exId) => activeSession()?.plans?.[exId] || '';

export function setPlan(exId, text) {
  const s = activeSession();
  if (!s) return;
  s.plans ||= {};
  if (text) s.plans[exId] = text; else delete s.plans[exId];
  save();
}

// ---------- saved workouts ----------
/** items: [{ exId, plan }] */
export function saveWorkout({ id, name, items }) {
  const existing = id && state.workouts.find((w) => w.id === id);
  if (existing) Object.assign(existing, { name, items });
  else state.workouts.push({ id: uid(), name, items, createdAt: Date.now() });
  save();
}

export function deleteWorkout(id) {
  state.workouts = state.workouts.filter((w) => w.id !== id);
  save();
}

/** Start a session pre-filled with a saved workout's exercises and plans. */
export function startFromWorkout(id) {
  const w = state.workouts.find((x) => x.id === id);
  if (!w) return null;
  const s = startSession();
  for (const it of w.items) {
    if (!exById(it.exId) || s.exerciseIds.includes(it.exId)) continue;
    s.exerciseIds.push(it.exId);
    if (it.plan) s.plans[it.exId] = it.plan;
  }
  save();
  return s;
}

/** The active session as saveable workout items. */
export function sessionAsItems() {
  const s = activeSession();
  return s ? s.exerciseIds.map((exId) => ({ exId, plan: s.plans?.[exId] || '' })) : [];
}

export function finishSession() {
  const s = activeSession();
  if (!s) return;
  s.endedAt = Date.now();
  // Drop empty sessions so history stays meaningful.
  if (s.sets.length === 0) state.sessions = state.sessions.filter((x) => x.id !== s.id);
  state.activeSessionId = null;
  save();
}

export function addExerciseToSession(exId) {
  const s = activeSession();
  if (s && !s.exerciseIds.includes(exId)) { s.exerciseIds.push(exId); save(); }
}

export function removeExerciseFromSession(exId) {
  const s = activeSession();
  if (!s) return;
  s.exerciseIds = s.exerciseIds.filter((id) => id !== exId);
  s.sets = s.sets.filter((x) => x.exId !== exId);
  save();
}

export function logSet(exId, draft) {
  const s = activeSession();
  const ex = exById(exId);
  if (!s || !ex) return null;
  const set = {
    id: uid(),
    exId,
    level: draft.level,
    levelName: ex.levels[draft.level] ?? `Level ${draft.level + 1}`,
    value: Number(draft.value) || 0,
    bands: ex.allowBands === false ? [] : [...draft.bands],
    bandMode: draft.bandMode,
    addedKg: ex.allowWeight === false ? 0 : Number(draft.addedKg) || 0,
    tempo: ex.kind === 'reps' ? draft.tempo || null : null,
    equipment: ex.equipment || 'none',
    // Cluster set: value is the total, parts are the mini-sets (e.g. [4,3,3]).
    ...(Array.isArray(draft.cluster) && draft.cluster.length > 1
      ? { cluster: draft.cluster.map(Number), clusterRest: Number(draft.clusterRest) || 0 } : {}),
    at: Date.now(),
  };
  s.sets.push(set);
  ex.currentLevel = draft.level;
  save();
  return set;
}

/** Removes a set; returns what's needed to undo it. */
export function deleteSet(sessionId, setId) {
  const s = state.sessions.find((x) => x.id === sessionId);
  if (!s) return null;
  const index = s.sets.findIndex((x) => x.id === setId);
  if (index < 0) return null;
  const [set] = s.sets.splice(index, 1);
  save();
  return { sessionId, set, index };
}

/** Edit a logged set: { value, level, bands, addedKg, tempo }. */
export function updateSet(sessionId, setId, patch) {
  const set = state.sessions.find((x) => x.id === sessionId)?.sets.find((x) => x.id === setId);
  const ex = set && exById(set.exId);
  if (!set || !ex) return;
  if (patch.value !== undefined) set.value = Math.max(0, Number(patch.value) || 0);
  if (patch.level !== undefined) {
    set.level = Math.max(0, Math.min(ex.levels.length - 1, Number(patch.level) || 0));
    set.levelName = ex.levels[set.level];
  }
  if (patch.bands) set.bands = [...patch.bands];
  if (patch.addedKg !== undefined) set.addedKg = Math.max(0, Number(patch.addedKg) || 0);
  if (patch.tempo !== undefined) set.tempo = ex.kind === 'reps' ? patch.tempo || null : null;
  // A cluster whose total no longer matches its parts is just a normal set now.
  if (set.cluster && set.cluster.reduce((a, b) => a + b, 0) !== set.value) delete set.cluster;
  save();
}

export function restoreSet({ sessionId, set, index }) {
  const s = state.sessions.find((x) => x.id === sessionId);
  if (!s || s.sets.some((x) => x.id === set.id)) return;
  s.sets.splice(Math.min(index, s.sets.length), 0, set);
  if (!s.exerciseIds.includes(set.exId)) s.exerciseIds.push(set.exId);
  save();
}

/** Move an exercise up (-1) or down (+1) in the active session. */
export function moveExercise(exId, d) {
  const s = activeSession();
  if (!s) return;
  const i = s.exerciseIds.indexOf(exId), j = i + d;
  if (i < 0 || j < 0 || j >= s.exerciseIds.length) return;
  [s.exerciseIds[i], s.exerciseIds[j]] = [s.exerciseIds[j], s.exerciseIds[i]];
  save();
}

export function deleteSession(id) {
  state.sessions = state.sessions.filter((s) => s.id !== id);
  if (state.activeSessionId === id) state.activeSessionId = null;
  save();
}

// ---------- progression logic ----------
const mid = (b) => ((Number(b.minKg) || 0) + (Number(b.maxKg) || 0)) / 2;

/**
 * Net external help in kg for a set (approximate, from band ranges).
 * > 0 means assisted (easier), < 0 means loaded (harder), 0 means clean bodyweight.
 */
export function setLoad(set) {
  const bandKg = set.bands.map(bandById).filter(Boolean).reduce((a, b) => a + mid(b), 0);
  const signed = set.bandMode === 'resist' ? -bandKg : bandKg;
  return signed - (Number(set.addedKg) || 0);
}

export const isAssisted = (set) => set.bandMode === 'assist' && set.bands.some((id) => bandById(id));

/**
 * Compare two sets by "how hard was this": higher level wins, then less
 * assistance, then longer hold / more reps. Returns > 0 if a is better.
 */
export function compareSets(a, b) {
  if (a.level !== b.level) return a.level - b.level;
  const la = setLoad(a), lb = setLoad(b);
  if (Math.abs(la - lb) > 0.01) return lb - la;
  return a.value - b.value;
}

export const bestOf = (sets) => sets.reduce((best, s) => (!best || compareSets(s, best) > 0 ? s : best), null);

/** Chronological list of { session, sets, top } for an exercise. */
export function historyFor(exId) {
  return state.sessions
    .filter((s) => s.sets.some((x) => x.exId === exId))
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((session) => {
      const sets = session.sets.filter((x) => x.exId === exId);
      return { session, sets, top: bestOf(sets) };
    });
}

export function lastSetsFor(exId, excludeSessionId) {
  const h = historyFor(exId).filter((x) => x.session.id !== excludeSessionId);
  return h.length ? h[h.length - 1] : null;
}

/**
 * Level-up readiness for the current level: the goal hold time / reps reached
 * in at least 2 of the last 3 sessions trained at this level.
 */
export function readiness(ex) {
  const lvl = ex.currentLevel;
  const atLevel = historyFor(ex.id)
    .map((h) => ({ ...h, sets: h.sets.filter((x) => x.level === lvl && !x.cluster) }))
    .filter((h) => h.sets.length);
  const recent = atLevel.slice(-3);
  const best = (sets) => Math.max(0, ...sets.map((x) => x.value));
  const hits = recent.filter((h) => best(h.sets) >= ex.goal).length;
  const allSets = atLevel.flatMap((h) => h.sets);
  const bestValue = best(allSets);
  const bestAny = bestOf(allSets);
  const isLast = lvl >= ex.levels.length - 1;
  return {
    hits,
    ready: hits >= 2 && !isLast,
    bestValue,
    bestAny,
    pct: Math.min(1, bestValue / (ex.goal || 1)),
    sessionsAtLevel: atLevel.length,
    isLast,
  };
}

// ---------- personal records ----------
/**
 * Manual PR: a record set outside the app (or before you used it).
 * Same shape as a logged set, plus a date and an optional note.
 */
export function addManualPR(pr) {
  const ex = exById(pr.exId);
  if (!ex) return null;
  const entry = {
    id: uid(),
    exId: ex.id,
    level: pr.level,
    levelName: ex.levels[pr.level] ?? `Level ${pr.level + 1}`,
    value: Number(pr.value) || 0,
    bands: pr.bands || [],
    bandMode: pr.bandMode || 'assist',
    addedKg: Number(pr.addedKg) || 0,
    tempo: ex.kind === 'reps' ? pr.tempo || null : null,
    date: pr.date || Date.now(),
    note: pr.note || '',
  };
  state.manualPRs.push(entry);
  save();
  return entry;
}

export function deleteManualPR(id) {
  state.manualPRs = state.manualPRs.filter((p) => p.id !== id);
  save();
}

/** Every performance for an exercise (logged sets + manual PRs), oldest first. */
export function entriesFor(exId) {
  const logged = state.sessions.flatMap((s) => s.sets
    .filter((x) => x.exId === exId)
    .map((x) => ({ ...x, date: x.at || s.startedAt, sessionId: s.id, manual: false })));
  const manual = (state.manualPRs || []).filter((p) => p.exId === exId).map((p) => ({ ...p, manual: true }));
  return [...logged, ...manual].sort((a, b) => a.date - b.date);
}

/**
 * PRs for one exercise. A PR is the best entry at each progression level and
 * tempo (standard / explosive / slow / paused are tracked separately), ranked
 * like everything else: less assistance first, then hold/reps.
 * events = moments a record was set, in time order:
 *   'level'  – first time at a level higher than anything before
 *   'better' – beat the previous best at that level
 * The very first entry for an exercise is not an event (nothing to beat yet).
 */
export function prsFor(exId) {
  const byLevel = {};
  const events = [];
  let maxLevel = -1;
  for (const e of entriesFor(exId)) {
    const key = `${e.level}|${e.tempo || ''}|${e.cluster ? 'cluster' : ''}`;
    const prev = byLevel[key];
    if (!prev || compareSets(e, prev) > 0) {
      byLevel[key] = e;
      if (prev) events.push({ type: 'better', entry: e, prev });
      else if (maxLevel >= 0 && e.level > maxLevel) events.push({ type: 'level', entry: e, prev: null });
    }
    maxLevel = Math.max(maxLevel, e.level);
  }
  // Highest level first; within a level, standard tempo before variants.
  const variant = (e) => (e.tempo ? 1 : 0) + (e.cluster ? 2 : 0);
  const levels = Object.values(byLevel).sort((a, b) => b.level - a.level || variant(a) - variant(b));
  return { levels, events, top: levels[0] || null };
}

/** All PR events across exercises, newest first. */
export function recentPRs(limit = 10) {
  return state.exercises
    .flatMap((ex) => prsFor(ex.id).events.map((ev) => ({ ...ev, ex })))
    .sort((a, b) => b.entry.date - a.entry.date)
    .slice(0, limit);
}
