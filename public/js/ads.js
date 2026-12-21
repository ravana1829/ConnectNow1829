// ---------- Ad places ----------
// Every place where an ad may show is an empty box made by CNAds.slot(name, size). The box has its own space on the
// page, so it never covers chat messages, faces / video or buttons.
//
// Until an ad network is connected the boxes stay hidden, so the site looks exactly the same as before.
// To SEE every ad place (grey "AD" boxes), open the app once with  ?adtest=1  (and  ?adtest=0  to hide them again).
//
// Connecting an ad network later = one call, in one place:
//   CNAds.connect((box, { name, size }) => { /* put the network's ad code inside box */ });
// Every ad place on every page (now and when pages open later) is then filled automatically.
//
// sizes: top (top bar banner) · side (bottom of the left menu, laptop) · hero (big Home banner)
//        vert (tall ad next to a chat / video) · square (Live preview) · strip (small banner)
(() => {
  const q = new URLSearchParams(location.search).get('adtest');
  if (q === '1') localStorage.setItem('cn_adtest', '1'); else if (q !== null) localStorage.removeItem('cn_adtest');
  const testing = localStorage.getItem('cn_adtest') === '1';
  let fill = null, queued = false;

  const shown = (el) => el.getClientRects().length > 0; // not display:none (e.g. a laptop-only place on a phone)
  const run = () => {
    queued = false; if (!fill) return;
    document.querySelectorAll('.ad:not([data-ready])').forEach((el) => {
      if (!shown(el)) return;
      el.dataset.ready = '1';
      try { fill(el, { name: el.dataset.ad, size: el.dataset.size }); } catch (e) { el.dataset.ready = 'error'; }
    });
  };
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };

  window.CNAds = {
    testing,
    // extra: 'ad-desk' = laptop only, 'ad-mob' = phone only
    slot: (name, size, extra = '') => `<div class="ad ad-${size}${extra ? ' ' + extra : ''}" data-ad="${name}" data-size="${size}" aria-label="Advertisement"></div>`,
    connect(fn) {
      fill = fn; document.documentElement.classList.add('ads-on');
      new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
      addEventListener('resize', later); later();
    },
  };
  if (testing) document.documentElement.classList.add('ads-on', 'ads-test');
})();
