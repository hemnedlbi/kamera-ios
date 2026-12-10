/*
 TCK — map extras for the iPhone and Android apps (injected into camera.4chra.com, like kg-ui.js).
 Design & Development Hemn A.Muhammad

 1. Turn the map with two fingers, like Google Maps. The compass button shows where north is.
    Tap it to turn the map with your driving direction (the road ahead is always up, like a
    car navigator); tap again to put north back up. Turning the map by hand ends that mode.
 2. When the app opens, or comes back to the screen, the map goes straight to where you are
    and follows you again.
 3. iPhone: the speed number shows the phone's own GPS speed as soon as it changes
    (the native side calls window.__kgSpeed), instead of the page's slower reading.

 Leaflet cannot turn a map by itself, so the map element is made as large as the screen's
 diagonal, kept centred on the screen and turned with CSS. Panning, pinch-zoom, double-tap
 zoom and turning are handled here, because Leaflet's own drag and pinch would move the
 wrong way on a turned map. Camera pins and their popups are turned back so they stay upright.
 The page itself is not changed; it uses the page's globals `map` (Leaflet) and `S` (state).
*/
(function () {
  if (window.__kgMap) return; window.__kgMap = true;

  var APP = window.__kgApp || {};
  var LAST = 'kg_last_pos';
  var rot = 0;                        // map rotation in degrees, clockwise = where north points on screen
  var lmap = null, box = null, compass = null;
  var HEAD = 'kg_head_up';
  var headUp = false;                 // the map turns with the driving direction
  try { headUp = localStorage.getItem(HEAD) === '1'; } catch (e) {}

  function theMap() { try { return (window.L && typeof map !== 'undefined' && map instanceof L.Map) ? map : null; } catch (e) { return null; } }
  function state() { try { return typeof S !== 'undefined' ? S : null; } catch (e) { return null; } }
  function readLast() {
    try { var v = JSON.parse(localStorage.getItem(LAST) || 'null'); return v && v.length === 2 && isFinite(v[0]) && isFinite(v[1]) ? v : null; }
    catch (e) { return null; }
  }
  function saveLast(p) { try { localStorage.setItem(LAST, JSON.stringify([+(+p[0]).toFixed(6), +(+p[1]).toFixed(6)])); } catch (e) {} }

  var CSS = [
    '#map.kg-rot{inset:auto!important;left:50%!important;top:50%!important;right:auto!important;bottom:auto!important;',
    '  width:var(--kg-d)!important;height:var(--kg-d)!important;margin:calc(var(--kg-d) / -2) 0 0 calc(var(--kg-d) / -2)!important;',
    '  transform:rotate(var(--kg-rot,0deg));touch-action:none!important}',
    '#map.kg-rot .cam-pin{rotate:var(--kg-unrot,0deg)}',
    '#map.kg-rot .leaflet-popup-content-wrapper{position:relative;rotate:var(--kg-unrot,0deg);transform-origin:50% calc(100% + 19px)}',
    '#map.kg-rot .leaflet-popup-tip-container{rotate:var(--kg-unrot,0deg);transform-origin:50% 100%}',
    '#map.kg-rot .leaflet-control-container{display:none}',
    '#kgAttr{position:fixed;right:0;bottom:0;z-index:400;font-size:9px;line-height:1.5;direction:ltr;padding:0 5px;',
    '  background:var(--glass,rgba(255,255,255,.7));color:var(--muted,#555);pointer-events:none}',
    '#kgCompass{position:fixed;left:14px;bottom:calc(var(--safe-b,0px) + 96px);z-index:1000;width:46px;height:46px;border-radius:50%;',
    '  border:1px solid var(--line,rgba(0,0,0,.12));background:var(--glass-strong,#fff);color:var(--text,#111);',
    '  box-shadow:var(--shadow,0 3px 10px rgba(0,0,0,.3));display:flex;align-items:center;justify-content:center;padding:0;',
    '  cursor:pointer;-webkit-tap-highlight-color:transparent}',
    '#kgCompass[hidden]{display:none}',
    '#kgCompass.on{background:var(--blue,#2f80ff);color:#fff;border-color:transparent}',
    '#kgCompass svg{width:30px;height:30px;transform:rotate(var(--kg-rot,0deg))}'
  ].join('\n');

  var NEEDLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 15.6 12H8.4Z" fill="#e11d48"/>' +
               '<path d="M12 22 8.4 12h7.2Z" fill="currentColor" opacity=".55"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/></svg>';

  /* ---------- geometry: screen pixels <-> Leaflet container pixels ---------- */

  function mid() { return { x: window.innerWidth / 2, y: window.innerHeight / 2 }; }
  function turn(x, y, deg) {
    var a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return { x: x * c - y * s, y: x * s + y * c };
  }
  /** a point on the screen -> the same point in Leaflet's (unturned) container */
  function toCP(x, y) {
    var m = mid(), v = turn(x - m.x, y - m.y, -rot), sz = lmap.getSize();
    return L.point(sz.x / 2 + v.x, sz.y / 2 + v.y);
  }
  /** move the map content by (dx, dy) screen pixels (used once, to bring a popup onto the screen) */
  function moveBy(dx, dy) {
    if (!dx && !dy) return;
    var v = turn(-dx, -dy, -rot);
    lmap.panBy([v.x, v.y], { animate: false });
  }
  /** the place under a point on the screen */
  function llAt(x, y) { return lmap.containerPointToLatLng(toCP(x, y)); }
  /** put the place `ll` under the screen point (x, y) at zoom z, without reloading tiles
      (the same internal step Leaflet's own pinch-zoom uses on every finger move) */
  function place(ll, x, y, z) {
    var c = toCP(x, y), half = lmap.getSize().divideBy(2);
    var center = lmap.unproject(lmap.project(ll, z).subtract(c.subtract(half)), z);
    lmap._move(center, z, { pinch: true, round: false });
  }
  function beginMove() { lmap._stop(); lmap._moveStart(true, false); }
  function endMove() { lmap.fire('zoom'); lmap._moveEnd(true); }   // tiles for the final view are loaded here
  function clampZoom(z) { return Math.max(lmap.getMinZoom(), Math.min(lmap.getMaxZoom(), z)); }

  function setRot(r) {
    r = ((r % 360) + 540) % 360 - 180;
    if (Math.abs(r) < 0.05) r = 0;
    rot = r;
    var st = document.documentElement.style;
    st.setProperty('--kg-rot', r + 'deg');
    st.setProperty('--kg-unrot', (-r) + 'deg');
  }
  function paintCompass() {
    if (!compass) return;
    compass.classList.toggle('on', headUp);
    var t = headUp ? 'باکوور بکە بە سەرەوە' : 'نەخشە بە ئاراستەی ڕۆیشتن';
    compass.title = t; compass.setAttribute('aria-label', t); compass.setAttribute('aria-pressed', headUp ? 'true' : 'false');
  }
  function setHeadUp(on, say) {
    headUp = !!on;
    try { localStorage.setItem(HEAD, headUp ? '1' : '0'); } catch (e) {}
    paintCompass();
    if (say) { try { if (typeof toast === 'function') toast(headUp ? 'نەخشەکە لەگەڵ ئاراستەی ڕۆیشتنت دەسووڕێتەوە' : 'باکوور لە سەرەوەیە', 2200); } catch (e) {} }
  }
  /** heading-up: ease the map towards the driving direction while it follows the car */
  function headingLoop() {
    setInterval(function () {
      var s = state();
      if (!headUp || g || !s || !s.follow || s.heading == null || !isFinite(s.heading)) return;
      var d = ((-s.heading - rot + 540) % 360) - 180;
      if (Math.abs(d) > 0.5) setRot(rot + d * 0.25);
    }, 100);
  }

  var anim = 0;
  function animateRot(to) {
    var from = rot, d = ((to - from + 540) % 360) - 180, t0 = 0, id = ++anim;
    if (!d) { setRot(to); return; }
    function step(t) {
      if (id !== anim) return;
      if (!t0) t0 = t;
      var k = Math.min(1, (t - t0) / 320), e = 1 - Math.pow(1 - k, 3);
      setRot(from + d * e);
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function layout() {
    var W = window.innerWidth, H = window.innerHeight;
    document.documentElement.style.setProperty('--kg-d', (Math.ceil(Math.sqrt(W * W + H * H)) + 4) + 'px');
    if (lmap) lmap.invalidateSize({ animate: false });   // keeps the same place in the middle of the screen
  }

  /* ---------- touch: pan, pinch-zoom, two-finger turn, double-tap ---------- */

  var P = {};              // fingers on the map: pointerId -> {x, y}
  var g = null;            // the current gesture
  var lastTap = null, noClickUntil = 0;
  function count() { return Object.keys(P).length; }
  function pair() {
    var k = Object.keys(P), a = P[k[0]], b = P[k[1]];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(b.x - a.x, b.y - a.y),
             ang: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI };
  }
  function startMoving() {
    if (g.moved) return;
    g.moved = true;
    anim++;                          // a finger stops a running compass animation
    lmap.fire('dragstart');          // the page stops following the car when the map is moved by hand
    beginMove();
  }

  /* Each gesture keeps the place that was under the finger(s) when it began under the finger(s),
     so small rounding steps never add up while moving. */
  function anchorOne(x, y) { g.ll = llAt(x, y); }
  function anchorTwo() {
    var q = pair();
    g.ll = llAt(q.x, q.y); g.d0 = q.d; g.a0 = q.ang; g.z0 = lmap.getZoom(); g.r0 = rot;
  }
  function angDiff(a, b) { return ((a - b + 540) % 360) - 180; }

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('.leaflet-popup,.leaflet-control')) return;
    P[e.pointerId] = { x: e.clientX, y: e.clientY };
    var n = count();
    if (n === 1 || !g) g = { x0: e.clientX, y0: e.clientY, ll: null, moved: false, multi: false, turned: false };
    if (n >= 2) {
      g.multi = true;
      startMoving();
      anchorTwo();
    }
  }

  function onMove(e) {
    var f = P[e.pointerId];
    if (!f || !g) return;
    if (count() === 1) {
      if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 8) { f.x = e.clientX; f.y = e.clientY; return; }
      if (!g.ll) anchorOne(g.x0, g.y0);
      f.x = e.clientX; f.y = e.clientY;
      startMoving();
      place(g.ll, f.x, f.y, lmap.getZoom());
    } else {
      f.x = e.clientX; f.y = e.clientY;
      var q = pair();
      if (!g.turned) {                                               // turning starts after 12°, so a pinch does not turn
        if (Math.abs(angDiff(q.ang, g.a0)) > 12) { g.turned = true; g.a0 = q.ang; g.r0 = rot; if (headUp) setHeadUp(false); }
      } else setRot(g.r0 + angDiff(q.ang, g.a0));
      var z = g.d0 > 10 && q.d > 10 ? clampZoom(g.z0 + Math.log(q.d / g.d0) / Math.LN2) : lmap.getZoom();
      place(g.ll, q.x, q.y, z);                                      // what was under the fingers stays under them
    }
    if (e.cancelable) e.preventDefault();
  }

  function onUp(e) {
    if (!P[e.pointerId]) return;
    delete P[e.pointerId];
    var n = count();
    if (!g) return;
    if (n === 1) {                                                   // one finger left: keep panning with it
      var k = Object.keys(P)[0]; anchorOne(P[k].x, P[k].y);
      return;
    }
    if (n >= 2) { anchorTwo(); return; }
    if (!g.moved && !g.multi && e.type === 'pointerup') tapped(e);
    else noClickUntil = Date.now() + 150;                            // no marker click at the end of a drag
    if (g.moved) endMove();
    if (g.turned && Math.abs(rot) < 6) animateRot(0);                 // almost north: snap to north
    g = null;
  }

  function tapped(e) {
    var now = Date.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap = null;
      lmap.setZoomAround(toCP(e.clientX, e.clientY), clampZoom(Math.round(lmap.getZoom()) + 1), { animate: true });
    } else lastTap = { t: now, x: e.clientX, y: e.clientY };
  }

  var wheelT = 0;
  function onWheel(e) {
    e.preventDefault();
    if (!wheelT) beginMove(); else clearTimeout(wheelT);
    place(llAt(e.clientX, e.clientY), e.clientX, e.clientY, clampZoom(lmap.getZoom() - e.deltaY / 240));
    wheelT = setTimeout(function () { wheelT = 0; endMove(); }, 200);
  }

  /** popups open inside the big turned map element; bring one fully onto the screen */
  function keepPopupOnScreen(ev) {
    var el0 = ev.popup && ev.popup.getElement && ev.popup.getElement();
    var w0 = el0 && el0.querySelector('.leaflet-popup-content-wrapper'), x0 = el0 && el0.querySelector('.leaflet-popup-close-button');
    if (w0 && x0 && x0.parentNode !== w0) w0.appendChild(x0);       // the × turns with the popup, so it stays in its corner
    setTimeout(function () {
      var el = ev.popup && ev.popup.getElement && ev.popup.getElement();
      var w = el && el.querySelector('.leaflet-popup-content-wrapper');
      if (!w) return;
      var r = w.getBoundingClientRect(), pad = 12, top = 90, bottom = 110, dx = 0, dy = 0;
      if (r.left < pad) dx = pad - r.left; else if (r.right > window.innerWidth - pad) dx = window.innerWidth - pad - r.right;
      if (r.top < top) dy = top - r.top; else if (r.bottom > window.innerHeight - bottom) dy = window.innerHeight - bottom - r.bottom;
      if (dx || dy) { var s = state(); if (s) s.follow = false; moveBy(dx, dy); }
    }, 30);
  }

  /* ---------- open on my location ---------- */

  /** Called when the app opens or comes back to the screen (also from the native side with
      the phone's last known position): show where you are and follow the car again. */
  function focusMe(lat, lon) {
    if (!lmap) return;
    var s = state();
    if (s) s.follow = true;
    var fresh = s && s.pos && Date.now() - (s.lastFix || 0) < 20000;
    var p = fresh ? s.pos : (isFinite(lat) && isFinite(lon) ? [lat, lon] : (s && s.pos) || readLast());
    if (p) lmap.setView(p, Math.max(lmap.getZoom(), 15), { animate: false });
  }
  window.__kgFocus = focusMe;

  function rememberPosition() {
    var s = state(), last = null;
    setInterval(function () {
      if (s && s.pos && !s.sim && s.pos !== last) { last = s.pos; saveLast(s.pos); }
    }, 5000);
  }

  /* ---------- speed: the phone's own GPS speed (iPhone) ---------- */

  var nat = null;                     // { v: km/h, t: when } from the native side
  function speedEl() { return document.getElementById('speed'); }
  function showNative() {
    var el = speedEl(), s = state();
    if (!el || !nat || (s && s.sim)) return;
    var txt = String(Math.round(nat.v));
    if (el.textContent !== txt) el.textContent = txt;
  }
  window.__kgSpeed = function (v) {
    v = +v;
    if (!isFinite(v) || v < 0) return;
    var s = state();
    if (s && s.sim) return;           // the test drive in the menu shows its own speed
    nat = { v: v, t: Date.now() };
    if (s) s.kmh = v;                 // the page's own alerts on screen use the same, up-to-date speed
    showNative();
  };
  function watchSpeed() {
    var el = speedEl();
    if (!el || !window.MutationObserver) return;
    // after each position the page writes its own reading; keep the phone's while it is fresh
    new MutationObserver(function () { if (nat && Date.now() - nat.t < 3000) showNative(); })
      .observe(el, { childList: true, characterData: true, subtree: true });
  }

  /* ---------- set up ---------- */

  function setup() {
    lmap = theMap();
    box = document.getElementById('map');
    if (!lmap || !box) return false;

    var st = document.createElement('style'); st.id = 'kg-map-css'; st.textContent = CSS;
    document.head.appendChild(st);

    // Leaflet's own gestures would move the wrong way on a turned map: handled here instead
    ['dragging', 'touchZoom', 'doubleClickZoom', 'boxZoom', 'scrollWheelZoom'].forEach(function (h) {
      try { if (lmap[h]) lmap[h].disable(); } catch (e) {}
    });
    lmap.options.zoomSnap = 0;                       // smooth pinch-zoom

    box.classList.add('kg-rot');
    layout();
    setRot(0);

    box.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove, { capture: true, passive: false });
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    box.addEventListener('click', function (e) {
      if (Date.now() < noClickUntil) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    box.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', layout);
    window.addEventListener('orientationchange', function () { setTimeout(layout, 300); });
    lmap.on('popupopen', keepPopupOnScreen);

    var attr = document.createElement('div');
    attr.id = 'kgAttr'; attr.textContent = '© OpenStreetMap';
    document.body.appendChild(attr);

    compass = document.createElement('button');
    compass.id = 'kgCompass'; compass.type = 'button';
    compass.innerHTML = NEEDLE;
    compass.addEventListener('click', function () {
      if (headUp) { setHeadUp(false, true); animateRot(0); }          // heading-up -> north up
      else if (rot !== 0) animateRot(0);                              // turned by hand -> north up
      else { setHeadUp(true, true); anim++; focusMe(); }              // north up -> heading-up, back on the car
    });
    document.body.appendChild(compass);
    paintCompass();
    headingLoop();

    // open on my location: the phone's last known position (native) or the last one seen here
    var s = state();
    var start = APP.last && APP.last.length === 2 ? APP.last : readLast();
    if (start && !(s && s.pos)) lmap.setView(start, Math.max(lmap.getZoom(), 15), { animate: false });
    if (s) s.follow = true;
    rememberPosition();
    watchSpeed();
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') focusMe();
    });
    return true;
  }

  function trySetup() {
    if (setup()) return;
    var n = 0, t = setInterval(function () { if (setup() || ++n > 100) clearInterval(t); }, 100);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', trySetup); else trySetup();
})();
