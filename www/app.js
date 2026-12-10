/* کامێراکانی هاتووچۆ — Design & Development Hemn A.Muhammad
   App copy of camera.4chra.com/app.js, built into the iPhone and Android apps so they work
   without internet. Differences from the website: server calls go to https://camera.4chra.com
   through the phone's own HTTP; the camera lists are kept on the phone and refreshed whenever
   there is internet; map tiles are kept on the phone (IndexedDB); camera reports made offline
   are sent later; news from TCK (push notifications + /api/notices). */
'use strict';
const $ = id => document.getElementById(id);
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
const settings = Object.assign({ alertDist: 500, margin: 5, sound: true, vibrate: true, notify: false, theme: 'auto', autoStart: true }, LS.get('kc_settings', {}));
const ARM_KMH = 40; // auto-start: alerts switch on once the car reaches this speed
// Native iPhone app (Capacitor) — background GPS + system notifications
const CAP = window.Capacitor;
const NATIVE = !!(CAP && CAP.isNativePlatform && CAP.isNativePlatform() && CAP.nativeCallback);
let appPaused = false;
document.addEventListener('pause', () => { appPaused = true; });
document.addEventListener('resume', () => { appPaused = false; });
const isHidden = () => document.hidden || appPaused;

/* ---------- Server (the page itself is inside the app) ---------- */
const SITE = 'https://camera.4chra.com';
const API = SITE + '/api';
const UA = 'TCK app (iPhone/Android; https://camera.4chra.com)';
const parseJSON = t => { try { return JSON.parse(t); } catch (e) { return null; } };
/** A server call through the phone's own HTTP (no web origin inside the app). Resolves to
    { ok, status, data }; rejects when there is no connection. */
function net(url, opts = {}) {
  const method = opts.method || 'GET';
  if (NATIVE) {
    return CAP.nativePromise('CapacitorHttp', 'request', {
      url, method, responseType: 'json', connectTimeout: 15000, readTimeout: 15000,
      headers: Object.assign({ 'Accept': 'application/json', 'User-Agent': UA }, opts.data != null ? { 'Content-Type': 'application/json' } : {}),
      data: opts.data
    }).then(r => ({ ok: r.status >= 200 && r.status < 300, status: r.status, data: typeof r.data === 'string' ? parseJSON(r.data) : r.data }));
  }
  return fetch(url, { method, headers: opts.data != null ? { 'content-type': 'application/json' } : undefined, body: opts.data != null ? JSON.stringify(opts.data) : undefined })
    .then(r => r.json().catch(() => null).then(d => ({ ok: r.ok, status: r.status, data: d })));
}
const S = {
  cams: [], userCams: LS.get('kc_user_cams', []), community: LS.get('kc_community', []),
  running: false, watchId: null, natWatch: null, sim: false, simTimer: null, armed: true,
  pos: null, prev: null, heading: null, kmh: 0, lastFix: 0, lastUrgent: 0,
  alerted: new Map(), lastPassed: null, follow: true, wake: null, markers: new Map(),
  zone: null // average-speed zone after passing a camera (point-to-point)
};

/* ---------- Geo ---------- */
const RAD = Math.PI / 180;
function dist(a, b, c, d) {
  const dLat = (c - a) * RAD, dLon = (d - b) * RAD;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * RAD) * Math.cos(c * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(x));
}
function bearing(a, b, c, d) {
  const y = Math.sin((d - b) * RAD) * Math.cos(c * RAD);
  const x = Math.cos(a * RAD) * Math.sin(c * RAD) - Math.sin(a * RAD) * Math.cos(c * RAD) * Math.cos((d - b) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
function angDiff(a, b) { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
function dest(lat, lon, brg, d) {
  const p1 = lat * RAD, l1 = lon * RAD, t = brg * RAD, dl = d / 6371000;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(dl) + Math.cos(p1) * Math.sin(dl) * Math.cos(t));
  const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(dl) * Math.cos(p1), Math.cos(dl) - Math.sin(p1) * Math.sin(p2));
  return [p2 / RAD, l2 / RAD];
}
const fmtDist = d => d >= 1000 ? (d / 1000).toFixed(1) + ' کم' : Math.max(0, Math.round(d / 10) * 10) + ' م';
const esc = s => String(s).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

/* ---------- Sound / vibration / notifications ---------- */
let actx = null;
function ensureAudio() {
  try {
    if (!actx) { actx = new (window.AudioContext || window.webkitAudioContext)(); actx.onstatechange = checkAudioHint; }
    if (actx.state === 'suspended') actx.resume();
  } catch (e) {}
}
function beep(freq = 880, dur = 0.18, when = 0, vol = 0.6) {
  if (!settings.sound || !actx) return;
  const t = actx.currentTime + when, o = actx.createOscillator(), g = actx.createGain();
  o.type = 'square'; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur + 0.02);
}
// iPhone needs one tap before a web page may play sound
function audioReady() { return !!actx && actx.state === 'running'; }
function checkAudioHint() { $('tapSound').hidden = !settings.sound || audioReady() || !(S.running || S.sim); }
document.addEventListener('pointerdown', () => {
  if (audioReady()) return;
  ensureAudio();
  setTimeout(() => { if (audioReady()) beep(880, .08); checkAudioHint(); }, 150);
}, true);
const chimeWarn = () => { beep(880, .22, 0); beep(1175, .3, .28); beep(880, .22, .9); beep(1175, .3, 1.18); };
const chimeUrgent = () => { for (let i = 0; i < 5; i++) beep(1500, .12, i * .16, .8); };
const vib = p => { if (settings.vibrate && navigator.vibrate) navigator.vibrate(p); };
let notifId = 1;
function sysNotify(title, body, kind = 'warn') {
  if (NATIVE) {
    if (!isHidden()) return false; // in the app the beeps + banner are enough
    CAP.nativePromise('LocalNotifications', 'schedule', { notifications: [{ id: notifId++, title, body, sound: kind + '.wav' }] }).catch(() => {});
    return true;
  }
  if (!settings.notify || !('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return false;
  if (navigator.serviceWorker) navigator.serviceWorker.ready
    .then(r => r.showNotification(title, { body, icon: 'icons/icon-192.png', tag: 'kc', renotify: true, vibrate: [300, 100, 300] }))
    .catch(() => {});
  return true;
}
let toastT;
function toast(msg, ms = 3000) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms);
}

/* ---------- Map ---------- */
const map = L.map('map', { zoomControl: false }).setView([36.19, 44.01], 12);
/* Map tiles are kept on the phone (IndexedDB), so places seen before show without internet.
   Inside the app OSM needs our own User-Agent and Referer, so tiles come through native HTTP.
   Tiles older than 30 days are fetched again when there is internet; at most TILE_MAX are kept. */
const OSM = 'https://tile.openstreetmap.org/', TILE_MAX = 2500, TILE_AGE = 30 * 864e5;
let tileDb = null;
function tdb() {
  return tileDb || (tileDb = new Promise((res, rej) => {
    const q = indexedDB.open('kc_tiles', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('t').createIndex('byT', 't');
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  }));
}
const tileGet = k => tdb().then(db => new Promise(res => {
  const r = db.transaction('t').objectStore('t').get(k); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null);
})).catch(() => null);
let tilePuts = 0;
function tilePut(k, d) {
  tdb().then(db => {
    db.transaction('t', 'readwrite').objectStore('t').put({ d, t: Date.now() }, k);
    if (++tilePuts % 100 === 0) trimTiles(db);
  }).catch(() => {});
}
function trimTiles(db) {
  const st = db.transaction('t', 'readwrite').objectStore('t'), c = st.count();
  c.onsuccess = () => {
    let extra = c.result - TILE_MAX;
    if (extra <= 0) return;
    st.index('byT').openCursor().onsuccess = e => { const cur = e.target.result; if (cur && extra-- > 0) { cur.delete(); cur.continue(); } };
  };
}
const blobB64 = b => new Promise(res => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1] || null); f.onerror = () => res(null); f.readAsDataURL(b); });
function loadTile(k) {
  if (NATIVE) return CAP.nativePromise('CapacitorHttp', 'get', { url: OSM + k + '.png', responseType: 'blob', headers: { 'User-Agent': UA, 'Referer': SITE + '/' } })
    .then(r => r && r.status === 200 && r.data ? r.data : null).catch(() => null);
  return fetch(OSM + k + '.png').then(r => r.ok ? r.blob() : null).then(b => b ? blobB64(b) : null).catch(() => null);
}
const KeptTiles = L.TileLayer.extend({
  createTile(c, done) {
    const img = document.createElement('img'); img.alt = ''; img.setAttribute('role', 'presentation');
    const k = c.z + '/' + c.x + '/' + c.y;
    let shown = false;
    const show = d => { shown = true; img.onload = () => done(null, img); img.onerror = () => done(new Error('tile'), img); img.src = 'data:image/png;base64,' + d; };
    tileGet(k).then(v => {
      if (v && v.d) show(v.d);
      if (v && v.d && (Date.now() - v.t < TILE_AGE || navigator.onLine === false)) return;
      return loadTile(k).then(d => {
        if (d) { tilePut(k, d); if (!shown) show(d); }
        else if (!shown) done(new Error('offline'), img);
      });
    }).catch(() => { if (!shown) done(new Error('tile'), img); });
    return img;
  }
});
new KeptTiles('', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
map.on('dragstart', () => { S.follow = false; });

const meIcon = L.divIcon({ className: 'me-ic', html: '<div class="me"><svg viewBox="0 0 40 40"><path d="M20 3 L33 34 L20 27 L7 34 Z"/></svg></div>', iconSize: [40, 40], iconAnchor: [20, 20] });
let meMarker = null;

const allCams = () => S.cams.concat(S.community, S.userCams);
function camIcon(c) {
  const cls = c.user ? ' user' : c.community ? ' community' : '';
  return L.divIcon({ className: 'cam-ic', html: `<div class="cam-pin${cls}">${c.speed || '<small>📷</small>'}</div>`, iconSize: [32, 32], iconAnchor: [16, 16] });
}
function popupHtml(c) {
  let h = `<b>${c.user ? 'کامێرای زیادکراوی خۆت' : c.community ? 'زیادکراو لەلایەن بەکارهێنەران' : 'کامێرای خێرایی'}</b><br>`;
  h += c.speed ? `خێرایی ڕێگەپێدراو: <b>${c.speed}</b> km/h<br>` : 'خێرایی ڕێگەپێدراو نەزانراوە<br>';
  if (c.area) h += esc(c.area) + '<br>';
  h += `<a href="https://maps.google.com/?q=${c.lat},${c.lon}" target="_blank" rel="noopener">Google Maps</a>`;
  if (c.user) h += `<br><button class="del" data-del="${esc(c.id)}">سڕینەوە</button>`;
  return h;
}
function drawCams() {
  S.markers.forEach(m => m.remove()); S.markers.clear();
  for (const c of allCams()) S.markers.set(c.id, L.marker([c.lat, c.lon], { icon: camIcon(c) }).bindPopup(popupHtml(c)).addTo(map));
  $('camCount').textContent = allCams().length;
}
map.on('popupopen', e => {
  const b = e.popup.getElement().querySelector('[data-del]');
  if (b) b.onclick = () => {
    S.userCams = S.userCams.filter(c => c.id !== b.dataset.del);
    LS.set('kc_user_cams', S.userCams); map.closePopup(); drawCams(); toast('سڕایەوە');
  };
});
/* The camera lists live on the phone: the last downloaded copy (or the one built into the app)
   shows at once, and both lists are downloaded again whenever there is internet. */
const CAMS_KEY = 'kc_cams', SYNC_KEY = 'kc_synced';
const cachedCams = LS.get(CAMS_KEY, null);
if (cachedCams && cachedCams.length) { S.cams = cachedCams; drawCams(); }
else fetch('cameras.json').then(r => r.json()).then(d => { if (!S.cams.length) { S.cams = d.cameras || []; drawCams(); } })
  .catch(() => toast('لیستی کامێراکان بار نەبوو'));
if (S.community.length) drawCams();
function showSync() {
  const t = LS.get(SYNC_KEY, 0), el = $('syncInfo');
  if (!el) return;
  el.textContent = t ? 'دوایین نوێکردنەوەی لیستەکە: ' + new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                     : 'لیستەکە کە ئینتەرنێت هەبێت نوێ دەبێتەوە';
}
let syncing = false;
function refreshData() {
  if (syncing) return;
  syncing = true;
  const official = net(SITE + '/cameras.json').then(r => {
    const list = r.ok && r.data && Array.isArray(r.data.cameras) ? r.data.cameras : null;
    if (!list || !list.length) return false;
    S.cams = list; LS.set(CAMS_KEY, list); return true;
  }).catch(() => false);
  // approved cameras added by users (shared database)
  const community = net(API + '/cameras').then(r => {
    if (!r.ok || !r.data || !Array.isArray(r.data.cameras)) return false;
    S.community = r.data.cameras; LS.set('kc_community', S.community); return true;
  }).catch(() => false);
  Promise.all([official, community]).then(([a, b]) => {
    syncing = false;
    if (a || b) { LS.set(SYNC_KEY, Date.now()); drawCams(); showSync(); }
    if (a || b) { sendQueuedReports(); loadNotices(); }
  });
}
showSync();
setTimeout(refreshData, 300);
window.addEventListener('online', () => refreshData());                 // internet came back
document.addEventListener('resume', () => refreshData());                // the app came back to the screen
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - LS.get(SYNC_KEY, 0) > 10 * 60 * 1000) refreshData(); });
setInterval(() => { if (!isHidden()) refreshData(); }, 30 * 60 * 1000);
window.__kcRefresh = refreshData;                                       // the native side calls this when the network returns

/* ---------- Position handling ---------- */
function onPosition(lat, lon, spd, hdg, acc, ts) {
  S.lastFix = Date.now();
  let kmh = (spd != null && !isNaN(spd) && spd >= 0) ? spd * 3.6 : null;
  if (S.prev) {
    const d = dist(S.prev.lat, S.prev.lon, lat, lon), dt = (ts - S.prev.ts) / 1000;
    if (kmh == null && dt > 0.5) kmh = d / dt * 3.6;
    if (d >= 12 && acc < 60) { S.heading = bearing(S.prev.lat, S.prev.lon, lat, lon); S.prev = { lat, lon, ts }; }
  } else S.prev = { lat, lon, ts };
  if (hdg != null && !isNaN(hdg) && kmh != null && kmh > 8) S.heading = hdg;
  if (kmh != null) S.kmh = S.kmh * 0.3 + kmh * 0.7;
  if (S.kmh < 1) S.kmh = 0;
  S.pos = [lat, lon];

  $('speed').textContent = Math.round(S.kmh);
  $('gpsDot').className = 'dot ok';
  if (!S.armed && S.kmh >= ARM_KMH) {
    S.armed = true; ensureAudio(); beep(660, .1); beep(990, .16, .14);
    toast('ئاگادارکردنەوەکان چالاک بوون');
  }
  $('gpsText').textContent = S.sim ? 'تاقیکردنەوە' : !S.armed ? `چاوەڕێی \u2066${ARM_KMH} km/h\u2069` : `GPS ±${Math.round(acc)}م`;

  if (!meMarker) meMarker = L.marker(S.pos, { icon: meIcon, zIndexOffset: 1000, interactive: false }).addTo(map);
  else meMarker.setLatLng(S.pos);
  const el = meMarker.getElement && meMarker.getElement();
  if (el && S.heading != null) el.querySelector('.me').style.transform = `rotate(${S.heading}deg)`;
  if (S.follow) map.setView(S.pos, Math.max(map.getZoom(), 15), { animate: true });

  // distance travelled inside the current average-speed zone
  if (S.zone) {
    const z = S.zone, step = dist(z.last[0], z.last[1], lat, lon);
    if (acc < 60 && step < 600) z.dist += step;
    z.last = [lat, lon];
    if (z.dist > 8000 || (ts - z.t0) > 15 * 60 * 1000) S.zone = null;
  }

  processCams(lat, lon, ts);
}

function startZone(c, ts, lat, lon) {
  S.zone = { limit: c.speed, t0: ts, dist: 0, last: [lat, lon], warnedAt: 0 };
}

function updateZone(next, ts) {
  const box = $('avg'), z = S.zone;
  if (!z) { box.hidden = true; return; }
  const secs = (ts - z.t0) / 1000;
  box.hidden = false;
  $('avgLim').textContent = z.limit;
  if (secs < 8 || z.dist < 100) { $('avgVal').textContent = '…'; $('avgRest').textContent = ''; box.classList.remove('over'); return; }
  const avg = z.dist / secs * 3.6;
  $('avgVal').textContent = Math.round(avg);
  const over = avg > z.limit + settings.margin;
  box.classList.toggle('over', over);
  // how fast you may still go until the next camera and stay under the limit on average
  let rest = '';
  if (next && next.d > 80) {
    const allowed = (z.dist + next.d) / (z.limit / 3.6);   // seconds allowed for the whole section
    const left = allowed - secs;
    if (left <= 0) rest = `کامێرای داهاتوو ${fmtDist(next.d)} · ئێستا تێکڕات لە سنوور زیاترە`;
    else {
      const maxKmh = Math.round(next.d / left * 3.6);
      rest = maxKmh < z.limit * 2 ? `کامێرای داهاتوو ${fmtDist(next.d)} · لەمەودوا تا ${maxKmh} km/h` : `کامێرای داهاتوو ${fmtDist(next.d)}`;
    }
  }
  $('avgRest').textContent = rest;
  if (over && secs > 10 && Date.now() - z.warnedAt > 20000) {
    z.warnedAt = Date.now(); beep(660, .3, 0); beep(660, .3, .4); vib([400, 150, 400]);
    sysNotify('⚠️ تێکڕای خێراییت زیاترە', `تێکڕا ${Math.round(avg)} — سنوور ${z.limit} km/h`, 'avg');
  }
}

function markGroup(c, rec) {
  // two cameras at the same spot (one per direction) should alert only once
  for (const o of allCams()) if (dist(c.lat, c.lon, o.lat, o.lon) < 60) S.alerted.set(o.id, rec);
}

function processCams(lat, lon, ts = Date.now()) {
  let best = null, next = null;
  for (const c of allCams()) {
    const d = dist(lat, lon, c.lat, c.lon);
    const rec = S.alerted.get(c.id);
    if (d > settings.alertDist + 300 && rec) S.alerted.delete(c.id);
    if (d > 6000) continue;
    const ahead = S.heading == null || d < 35 || angDiff(bearing(lat, lon, c.lat, c.lon), S.heading) <= 50;
    if (!ahead) {
      if (rec && !rec.passed && d < 300) {
        rec.passed = true;
        if (c.speed) { S.lastPassed = { speed: c.speed, lat: c.lat, lon: c.lon }; if (d < 150) startZone(c, ts, lat, lon); }
      }
      continue;
    }
    if (rec && rec.passed) continue;
    if (S.heading != null && (!next || d < next.d)) next = { c, d };
    if (d <= settings.alertDist && (!best || d < best.d)) best = { c, d };
  }
  updateZone(next, ts);

  const moving = S.kmh >= 10 || S.sim;
  let overNow = false;
  if (best && moving && S.armed) {
    const { c, d } = best;
    let rec = S.alerted.get(c.id);
    if (!rec) { rec = { stage: 0 }; markGroup(c, rec); }
    const over = !!c.speed && S.kmh > c.speed + settings.margin;
    overNow = over;
    if (rec.stage < 1) {
      rec.stage = 1; chimeWarn(); vib([300, 120, 300]);
      sysNotify('📷 کامێرا لە پێشەوەیە', fmtDist(d) + (c.speed ? ` — سنوور ${c.speed} km/h` : ''));
    }
    if (d <= 250 && rec.stage < 2) { rec.stage = 2; if (!over) beep(988, .18); }
    if (over && Date.now() - S.lastUrgent > 2500) {
      S.lastUrgent = Date.now(); chimeUrgent(); vib([150, 80, 150, 80, 150]);
      if (!rec.urgentSent) { rec.urgentSent = sysNotify('⚠️ خێراییت کەم بکەرەوە!', `کامێرا ${fmtDist(d)} لە پێشەوە — سنوور ${c.speed} km/h`, 'urgent'); }
    }
    showAlert(c, d, over);
  } else $('alert').hidden = true;

  // the limit sign: upcoming camera, else the last one passed (for point-to-point zones)
  let limit = best ? best.c.speed : null;
  if (!limit && S.lastPassed) {
    if (dist(lat, lon, S.lastPassed.lat, S.lastPassed.lon) < 5000) limit = S.lastPassed.speed;
    else S.lastPassed = null;
  }
  $('limit').hidden = !limit;
  if (limit) $('limitVal').textContent = limit;
  setGauge(limit);
  document.body.classList.toggle('overspeed', overNow);
}

function showAlert(c, d, over) {
  $('alert').hidden = false;
  $('alert').classList.toggle('over', over);
  $('alertTitle').textContent = over ? 'خێراییت کەم بکەرەوە!' : 'کامێرای خێرایی لە پێشەوەیە';
  $('alertSub').textContent = c.speed ? `خێرایی ڕێگەپێدراو \u2066${c.speed} km/h\u2069` : 'خێرایی ڕێگەپێدراو نەزانراوە';
  $('alertDist').textContent = fmtDist(d);
  $('alertBar').style.width = Math.max(0, Math.min(100, 100 - d / settings.alertDist * 100)) + '%';
}

function resetDrive() {
  S.alerted.clear(); S.lastPassed = null; S.prev = null; S.heading = null; S.kmh = 0; S.zone = null;
  $('avg').hidden = true; $('alert').hidden = true; $('limit').hidden = true; $('speed').textContent = '0';
  setGauge(null); document.body.classList.remove('overspeed');
}

/* ---------- Speed gauge ---------- */
function setGauge(limit) {
  const g = $('speedCard'), k = S.kmh;
  const p = Math.min(1, k / (limit || 140));
  $('gaugeArc').style.strokeDasharray = (p * 100).toFixed(1) + ' 100';
  const over = !!limit && k > limit + settings.margin;
  g.classList.toggle('over', over);
  g.classList.toggle('near', !over && !!limit && k > limit * 0.9);
}

/* ---------- Theme (auto / dark / light) ---------- */
const mqLight = matchMedia('(prefers-color-scheme: light)');
function applyTheme() {
  const t = settings.theme === 'auto' ? (mqLight.matches ? 'light' : 'dark') : settings.theme;
  document.documentElement.dataset.theme = t;
  const meta = document.getElementById('themeColor');
  if (meta) meta.content = t === 'light' ? '#eef2f8' : '#0a1124';
  document.querySelectorAll('#setTheme button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.theme));
}
mqLight.addEventListener ? mqLight.addEventListener('change', applyTheme) : mqLight.addListener(applyTheme);

/* ---------- Start / stop ---------- */
async function keepAwake() {
  try { if ('wakeLock' in navigator && !S.wake) { S.wake = await navigator.wakeLock.request('screen'); S.wake.addEventListener('release', () => { S.wake = null; }); } } catch (e) {}
}
document.addEventListener('visibilitychange', () => {
  if ((S.running || S.sim) && document.visibilityState === 'visible') {
    keepAwake();
    if (actx && actx.state !== 'running') actx.resume().catch(() => {}).finally(() => setTimeout(checkAudioHint, 200));
  }
});

function setRunningUI(on) {
  const b = $('btnStart');
  b.innerHTML = on
    ? '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg><span>وەستان</span>'
    : '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.4-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg><span>دەستپێکردن</span>';
  b.classList.toggle('stop', on);
}
function startTracking(auto = false) {
  if (!NATIVE && !navigator.geolocation) { toast('ئەم وێبگەڕە GPS پشتگیری ناکات'); return; }
  ensureAudio(); if (!auto) beep(660, .08);
  resetDrive(); S.follow = true; S.armed = !auto;
  $('gpsText').textContent = 'چاوەڕێی GPS...';
  if (NATIVE) startNativeGeo();
  else S.watchId = navigator.geolocation.watchPosition(
    p => onPosition(p.coords.latitude, p.coords.longitude, p.coords.speed, p.coords.heading, p.coords.accuracy, p.timestamp),
    err => {
      $('gpsDot').className = 'dot bad';
      if (err.code === 1) { $('gpsText').textContent = 'ڕێگە بە شوێن نەدراوە'; toast('تکایە لە ڕێکخستنی وێبگەڕ ڕێگە بە Location بدە'); stopTracking(); }
      else $('gpsText').textContent = 'GPS لاوازە';
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
  );
  S.running = true; setRunningUI(true); keepAwake();
  setTimeout(checkAudioHint, 300);
  if (auto) toast(`ئامادەیە — لە \u2066${ARM_KMH} km/h\u2069 ئاگادارکردنەوە دەست پێدەکات`, 3500);
}
function startNativeGeo() {
  CAP.nativePromise('LocalNotifications', 'requestPermissions', {}).catch(() => {});
  S.natWatch = CAP.nativeCallback('BackgroundGeolocation', 'addWatcher', {
    backgroundTitle: 'کامێراکانی هاتووچۆ', backgroundMessage: 'ئاگاداری کامێرا چالاکە',
    requestPermissions: true, stale: false, distanceFilter: 5
  }, (loc, err) => {
    if (err) {
      $('gpsDot').className = 'dot bad';
      if (err.code === 'NOT_AUTHORIZED') {
        $('gpsText').textContent = 'ڕێگە بە شوێن نەدراوە'; stopTracking();
        if (confirm('ئەپەکە پێویستی بە Location هەیە. ڕێکخستنەکان بکەمەوە؟ (Always / هەمیشە هەڵبژێرە)'))
          CAP.nativePromise('BackgroundGeolocation', 'openSettings', {}).catch(() => {});
      } else $('gpsText').textContent = 'GPS لاوازە';
      return;
    }
    if (loc) onPosition(loc.latitude, loc.longitude, loc.speed, loc.bearing, loc.accuracy, loc.time || Date.now());
  });
}
function stopTracking() {
  if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId);
  if (S.natWatch != null) CAP.nativePromise('BackgroundGeolocation', 'removeWatcher', { id: S.natWatch }).catch(() => {});
  S.watchId = null; S.natWatch = null; S.running = false; setRunningUI(false);
  if (S.wake) { S.wake.release().catch(() => {}); S.wake = null; }
  $('gpsDot').className = 'dot'; $('gpsText').textContent = 'وەستاوە';
  resetDrive(); checkAudioHint();
}
setInterval(() => {
  if (S.running && !S.sim && Date.now() - S.lastFix > 10000) { $('gpsDot').className = 'dot bad'; $('gpsText').textContent = 'چاوەڕێی GPS...'; }
}, 2000);

/* ---------- Simulation (test without driving) ---------- */
function startSim() {
  closeSheets(); ensureAudio();
  const ctr = map.getCenter(); let target = null, bd = Infinity;
  for (const c of allCams()) {
    if (!c.speed) continue;
    const d = dist(ctr.lat, ctr.lng, c.lat, c.lon);
    if (d < bd) { bd = d; target = c; }
  }
  if (!target) { toast('هیچ کامێرایەک نییە'); return; }
  if (S.running) stopTracking();
  resetDrive();
  const hdg = typeof target.dir === 'number' ? target.dir : 0;
  const start = dest(target.lat, target.lon, (hdg + 180) % 360, 1500);
  const kmh = target.speed + 15;
  let travelled = 0;
  S.sim = true; S.armed = true; S.follow = true; $('simBadge').hidden = false; setRunningUI(true); keepAwake();
  map.setView(start, 16);
  toast(`تاقیکردنەوە: بە ${kmh} km/h بەرەو کامێرای ${target.speed}`);
  const tick = () => {
    const [la, lo] = dest(start[0], start[1], hdg, travelled);
    onPosition(la, lo, kmh / 3.6, hdg, 5, Date.now());
    travelled += kmh / 3.6;
    if (travelled > 3200) stopSim();
  };
  tick(); S.simTimer = setInterval(tick, 1000);
}
function stopSim() {
  clearInterval(S.simTimer); S.simTimer = null; S.sim = false;
  $('simBadge').hidden = true; setRunningUI(false); resetDrive();
  $('gpsText').textContent = 'ئامادەیە'; $('gpsDot').className = 'dot';
  if (S.wake) { S.wake.release().catch(() => {}); S.wake = null; }
}

/* ---------- UI ---------- */
function closeSheets() { document.querySelectorAll('.sheet').forEach(s => s.hidden = true); }
document.querySelectorAll('[data-close]').forEach(b => b.onclick = closeSheets);
document.querySelectorAll('.sheet').forEach(s => s.addEventListener('click', e => { if (e.target === s) closeSheets(); }));

$('btnStart').onclick = () => { if (S.sim) stopSim(); else if (S.running) stopTracking(); else startTracking(false); };
$('btnCenter').onclick = () => { S.follow = true; if (S.pos) map.setView(S.pos, 16); else toast('سەرەتا دەستپێکردن دابگرە'); };
$('btnMenu').onclick = () => { $('menuSheet').hidden = false; };
$('btnSim').onclick = startSim;

$('btnAdd').onclick = () => {
  $('addWhere').textContent = S.pos && !S.sim ? 'لە شوێنی ئێستای خۆت زیاد دەکرێت.' : 'لە ناوەڕاستی نەخشەکە زیاد دەکرێت (GPS چالاک نییە).';
  $('addSheet').hidden = false;
};
$('btnAddSave').onclick = () => {
  const p = S.pos && !S.sim ? S.pos : [map.getCenter().lat, map.getCenter().lng];
  const sp = $('addSpeed').value;
  const cam = { id: 'u' + Date.now(), lat: +p[0].toFixed(7), lon: +p[1].toFixed(7), speed: sp ? +sp : null, dir: null, area: 'زیادکراو', user: true };
  S.userCams.push(cam);
  LS.set('kc_user_cams', S.userCams); drawCams(); closeSheets();
  if (!$('addShare').checked) { toast('کامێراکە زیاد کرا'); return; }
  toast('دەنێردرێت...');
  const rep = { lat: cam.lat, lon: cam.lon, speed: cam.speed, note: $('addNote').value.trim() };
  net(API + '/reports', { method: 'POST', data: rep })
    .then(({ ok, data }) => {
      const d = data || {};
      if (ok && d.duplicate) toast('ئەم کامێرایە پێشتر نێردراوە، سوپاس');
      else if (ok) toast('نێردرا ✓ دوای پەسەندکردن بۆ هەمووان دەردەکەوێت', 4500);
      else toast(d.error === 'too-many' ? 'ئەمڕۆ زۆرت ناردووە' : d.error === 'outside-region' ? 'تەنها ناو هەرێمی کوردستان' : 'نەنێردرا، دواتر هەوڵ بدەرەوە');
    })
    .catch(() => { queueReport(rep); toast('ئینتەرنێت نییە — کە ئینتەرنێت هاتەوە خۆکارانە دەنێردرێت', 4500); });
  $('addNote').value = '';
};

/* camera reports made without internet: sent when the internet is back */
const QUEUE_KEY = 'kc_report_queue';
function queueReport(r) { const q = LS.get(QUEUE_KEY, []); q.push(r); LS.set(QUEUE_KEY, q.slice(-20)); }
let sendingQueue = false;
async function sendQueuedReports() {
  const q = LS.get(QUEUE_KEY, []);
  if (!q.length || sendingQueue) return;
  sendingQueue = true;
  const left = [];
  let sent = 0;
  for (const r of q) {
    try { const res = await net(API + '/reports', { method: 'POST', data: r }); if (res.ok) sent++; }   // a refusal (duplicate, limit) is final
    catch (e) { left.push(r); }                                                                         // still no connection: keep it
  }
  LS.set(QUEUE_KEY, left); sendingQueue = false;
  if (sent) toast(sent === 1 ? 'کامێرا پاشەکەوتکراوەکەت نێردرا ✓' : sent + ' کامێرای پاشەکەوتکراو نێردران ✓', 3500);
}

// settings
applyTheme(); setRunningUI(false);
document.querySelectorAll('#setTheme button').forEach(b => b.onclick = () => { settings.theme = b.dataset.v; saveTheme(); });
$('btnTheme').onclick = () => { settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; saveTheme(); };
function saveTheme() { LS.set('kc_settings', settings); applyTheme(); }
$('setDist').value = settings.alertDist; $('setMargin').value = settings.margin;
$('setAuto').checked = settings.autoStart; $('setSound').checked = settings.sound; $('setVibrate').checked = settings.vibrate; $('setNotify').checked = settings.notify;
const saveSettings = () => LS.set('kc_settings', settings);
$('setDist').onchange = e => { settings.alertDist = +e.target.value; saveSettings(); };
$('setMargin').onchange = e => { settings.margin = +e.target.value; saveSettings(); };
$('setSound').onchange = e => { settings.sound = e.target.checked; saveSettings(); if (settings.sound) { ensureAudio(); beep(880, .12); } };
$('setAuto').onchange = e => { settings.autoStart = e.target.checked; saveSettings(); toast(settings.autoStart ? 'لە کاتی کردنەوەی ئەپەکە خۆکارانە دەست پێدەکات' : 'دەستپێکردنی خۆکار کوژایەوە'); };
$('setVibrate').onchange = e => { settings.vibrate = e.target.checked; saveSettings(); vib(200); };
$('setNotify').onchange = async e => {
  if (e.target.checked) {
    if (!('Notification' in window)) { e.target.checked = false; toast('ئەم وێبگەڕە پشتگیری ناکات'); return; }
    const p = await Notification.requestPermission();
    if (p !== 'granted') { e.target.checked = false; toast('ڕێگە نەدرا'); return; }
  }
  settings.notify = e.target.checked; saveSettings();
};

// install as app
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('btnInstall').hidden = false; });
$('btnInstall').onclick = async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; $('btnInstall').hidden = true;
};
if (!NATIVE && /iphone|ipad|ipod/i.test(navigator.userAgent) && !navigator.standalone) $('iosHint').hidden = false;
if (NATIVE) { document.documentElement.classList.add('native'); $('rowNotify').hidden = true; }

/* ---------- News from TCK ----------
   Hemn sends news from /admin/notify: it goes to every phone as a push notification (Firebase,
   topic "all") and is listed at /api/notices, so a phone that missed the push still shows the
   newest one the next time the app has internet. */
const NEWS_KEY = 'kc_notices', SEEN_KEY = 'kc_notice_seen';
if (settings.news == null) settings.news = true;
let newsOpen = null;
function showNews(n) {
  if (!n || !n.title) return;
  newsOpen = n;
  $('newsTitle').textContent = n.title; $('newsBody').textContent = n.body || '';
  $('newsDate').textContent = n.created_at ? new Date(String(n.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  closeSheets(); $('newsSheet').hidden = false;
}
$('btnNewsOk').onclick = () => {
  if (newsOpen && newsOpen.id) LS.set(SEEN_KEY, Math.max(+newsOpen.id || 0, LS.get(SEEN_KEY, 0)));
  newsOpen = null; closeSheets();
};
function showUnseenNews() {
  if (!settings.news || newsOpen) return;
  const list = LS.get(NEWS_KEY, []), seen = LS.get(SEEN_KEY, 0);
  const n = list.slice().reverse().find(x => +x.id > seen);             // the oldest one not seen yet
  const busy = S.sim || S.kmh >= 10 || Array.from(document.querySelectorAll('.sheet')).some(x => !x.hidden);
  if (n && !busy) showNews(n);                                          // never over the map while driving
}
setInterval(showUnseenNews, 60 * 1000);                                 // shown once the car has stopped
function loadNotices() {
  net(API + '/notices').then(r => {
    if (!r.ok || !r.data || !Array.isArray(r.data.notices)) return;
    const first = LS.get(NEWS_KEY, null) == null;
    LS.set(NEWS_KEY, r.data.notices);
    if (first) LS.set(SEEN_KEY, r.data.notices.length ? +r.data.notices[0].id : 0);   // a new install starts from now
    else showUnseenNews();
  }).catch(() => {});
}
function setupPush() {
  if (!NATIVE) return;
  $('rowNews').hidden = false; $('setNews').checked = settings.news;
  const FM = 'FirebaseMessaging';
  const topic = on => CAP.nativePromise(FM, on ? 'subscribeToTopic' : 'unsubscribeFromTopic', { topic: 'all' });
  CAP.nativePromise(FM, 'isSupported', {}).then(r => {
    if (!r || !r.isSupported) return;
    if (settings.news) CAP.nativePromise(FM, 'requestPermissions', {}).then(p => { if (p && p.receive === 'granted') topic(true).catch(() => {}); }).catch(() => {});
    // a push that arrives while the app is open, or that was tapped
    const open = e => { const n = e && e.notification; if (!n) return; const d = n.data || {};
      showNews({ id: +d.id || 0, title: n.title || d.title, body: n.body || d.body, created_at: d.created_at }); };
    CAP.nativeCallback(FM, 'addListener', { eventName: 'notificationReceived' }, open);
    CAP.nativeCallback(FM, 'addListener', { eventName: 'notificationActionPerformed' }, open);
  }).catch(() => {});
  $('setNews').onchange = e => {
    settings.news = e.target.checked; saveSettings();
    if (settings.news) CAP.nativePromise(FM, 'requestPermissions', {}).then(() => topic(true)).catch(() => {});
    else topic(false).catch(() => {});
    toast(settings.news ? 'هەواڵەکانی TCK چالاک کران' : 'هەواڵەکانی TCK کوژانەوە');
  };
}
setupPush();
setTimeout(showUnseenNews, 1500);

// auto-start when the app opens (e.g. from an iPhone Shortcut when you get in the car)
if (settings.autoStart) setTimeout(() => { if (!S.running && !S.sim) startTracking(true); }, 600);


// for testing in a desktop browser
window.__kc = { S, settings, audioState: () => actx && actx.state, onPosition, startSim, stopSim, startTracking, stopTracking, NATIVE, refreshData, showNews };
