/* Язык сайта: сам по языку системы, можно выбрать вручную (кнопка снизу справа), выбор запоминается. */
(function () {
  'use strict';
  var KEY = 'glyph.lang';
  var LANGS = [['ru', 'Русский'], ['uk', 'Українська'], ['en', 'English']];
  function detect() {
    try { var s = localStorage.getItem(KEY); if (s === 'ru' || s === 'uk' || s === 'en') return s; } catch (e) { /* без хранилища */ }
    var list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']);
    for (var i = 0; i < list.length; i++) {
      var l = String(list[i] || '').toLowerCase();
      if (l.indexOf('uk') === 0) return 'uk';
      if (l.indexOf('ru') === 0 || l.indexOf('be') === 0 || l.indexOf('kk') === 0) return 'ru';
      if (l.indexOf('en') === 0) return 'en';
    }
    return 'en';
  }
  var cur = detect();
  var listeners = [];
  window.GlyphLang = {
    get: function () { return cur; },
    onChange: function (fn) { listeners.push(fn); fn(cur); },
    set: function (l) {
      cur = l;
      try { localStorage.setItem(KEY, l); } catch (e) { /* без хранилища */ }
      document.documentElement.lang = l;
      listeners.forEach(function (fn) { fn(l); });
      paint();
    }
  };
  document.documentElement.lang = cur;

  var css = '.lang-sw{position:fixed;right:max(14px,env(safe-area-inset-right));bottom:max(14px,env(safe-area-inset-bottom));z-index:50;font:600 13px/1 Inter,"Segoe UI",system-ui,sans-serif}'
    + '.lang-sw>button{display:flex;align-items:center;gap:6px;height:36px;padding:0 12px;border-radius:999px;border:1px solid rgba(255,255,255,.14);background:rgba(23,23,28,.85);backdrop-filter:blur(8px);color:#f4f4f6;cursor:pointer;font:inherit}'
    + '.lang-sw>button:hover{border-color:rgba(255,255,255,.3)}'
    + '.lang-sw ul{position:absolute;right:0;bottom:44px;margin:0;padding:6px;list-style:none;min-width:150px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:#17171c;box-shadow:0 14px 40px rgba(0,0,0,.5)}'
    + '.lang-sw ul[hidden]{display:none!important}.lang-sw ul{display:block;gap:0;text-align:left}'
    + '.lang-sw li{padding:0;margin:0;border:0;border-radius:0;background:none;font-size:inherit}'
    + '.lang-sw li button{width:100%;text-align:left;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:#d6d6dc;cursor:pointer;font:inherit}'
    + '.lang-sw li button:hover{background:rgba(255,255,255,.07);color:#fff}'
    + '.lang-sw li button[aria-checked="true"]{color:#c084fc}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var box, btn, menu;
  function paint() {
    if (!btn) return;
    btn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.7 5.7 3.7 9s-1.2 6.3-3.7 9c-2.5-2.7-3.7-5.7-3.7-9S9.5 5.7 12 3z"/></svg>' + cur.toUpperCase();
    btn.setAttribute('aria-label', cur === 'uk' ? 'Мова' : cur === 'ru' ? 'Язык' : 'Language');
    menu.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-checked', b.dataset.l === cur ? 'true' : 'false'); });
  }
  function build() {
    box = document.createElement('div'); box.className = 'lang-sw';
    btn = document.createElement('button'); btn.type = 'button'; btn.setAttribute('aria-haspopup', 'true');
    menu = document.createElement('ul'); menu.hidden = true; menu.setAttribute('role', 'menu');
    LANGS.forEach(function (x) {
      var li = document.createElement('li');
      var b = document.createElement('button'); b.type = 'button'; b.dataset.l = x[0]; b.textContent = x[1]; b.setAttribute('role', 'menuitemradio');
      b.onclick = function () { menu.hidden = true; window.GlyphLang.set(x[0]); };
      li.appendChild(b); menu.appendChild(li);
    });
    btn.onclick = function (e) { e.stopPropagation(); menu.hidden = !menu.hidden; };
    document.addEventListener('click', function () { menu.hidden = true; });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') menu.hidden = true; });
    box.appendChild(menu); box.appendChild(btn); document.body.appendChild(box);
    paint();
  }
  if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
})();
