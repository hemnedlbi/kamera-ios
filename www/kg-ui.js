/*
 TCK — extra settings for the iPhone and Android apps (injected into camera.4chra.com).
 Design & Development Hemn A.Muhammad

 Adds section titles to the settings sheet, the alert-voice choice (Kurdish voice or the
 old beeps, with a "listen" button) and an "About" section (version, share, rate).
 The native side sets window.__kgApp = { platform, version } before this runs.
*/
(function () {
  if (window.__kgUi) return; window.__kgUi = true;
  var APP = window.__kgApp || {};

  function post(m) {
    try {
      if (window.webkit && webkit.messageHandlers && webkit.messageHandlers.kameraGuard) webkit.messageHandlers.kameraGuard.postMessage(m);
      else if (window.KameraAndroid) window.KameraAndroid.post(JSON.stringify(m));
    } catch (e) {}
  }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function settingsObj() { var kc = window.__kc; return kc && kc.settings; }
  function voiceMode() { var s = settingsObj(); return (s && s.voice) || 'voice'; }
  function setVoice(v) {
    var s = settingsObj();
    if (s) { s.voice = v; try { localStorage.setItem('kc_settings', JSON.stringify(s)); } catch (e) {} }
    post({ cmd: 'voice', voice: v });
  }

  var CSS = [
    '.kg-title{font-size:12.5px;font-weight:700;letter-spacing:.2px;color:var(--muted);margin:16px 6px 7px}',
    '.kg-title:first-of-type{margin-top:8px}',
    '.kg-row-btn{display:flex;align-items:center;justify-content:space-between;width:100%;font:inherit;color:inherit;background:none;border:0;padding:0;text-align:inherit;cursor:pointer}',
    '.kg-play{font:inherit;font-size:13px;border:0;border-radius:9px;padding:7px 14px;background:var(--green);color:#fff;font-weight:700;cursor:pointer}',
    '.kg-val{color:var(--muted);direction:ltr;unicode-bidi:isolate}',
    '.row.kg-col{flex-direction:column;align-items:stretch;gap:10px}',
    '#kgVoice{width:100%}',
    '#kgVoice button{flex:1;white-space:nowrap;padding:9px 12px}',
    '#kgGuide .sheet-card{line-height:1.75}',
    '#kgGuide p{margin:0 2px 12px;color:var(--muted)}',
    '#kgGuide .kg-step{display:flex;gap:10px;align-items:flex-start;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:11px 12px;margin:0 0 8px}',
    '#kgGuide .kg-num{flex:0 0 26px;height:26px;border-radius:50%;background:var(--green);color:#fff;font-weight:800;display:flex;align-items:center;justify-content:center;font-size:14px}',
    '#kgGuide .kg-part{font-weight:800;margin:14px 2px 8px}',
    '#kgGuide b{direction:ltr;unicode-bidi:isolate;white-space:nowrap}',
    '#kgGuide .kg-copy-row{display:flex;align-items:center;gap:8px;margin-top:8px;background:var(--card-2);border-radius:10px;padding:8px 10px}',
    '#kgGuide .kg-sentence{flex:1;white-space:normal;font-size:14px;text-align:left}',
    '#kgGuide .kg-copy{flex:0 0 auto;border:0;border-radius:8px;padding:6px 12px;background:var(--green);color:#fff;font:inherit;font-size:13px;font-weight:700;cursor:pointer}',
    '#kgGuide .kg-go{width:100%;margin-top:8px;border:0;border-radius:14px;padding:14px;background:var(--green);color:#fff;font:inherit;font-weight:800;cursor:pointer}'
  ].join('\n');

  // short message at the bottom of the page (the native side calls it, e.g. after «وەستان»)
  var toastT;
  window.__kgToast = function (msg) {
    var t = document.getElementById('toast'); if (!t) return;
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 6000);
  };

  // iPhone: a one-time guide so the iPhone opens TCK by itself when driving starts
  // (Driving Focus + a Shortcuts automation; needs no CarPlay or Bluetooth)
  // iOS 27 has no Automation tab: an automation is a trigger at the top of a shortcut,
  // made by describing it in words or from the "Automation" group of actions
  var IOS27 = (+APP.ios || 0) >= 27;
  var SENTENCE = 'When Driving Focus turns on, open TCK';
  function step(n, html) { return '<div class="kg-step"><span class="kg-num">' + n + '</span><span>' + html + '</span></div>'; }
  var PART2 = IOS27
    ? step('٤', 'ئەپی <b>Shortcuts</b> بکەرەوە و دوگمەی <b>+</b> دابگرە. یان دوگمە سەوزەکەی خوارەوەی ئەم پەڕەیە دابگرە، ڕاستەوخۆ دەیکاتەوە.') +
      step('٥', 'لە خانەی <b>Describe a shortcut</b> ئەم ڕستەیە بنووسە و بینێرە:' +
        '<span class="kg-copy-row"><b class="kg-sentence">' + SENTENCE + '</b><button class="kg-copy" id="kgCopy">کۆپی</button></span>') +
      step('٦', 'ئەگەر پرسیاری Focus ی کرد، <b>Driving</b> هەڵبژێرە. Shortcut ەکە دەبێت ئەمە بێت: <b>When Driving Is Turned On</b> و <b>Open TCK</b>. ئەگەر لە تیری تەنیشتیدا <b>Ask Before Running</b> هەبوو، بیکوژێنەوە. پاشان تیری گەڕانەوە دابگرە.') +
      step('٧', 'ئەگەر ئەو خانەیە نەبوو: <b>Edit</b> دابگرە، لە لیستی کردارەکان بەشی <b>Automation</b> هەڵبژێرە، پاشان <b>Focus</b> و <b>Driving</b>. دواتر <b>Open App</b> زیاد بکە و TCK هەڵبژێرە.')
    : step('٤', 'ئەپی <b>Shortcuts</b> بکەرەوە. لە خوارەوەی شاشەکە <b>Automation</b> هەڵبژێرە (نەک <b>Shortcuts</b>)، پاشان دوگمەی <b>+</b> لە سەرەوە دابگرە.') +
      step('٥', '<b>Focus</b> هەڵبژێرە، پاشان <b>Driving</b>، پاشان <b>When Turning On</b>.') +
      step('٦', '<b>Run Immediately</b> هەڵبژێرە و <b>Next</b> دابگرە.') +
      step('٧', '<b>New Blank Automation</b> دابگرە، پاشان <b>Add Action</b>.') +
      step('٨', 'بگەڕێ بۆ <b>Open App</b>، TCK هەڵبژێرە و <b>Done</b> دابگرە.');
  var GUIDE =
    '<div class="sheet-card"><h3>با ئایفۆن خۆی TCK بکاتەوە</h3>' +
    '<p>ئەگەر ئەپەکە بە تەواوی دابخەیت، ڕەنگە ئایفۆن جارێکی تر خۆی نەیکاتەوە. بەم ڕێکخستنە، هەر کە دەست بە لێخوڕین دەکەیت، ئایفۆن خۆی TCK دەکاتەوە. تەنها یەکجار دەیکەیت.</p>' +
    '<div class="kg-part">یەکەم: ئایفۆن بزانێت کەی لێدەخوڕیت</div>' +
    step('١', 'ئەپی <b>Settings</b> بکەرەوە، بڕۆ بۆ <b>Focus</b> و پاشان <b>Driving</b>. ئەگەر <b>Driving</b> لە لیستەکەدا نەبوو، دوگمەی <b>+</b> لە سەرەوە دابگرە و <b>Driving</b> زیاد بکە.') +
    step('٢', '<b>While Driving</b> دابگرە و <b>Automatically</b> هەڵبژێرە.') +
    step('٣', 'لە هەمان شوێن، لە بەشی <b>Apps</b>، TCK زیاد بکە بۆ ئەوەی ئاگادارکردنەوەکانی بێدەنگ نەکرێن.') +
    '<div class="kg-part">دووەم: ئایفۆن TCK بکاتەوە</div>' + PART2 +
    '<button class="kg-go" id="kgOpenShortcuts">' + (IOS27 ? 'دروستکردنی Shortcut لە ئەپی Shortcuts' : 'کردنەوەی ئەپی Shortcuts') + '</button>' +
    '<button class="close" id="kgGuideClose">داخستن</button></div>';

  function openGuide() {
    var g = document.getElementById('kgGuide');
    if (!g) {
      g = el('div', 'sheet', GUIDE); g.id = 'kgGuide';
      document.body.appendChild(g);
      g.addEventListener('click', function (e) { if (e.target === g) g.hidden = true; });
      g.querySelector('#kgGuideClose').onclick = function () { g.hidden = true; };
      g.querySelector('#kgOpenShortcuts').onclick = function () { post({ cmd: 'shortcuts' }); };
      var cp = g.querySelector('#kgCopy');
      if (cp) cp.onclick = function () {
        post({ cmd: 'copy', text: SENTENCE });
        try { navigator.clipboard && navigator.clipboard.writeText(SENTENCE).catch(function () {}); } catch (e) {}
        cp.textContent = 'کۆپی کرا ✓';
        setTimeout(function () { cp.textContent = 'کۆپی'; }, 2500);
      };
    }
    g.hidden = false;
    try { localStorage.setItem('kg_guide_seen', '1'); } catch (e) {}
  }

  // shown by itself once, on the second time the app is opened (not on top of the first permission prompts)
  if (APP.platform === 'ios') {
    try {
      var n = (+localStorage.getItem('kg_opens') || 0) + 1;
      localStorage.setItem('kg_opens', String(n));
      if (n >= 2 && !localStorage.getItem('kg_guide_seen')) setTimeout(openGuide, 4000);
    } catch (e) {}
  }

  var ICON = {
    share: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 15V3M7.5 7.5 12 3l4.5 4.5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>',
    star: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>'
  };

  function titleBefore(node, text) {
    if (!node || (node.previousElementSibling && node.previousElementSibling.classList.contains('kg-title'))) return;
    node.parentNode.insertBefore(el('div', 'kg-title', text), node);
  }

  function build() {
    var card = document.querySelector('#menuSheet .sheet-card');
    if (!card || card.__kg) return !!card;
    card.__kg = true;
    var st = el('style'); st.id = 'kg-ui-css'; st.textContent = CSS; document.head.appendChild(st);

    var theme = document.getElementById('setTheme'), dist = document.getElementById('setDist'),
        auto = document.getElementById('setAuto'), sound = document.getElementById('setSound');
    var gTheme = theme && theme.closest('.group'), gAlert = dist && dist.closest('.group'),
        gAuto = auto && auto.closest('.group'), gSound = sound && sound.closest('.group');
    titleBefore(gTheme, 'پیشاندان');
    titleBefore(gAlert, 'ئاگادارکردنەوە');
    titleBefore(gAuto, 'دەستپێکردن');
    titleBefore(gSound, 'دەنگ و لەرزین');

    // what «وەستان» does: with auto-start on it only pauses until the next drive (KameraGuard)
    var autoSub = auto && auto.closest('.row') && auto.closest('.row').querySelector('small.sub');
    if (autoSub && !autoSub.__kg) {
      autoSub.__kg = true;
      autoSub.appendChild(el('span', null, '<br>کە «وەستان» دادەگریت، تەنها تا لێخوڕینی داهاتوو دەوەستێت و پاشان خۆی دەست پێدەکاتەوە. ئەگەر ئەمە بکوژێنیتەوە، «وەستان» بە تەواوی دەیوەستێنێت.'));
    }

    // iPhone: guide to make the iPhone open TCK by itself when driving starts
    if (APP.platform === 'ios' && gAuto) {
      var gGuide = el('div', 'group');
      gGuide.innerHTML = '<div class="row"><button class="kg-row-btn" id="kgGuideBtn"><span>ئایفۆن خۆی TCK بکاتەوە' +
        '<small class="sub">ڕێکخستنێکی یەکجاری: هەر کە لێدەخوڕیت، ئایفۆن خۆی ئەپەکە دەکاتەوە</small></span><span class="kg-val">‹</span></button></div>';
      gAuto.parentNode.insertBefore(gGuide, gAuto.nextSibling);
      gGuide.querySelector('#kgGuideBtn').onclick = openGuide;
    }

    // alert voice: Kurdish voice or the old beeps
    if (gSound) {
      var gVoice = el('div', 'group');
      gVoice.innerHTML =
        '<div class="row kg-col"><span>جۆری دەنگ<small class="sub">دەنگی کەس بە کوردی دەڵێت: «ئاگادار بە، کامێرا لە پێشتە» و سنووری خێرایی</small></span>' +
        '<div class="seg" id="kgVoice"><button data-v="voice">🗣️ دەنگی کەس</button><button data-v="beep">🔔 بیپ</button></div></div>' +
        '<div class="row"><span>گوێ لێگرتن</span><button class="kg-play" id="kgPlay">▶ لێدان</button></div>';
      gSound.parentNode.insertBefore(gVoice, gSound.nextSibling);
      titleBefore(gVoice, 'دەنگی ئاگادارکردنەوە');
      var seg = gVoice.querySelector('#kgVoice');
      var paint = function () {
        var v = voiceMode();
        Array.prototype.forEach.call(seg.children, function (b) {
          var on = b.dataset.v === v;
          b.classList.toggle('on', on); b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
      };
      Array.prototype.forEach.call(seg.children, function (b) {
        b.onclick = function () { setVoice(b.dataset.v); paint(); post({ cmd: 'preview', voice: b.dataset.v }); };
      });
      gVoice.querySelector('#kgPlay').onclick = function () { post({ cmd: 'preview', voice: voiceMode() }); };
      paint();
      post({ cmd: 'voice', voice: voiceMode() });
    }

    // about: version · share · rate
    var btns = card.querySelector('.btns');
    var gAbout = el('div', 'group');
    var store = APP.platform === 'android' ? 'Google Play' : 'App Store';
    gAbout.innerHTML =
      '<div class="row"><span>وەشان</span><span class="kg-val">' + (APP.version || '') + '</span></div>' +
      '<div class="row"><button class="kg-row-btn" id="kgShare"><span>ناردنی ئەپەکە بۆ هاوڕێ</span>' + ICON.share + '</button></div>' +
      '<div class="row"><button class="kg-row-btn" id="kgRate"><span>هەڵسەنگاندن لە ' + store + '<small class="sub">ئەستێرەکانت یارمەتی خەڵکی تر دەدەن ئەپەکە بدۆزنەوە</small></span>' + ICON.star + '</button></div>';
    if (btns) card.insertBefore(gAbout, btns); else card.appendChild(gAbout);
    titleBefore(gAbout, 'دەربارە');
    gAbout.querySelector('#kgShare').onclick = function () { post({ cmd: 'share' }); };
    gAbout.querySelector('#kgRate').onclick = function () { post({ cmd: 'rate' }); };
    return true;
  }

  function tryBuild() { if (!build()) { var n = 0, t = setInterval(function () { if (build() || ++n > 200) clearInterval(t); }, 100); } }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tryBuild); else tryBuild();

  // ---------------------------------------------------------------- HUD: the screen reflected in the windshield
  // The phone lies flat on the dashboard; a black screen with very large numbers, mirrored so the
  // reflection reads the right way round. Black does not reflect, so only the numbers show on the glass.
  // It reads what the page already shows (speed, camera ahead, speed limit, average-speed zone).
  // Native (cmd 'hud'): full brightness and the screen stays on while it is open.
  var HUD_CSS = [
    '#kgHud{position:fixed;inset:0;z-index:99999;background:#000;color:#fff;display:flex;align-items:center;justify-content:center;-webkit-user-select:none;user-select:none;touch-action:manipulation}',
    '#kgHud[hidden]{display:none}',
    '#kgHud .h-in{display:flex;flex-direction:column;align-items:center;width:100%;direction:ltr}',
    '#kgHud.mirror .h-in{transform:scaleX(-1)}',
    '#kgHud .h-speed{font-size:44vmin;font-weight:800;line-height:.88;color:#3dff8a;font-variant-numeric:tabular-nums;letter-spacing:-.02em}',
    '#kgHud .h-unit{font-size:5.5vmin;color:#8a8a8a;margin-top:1vmin;font-weight:700}',
    '#kgHud.over .h-speed{color:#ff3b30}',
    '#kgHud .h-row{display:flex;align-items:center;justify-content:center;gap:6vmin;margin-top:5vmin;min-height:22vmin}',
    '#kgHud .h-limit{width:21vmin;height:21vmin;box-sizing:border-box;border-radius:50%;border:2.4vmin solid #ff3b30;display:flex;align-items:center;justify-content:center;font-size:9.5vmin;font-weight:800;color:#fff}',
    '#kgHud .h-cam{display:flex;align-items:center;gap:2.5vmin;font-size:11vmin;font-weight:800;color:#ffd60a}',
    '#kgHud .h-cam svg{width:11vmin;height:11vmin;fill:none;stroke:#ffd60a;stroke-width:2.2;stroke-linejoin:round}',
    '#kgHud .h-avg{font-size:7vmin;font-weight:800;color:#64b5ff;margin-top:3vmin}',
    '#kgHud .h-avg.over{color:#ff3b30}',
    '#kgHud [hidden]{display:none!important}',
    '#kgHud .h-ctl{position:absolute;left:0;right:0;bottom:calc(env(safe-area-inset-bottom) + 22px);display:flex;gap:12px;justify-content:center;opacity:0;pointer-events:none;transition:opacity .2s}',
    '#kgHud .h-tip{position:absolute;left:16px;right:16px;top:calc(env(safe-area-inset-top) + 14px);text-align:center;font-size:14px;line-height:1.7;color:#9a9a9a;opacity:0;transition:opacity .2s}',
    '#kgHud.ctl .h-ctl,#kgHud.ctl .h-tip{opacity:1;pointer-events:auto}',
    '#kgHud .h-ctl button{border:0;border-radius:14px;padding:13px 20px;background:#1c1c1e;color:#fff;font:inherit;font-weight:700;font-size:15px;cursor:pointer}',
    '#kgHud .h-ctl .h-close{background:#ff3b30}',
    '#kgHudBtn{font-family:inherit;font-weight:800;font-size:11px;letter-spacing:.3px;color:var(--text)}'
  ].join('\n');
  var CAM_SVG = '<svg viewBox="0 0 24 24"><path d="M4 8h3l1.6-2.4A1.5 1.5 0 0 1 9.9 5h4.2a1.5 1.5 0 0 1 1.3.6L17 8h3a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8z"/><circle cx="12" cy="13.3" r="3.4"/></svg>';
  var hud, hudTimer, ctlTimer;
  function byId(id) { return document.getElementById(id); }
  function txt(id) { var e = byId(id); return e ? (e.textContent || '').trim() : ''; }
  function shown(id) { var e = byId(id); return !!(e && !e.hidden); }

  function hudTick() {
    var speed = parseInt(txt('speed'), 10) || 0;
    var alertOn = shown('alert');
    var limit = shown('limit') ? parseInt(txt('limitVal'), 10) || 0 : 0;
    if (alertOn) { var m = txt('alertSub').match(/\d+/); if (m) limit = +m[0]; }
    var s = settingsObj(), margin = s && !isNaN(parseFloat(s.margin)) ? parseFloat(s.margin) : 5;
    var over = (alertOn && byId('alert').classList.contains('over')) || (limit > 0 && speed > limit + margin);
    hud.classList.toggle('over', !!over);
    hud.querySelector('.h-speed').textContent = speed;
    var lim = hud.querySelector('.h-limit');
    lim.hidden = !limit; lim.textContent = limit || '';
    var cam = hud.querySelector('.h-cam');
    cam.hidden = !alertOn;
    if (alertOn) cam.querySelector('span').textContent = txt('alertDist');
    var avg = hud.querySelector('.h-avg');
    avg.hidden = !shown('avg');
    if (!avg.hidden) {
      avg.textContent = 'AVG ' + txt('avgVal') + ' / ' + txt('avgLim');
      avg.classList.toggle('over', !!(byId('avg') && byId('avg').classList.contains('over')));
    }
  }

  function showHudControls() {
    hud.classList.add('ctl');
    clearTimeout(ctlTimer);
    ctlTimer = setTimeout(function () { hud.classList.remove('ctl'); }, 4000);
  }
  function hudMirrored() { try { return localStorage.getItem('kg_hud_mirror') !== '0'; } catch (e) { return true; } }

  function openHud() {
    if (!hud) {
      var st = el('style'); st.textContent = HUD_CSS; document.head.appendChild(st);
      hud = el('div', null,
        '<div class="h-in"><div class="h-speed">0</div><div class="h-unit">km/h</div>' +
        '<div class="h-row"><div class="h-cam" hidden>' + CAM_SVG + '<span></span></div><div class="h-limit" hidden></div></div>' +
        '<div class="h-avg" hidden></div></div>' +
        '<div class="h-tip">مۆبایلەکە بە پاڵکەوتوویی لەسەر داشبۆرد دابنێ، سەری مۆبایلەکە بەرەو خۆت بێت. شەو باشترین دەردەکەوێت.</div>' +
        '<div class="h-ctl"><button class="h-mirror"></button><button class="h-close">داخستن</button></div>');
      hud.id = 'kgHud'; hud.hidden = true;
      document.body.appendChild(hud);
      var mirrorBtn = hud.querySelector('.h-mirror');
      var paintMirror = function () {
        var on = hudMirrored();
        hud.classList.toggle('mirror', on);
        mirrorBtn.textContent = on ? 'وێنەی ئاسایی' : 'وێنەی پێچەوانە';
      };
      hud.paintMirror = paintMirror;
      hud.addEventListener('click', function (e) {
        if (e.target.closest('.h-close')) { closeHud(); return; }
        if (e.target.closest('.h-mirror')) {
          try { localStorage.setItem('kg_hud_mirror', hudMirrored() ? '0' : '1'); } catch (er) {}
          paintMirror();
        }
        showHudControls();
      });
    }
    hud.paintMirror();
    hud.hidden = false;
    post({ cmd: 'hud', on: true });
    hudTick();
    clearInterval(hudTimer); hudTimer = setInterval(hudTick, 250);
    showHudControls();
  }

  function closeHud() {
    if (!hud) return;
    hud.hidden = true;
    clearInterval(hudTimer);
    post({ cmd: 'hud', on: false });
  }

  // HUD button under the light/dark button at the top of the map
  function addHudButton() {
    var theme = byId('btnTheme');
    if (!theme || byId('kgHudBtn')) return !!theme;
    var b = el('button', 'pill round', 'HUD');
    b.id = 'kgHudBtn'; b.setAttribute('aria-label', 'پیشاندان لەسەر جامی ئۆتۆمبێل'); b.title = 'HUD';
    b.onclick = openHud;
    theme.parentNode.insertBefore(b, theme.nextSibling);
    return true;
  }
  if (!addHudButton()) { var hn = 0, ht = setInterval(function () { if (addHudButton() || ++hn > 200) clearInterval(ht); }, 100); }
  window.__kgHud = { open: openHud, close: closeHud };
})();
