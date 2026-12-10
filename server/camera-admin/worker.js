/*
 کامێرا — camera editor (Cloudflare Worker "camera-admin")
 Design & Development Hemn A.Muhammad

 Runs on routes of camera.4chra.com in front of the Pages site (camera-4chra):
   GET  /cameras.json           official camera list, now read from D1 (table "cameras")
   GET  /admin/cameras          map editor: move (drag), delete / restore, speed, add, mark checked
   GET  /api/admin/cameras      all cameras for the editor (admin only)
   POST /api/admin/cameras      { action, id, ... } changes (admin only)
   GET  /admin                  the Pages site's reports page with the admin menu (reports, cameras,
                                news) added, so the pages open in the same tab without a second login
   *    /api/admin/reports*     passed to the Pages site, but a copy of every report it
   POST /api/admin/review       deletes is kept first (table "deleted_reports"), so a
                                deleted camera can be brought back in the editor
                                (/admin's own "سڕینەوە" button calls /api/admin/review)
   GET  /admin/notify           send news to every TCK user (push notification + in-app)
   GET  /api/admin/notify       sent news with their results (admin only)
   POST /api/admin/notify       { title, body } → saved in D1 "notices" and sent as a push
                                notification to the Firebase topic "all" (admin only)
   GET  /api/notices            the newest news (public): the apps show the newest unseen
                                one when they have internet, so nobody misses it

 Push needs the Worker secret FCM_SERVICE_ACCOUNT: the JSON key of a Firebase service account
 (Firebase console → Project settings → Service accounts → Generate new private key).
 Without it the news is still saved and shown in the apps, but no push is sent.

 The admin password is the same one as /admin: it is checked by asking the Pages site
 (camera-4chra.pages.dev/api/admin/reports) with the same x-admin-pin header, so no
 password or hash is stored here.
 On first use the "cameras" table is filled from the Pages site's static cameras.json.
 Community cameras (approved reports) can be moved or removed here too.
*/

const PAGES = 'https://camera-4chra.pages.dev';
const SPEEDS = [40, 50, 60, 70, 80, 90, 100, 110, 120];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/cameras.json' && req.method === 'GET') return camerasJson(env);
      if (url.pathname === '/admin/cameras' || url.pathname === '/admin/cameras/') return html(EDITOR);
      if (url.pathname === '/admin/notify' || url.pathname === '/admin/notify/') return html(NOTIFY);
      if (url.pathname === '/api/notices' && req.method === 'GET') return notices(env);
      if (url.pathname === '/api/admin/notify') {
        if (!(await isAdmin(req))) return json({ error: 'auth' }, 401);
        await ensureNotices(env);
        if (req.method === 'GET') return json({ notices: (await env.DB.prepare('SELECT * FROM notices ORDER BY id DESC LIMIT 50').all()).results, push: !!env.FCM_SERVICE_ACCOUNT });
        if (req.method === 'POST') return json(await sendNotice(env, await req.json()));
      }
      if ((url.pathname === '/admin' || url.pathname === '/admin/') && req.method === 'GET') return adminPage(req, url);
      if (url.pathname === '/api/admin/cameras') {
        if (!(await isAdmin(req))) return json({ error: 'auth' }, 401);
        await ensureTable(env);
        if (req.method === 'GET') return json(await listAll(env));
        if (req.method === 'POST') return json(await change(env, await req.json()));
      }
      // the /admin page deletes reports for good: keep a copy of each one first
      if ((url.pathname.startsWith('/api/admin/reports') || url.pathname === '/api/admin/review')
          && req.method !== 'GET' && req.method !== 'HEAD')
        return keepDeletedReports(req, env, url);
      // anything else (style.css, icons, the rest of the site): the Pages site as before
      return fetch(new Request(PAGES + url.pathname + url.search, req));
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};

// ------------------------------------------------------------------ news (push notifications)

let noticesReady = false;
async function ensureNotices(env) {
  if (noticesReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS notices(
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')), push TEXT)`).run();
  noticesReady = true;
}

async function notices(env) {
  await ensureNotices(env);
  const { results } = await env.DB.prepare('SELECT id, title, body, created_at FROM notices ORDER BY id DESC LIMIT 20').all();
  return new Response(JSON.stringify({ notices: results }), {
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' },
  });
}

async function sendNotice(env, b) {
  const title = String(b.title || '').trim().slice(0, 80), body = String(b.body || '').trim().slice(0, 600);
  if (!title) return { error: 'title' };
  const row = await env.DB.prepare('INSERT INTO notices(title, body) VALUES (?, ?) RETURNING id, created_at').bind(title, body).first();
  let push = 'no FCM_SERVICE_ACCOUNT secret: shown in the apps only';
  if (env.FCM_SERVICE_ACCOUNT) {
    try { push = await fcmSend(JSON.parse(env.FCM_SERVICE_ACCOUNT), { id: row.id, title, body, created_at: row.created_at }); }
    catch (e) { push = 'error: ' + (e && e.message || e); }
  }
  await env.DB.prepare('UPDATE notices SET push = ? WHERE id = ?').bind(push, row.id).run();
  return { ok: true, id: row.id, push };
}

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let fcmAuth = null; // { token, exp } per isolate
async function fcmAccessToken(sa) {
  if (fcmAuth && fcmAuth.exp > Date.now() + 60000) return fcmAuth.token;
  const now = Math.floor(Date.now() / 1000), enc = new TextEncoder();
  const part = o => b64url(enc.encode(JSON.stringify(o)));
  const unsigned = part({ alg: 'RS256', typ: 'JWT' }) + '.' + part({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  });
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + unsigned + '.' + b64url(sig),
  });
  const d = await r.json();
  if (!d.access_token) throw new Error('google auth: ' + (d.error_description || d.error || r.status));
  fcmAuth = { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
  return fcmAuth.token;
}

/** One push to every phone that subscribed to the topic "all" (the apps do that themselves). */
async function fcmSend(sa, n) {
  const token = await fcmAccessToken(sa);
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ message: {
      topic: 'all',
      notification: { title: n.title, body: n.body },
      data: { id: String(n.id), title: n.title, body: n.body, created_at: String(n.created_at || '') },
      android: { priority: 'high', notification: { sound: 'default' } },
      apns: { payload: { aps: { sound: 'default' } } },
    } }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d.error && d.error.message) || ('FCM ' + r.status));
  return 'sent ' + (d.name || '');
}

// ------------------------------------------------------------------ helpers

function json(d, status = 200) {
  return new Response(JSON.stringify(d), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
function html(s) {
  return new Response(s, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}

const okPins = new Map(); // pin -> time it was confirmed (per isolate, 10 min)
async function isAdmin(req) {
  const pin = req.headers.get('x-admin-pin') || '';
  if (pin.length < 8) return false;
  const t = okPins.get(pin);
  if (t && Date.now() - t < 10 * 60 * 1000) return true;
  const r = await fetch(PAGES + '/api/admin/reports?status=approved', { headers: { 'x-admin-pin': pin } });
  if (r.ok) { okPins.set(pin, Date.now()); return true; }
  return false;
}

let tableReady = false;
async function ensureTable(env) {
  if (tableReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS cameras(
      id TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL, speed INTEGER, dir REAL, area TEXT,
      source TEXT NOT NULL DEFAULT 'osm', active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')), checked_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS camera_log(
      id INTEGER PRIMARY KEY AUTOINCREMENT, cam_id TEXT NOT NULL, action TEXT NOT NULL,
      before TEXT, after TEXT, at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS deleted_reports(
      id INTEGER PRIMARY KEY, row TEXT NOT NULL, deleted_at TEXT NOT NULL DEFAULT (datetime('now')))`),
  ]);
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM cameras').first('n');
  if (!n) {
    // first use: copy the static list that the site has served until now
    const r = await fetch(PAGES + '/cameras.json', { cf: { cacheTtl: 0 } });
    const d = await r.json();
    const list = (d.cameras || []).filter(c => isFinite(c.lat) && isFinite(c.lon));
    const stmts = list.map(c => env.DB.prepare(
      'INSERT OR IGNORE INTO cameras(id, lat, lon, speed, dir, area, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(String(c.id), +c.lat, +c.lon, c.speed ? +c.speed : null, c.dir ?? null, c.area || '', String(c.id).startsWith('n') ? 'osm' : 'admin'));
    for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  }
  tableReady = true;
}

async function camerasJson(env) {
  try {
    await ensureTable(env);
    const { results } = await env.DB.prepare(
      'SELECT id, lat, lon, speed, dir, area FROM cameras WHERE active = 1 ORDER BY id').all();
    const upd = await env.DB.prepare('SELECT MAX(updated_at) AS u FROM cameras').first('u');
    return new Response(JSON.stringify({
      updated: String(upd || '').slice(0, 10),
      source: 'OpenStreetMap (ODbL), checked and corrected by TCK',
      cameras: results.map(c => ({ id: c.id, lat: c.lat, lon: c.lon, speed: c.speed ?? null, dir: c.dir ?? null, area: c.area || '' })),
    }), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', 'access-control-allow-origin': '*' } });
  } catch (e) {
    return fetch(PAGES + '/cameras.json'); // never leave the apps without a list
  }
}

/// The admin menu shared by /admin and /admin/cameras: two halves, the open page in blue.
const NAV_CSS = `
  .anav{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;padding:4px;background:var(--card);border:1px solid var(--line);border-radius:14px}
  .anav a{display:flex;align-items:center;justify-content:center;gap:6px;padding:10px 6px;border-radius:10px;
          color:var(--muted);font-weight:700;font-size:15px;text-decoration:none;white-space:nowrap}
  .anav a.on{background:var(--blue);color:#fff}
  .anav .n{font-size:12px;background:rgba(255,255,255,.22);border-radius:20px;padding:1px 7px}
  .anav .n:empty{display:none}`;

/// The /admin reports page from the Pages site, restyled for phones, with the shared menu
/// at the top of the panel and "چوونەدەرەوە" moved to the bottom. Both pages keep the
/// password in sessionStorage "kc_admin", so the camera map opens without asking again.
/// If anything is unexpected, the page is passed on unchanged.
const ADMIN_CSS = NAV_CSS + `
  .wrap{padding-top:max(14px,env(safe-area-inset-top))}
  h1{font-size:19px;margin:4px 0 12px}
  .anav{margin-bottom:12px}
  .tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:10px}
  .tabs .btn{padding:9px 4px;font-size:14px;white-space:nowrap;border-radius:12px}
  #amap{height:230px}
  .card{border-radius:16px;padding:14px}
  .item{gap:8px}
  .item .meta{flex:1 1 100%;min-width:0}
  .item select{flex:0 0 auto;padding:9px 6px}
  .item .btn{flex:1 1 0;min-width:0;padding:10px 6px;font-size:14px;border-radius:12px}
  #btnOut{display:block;margin:18px auto 0;background:transparent;color:var(--muted);font-size:14px;font-weight:600}`;
const ADMIN_NAV = '<nav class="anav"><a href="/admin" class="on">📋 ڕاپۆرتەکان</a><a href="/admin/cameras">🗺 کامێراکان</a><a href="/admin/notify">📣 ئاگاداری</a></nav>';
async function adminPage(req, url) {
  const h = new Headers(req.headers);
  h.delete('if-none-match'); h.delete('if-modified-since'); // always get the full page, never a 304 of the old copy
  const res = await fetch(PAGES + url.pathname + url.search, { headers: h, redirect: 'manual' });
  if (res.status !== 200 || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  const out = new HTMLRewriter()
    .on('head', { element(e) { e.append('<style>' + ADMIN_CSS + '</style>', { html: true }); } })
    .on('#btnOut', { element(e) { e.remove(); } })
    .on('#panel', { element(e) {
      e.prepend(ADMIN_NAV, { html: true });
      e.append('<button class="btn" id="btnOut">چوونەدەرەوە</button>', { html: true });
    } })
    .transform(res);
  const r = new Response(out.body, out);
  r.headers.delete('etag');
  r.headers.set('cache-control', 'no-store');
  return r;
}

/// Forward a change from the /admin page to the Pages site, and save every report row
/// that disappears because of it, so it can be restored later.
async function keepDeletedReports(req, env, url) {
  let before = null;
  try {
    await ensureTable(env);
    before = (await env.DB.prepare('SELECT * FROM reports').all()).results;
  } catch (e) { /* never block the admin page */ }
  const res = await fetch(new Request(PAGES + url.pathname + url.search, req));
  if (res.ok && before) {
    try {
      const { results: after } = await env.DB.prepare('SELECT id FROM reports').all();
      const still = new Set(after.map(r => r.id));
      const gone = before.filter(r => !still.has(r.id));
      for (const r of gone) {
        await env.DB.prepare('INSERT OR REPLACE INTO deleted_reports(id, row) VALUES (?, ?)').bind(r.id, JSON.stringify(r)).run();
        await log(env, 'c' + r.id, 'delete', r, null);
      }
    } catch (e) { /* never block the admin page */ }
  }
  return res;
}

async function listAll(env) {
  const { results: cams } = await env.DB.prepare(
    'SELECT id, lat, lon, speed, area, source, active, updated_at, checked_at FROM cameras').all();
  // approved = on the map; rejected (removed in this editor) and deleted (removed on /admin) = can be restored
  const { results: reps } = await env.DB.prepare(
    "SELECT id, lat, lon, speed, note, status, created_at, reviewed_at FROM reports WHERE status IN ('approved', 'rejected')").all();
  const { results: gone } = await env.DB.prepare('SELECT row FROM deleted_reports').all();
  const seen = new Set(reps.map(r => r.id));
  const del = gone.map(g => JSON.parse(g.row)).filter(r => !seen.has(r.id));
  return {
    cameras: cams,
    community: reps.concat(del).map(r => ({ id: 'c' + r.id, lat: r.lat, lon: r.lon, speed: r.speed, area: r.note || '',
      source: 'community', active: r.status === 'approved' && seen.has(r.id) ? 1 : 0,
      updated_at: r.reviewed_at || r.created_at, checked_at: null })),
  };
}

function cleanSpeed(v) {
  if (v === null || v === '' || v === undefined) return null;
  const n = +v; return SPEEDS.includes(n) ? n : null;
}
function cleanLatLon(lat, lon) {
  lat = +lat; lon = +lon;
  if (!isFinite(lat) || !isFinite(lon) || lat < 29 || lat > 38.5 || lon < 38 || lon > 49) throw new Error('شوێنەکە دروست نییە');
  return [Math.round(lat * 1e7) / 1e7, Math.round(lon * 1e7) / 1e7];
}

async function log(env, id, action, before, after) {
  await env.DB.prepare('INSERT INTO camera_log(cam_id, action, before, after) VALUES (?, ?, ?, ?)')
    .bind(id, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null).run();
}

async function change(env, b) {
  const action = String(b.action || '');
  const id = String(b.id || '');

  // community cameras live in the "reports" table of the Pages site
  if (id.startsWith('c')) {
    const rid = +id.slice(1);
    let row = await env.DB.prepare('SELECT * FROM reports WHERE id = ?').bind(rid).first();
    if (!row && action === 'restore') {
      // deleted on /admin: put the saved copy back into the reports table
      const g = await env.DB.prepare('SELECT row FROM deleted_reports WHERE id = ?').bind(rid).first('row');
      if (!g) throw new Error('نەدۆزرایەوە');
      const r = JSON.parse(g);
      await env.DB.prepare(`INSERT INTO reports(id, lat, lon, speed, note, status, ip, created_at, reviewed_at)
        VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, datetime('now'))`)
        .bind(r.id, r.lat, r.lon, r.speed ?? null, r.note ?? null, r.ip ?? null, r.created_at || null).run();
      await env.DB.prepare('DELETE FROM deleted_reports WHERE id = ?').bind(rid).run();
      await log(env, id, 'restore', null, r);
      return { ok: true };
    }
    if (!row) throw new Error('نەدۆزرایەوە');
    if (action === 'move') {
      const [lat, lon] = cleanLatLon(b.lat, b.lon);
      await env.DB.prepare('UPDATE reports SET lat = ?, lon = ? WHERE id = ?').bind(lat, lon, rid).run();
      await log(env, id, 'move', { lat: row.lat, lon: row.lon }, { lat, lon });
    } else if (action === 'speed') {
      const sp = cleanSpeed(b.speed);
      await env.DB.prepare('UPDATE reports SET speed = ? WHERE id = ?').bind(sp, rid).run();
      await log(env, id, 'speed', { speed: row.speed }, { speed: sp });
    } else if (action === 'delete') {
      await env.DB.prepare("UPDATE reports SET status = 'rejected', reviewed_at = datetime('now') WHERE id = ?").bind(rid).run();
      await log(env, id, 'delete', row, null);
    } else if (action === 'restore') {
      await env.DB.prepare("UPDATE reports SET status = 'approved', reviewed_at = datetime('now') WHERE id = ?").bind(rid).run();
      await log(env, id, 'restore', null, row);
    } else throw new Error('کارێکی نەناسراو');
    return { ok: true };
  }

  if (action === 'add') {
    const [lat, lon] = cleanLatLon(b.lat, b.lon);
    const nid = 'm' + Date.now().toString(36);
    const sp = cleanSpeed(b.speed);
    await env.DB.prepare("INSERT INTO cameras(id, lat, lon, speed, area, source, checked_at) VALUES (?, ?, ?, ?, ?, 'admin', datetime('now'))")
      .bind(nid, lat, lon, sp, String(b.area || '').slice(0, 80)).run();
    await log(env, nid, 'add', null, { lat, lon, speed: sp });
    return { ok: true, id: nid };
  }

  const row = await env.DB.prepare('SELECT * FROM cameras WHERE id = ?').bind(id).first();
  if (!row) throw new Error('نەدۆزرایەوە');
  if (action === 'move') {
    const [lat, lon] = cleanLatLon(b.lat, b.lon);
    await env.DB.prepare("UPDATE cameras SET lat = ?, lon = ?, updated_at = datetime('now'), checked_at = datetime('now') WHERE id = ?").bind(lat, lon, id).run();
    await log(env, id, 'move', { lat: row.lat, lon: row.lon }, { lat, lon });
  } else if (action === 'speed') {
    const sp = cleanSpeed(b.speed);
    await env.DB.prepare("UPDATE cameras SET speed = ?, updated_at = datetime('now') WHERE id = ?").bind(sp, id).run();
    await log(env, id, 'speed', { speed: row.speed }, { speed: sp });
  } else if (action === 'delete') {
    await env.DB.prepare("UPDATE cameras SET active = 0, updated_at = datetime('now') WHERE id = ?").bind(id).run();
    await log(env, id, 'delete', row, null);
  } else if (action === 'restore') {
    await env.DB.prepare("UPDATE cameras SET active = 1, updated_at = datetime('now') WHERE id = ?").bind(id).run();
    await log(env, id, 'restore', null, row);
  } else if (action === 'checked') {
    await env.DB.prepare("UPDATE cameras SET checked_at = datetime('now') WHERE id = ?").bind(id).run();
    await log(env, id, 'checked', null, null);
  } else throw new Error('کارێکی نەناسراو');
  return { ok: true };
}

// ------------------------------------------------------------------ the editor page

const EDITOR = String.raw`<!doctype html>
<html lang="ckb" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0b1630">
<meta name="robots" content="noindex">
<title>دەستکاریی کامێراکان</title>
<link rel="icon" href="/icons/icon-192.png">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<link rel="stylesheet" href="/style.css?v=5">
<style>
  html,body{height:100%;margin:0;overflow:hidden}
  #top{position:fixed;inset:0 0 auto 0;z-index:1000;display:flex;flex-direction:column;gap:8px;
       padding:10px 12px;padding-top:max(10px,env(safe-area-inset-top));background:var(--glass-strong);
       backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-bottom:1px solid var(--line);box-shadow:var(--shadow)}
  #top[hidden],#legend[hidden]{display:none}
  #top>*{width:100%;max-width:640px;margin:0 auto}
  ${NAV_CSS}
  .tools{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
  .tool{display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 2px 7px;border-radius:12px;
        border:1px solid var(--line);background:var(--card);color:var(--text);cursor:pointer;font-weight:700}
  .tool b{font-size:18px;line-height:1.1}
  .tool span{font-size:12px;white-space:nowrap}
  .tool.add{background:var(--green);border-color:var(--green);color:#fff}
  .tool.on{background:var(--blue);border-color:var(--blue);color:#fff}
  #legend{position:fixed;z-index:900;left:10px;right:10px;bottom:calc(22px + env(safe-area-inset-bottom));max-width:520px;margin:0 auto;
          display:flex;flex-wrap:wrap;justify-content:center;gap:4px 12px;padding:8px 12px;border-radius:14px;
          background:var(--glass-strong);border:1px solid var(--line);box-shadow:var(--shadow);font-size:12px;color:var(--muted)}
  #legend i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-inline-end:5px;vertical-align:-1px}
  #legend i.dash{background:transparent;border:2px dashed var(--muted)}
  #legend .credit{flex-basis:100%;text-align:center;direction:ltr;font-size:10px;opacity:.7}
  .btn{border:1px solid var(--line);border-radius:10px;padding:9px 12px;font-weight:700;cursor:pointer;color:#fff;background:var(--navy);font-size:14px}
  .btn.green{background:var(--green);border-color:var(--green)}
  .btn.red{background:var(--red);border-color:var(--red)}
  .btn.on{outline:2px solid #fff}
  #emap{position:fixed;inset:0;top:var(--top,60px)}
  #login{position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center;background:var(--navy);padding:16px}
  #login .card{background:var(--navy2);border:1px solid var(--line);border-radius:14px;padding:18px;max-width:380px;width:100%}
  #login input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid var(--line);background:var(--navy);color:var(--text);font-size:16px;direction:ltr}
  .err{color:#ff8a80;min-height:1.4em;margin-top:8px}
  .pop{min-width:210px;line-height:1.7;font-size:14px;direction:rtl;text-align:right}
  .pop b{font-size:15px}
  .pop select{font-size:15px;padding:4px 6px;border-radius:8px}
  .pop .row{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
  .pop .row button{border:0;border-radius:8px;padding:8px 10px;font-weight:700;cursor:pointer;color:#fff;font-size:13px}
  .b-g{background:#16a34a}.b-r{background:#dc2626}.b-n{background:#334155}.b-b{background:#2563eb}
  .cam{width:26px;height:26px;border-radius:50%;border:3px solid #fff;box-shadow:0 1px 4px #0008;display:flex;align-items:center;justify-content:center;font:700 10px/1 sans-serif;color:#fff}
  .cam.osm{background:#2563eb}.cam.admin{background:#16a34a}.cam.community{background:#f59e0b}.cam.off{background:#6b7280;opacity:.65}
  .cam.unchecked{border-style:dashed}
  .cam.drag{background:#dc2626;transform:scale(1.25)}
  #hint{position:fixed;z-index:1000;left:12px;right:12px;bottom:calc(92px + env(safe-area-inset-bottom));background:#000c;color:#fff;
        border-radius:12px;padding:10px 12px;font-size:14px;text-align:center}
</style>
</head>
<body>
<div id="login" hidden><div class="card">
  <h2 style="margin:0 0 10px;font-size:19px">📷 دەستکاریی کامێراکان</h2>
  <p>وشەی نهێنیی ئەدمین بنووسە (هەمان وشەی پەڕەی /admin)</p>
  <input type="password" id="pin" autocomplete="current-password" placeholder="••••••••">
  <div style="margin-top:12px"><button class="btn green" id="btnLogin">چوونەژوورەوە</button></div>
  <div class="err" id="loginErr"></div>
</div></div>

<div id="top" hidden>
  <nav class="anav"><a href="/admin">📋 ڕاپۆرتەکان</a><a href="/admin/cameras" class="on">🗺 کامێراکان <span class="n" id="nOn"></span></a><a href="/admin/notify">📣 ئاگاداری</a></nav>
  <div class="tools">
    <button class="tool add" id="btnAdd"><b>＋</b><span>زیادکردن</span></button>
    <button class="tool" id="btnMe"><b>📍</b><span>شوێنی من</span></button>
    <button class="tool" id="btnSat"><b>🛰️</b><span>مانگی دەستکرد</span></button>
    <button class="tool" id="btnOff"><b>🗑️</b><span>سڕاوەکان <span id="nOff"></span></span></button>
  </div>
</div>
<div id="legend" hidden>
  <span><i style="background:#2563eb"></i>OSM</span><span><i style="background:#16a34a"></i>هی تۆ</span><span><i style="background:#f59e0b"></i>بەکارهێنەر</span><span><i style="background:#6b7280"></i>سڕاوە</span><span><i class="dash"></i>نەپشکنراوە</span>
  <div class="credit">Design &amp; Development Hemn A.Muhammad</div>
</div>
<div id="emap"></div>
<div id="hint" hidden></div>
<div class="toast" id="toast" hidden></div>

<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
'use strict';
const $ = id => document.getElementById(id);
let pin = sessionStorage.getItem('kc_admin') || '';
let map, layer, street, sat, satOn = false, showOff = false, adding = false, dragging = null, data = { cameras: [], community: [] };
const SPEEDS = ['', 40, 50, 60, 70, 80, 90, 100, 110, 120];
const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2600); }
function hint(m) { $('hint').textContent = m || ''; $('hint').hidden = !m; }

async function call(method, body) {
  const r = await fetch('/api/admin/cameras', { method, headers: { 'content-type': 'application/json', 'x-admin-pin': pin }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { logout(); throw new Error('auth'); }
  if (!r.ok) throw new Error(d.error || r.status);
  return d;
}

function logout() { pin = ''; sessionStorage.removeItem('kc_admin'); $('top').hidden = true; $('legend').hidden = true; $('login').hidden = false; }
$('btnLogin').onclick = async () => {
  const v = $('pin').value; if (v.length < 8) { $('loginErr').textContent = 'لانیکەم ٨ پیت'; return; }
  pin = v; $('loginErr').textContent = '';
  try { await start(); sessionStorage.setItem('kc_admin', pin); } catch (e) { $('loginErr').textContent = e.message === 'auth' ? 'وشەی نهێنی هەڵەیە' : 'هەڵە: ' + e.message; }
};
$('pin').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnLogin').click(); });

async function start() {
  data = await call('GET');
  $('login').hidden = true; $('top').hidden = false; $('legend').hidden = false;
  document.documentElement.style.setProperty('--top', $('top').offsetHeight + 'px');
  if (!map) initMap();
  draw(true);
}

function initMap() {
  map = L.map('emap', { zoomControl: true }).setView([36.19, 44.01], 10);
  street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri' });
  layer = L.layerGroup().addTo(map);
  map.on('click', e => { if (adding) addAt(e.latlng); });
  setTimeout(() => map.invalidateSize(), 200);
  window.addEventListener('resize', () => { document.documentElement.style.setProperty('--top', $('top').offsetHeight + 'px'); map.invalidateSize(); });
}

function all() { return data.cameras.concat(data.community); }

function icon(c, extra) {
  const cls = ['cam', c.active ? c.source : 'off', c.source !== 'community' && !c.checked_at ? 'unchecked' : '', extra || ''].join(' ');
  return L.divIcon({ className: '', html: '<div class="' + cls + '">' + (c.speed || '') + '</div>', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -14] });
}

function draw(fit) {
  layer.clearLayers();
  const shown = all().filter(c => c.active || showOff);
  const on = all().filter(c => c.active).length;
  $('nOn').textContent = on;
  $('nOff').textContent = all().length - on ? '(' + (all().length - on) + ')' : '';
  for (const c of shown) {
    const m = L.marker([c.lat, c.lon], { icon: icon(c), draggable: false, autoPan: true });
    m.cam = c;
    m.bindPopup(() => popup(c), { maxWidth: 280 });
    m.on('dragend', () => { const p = m.getLatLng(); askMove(m, p); });
    m.addTo(layer);
  }
  if (fit && shown.length) map.fitBounds(shown.map(c => [c.lat, c.lon]), { padding: [30, 30], maxZoom: 14 });
}

function popup(c) {
  const src = { osm: 'OpenStreetMap', admin: 'هی تۆ', community: 'بەکارهێنەر' }[c.source] || c.source;
  const el = document.createElement('div'); el.className = 'pop';
  el.innerHTML = '<b>' + esc(c.area || 'کامێرا') + '</b><br>' +
    '<span class="muted">' + esc(src) + ' · ' + esc(c.id) + (c.checked_at ? ' · پشکنراوە ' + esc(String(c.checked_at).slice(0, 10)) : ' · نەپشکنراوە') + '</span><br>' +
    'سنووری خێرایی: <select data-sp>' + SPEEDS.map(s => '<option value="' + s + '"' + (String(s) === String(c.speed ?? '') ? ' selected' : '') + '>' + (s || 'نەزانراو') + '</option>').join('') + '</select>' +
    '<div class="row">' +
      (c.active ? '<button class="b-b" data-a="drag">✋ جوڵاندن</button>' : '') +
      (c.active && c.source !== 'community' ? '<button class="b-g" data-a="checked">✓ ڕاستە</button>' : '') +
      (c.active ? '<button class="b-r" data-a="delete">🗑 سڕینەوە</button>' : '<button class="b-g" data-a="restore">↩ گەڕاندنەوە</button>') +
      '<a class="b-n" style="padding:8px 10px;border-radius:8px;color:#fff;text-decoration:none;font-size:13px" target="_blank" rel="noopener" href="https://maps.google.com/?q=' + c.lat + ',' + c.lon + '">Google Maps</a>' +
    '</div>';
  el.querySelector('[data-sp]').onchange = async e => {
    try { await call('POST', { action: 'speed', id: c.id, speed: e.target.value }); c.speed = e.target.value ? +e.target.value : null; toast('سنوورەکە پاشەکەوت کرا'); draw(); }
    catch (err) { toast('هەڵە: ' + err.message); }
  };
  el.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    if (a === 'drag') return startDrag(c);
    if (a === 'delete' && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'دڵنیایت؟'; return; }
    try {
      await call('POST', { action: a, id: c.id });
      if (a === 'delete') c.active = 0;
      if (a === 'restore') c.active = 1;
      if (a === 'checked') c.checked_at = new Date().toISOString();
      map.closePopup(); draw(); toast({ delete: 'سڕایەوە', restore: 'گەڕایەوە', checked: 'وەک ڕاست نیشان کرا ✓' }[a]);
    } catch (err) { toast('هەڵە: ' + err.message); }
  });
  return el;
}

function startDrag(c) {
  map.closePopup();
  layer.eachLayer(m => { if (m.cam === c) { dragging = m; m.dragging.enable(); m.setIcon(icon(c, 'drag')); map.panTo(m.getLatLng()); } });
  hint('کامێرا سوورەکە ڕابکێشە بۆ شوێنە ڕاستەکەی و بەری بدە');
}

async function askMove(m, p) {
  const c = m.cam;
  m.dragging.disable(); dragging = null; hint('');
  if (!confirm('کامێراکە بگوازرێتەوە بۆ ئەم شوێنە نوێیە؟')) { m.setLatLng([c.lat, c.lon]); m.setIcon(icon(c)); return; }
  try {
    await call('POST', { action: 'move', id: c.id, lat: p.lat, lon: p.lng });
    c.lat = p.lat; c.lon = p.lng; c.checked_at = new Date().toISOString();
    m.setIcon(icon(c)); toast('گوازرایەوە ✓');
  } catch (err) { m.setLatLng([c.lat, c.lon]); m.setIcon(icon(c)); toast('هەڵە: ' + err.message); }
}

$('btnAdd').onclick = () => {
  adding = !adding; $('btnAdd').classList.toggle('on', adding);
  hint(adding ? 'لەسەر نەخشەکە دەست لە شوێنی کامێراکە بدە' : '');
};
async function addAt(ll) {
  adding = false; $('btnAdd').classList.remove('on'); hint('');
  const sp = prompt('سنووری خێرایی (km/h) — بۆ نەزانراو بەتاڵی بهێڵەوە', '');
  if (sp === null) return;
  const area = prompt('ناوی شوێنەکە (بۆ نموونە: هەولێر / شەقامی ١٢٠ مەتری)', '') || '';
  try {
    const d = await call('POST', { action: 'add', lat: ll.lat, lon: ll.lng, speed: sp.trim(), area });
    data.cameras.push({ id: d.id, lat: ll.lat, lon: ll.lng, speed: SPEEDS.includes(+sp) ? +sp : null, area, source: 'admin', active: 1, checked_at: new Date().toISOString() });
    draw(); toast('کامێرا زیاد کرا ✓');
  } catch (err) { toast('هەڵە: ' + err.message); }
}

$('btnMe').onclick = () => {
  if (!navigator.geolocation) return toast('GPS نییە');
  navigator.geolocation.getCurrentPosition(p => {
    const ll = [p.coords.latitude, p.coords.longitude];
    map.setView(ll, 17);
    L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: '#2563eb', fillOpacity: 1 }).addTo(map);
    if (adding) addAt({ lat: ll[0], lng: ll[1] });
  }, () => toast('شوێنەکەت نەدۆزرایەوە'), { enableHighAccuracy: true, timeout: 12000 });
};
$('btnSat').onclick = () => {
  satOn = !satOn; $('btnSat').classList.toggle('on', satOn);
  if (satOn) { map.removeLayer(street); sat.addTo(map); } else { map.removeLayer(sat); street.addTo(map); }
};
$('btnOff').onclick = () => { showOff = !showOff; $('btnOff').classList.toggle('on', showOff); draw(); };

if (pin) start().catch(() => { $('login').hidden = false; }); else { $('login').hidden = false; $('pin').focus(); }
</script>
</body>
</html>`;

// ------------------------------------------------------------------ /admin/notify page

const NOTIFY = String.raw`<!doctype html>
<html lang="ckb" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<title>ناردنی ئاگاداری — TCK</title>
<style>
:root{color-scheme:dark;--bg:#0a1124;--card:#121c36;--line:rgba(255,255,255,.1);--text:#e8eefc;--muted:#9fb0d0;--blue:#2f80ff;--green:#16a34a;--red:#e11d48}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:"Sarkar Aljazeera","Segoe UI",Tahoma,sans-serif;line-height:1.7}
main{max-width:620px;margin:0 auto;padding:20px 16px 60px}
h1{font-size:21px;margin:6px 0 2px}p.sub{margin:0 0 18px;color:var(--muted);font-size:14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:16px}
label{display:block;font-size:14px;color:var(--muted);margin:0 0 6px}
input,textarea{width:100%;font:inherit;font-size:16px;color:var(--text);background:#0b142b;border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-bottom:12px}
textarea{min-height:120px;resize:vertical}
button{font:inherit;font-size:16px;border:0;border-radius:12px;padding:11px 20px;background:var(--blue);color:#fff;cursor:pointer}
button:disabled{opacity:.5}
.row{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.count{font-size:12px;color:var(--muted)}
.err{color:#fda4af;font-size:14px;min-height:1.4em}
.warn{background:rgba(245,158,11,.12);border-color:rgba(245,158,11,.35);color:#fcd34d;font-size:14px}
.preview{background:#e9edf5;color:#111;border-radius:14px;padding:10px 12px;font-family:-apple-system,"Segoe UI",sans-serif;font-size:14px;direction:rtl}
.preview b{display:block}.preview small{color:#555}
ul{list-style:none;margin:0;padding:0}
li{border-top:1px solid var(--line);padding:10px 0}li:first-child{border-top:0}
li b{display:block}li .meta{font-size:12px;color:var(--muted);direction:ltr;text-align:right}
li .ok{color:#86efac}li .bad{color:#fda4af}
.toast{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:#111a33;border:1px solid var(--line);padding:10px 18px;border-radius:12px}
.credit{color:#5d6d8f;font-size:11px;text-align:center;margin-top:30px}
.anav{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;padding:4px;background:var(--card);border:1px solid var(--line);border-radius:14px;margin-bottom:16px}
.anav a{display:flex;align-items:center;justify-content:center;padding:10px 6px;border-radius:10px;color:var(--muted);font-weight:700;font-size:15px;text-decoration:none;white-space:nowrap}
.anav a.on{background:var(--blue);color:#fff}
#btnSend.arm{background:#f59e0b;color:#111}
</style></head><body><main>
<nav class="anav"><a href="/admin">📋 ڕاپۆرتەکان</a><a href="/admin/cameras">🗺 کامێراکان</a><a href="/admin/notify" class="on">📣 ئاگاداری</a></nav>
<h1>ناردنی ئاگاداری بۆ بەکارهێنەرانی TCK</h1>
<p class="sub">وەک ئاگاداری (push) دەگاتە هەموو مۆبایلەکان، و لە ناو ئەپەکەشدا دەردەکەوێت.</p>

<div class="card" id="login">
  <label for="pin">وشەی نهێنیی بەڕێوەبردن (هەمان هی /admin)</label>
  <input type="password" id="pin" autocomplete="current-password">
  <div class="row"><button id="btnLogin">چوونەژوورەوە</button><span class="err" id="loginErr"></span></div>
</div>

<div id="app" hidden>
  <div class="card warn" id="noPush" hidden>Firebase هێشتا نەبەستراوە: ئاگادارییەکە پاشەکەوت دەکرێت و لە ناو ئەپەکەدا دەردەکەوێت، بەڵام وەک push نانێردرێت.</div>
  <div class="card">
    <label for="title">سەردێڕ</label>
    <input id="title" maxlength="80" placeholder="بۆ نموونە: کامێرای نوێ لە ڕێگای هەولێر–شەقڵاوە">
    <label for="body">دەق</label>
    <textarea id="body" maxlength="600" placeholder="ئەوەی دەتەوێت بەکارهێنەران بیزانن"></textarea>
    <p class="count" id="count">0 / 600</p>
    <label>پێشبینین</label>
    <div class="preview"><b id="pvT">سەردێڕ</b><span id="pvB"></span><br><small>TCK · ئێستا</small></div>
    <div class="row" style="margin-top:14px"><button id="btnSend">ناردن بۆ هەمووان</button><span class="err" id="sendErr"></span></div>
  </div>
  <div class="card"><label>ئاگادارییە نێردراوەکان</label><ul id="list"></ul></div>
</div>
<div class="toast" id="toast" hidden></div>
<p class="credit">Design &amp; Development Hemn A.Muhammad</p>
</main>
<script>
const $ = id => document.getElementById(id);
let pin = sessionStorage.getItem('kc_admin') || '';
const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3000); }
async function call(method, body) {
  const r = await fetch('/api/admin/notify', { method, headers: { 'content-type': 'application/json', 'x-admin-pin': pin }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { pin = ''; sessionStorage.removeItem('kc_admin'); $('app').hidden = true; $('login').hidden = false; throw new Error('auth'); }
  if (!r.ok || d.error) throw new Error(d.error || r.status);
  return d;
}
function draw(d) {
  $('noPush').hidden = !!d.push;
  $('list').innerHTML = d.notices.length ? d.notices.map(n => '<li><b>' + esc(n.title) + '</b>' + esc(n.body) +
    '<div class="meta">' + esc(n.created_at) + ' UTC · <span class="' + (/^sent/.test(n.push || '') ? 'ok' : 'bad') + '">' + esc(n.push || '') + '</span></div></li>').join('')
    : '<li class="meta">هێشتا هیچ نەنێردراوە</li>';
}
async function start() { draw(await call('GET')); $('login').hidden = true; $('app').hidden = false; }
$('btnLogin').onclick = async () => {
  const v = $('pin').value; if (v.length < 8) { $('loginErr').textContent = 'لانیکەم ٨ پیت'; return; }
  pin = v; $('loginErr').textContent = '';
  try { await start(); sessionStorage.setItem('kc_admin', pin); } catch (e) { $('loginErr').textContent = e.message === 'auth' ? 'وشەی نهێنی هەڵەیە' : 'هەڵە: ' + e.message; }
};
$('pin').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnLogin').click(); });
function pv() { $('pvT').textContent = $('title').value || 'سەردێڕ'; $('pvB').textContent = $('body').value; $('count').textContent = $('body').value.length + ' / 600'; }
$('title').oninput = pv; $('body').oninput = pv;
let sendArmed = false;
function disarm() { clearTimeout(disarm.t); sendArmed = false; $('btnSend').textContent = 'ناردن بۆ هەمووان'; $('btnSend').classList.remove('arm'); }
$('btnSend').onclick = async () => {
  const title = $('title').value.trim(), body = $('body').value.trim();
  if (!title) { $('sendErr').textContent = 'سەردێڕ بنووسە'; return; }
  // No confirm() dialog: some browsers (and in-app browsers) cancel it on their own. Tap twice instead.
  if (!sendArmed) {
    sendArmed = true; $('btnSend').textContent = 'دڵنیایت؟ دووبارە دابگرە بۆ ناردن'; $('btnSend').classList.add('arm');
    clearTimeout(disarm.t); disarm.t = setTimeout(disarm, 6000); return;
  }
  disarm();
  $('btnSend').disabled = true; $('sendErr').textContent = '';
  try {
    const r = await call('POST', { title, body });
    toast(/^sent/.test(r.push) ? 'نێردرا بۆ هەمووان ✓' : 'پاشەکەوت کرا — لە ناو ئەپەکەدا دەردەکەوێت');
    $('title').value = ''; $('body').value = ''; pv(); draw(await call('GET'));
  } catch (e) { if (e.message !== 'auth') $('sendErr').textContent = 'نەنێردرا: ' + e.message; }
  $('btnSend').disabled = false;
};
if (pin) start().catch(() => {});
</script></body></html>`;
