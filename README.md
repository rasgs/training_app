# CaliTracker — calisthenics log

In calisthenics you don't progress by adding weight. You progress by moving up a
**progression ladder** (tuck → advanced tuck → straddle → full), by **needing less band
assistance**, and by **holding longer** or doing more reps. CaliTracker logs exactly those things.

## Run

```bash
python3 serve.py
```

Open http://localhost:5173 (always use `localhost`, not `127.0.0.1`: browsers keep the login and
local data separately for each address). To use it on your phone over the same Wi-Fi:
`python3 serve.py --host 0.0.0.0`, then open `http://<your-mac-ip>:5173` and "Add to Home Screen".

There are no dependencies and no build step. Without a Supabase project configured, data is
stored only in the browser (`localStorage`); use **Settings → Data → Export JSON** for backups.

## Install as an app (PWA)

CaliTracker is a Progressive Web App: a service worker (`sw.js`) caches the app so it opens and
works without a connection, and the manifest and icons let you install it.

- **iPhone (Safari):** Share → **Add to Home Screen**.
- **Android / desktop Chrome:** the install icon in the address bar, or menu → **Install app**.

Installing needs the app served over **https** (or `localhost` on the same computer). A phone on
your Wi-Fi opening `http://<your-mac-ip>:5173` gets no offline support or install prompt; host
the app (e.g. GitHub Pages) for that.

Signing in inside the installed iPhone app: the emailed link opens in Safari, which keeps its own
storage, so instead long-press the link in the email, copy it, and paste it into the app's
"Sign-in link or code" field.

After changing app files, bump `CACHE` in `sw.js` so installed apps drop the old cache.

## Accounts and database (Supabase)

With Supabase configured, users sign in with an emailed link (or a one-time code, see below) and their data is stored
in Postgres, one table per kind of record (see `supabase/schema.sql`). Row-level security
limits each user to their own rows.

The app still works on a local copy, so it's fast and works offline. After each change, the rows
that differ from the last server-confirmed copy are upserted or deleted. On open, on reconnect and
when the app comes back to the foreground, it pushes pending changes and then pulls the server copy.

Setup:

1. Create a project at [supabase.com](https://supabase.com).
2. **SQL Editor → New query**: paste `supabase/schema.sql` and run it.
3. **Authentication → URL Configuration**: set the Site URL to where the app is hosted, and add
   every address you open the app from to **Redirect URLs** (e.g. `http://localhost:5173/**` for
   development). The emailed link sends the user back there.
4. Optional: on the free plan the email templates can only be edited after setting up custom SMTP
   (**Authentication → Emails → SMTP Settings**). If you do, add `{{ .Token }}` to both the
   **Confirm signup** and **Magic Link** templates; users can then type the code instead of opening
   the link, which matters for the iPhone home-screen app (links open in Safari, not the app).
5. **Project Settings → API**: copy the project URL and the `anon` public key into `js/config.js`.

The built-in email sender is rate-limited (a few emails per hour). Set up custom SMTP under
**Authentication → Emails** before real users sign up.

## What a set records

| Field | Example |
|---|---|
| Progression level | Front lever · L2 *Advanced tuck* |
| Bands (one or more) | Red 13 mm + Yellow 6 mm |
| Band mode | Assist (easier) or Resist (harder), plus optional added kg |
| Value | Hold seconds (statics, with a built-in hold timer) or reps |

## Workouts and notation

Each exercise in a session can have a plan in standard notation: `3x10`, `4x15s` for holds,
or a cluster `3x(4+3+3)` (default 15 s between parts, or `3x(4+3+3)/20s`). The card shows
which set you're on, and clusters get a timer that runs each part and the short rests.

Saved workouts are written as text, one exercise per line (`Pull-up 3x8`), or saved from the
current session, and started from the Workout tab.

## Progress logic

- Sets are ranked by **level first**, then **net assistance** (from each band's kg range),
  then **hold time / reps**.
- Starter progressions follow the r/bodyweightfitness progression chart (v5.4).
- An exercise is **ready to level up** when its goal hold time or reps (e.g. 15 s) is reached
  in 2 of the last 3 sessions at that level.
- The progress chart shows the best set per session. Shaded columns are levels, and each dot is
  colored by the band that assisted it, so you can watch the bands get lighter and then disappear.

## Files

- `js/plan.js`: workout notation parser (`3x10`, clusters) and workout-text parsing
- `js/data.js`: default bands, progression templates (with bar/rings equipment), all editable in the app
- `js/store.js`: state, local cache, ranking and readiness logic
- `js/rows.js`: mapping between the app state and the database tables, and the change diff
- `js/sync.js`: Supabase login and syncing
- `js/config.js`: Supabase project URL and anon key
- `supabase/schema.sql`: tables, indexes and row-level security
- `sw.js`: service worker (offline cache); `manifest.webmanifest` and `icons/`: install metadata
- `tools/make_icons.py`: regenerates `icons/` (the ring-as-C mark), no dependencies
- `js/app.js`: UI, hold timer, rest timer
- `css/styles.css`: theme (dark by default, light via system setting)
