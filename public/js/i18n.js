/* ConnectNow languages: English, Tamil (தமிழ்), Russian (Русский).
   The app is written in English. In Tamil or Russian, every English text the app shows (screens, buttons, placeholders,
   tooltips, popups, toasts and server messages) is swapped for its translation from js/lang-ta.js / js/lang-ru.js,
   also for parts of the page added later (a MutationObserver watches the page).
   A dictionary key may hold {1}, {2}… for changing parts (numbers, names); the translation puts them where they belong.
   What people write themselves (chat messages, posts, names in chat lines) is never translated: those parts are skipped.
   Changing the language saves it in this browser (and in the account, see app.js) and reloads the page. */
(() => {
  const KEY = 'cn_lang';
  const LANGS = { en: 'English', ta: 'தமிழ்', ru: 'Русский' };
  let lang = localStorage.getItem(KEY); if (!LANGS[lang]) lang = 'en';
  // Only the chosen language's words are downloaded (they run right after this file, before the app starts).
  if (lang !== 'en' && document.readyState === 'loading') document.write(`<script src="/js/lang-${lang}.js"><\/script>`);
  const dict = {}, cache = new Map(); let pats = null;
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

  function add(code, table) {
    dict[code] = Object.assign(dict[code] || {}, table); pats = null; cache.clear();
    if (code === lang) schedule(document.documentElement);
  }
  // Keys with {1}… become patterns: longest first, so the most exact one wins.
  function patterns() {
    if (pats) return pats;
    pats = Object.entries(dict[lang] || {}).filter(([k]) => /\{\d+\}/.test(k)).sort((a, b) => b[0].length - a[0].length)
      .map(([k, v]) => [new RegExp('^' + k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d+\}/g, '(.+?)') + '$'), v]);
    return pats;
  }
  function tr(s) {
    if (lang === 'en' || s == null) return s;
    const n = norm(s); if (!/[A-Za-z]{2}/.test(n)) return s;
    let out = cache.get(n);
    if (out === undefined) {
      const d = dict[lang] || {}; out = Object.hasOwn(d, n) ? d[n] : null;
      if (out === null) for (const [re, v] of patterns()) { const m = n.match(re); if (m) { out = v.replace(/\{(\d+)\}/g, (_, i) => (m[+i] == null ? '' : tr(m[+i]))); break; } }
      if (cache.size > 5000) cache.clear(); cache.set(n, out);
    }
    if (out === null) return s;
    return s.match(/^\s*/)[0] + out + s.match(/\s*$/)[0];
  }

  // Never translated: code, typing boxes, and what people wrote (chat bubbles, live/video chat lines, posts).
  const SKIP = 'script,style,textarea,code,pre,[translate="no"],.notr,.wa-txt,.wa-name,.vc-msg:not(.lv-sys):not(.lv-gift),.lv-gname';
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  const fixAttrs = (el) => { for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const x = tr(v); if (x !== v) el.setAttribute(a, x); } } };
  const fixText = (t) => { const v = tr(t.nodeValue); if (v !== t.nodeValue) t.nodeValue = v; };
  const skipped = (el) => !!(el && el.closest && el.closest(SKIP));
  function apply(root) {
    if (lang === 'en' || !root) return;
    if (root.nodeType === 3) { if (!skipped(root.parentElement)) fixText(root); return; }
    if (root.nodeType !== 1 || skipped(root)) return;
    fixAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      { acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    let n; while ((n = w.nextNode())) { if (n.nodeType === 3) fixText(n); else fixAttrs(n); }
  }
  // New parts of the page are translated in one go just before the browser paints them.
  const pending = new Set(); let queued = false;
  function schedule(node) { pending.add(node); if (!queued) { queued = true; queueMicrotask(flush); } }
  function flush() { queued = false; const list = [...pending]; pending.clear(); list.forEach(apply);
    // Only when it changes: setting the title (even to the same text) is itself a page change, which would loop forever.
    const tt = tr(document.title); if (tt !== document.title) document.title = tt; }

  if (lang !== 'en') {
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach(schedule);
        else if (m.type === 'characterData') { if (!skipped(m.target.parentElement)) fixText(m.target); }
        else if (m.type === 'attributes' && !skipped(m.target)) fixAttrs(m.target);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // Popups (confirm / prompt / alert) are translated too.
    const oc = window.confirm.bind(window), op = window.prompt.bind(window), oa = window.alert.bind(window);
    window.confirm = (m) => oc(tr(m)); window.prompt = (m, d) => op(tr(m), d); window.alert = (m) => oa(tr(m));
  }
  document.documentElement.lang = lang;

  function set(code, { reload = true } = {}) {
    if (!LANGS[code]) return;
    localStorage.setItem(KEY, code);
    if (code !== lang && reload) location.reload();
  }
  // The 3 language buttons (Profile, Settings, login page). Language names are always in their own language.
  const buttons = (cls = '') => `<div class="lang-pick ${cls}" role="group" aria-label="Language" translate="no">${Object.entries(LANGS)
    .map(([k, n]) => `<button type="button" class="${k === lang ? 'on' : ''}" data-setlang="${k}" aria-pressed="${k === lang}">${n}</button>`).join('')}</div>`;

  window.CNI18n = { LANGS, get lang() { return lang; }, add, tr, apply, set, buttons };
})();
