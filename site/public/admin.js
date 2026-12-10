'use strict';
const $ = id => document.getElementById(id);
const API = '/api';
let pin = sessionStorage.getItem('kc_admin') || '';
let setupMode = false, status = 'pending', amap = null, layer = null;

function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 2500); }
const esc = s => String(s ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
async function call(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { 'content-type': 'application/json', 'x-admin-pin': pin, ...(opts.headers || {}) } });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { logout(); throw new Error('auth'); }
  if (!r.ok) throw new Error(d.error || r.status);
  return d;
}

async function boot() {
  try {
    const s = await (await fetch(API + '/admin/status')).json();
    setupMode = !s.setup;
  } catch (e) { $('loginErr').textContent = 'پەیوەندی بە سێرڤەرەوە نییە'; }
  if (setupMode) {
    $('loginText').textContent = 'یەکەمجارە: وشەی نهێنییەکی بەهێز دابنێ (لانیکەم ٨ پیت). تەنها تۆ دەیزانیت.';
    $('btnLogin').textContent = 'دانانی وشەی نهێنی';
  }
  if (pin && !setupMode) return openPanel();
  $('login').hidden = false; $('pin').focus();
}

$('btnLogin').onclick = async () => {
  const v = $('pin').value;
  if (v.length < 8) { $('loginErr').textContent = 'لانیکەم ٨ پیت'; return; }
  $('loginErr').textContent = '';
  try {
    if (setupMode) {
      const r = await fetch(API + '/admin/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: v }) });
      if (!r.ok) { $('loginErr').textContent = 'هەڵەیەک ڕوویدا'; return; }
      setupMode = false;
    }
    pin = v; sessionStorage.setItem('kc_admin', pin);
    await openPanel();
  } catch (e) { if (e.message === 'auth') $('loginErr').textContent = 'وشەی نهێنی هەڵەیە'; }
};
$('pin').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnLogin').click(); });

function logout() { pin = ''; sessionStorage.removeItem('kc_admin'); $('panel').hidden = true; $('login').hidden = false; }
$('btnOut').onclick = logout;

async function openPanel() {
  await load();
  $('login').hidden = true; $('panel').hidden = false;
  if (!amap) {
    amap = L.map('amap').setView([36.19, 44.01], 9);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(amap);
    layer = L.layerGroup().addTo(amap);
  }
  draw();
}

let rows = [];
async function load() {
  const d = await call('/admin/reports?status=' + status);
  rows = d.reports || [];
  $('nPending').textContent = d.counts.pending ? `(${d.counts.pending})` : '';
  $('nApproved').textContent = d.counts.approved ? `(${d.counts.approved})` : '';
  $('nRejected').textContent = d.counts.rejected ? `(${d.counts.rejected})` : '';
}

const speeds = ['', 40, 50, 60, 70, 80, 90, 100, 110, 120];
function draw() {
  layer && layer.clearLayers();
  if (!rows.length) { $('list').innerHTML = '<div class="card muted">هیچ شتێک نییە</div>'; return; }
  $('list').innerHTML = rows.map(r => `
    <div class="card item" data-id="${r.id}">
      <div class="meta">
        <b>#${r.id}</b> · ${r.speed ? r.speed + ' km/h' : 'خێرایی نەزانراوە'}<br>
        ${r.note ? esc(r.note) + '<br>' : ''}
        <span class="muted" style="direction:ltr;display:inline-block">${esc(r.created_at)} UTC · ${(+r.lat).toFixed(5)}, ${(+r.lon).toFixed(5)}</span><br>
        <a href="https://maps.google.com/?q=${r.lat},${r.lon}" target="_blank" rel="noopener">Google Maps</a> ·
        <a href="#" data-zoom="${r.id}">لەسەر نەخشە</a>
      </div>
      <select data-speed>${speeds.map(s => `<option value="${s}" ${String(s) === String(r.speed ?? '') ? 'selected' : ''}>${s || '—'}</option>`).join('')}</select>
      ${r.status !== 'approved' ? '<button class="btn green" data-act="approve">پەسەند</button>' : ''}
      ${r.status === 'pending' ? '<button class="btn" data-act="reject">ڕەتکردنەوە</button>' : ''}
      ${r.status !== 'pending' ? '<button class="btn" data-act="pending">گەڕانەوە بۆ چاوەڕوان</button>' : ''}
      <button class="btn red" data-act="delete">سڕینەوە</button>
    </div>`).join('');
  const pts = [];
  for (const r of rows) {
    L.circleMarker([r.lat, r.lon], { radius: 9, color: '#e53935', weight: 3, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip('#' + r.id + (r.speed ? ' · ' + r.speed : '')).addTo(layer);
    pts.push([r.lat, r.lon]);
  }
  if (pts.length) amap.fitBounds(pts, { maxZoom: 15, padding: [30, 30] });
}

$('list').addEventListener('click', async e => {
  const z = e.target.closest('[data-zoom]');
  if (z) { e.preventDefault(); const r = rows.find(x => x.id == z.dataset.zoom); amap.setView([r.lat, r.lon], 17); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  const b = e.target.closest('[data-act]'); if (!b) return;
  const card = b.closest('[data-id]'), id = +card.dataset.id, act = b.dataset.act;
  if (act === 'delete' && !card.dataset.sure) { card.dataset.sure = 1; b.textContent = 'دڵنیایت؟'; return; }
  const sp = card.querySelector('[data-speed]').value;
  try {
    await call('/admin/review', { method: 'POST', body: JSON.stringify({ id, action: act, speed: sp ? +sp : null }) });
    toast({ approve: 'پەسەند کرا ✓', reject: 'ڕەت کرایەوە', pending: 'گەڕایەوە', delete: 'سڕایەوە' }[act]);
    await load(); draw();
  } catch (err) { toast('هەڵە: ' + err.message); }
});

document.querySelectorAll('[data-st]').forEach(b => b.onclick = async () => {
  document.querySelectorAll('[data-st]').forEach(x => x.classList.toggle('on', x === b));
  status = b.dataset.st; await load(); draw();
});

boot();
