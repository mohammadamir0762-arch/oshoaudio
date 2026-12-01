# Discourse Library

A new interface for Osho's audio discourses (5,500+ talks in English and Hindi).
You can search, browse by series or master, listen in a built-in player, and download.

**No audio is hosted here.** Every MP3 streams and downloads directly from
oshoworld.com. This project keeps only a small list of titles and links
(`public/data/catalog.json`, ~1 MB, ~100 KB gzipped).

## Features

- **Search** across series and discourses, in English or Devanagari ("kabir" / "कबीर").
- **Browse** by series, master or theme, and multi-volume collections, with an English/Hindi filter.
- **Player** with seek, 15 s back / 30 s forward, speed, next/previous, phone lock-screen
  controls, and a full-screen **Now playing** view with a **sleep timer**.
- **Resume**: every discourse remembers where you stopped.
- **Marks**: *Listened* (set automatically at 95 %, or with ✓) and *Downloaded*
  (set automatically when you click Download, or from the ⋯ menu). Series show
  "3 of 11 listened" with *Mark all* and Undo.
- **My library** has three tabs: In progress, Listened, Downloaded.
- **Share a moment**: Share in the player, a discourse's ⋯ menu, or a series page. The link
  (`/series/<slug>?d=3&t=1395`) opens that discourse at that moment, with a Play button. Phones
  use the normal share sheet (WhatsApp etc.); computers copy the link.
- **Install as an app**: icon, full-screen and fast start via `manifest.webmanifest` and `sw.js`.
  Returning visitors see a "Get the app" card: an Install button on Android/Chrome, and
  *Share → Add to Home Screen* steps on iPhone. Home-screen apps on iPhone also escape Safari's
  7-day clean-up of saved data.
- **Optional Google sign-in** to keep all of the above safe and synced across devices.
  Without it, everything still works and is saved in the visitor's browser.

```
public/                     ← the website
  index.html, styles.css
  js/config.js              ← settings (site name & address, download mode, sign-in keys)
  js/app.js                 ← pages, search, player
  js/shared.js              ← helpers shared with the page generator
  js/library.js             ← progress & marks (saved in the browser)
  js/cloud.js               ← optional Google sign-in + sync (Firebase)
  data/catalog.json         ← the discourse list
  manifest.webmanifest, icons/  ← app name and icons for "install as an app"
  sw.js                     ← keeps the site's own files on the device (never touches audio)
scripts/build.mjs           ← builds dist/: a real page per series & master, sitemap, robots.txt
scripts/sync.mjs            ← rebuilds catalog.json from oshoworld.com
scripts/serve.mjs           ← local server
firebase/firestore.rules    ← database security rules for sign-in sync
.github/workflows/sync-catalog.yml  ← weekly auto-refresh of the catalog
```

There are no dependencies, so no `npm install` is needed. You only need Node 18 or newer.

## Run locally

```bash
npm run dev       # → http://localhost:5173  (edit files in public/ and refresh)
npm run preview   # builds dist/ and serves it exactly as Vercel will
```

## Pages and search engines

Every page has a real address: `/series/<slug>`, `/master/<slug>`, `/search?q=…` and
`/library/<tab>`. Old `#/…` links redirect automatically. Moving between pages doesn't reload
the site, so playback continues.

`npm run build` (which Vercel runs on every deploy) writes a ready-made HTML page for the home
page, each of the ~350 series and each master. Each page has its own title, description, link
preview image, structured data and the full list of discourses, so Google and WhatsApp previews
see real content. It also writes `sitemap.xml` and `robots.txt`.

If you move to your own domain, change `siteUrl` in `public/js/config.js`.

## Refresh the discourse list

```bash
npm run sync
```

This reads oshoworld.com's public endpoints: `/api/server/audio/catalog/{english|hindi}` and
`/api/server/audio/get-all-audios-list/{seriesId}`. It runs 4 requests at a time and takes
about 20 seconds. Failed series keep their previous data, and an unchanged list isn't
rewritten. The GitHub Action runs it every Monday and commits only when something changed.

## Google sign-in (optional)

Sign-in uses [Firebase](https://firebase.google.com), Google's free app platform. Until you
fill in `firebase` in `public/js/config.js`, the Sign in button stays hidden and the site works
without accounts. Setup takes about 10 minutes, all in the Firebase console:

1. Go to **console.firebase.google.com** and click **Create a project**. Use any name; Google
   Analytics can stay off.
2. **Build → Authentication → Get started → Sign-in method → Google → Enable**, choose a
   support email, then **Save**.
3. **Build → Firestore Database → Create database.** Choose a location near your visitors
   (e.g. *asia-south1 (Mumbai)*) and *production mode*. Then open the **Rules** tab, replace
   everything with the contents of [`firebase/firestore.rules`](firebase/firestore.rules), and
   click **Publish**. These rules let each person read and change only their own progress.
4. **Project settings** (⚙) → **General**:
   - Set a **Public-facing name**, e.g. "Discourse Library". Google shows it on the sign-in screen.
   - Under **Your apps**, click the web icon `</>`, register an app (no Hosting needed), and copy
     four values from the `firebaseConfig` it shows into `public/js/config.js`:

   ```js
   firebase: {
     apiKey: 'AIza…',
     authDomain: 'your-project.firebaseapp.com',
     projectId: 'your-project',
     appId: '1:…:web:…',
   },
   ```

   These values are meant to be public. The Firestore rules are what protect the data.
5. **Authentication → Settings → Authorized domains:** `localhost` is already allowed. When you
   deploy, add your site's address (e.g. `your-site.netlify.app` and your own domain).

Refresh the site. A **Sign in** button with the Google logo appears at the top right.

**How it behaves:** when someone signs in, the progress already in their browser is merged into
their account, and the newer copy wins for each discourse. Changes are saved to the account
within a couple of seconds, and the listening position about once a minute. Signing out clears
progress from that browser, but the account keeps it.

**Free limits:** each person's progress is one database document. A visit costs 1 read, and
each save costs 1 write. The free plan allows 50,000 reads and 20,000 writes a day, enough for
hundreds of hours of listening daily. If that's ever exceeded, syncing pauses until the next
day while the site keeps working, or you can switch to the pay-as-you-go plan, which costs cents.

## Deploy

`public/` is a plain static site with hash-based routes (`#/series/...`), so no server is needed.

**Vercel** (set up via `vercel.json`, which runs `scripts/build.mjs` and serves `dist/`):
on vercel.com, choose **Add New → Project**, import this GitHub repo, and click **Deploy**; the
defaults are correct. Every push to `main` redeploys and regenerates the pages, including the
weekly catalog update from the GitHub Action.

After the first deploy, add the site's address (e.g. `your-project.vercel.app`) in Firebase under
**Authentication → Settings → Authorized domains**, or Google sign-in will be refused there.

Other static hosts work too: run `npm run build` and publish `dist/`. They need the same
three rules as `vercel.json`: clean URLs, `/search` and `/library/*` served by `index.html`,
and `404.html` for missing pages.

## Settings (`public/js/config.js`)

- `siteName`: shown in titles.
- `downloadMode`:
  - `'direct'` (default) links straight to the MP3 on oshoworld.com.
  - `'page'` opens the discourse's page on oshoworld.com, which uses their own login-required Download button.

## Notes

- **Download behaviour.** The MP3s come from another domain that doesn't mark them as
  downloads, so browsers open them in a new tab with Play and Download options. The site
  shows a one-time hint explaining this. Forcing a direct "Save as" would require relaying
  the file through your own server, which this project deliberately avoids.
- **Keyboard shortcuts:** `/` to search, `Space` to play/pause, `←` and `→` to skip 10 s,
  `Esc` to close menus and the player view.
- **If oshoworld.com changes** their API or file paths, `npm run sync` will fail loudly rather
  than overwrite good data. If they block linking from other sites, playback will stop
  working, because this site depends entirely on their servers.
