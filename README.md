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
"Sign-in link or code" field. The native iPhone app (below) doesn't have this problem.

After changing app files, bump `CACHE` in `sw.js` so installed apps drop the old cache.

## iPhone app (Capacitor)

The same web app also ships as a native iOS app. [Capacitor](https://capacitorjs.com) wraps
the HTML/JS in a WKWebView. The web source stays where it is: `npm run build` copies it into
`www/`, and `cap sync` copies `www/` into the Xcode project in `ios/`. Neither `www/` nor the
copy in `ios/App/App/public/` is committed.

Why the native app: in the home-screen web app, sign-in links and Apple/Google sign-in open in
Safari and never come back. In the native app, Apple uses the system sheet (Face ID) and Google
and emailed links return to the app.

### Build and run

Needs Xcode and Node.js. No CocoaPods: Capacitor 9 uses Swift Package Manager.

```bash
npm install
npm run ios        # copy the web files into the app and open Xcode
```

- `npm run sync`: after changing anything in `index.html`, `css/`, `js/` or `icons/`, copy it into the app
  (then press Run in Xcode again).
- `npm run ios:run`: build and run on a simulator or a connected iPhone from the terminal.

In Xcode, choose a simulator in the toolbar and press **Run** (⌘R).

### Run on your own iPhone

1. In Xcode, select the **App** project → **App** target → **Signing & Capabilities**.
2. Tick **Automatically manage signing** and choose your **Team** (your Apple Developer account).
   The bundle ID is `com.rasmusgs.calitracker`, the App ID that has Sign in with Apple. The
   **Sign in with Apple** capability is already in `ios/App/App/App.entitlements`.
3. Connect the iPhone with a cable (or pair it over Wi-Fi in **Window → Devices and Simulators**),
   unlock it and tap **Trust**.
4. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode** (iOS asks once and restarts).
5. Choose the iPhone in Xcode's toolbar and press **Run**. With a paid developer account the app
   keeps working for a year. Run it again from Xcode to install updates.

The App Store comes later (**Product → Archive**, then upload from the Organizer). Nothing in this
repository creates App Store Connect records.

### Sign-in in the app

| Method | How it works in the app | Setup |
|---|---|---|
| Email login code | Same as the web: type the 6-digit code. | None |
| Apple | The native sheet (`ios/App/App/AppleSignInPlugin.swift`). It returns an identity token, and `signInWithIdToken` checks it with a nonce. No web secret is involved. | Supabase → **Authentication → Sign In / Providers → Apple → Client IDs**: add `com.rasmusgs.calitracker`, comma-separated after the Services ID: `com.rasmusgs.calitracker.web,com.rasmusgs.calitracker` |
| Google | Supabase's normal Google sign-in in an in-app Safari sheet. Supabase redirects to `com.rasmusgs.calitracker://login-callback?code=…`, iOS hands that URL to the app, and the app exchanges the code for a session (PKCE). | Supabase → **Authentication → URL Configuration → Redirect URLs**: add `com.rasmusgs.calitracker://login-callback` |
| Emailed link | The link opens Safari, Supabase redirects to the same app URL, and iOS asks "Open in CaliTracker?". | The same Redirect URL as Google. Without it, the link goes to the Site URL (the website) instead. |

Google works this way because it reuses the existing web OAuth client: there is nothing to set up
in Google Cloud, and no Google SDK in the app. Google allows its sign-in page in Safari sheets
(but not in web views). A native Google SDK would need an iOS OAuth client and more code, for a
slightly smoother sheet.

The Apple sheet needs an Apple Account on the device. In a simulator, sign in under Settings first.

### Files

- `package.json`, `capacitor.config.json`: Capacitor setup (app ID `com.rasmusgs.calitracker`)
- `tools/build_www.mjs`: copies the web app into `www/`
- `ios/App/App/CapacitorView.swift`: the web view controller; registers the Apple plugin
- `ios/App/App/AppleSignInPlugin.swift`: native Sign in with Apple, called from `js/sync.js`
- `ios/App/App/Info.plist`: the `com.rasmusgs.calitracker://` URL scheme, portrait only
- App icon: `python3 tools/make_icons.py` also writes the 1024 px icon into `ios/App/App/Assets.xcassets`

Inside the app, `window.Capacitor.isNativePlatform()` is true. `js/sync.js` then picks the
native sign-in paths, and `js/app.js` skips the service worker, because the files are already on
the device.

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
