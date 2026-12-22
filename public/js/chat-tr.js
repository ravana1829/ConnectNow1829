/* Chat auto-translate on the screen (Random chat, Video chat, Group chat, Live comments).
   The chat code wraps other people's message text in <span class="tx" data-tl="sender's app language">
   (CNTr.span). When such a span scrolls into view and the reader's app language is different,
   its text goes to /api/translate (up to 20 at a time) and is swapped for the translation,
   with a small "See original" switch under it. Your own messages are never sent. */
(() => {
  const TA = /[\u0B80-\u0BFF]/, RU = /[\u0400-\u04FF]/, LETTER = /\p{L}/u;
  let off = false; // set when the server says the feature is not available
  const on = () => { const u = typeof CN !== 'undefined' && CN.S.user; return !off && !!(u && u.trAvail && u.autoTr); };
  const T = (s) => (window.CNI18n ? CNI18n.tr(s) : s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Skip messages the reader can already read, so they cost nothing.
  function needs(text, from, to) {
    if (!LETTER.test(text)) return false;                       // only emoji / numbers
    if ((to === 'ta' && TA.test(text)) || (to === 'ru' && RU.test(text))) return false;
    const foreign = (to !== 'ta' && TA.test(text)) || (to !== 'ru' && RU.test(text));
    return from !== to || foreign;                              // English letters from a Tamil / Russian user may be Tanglish etc.
  }

  let queue = [], timer = null;
  const later = () => { clearTimeout(timer); timer = setTimeout(flush, 150); };
  const seen = new IntersectionObserver((list) => list.forEach((e) => { if (e.isIntersecting) { seen.unobserve(e.target); queue.push(e.target); later(); } }));

  async function flush() {
    const els = queue.splice(0, 20).filter((el) => el.isConnected); if (queue.length) later();
    if (!els.length || !on()) return;
    els.forEach((el) => el.classList.add('tx-busy'));
    let r = null;
    try { r = await CN.api('/translate', { method: 'POST', body: { texts: els.map((el) => el.dataset.orig), to: CNI18n.lang } }); }
    catch (e) { if (e.status === 503) off = true; }
    els.forEach((el, i) => { el.classList.remove('tx-busy'); const it = r && r.items && r.items[i]; if (it && !it.same && it.text) show(el, it.text); });
  }

  function show(el, text) {
    el.dataset.tr = text; el.textContent = text; el.classList.add('tx-done');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tx-sw'; b.setAttribute('translate', 'no');
    const label = () => { b.textContent = '🌐 ' + T(el.classList.contains('tx-done') ? 'See original' : 'Show translation'); };
    b.onclick = (e) => { e.stopPropagation(); const tr = el.classList.toggle('tx-done'); el.textContent = tr ? el.dataset.tr : el.dataset.orig; label(); };
    label(); el.after(b);
  }

  function scan(root) {
    if (!root.querySelectorAll) return;
    const list = root.matches && root.matches('.tx') ? [root] : root.querySelectorAll('.tx:not([data-orig])');
    for (const el of list) {
      if (el.dataset.orig != null) continue;
      el.dataset.orig = el.textContent;
      if (on() && needs(el.dataset.orig, el.dataset.tl || 'en', CNI18n.lang)) seen.observe(el);
    }
  }
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) scan(n); })
    .observe(document.documentElement, { childList: true, subtree: true });

  window.CNTr = {
    // HTML for message text written by someone else. lang = their app language.
    span: (text, lang, cls = '') => `<span class="tx ${cls}" data-tl="${esc(lang || 'en')}">${esc(text)}</span>`,
  };
})();
