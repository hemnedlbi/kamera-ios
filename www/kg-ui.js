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
    '#kgVoice button{flex:1;white-space:nowrap;padding:9px 12px}'
  ].join('\n');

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
})();
