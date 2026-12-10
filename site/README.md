# camera.4chra.com — copy of the website

The TCK website (the map, settings and alerts the apps show) runs on Cloudflare Pages,
project **camera-4chra** (Cloudflare account hemn.edlbi2014). It was uploaded straight to
Cloudflare, so until 10 Dec 2026 its files existed nowhere else.

- `public/` — the live site's files, copied by `.github/workflows/site-backup.yml`
  (every Monday, or by hand: Actions → "Back up the website" → Run workflow).
- `FILES.txt` — the list of copied files with size and checksum.

## Not in this folder

- **Pages Functions** (the `/api/...` routes and the D1 database binding `DB` → `camera-db`):
  Cloudflare does not let anyone download a Functions bundle, so their source is not here.
  See `API.md` for what each route does.
- `/cameras.json`, `/admin/cameras` and `/api/admin/...` are served by the Worker **camera-admin**,
  whose source is `server/camera-admin/worker.js` in this repo.

## The apps have their own copy

Since 10 Dec 2026 the iPhone and Android apps no longer open camera.4chra.com: `www/` holds a
copy of the page (index.html, app.js, style.css, fonts, icons, Leaflet) built into the app so it
works without internet. `www/app.js` differs from the website's: server calls go to
https://camera.4chra.com through native HTTP, camera lists, map tiles and offline reports are kept
on the phone and synced when the internet is back, and it shows news from TCK (push).
A change to the website's page must be made in `www/` too, and the apps rebuilt.

## Changing the website

Do **not** deploy `public/` on its own with `wrangler pages deploy`: a new deployment without
the Functions would switch off `/api` (camera reports, admin). Change the files here, then
upload them together with the Functions, or rewrite the Functions into `site/functions/` first.

Design & Development Hemn A.Muhammad
