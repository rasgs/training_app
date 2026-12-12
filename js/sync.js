// Accounts and syncing with Supabase.
//
// The app always works on the local copy in localStorage, so it is fast and
// keeps working offline. After each save, the changed rows (compared with the
// last copy the server confirmed, the "snapshot") are pushed to the database.
// When the app opens or comes back to the foreground, the server copy is pulled.
import { SUPABASE_URL, SUPABASE_ANON_KEY, SIGN_IN_PROVIDERS } from './config.js';
import * as S from './store.js';
import { TABLES, KEYS, keyOf, toRows, fromRows, diff } from './rows.js';

const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
const LOCAL_KEY = 'calisthenics-log-v1'; // no-account mode (the pre-database storage key)
const PAGE = 1000; // Supabase returns at most 1000 rows per request

// Inside the iOS app (Capacitor) the page is capacitor://localhost, which no
// web sign-in can redirect back to. There, Apple uses the native sheet, and
// Google and emailed links come back through the app's own URL scheme.
const cap = window.Capacitor;
export const NATIVE = !!cap?.isNativePlatform?.();
const APP_CALLBACK = 'com.rasmusgs.calitracker://login-callback';
const redirectUrl = () => (NATIVE ? APP_CALLBACK : location.origin + location.pathname);

// Debug log: localStorage.setItem('calitracker:debug', '1') and reload.
const dbg = (...a) => { try { if (localStorage.getItem('calitracker:debug')) console.debug('[sync]', ...a); } catch { /* ignore */ } };

let sb = null;
let user = null;
let snapKey = null;
let status = 'idle'; // idle | syncing | synced | offline | error
let lastError = '';
const statusListeners = [];

export const enabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);
export const signInProviders = () => SIGN_IN_PROVIDERS || [];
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
  // Logins are stored per address, and the sign-in link returns to localhost.
  if (!NATIVE && location.hostname === '127.0.0.1') {
    location.replace(location.href.replace('//127.0.0.1', '//localhost'));
    return new Promise(() => {}); // the page is reloading
  }
  try {
    const timeout = new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 8000));
    const { createClient } = await Promise.race([import(SUPABASE_JS), timeout]);
    // detectSessionInUrl: opening the emailed sign-in link lands here with the
    // session in the URL, and getSession() below picks it up.
    // In the app, PKCE: the URL that comes back carries a one-time code that only
    // this app (which holds the matching verifier) can exchange for a session.
    sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: {
      detectSessionInUrl: !NATIVE, persistSession: true, flowType: NATIVE ? 'pkce' : 'implicit' } });
  } catch {
    // Offline before the library was ever cached: use the last signed-in cache if any.
    const last = localStorage.getItem('calitracker:last-user');
    if (last) { useUser({ id: last, email: localStorage.getItem('calitracker:last-email') || '' }); setStatus('offline'); return 'signed-in'; }
    S.loadLocal(LOCAL_KEY); return 'local';
  }
  // Coming back from Apple/Google with an error (e.g. the user cancelled).
  const back = new URLSearchParams(location.hash.slice(1) || location.search);
  if (back.get('error_description')) {
    signInError = back.get('error_description').replace(/\+/g, ' ');
    history.replaceState(null, '', location.pathname);
  }
  if (NATIVE) await listenForAppLinks();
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

// A brand-new account gets a welcome once. Supabase creates the account when
// the first code is requested, so "created in the last hour" means new.
let welcomePending = false;
/** True once, right after signing in to a new account. */
export function takeWelcome() {
  if (!welcomePending) return false;
  welcomePending = false;
  localStorage.setItem(`calitracker:${user.id}:welcomed`, '1');
  return true;
}

function useUser(u) {
  user = { id: u.id, email: u.email };
  welcomePending = !!u.created_at && Date.now() - Date.parse(u.created_at) < 3600e3
    && !localStorage.getItem(`calitracker:${u.id}:welcomed`);
  localStorage.setItem('calitracker:last-user', u.id);
  localStorage.setItem('calitracker:last-email', u.email || '');
  snapKey = `calitracker:${u.id}:snapshot`;
  S.loadLocal(`calitracker:${u.id}:state`);
  listenForChanges();
}

// ---------- login with a one-time email code ----------
// (A code rather than a magic link, because links open in the browser, not in
// the home-screen app.)
export async function sendCode(email) {
  // The link in the email brings the user back to this page (it must be listed
  // under Authentication → URL Configuration → Redirect URLs).
  const emailRedirectTo = redirectUrl();
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo } });
  if (error) throw error;
}

async function verifyInput(email, input) {
  let link = null;
  try { link = new URL(input); } catch { /* not a link */ }
  if (!link) return sb.auth.verifyOtp({ email, token: input.replace(/\s/g, ''), type: 'email' });
  // Supabase links look like https://<project>.supabase.co/auth/v1/verify?token=<hash>&type=magiclink
  const tokenHash = link.searchParams.get('token') || link.searchParams.get('token_hash');
  if (!tokenHash) throw new Error("That link doesn't look like a CaliTracker sign-in link.");
  const type = link.searchParams.get('type') || 'email';
  const first = await sb.auth.verifyOtp({ token_hash: tokenHash, type });
  return first.error && type !== 'email' ? sb.auth.verifyOtp({ token_hash: tokenHash, type: 'email' }) : first;
}

let signInError = '';
/** An error from a "Sign in with …" round trip, once. */
export function takeSignInError() { const e = signInError; signInError = ''; return e; }

/**
 * Sign in with Apple or Google. On the web this leaves the page (resolves true)
 * and comes back signed in. In the app it resolves once the user is signed in
 * (onSignIn listeners have run) or gave up (resolves false, no error).
 */
export async function signInWith(provider) {
  if (NATIVE && provider === 'apple') return signInWithAppleNative();
  if (NATIVE) return signInInBrowser(provider);
  const { error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo: redirectUrl() } });
  if (error) throw error;
  return true;
}

// ---------- sign-in inside the iOS app ----------
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Apple's own sheet (Face ID), then Supabase checks Apple's token. Apple gets the
// hash of a random nonce and Supabase the nonce itself, so a token can't be replayed.
async function signInWithAppleNative() {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  let res;
  try {
    res = await cap.Plugins.AppleSignIn.authorize({ nonce: await sha256Hex(nonce) });
  } catch (e) {
    if (e?.code === 'CANCELLED') return false;
    throw e;
  }
  const { error } = await sb.auth.signInWithIdToken({ provider: 'apple', token: res.identityToken, nonce });
  if (error) throw error;
  return true; // the SIGNED_IN listener has switched to the account
}

// Google (and any other OAuth provider) in an in-app Safari sheet. Supabase
// sends the browser back to com.rasmusgs.calitracker://login-callback?code=…,
// iOS hands that URL to the app (appUrlOpen), and handleAppLink signs in.
let browserDone = null;
let linkArrived = false;
async function signInInBrowser(provider) {
  const { data, error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo: APP_CALLBACK, skipBrowserRedirect: true } });
  if (error) throw error;
  linkArrived = false;
  const done = new Promise((resolve) => { browserDone = resolve; });
  // Closed with "Done" (not by handleAppLink): the user gave up.
  const closed = await cap.Plugins.Browser.addListener('browserFinished',
    () => setTimeout(() => { if (!linkArrived) browserDone?.(false); }, 500));
  try {
    await cap.Plugins.Browser.open({ url: data.url, presentationStyle: 'popover' });
    return await done;
  } finally {
    browserDone = null;
    closed?.remove?.();
  }
}

async function listenForAppLinks() {
  await cap.Plugins.App.addListener('appUrlOpen', ({ url }) => handleAppLink(url));
  // The app was started by the link (it wasn't running).
  const launch = await cap.Plugins.App.getLaunchUrl().catch(() => null);
  if (launch?.url) await handleAppLink(launch.url);
}

async function handleAppLink(href) {
  if (!href?.startsWith(APP_CALLBACK)) return;
  linkArrived = true;
  cap.Plugins.Browser.close().catch(() => {}); // fails when no browser is open
  const url = new URL(href);
  const p = new URLSearchParams(url.hash.slice(1));
  for (const [k, v] of url.searchParams) p.set(k, v);
  let error = null;
  if (p.get('error_description')) error = { message: p.get('error_description') };
  else if (p.get('code')) ({ error } = await sb.auth.exchangeCodeForSession(p.get('code')));
  else if (p.get('access_token')) ({ error } = await sb.auth.setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token') }));
  if (error) {
    signInError = error.message || String(error);
    for (const fn of signInErrorListeners) fn(takeSignInError());
  }
  browserDone?.(!error);
}

const signInErrorListeners = [];
/** Called when a sign-in that came back into the app failed (e.g. an expired emailed link). */
export const onSignInError = (fn) => signInErrorListeners.push(fn);

const signInListeners = [];
/** Called when the user signed in some other way than verifyCode (e.g. the link in another tab). */
export const onSignIn = (fn) => signInListeners.push(fn);

/**
 * Sign in with the code from the email, or with the sign-in link pasted in
 * (an installed iPhone app can't receive the link: it opens in Safari, which
 * keeps its own storage).
 */
export async function verifyCode(email, input) {
  const { data, error } = await verifyInput(email, input);
  if (error) throw error;
  if (!user) useUser(data.user); // the SIGNED_IN listener may have done it already
  await sync();
}

export async function signOut() {
  await flush().catch(() => {});
  const dirty = isDirty();
  if (dirty && !confirm('Some changes have not reached the server yet and will be lost. Sign out anyway?')) return false;
  if (channel) { await sb.removeChannel(channel); channel = null; }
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
export function flush() {
  if (flushing) { again = true; return flushing; }
  // .finally runs after `flushing` is assigned, even when there is nothing to
  // push and doFlush finishes at once.
  flushing = doFlush().finally(() => { flushing = null; });
  return flushing;
}

async function doFlush() {
  try {
    do {
      again = false;
      const snap = readSnap();
      if (!snap) return;
      const { upserts, deletes } = diff(toRows(S.state), snap);
      dbg('flush', { upserts: Object.fromEntries(Object.entries(upserts).map(([t, r]) => [t, r.length])),
        deletes: Object.fromEntries(Object.entries(deletes).map(([t, r]) => [t, r.length])) });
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
        dbg('upsert', t, upserts[t].length, error?.message || 'ok');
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
  }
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

// ---------- live updates ----------
// Supabase Realtime tells us when this user's rows change (on another device,
// or our own pushes echoing back); a short while later we pull. A pull that
// finds nothing new changes nothing, so the echoes are harmless.
let channel = null;
let pullTimer = null;

function listenForChanges() {
  if (!sb || channel) return;
  channel = sb.channel(`user-${user.id}`);
  for (const table of TABLES) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${user.id}` },
      (p) => { dbg('realtime', p.table, p.eventType); schedulePull(); });
  }
  let wasDown = false;
  channel.subscribe((state, err) => {
    dbg('channel', state, err?.message || '');
    if (state !== 'SUBSCRIBED') {
      if (!wasDown) console.debug('[sync] live updates unavailable:', state, err?.message || '');
      wasDown = true;
      return;
    }
    // Back after a disconnect: catch up on what we missed (not on every rejoin).
    if (wasDown) { wasDown = false; schedulePull(); }
  });
}

function schedulePull() {
  clearTimeout(pullTimer);
  pullTimer = setTimeout(() => sync(), 1500);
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
  dbg('sync start', new Error().stack.split('\n').slice(2, 4).join(' | ').replace(/\s+/g, ' '));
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
    if (!first && JSON.stringify(toRows(S.state)) !== before) { dbg('edited during pull, skip'); schedulePush(); setStatus('synced'); return; }
    // Never let a pull overwrite changes that haven't reached the server.
    if (!first && isDirty()) { dbg('unpushed changes, skip pull'); schedulePush(); setStatus('syncing'); return; }
    const next = fromRows(rows);
    const nextRows = toRows(next);
    if (JSON.stringify(nextRows) === before) { dbg('pull: no changes'); writeSnap(nextRows); setStatus('synced'); return; }
    dbg('pull: replacing local state', { sessions: next.sessions.length, localSessions: S.state.sessions.length });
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
