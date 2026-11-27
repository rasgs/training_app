// Accounts and syncing with Supabase.
//
// The app always works on the local copy in localStorage, so it is fast and
// keeps working offline. After each save, the changed rows (compared with the
// last copy the server confirmed, the "snapshot") are pushed to the database.
// When the app opens or comes back to the foreground, the server copy is pulled.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import * as S from './store.js';
import { TABLES, KEYS, keyOf, toRows, fromRows, diff } from './rows.js';

const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
const LOCAL_KEY = 'calisthenics-log-v1'; // no-account mode (the pre-database storage key)
const PAGE = 1000; // Supabase returns at most 1000 rows per request

let sb = null;
let user = null;
let snapKey = null;
let status = 'idle'; // idle | syncing | synced | offline | error
let lastError = '';
const statusListeners = [];

export const enabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);
export const currentUser = () => user;
export const getStatus = () => ({ status, error: lastError });
export const onStatus = (fn) => statusListeners.push(fn);

function setStatus(s, err = '') {
  status = s; lastError = err;
  for (const fn of statusListeners) fn(getStatus());
}

const readSnap = () => { try { return JSON.parse(localStorage.getItem(snapKey)); } catch { return null; } };
const writeSnap = (s) => { try { localStorage.setItem(snapKey, JSON.stringify(s)); } catch { /* ignore */ } };

/**
 * Start up. Resolves to:
 *   'local'      – no Supabase configured (or the library couldn't load): local only
 *   'signed-out' – show the login screen
 *   'signed-in'  – state is loaded from the cache; a sync runs in the background
 */
export async function start() {
  if (!enabled()) { S.loadLocal(LOCAL_KEY); return 'local'; }
  try {
    const timeout = new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 8000));
    const { createClient } = await Promise.race([import(SUPABASE_JS), timeout]);
    // detectSessionInUrl: opening the emailed sign-in link lands here with the
    // session in the URL, and getSession() below picks it up.
    sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { detectSessionInUrl: true, persistSession: true } });
  } catch {
    // Offline before the library was ever cached: use the last signed-in cache if any.
    const last = localStorage.getItem('calitracker:last-user');
    if (last) { useUser({ id: last, email: localStorage.getItem('calitracker:last-email') || '' }); setStatus('offline'); return 'signed-in'; }
    S.loadLocal(LOCAL_KEY); return 'local';
  }
  const { data } = await sb.auth.getSession(); // reads the stored session, works offline
  // Signed in from the link in another tab: switch this tab over too.
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' && session && !user) {
      useUser(session.user);
      for (const fn of signInListeners) fn();
      sync();
    }
  });
  if (!data.session) return 'signed-out';
  useUser(data.session.user);
  sync();
  return 'signed-in';
}

function useUser(u) {
  user = { id: u.id, email: u.email };
  localStorage.setItem('calitracker:last-user', u.id);
  localStorage.setItem('calitracker:last-email', u.email || '');
  snapKey = `calitracker:${u.id}:snapshot`;
  S.loadLocal(`calitracker:${u.id}:state`);
}

// ---------- login with a one-time email code ----------
// (A code rather than a magic link, because links open in the browser, not in
// the home-screen app.)
export async function sendCode(email) {
  // The link in the email brings the user back to this page (it must be listed
  // under Authentication → URL Configuration → Redirect URLs).
  const emailRedirectTo = location.origin + location.pathname;
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo } });
  if (error) throw error;
}

const signInListeners = [];
/** Called when the user signed in some other way than verifyCode (e.g. the link in another tab). */
export const onSignIn = (fn) => signInListeners.push(fn);

export async function verifyCode(email, token) {
  const { data, error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
  if (!user) useUser(data.user); // the SIGNED_IN listener may have done it already
  await sync();
}

export async function signOut() {
  await flush().catch(() => {});
  const dirty = isDirty();
  if (dirty && !confirm('Some changes have not reached the server yet and will be lost. Sign out anyway?')) return false;
  await sb.auth.signOut({ scope: 'local' });
  localStorage.removeItem(`calitracker:${user.id}:state`);
  localStorage.removeItem(snapKey);
  localStorage.removeItem('calitracker:last-user');
  localStorage.removeItem('calitracker:last-email');
  return true;
}

// ---------- pushing changes ----------
let flushing = null;
let again = false;
let timer = null;
let retry = null;

/** Push soon (debounced): called after every save. */
export function schedulePush() {
  if (!user || !sb || !readSnap()) return; // not signed in, or the first pull hasn't happened
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(() => {}), 800);
}

function isDirty() {
  const snap = readSnap();
  if (!snap) return false;
  const d = diff(toRows(S.state), snap);
  return Object.keys(d.upserts).length > 0 || Object.keys(d.deletes).length > 0;
}

/** Push every local change the server hasn't confirmed yet. */
export async function flush() {
  if (flushing) { again = true; return flushing; }
  flushing = (async () => {
    try {
      do {
        again = false;
        const snap = readSnap();
        if (!snap) return;
        const { upserts, deletes } = diff(toRows(S.state), snap);
        if (!Object.keys(upserts).length && !Object.keys(deletes).length) continue;
        setStatus('syncing');
        // Children first for deletes, parents first for upserts. The snapshot is
        // updated after each table so a failure part-way resumes correctly.
        for (const t of [...TABLES].reverse()) {
          if (!deletes[t]) continue;
          await deleteRows(t, deletes[t]);
          for (const k of deletes[t]) delete snap[t][k];
          writeSnap(snap);
        }
        for (const t of TABLES) {
          if (!upserts[t]) continue;
          const { error } = await sb.from(t).upsert(upserts[t]);
          if (error) throw error;
          for (const row of upserts[t]) snap[t][keyOf(t, row)] = row;
          writeSnap(snap);
        }
      } while (again);
      clearTimeout(retry);
      setStatus('synced');
    } catch (e) {
      fail(e);
      throw e;
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

async function deleteRows(t, keys) {
  const cols = KEYS[t];
  if (cols.length === 1) {
    const { error } = await sb.from(t).delete().in(cols[0], keys);
    if (error) throw error;
    return;
  }
  // Composite keys: one request per parent.
  const byParent = new Map();
  for (const k of keys) {
    const [p, c] = k.split('|');
    (byParent.get(p) || byParent.set(p, []).get(p)).push(c);
  }
  for (const [p, cs] of byParent) {
    const { error } = await sb.from(t).delete().eq(cols[0], p).in(cols[1], cs);
    if (error) throw error;
  }
}

function fail(e) {
  const offline = !navigator.onLine || e instanceof TypeError || /fetch|network/i.test(e?.message || '');
  setStatus(offline ? 'offline' : 'error', offline ? '' : e?.message || String(e));
  clearTimeout(retry);
  retry = setTimeout(() => sync(), 30_000);
}

// ---------- pulling ----------
async function fetchAll(t) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from(t).select('*').range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

let pullListeners = [];
/** Called when a pull replaced the local state (the UI re-renders). */
export const onPull = (fn) => pullListeners.push(fn);

/** Push local changes, then fetch the server copy. Only one runs at a time. */
let syncing = null;
export function sync() {
  syncing ||= doSync().finally(() => { syncing = null; });
  return syncing;
}

async function doSync() {
  if (!user || !sb) return;
  try {
    const first = !readSnap();
    if (!first) await flush();
    setStatus('syncing');
    const before = JSON.stringify(toRows(S.state));
    const entries = await Promise.all(TABLES.map(async (t) => [t, await fetchAll(t)]));
    const rows = Object.fromEntries(entries);
    if (first && !rows.exercises.length && !rows.user_settings.length) {
      // Brand-new account: the starter data loaded locally becomes the account's data.
      writeSnap(Object.fromEntries(TABLES.map((t) => [t, {}])));
      await flush();
      return;
    }
    // Something was edited while we were fetching: push it first, pull next time.
    if (!first && JSON.stringify(toRows(S.state)) !== before) { schedulePush(); setStatus('synced'); return; }
    const next = fromRows(rows);
    S.replaceState(next, { silent: true });
    writeSnap(toRows(S.state));
    setStatus('synced');
    for (const fn of pullListeners) fn();
  } catch (e) {
    fail(e);
  }
}

S.onSave(schedulePush);
addEventListener('online', () => sync());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
