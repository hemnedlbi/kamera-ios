# camera.4chra.com — server routes

What the website and the apps call on the server (from `public/app.js`, `public/admin.js` and the apps).
The Pages Functions source behind `/api` could not be downloaded from Cloudflare; this is what they do.

| Route | Served by | Used by | What it does |
|---|---|---|---|
| `GET /cameras.json` | Worker camera-admin (D1 `cameras`) | site, iPhone and Android apps | Official camera list (OpenStreetMap, checked and corrected) |
| `GET /api/cameras` | Pages Functions (D1 `reports`) | site, apps | Approved cameras added by users |
| `POST /api/reports` | Pages Functions | site (add camera) | A user reports a new camera: `{lat, lon, speed, note}` → waits for review |
| `GET /api/admin/status` | Pages Functions | /admin | Whether an admin PIN has been set |
| `POST /api/admin/setup` | Pages Functions | /admin | Set the admin PIN the first time (`{pin}`) |
| `GET /api/admin/reports?status=…` | Pages Functions | /admin | List reports (header `x-admin-pin`) |
| `POST /api/admin/review` | Pages Functions | /admin | Approve / reject a report (`{id, action, speed, …}`) |
| `/api/admin/reports*` (not GET) | Worker camera-admin | /admin | Delete: keeps a copy in `deleted_reports` first |
| `/admin/cameras`, `/api/admin/cameras*` | Worker camera-admin | camera editor | Move / add / delete cameras in D1 |

The admin PIN lives in the D1 database (`camera-db`), not in any file here.
