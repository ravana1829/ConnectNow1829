/* ConnectNow app: login, home, community posts, wallet + rewards, ranking, profile.  Real-time screens are in rt.js */
const CN = (() => {
  const SERVER = window.CN_SERVER || '';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const S = { user: null, cfg: null, socket: null, cleanup: null, screen: null, navigation: 0 };
  const token = () => localStorage.getItem('cn_token');
  const fmt = (s) => new Date(/^\d{4}-\d{2}-\d{2} \d/.test(s) ? s.replace(' ', 'T') + 'Z' : s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

  async function api(path, opts = {}) {
    const headers = {}; if (token()) headers.Authorization = 'Bearer ' + token();
    if (opts.body) headers['Content-Type'] = 'application/json';
    let res;
    try { res = await fetch(SERVER + '/api' + path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined }); }
    catch { throw new Error('Cannot reach the server. Check your internet / make sure the server is running.'); }
    const data = await res.json().catch(() => ({}));
    if ((res.status === 401 || res.status === 403) && token() && path !== '/auth/login' && !S.booting) { if (/suspended|expired|login/i.test(data.error || '')) { logout(data.error); } }
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { data, status: res.status });
    return data;
  }
  function toast(msg, type = 'info') {
    const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), type === 'error' ? 5000 : 3000);
  }
  async function busy(btn, fn) { if (btn) btn.disabled = true; try { return await fn(); } catch (e) { toast(e.message, 'error'); } finally { if (btn) btn.disabled = false; } }
  const loadScript = (src) => new Promise((ok, no) => { if ($(`script[src="${src}"]`)) return ok(); const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load ' + src)); document.head.appendChild(s); });

  // ---------- session ----------
  function logout(msg) {
    try { S.socket && S.socket.disconnect(); } catch { /* ignore */ }
    localStorage.removeItem('cn_token'); S.user = null; S.socket = null;
    if (msg) sessionStorage.setItem('cn_msg', msg);
    location.hash = ''; location.reload();
  }
  async function refresh() {
    const { user } = await api('/me'); S.user = user; paintTop(); rememberAccount(user);
    if (user.uiLang && user.uiLang !== CNI18n.lang) CNI18n.set(user.uiLang); // chosen on another device
    return user;
  }

  // ---------- "Continue as": accounts used on this device ----------
  // Saved in this browser only: id, name, avatar, kind, email (never a password). A guest row also keeps its device key.
  const ACC_KEY = 'cn_accounts', ACC_MAX = 3;
  function accounts() { try { const a = JSON.parse(localStorage.getItem(ACC_KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => x && x.id) : []; } catch { return []; } }
  function saveAccounts(list) {
    // Too many: drop the oldest non-guest first (a dropped guest row can never be opened again).
    while (list.length > ACC_MAX) { let i = -1; for (let j = list.length - 1; j >= 0; j--) if (list[j].kind !== 'guest') { i = j; break; } list.splice(i < 0 ? list.length - 1 : i, 1); }
    localStorage.setItem(ACC_KEY, JSON.stringify(list));
  }
  function rememberAccount(u, key, extra) {
    if (!u || !u.id) return;
    const list = accounts(), old = list.find((x) => x.id === u.id) || {};
    const kind = u.isGuest ? 'guest' : u.hasPassword ? 'email' : 'google';
    // pk: device lock login is on for this account in this browser; pkAsked: we already offered it once.
    const row = { id: u.id, name: u.displayName, tag: u.tag, avatar: u.avatar, kind, pk: !!old.pk, pkAsked: !!old.pkAsked, ...(extra || {}) };
    if (key || old.key) row.key = key || old.key; // one-click "Continue as" key for this device
    if (kind !== 'guest') row.email = u.email || '';
    if (!row.rp && old.rp) row.rp = old.rp; // signed restore pass: rebuilds the account if the server lost it
    if (u.role && u.role !== 'user') { delete row.key; delete row.rp; } // staff always use their password
    saveAccounts([row, ...list.filter((x) => x.id !== u.id)]);
  }
  const forgetAccount = (id) => saveAccounts(accounts().filter((x) => x.id !== id));
  const flagAccount = (id, patch) => saveAccounts(accounts().map((x) => (x.id === id ? { ...x, ...patch } : x)));

  // ---------- passkeys: log in with the device lock (fingerprint, face, PIN, Windows Hello) ----------
  const b64u = {
    dec: (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0)).buffer,
    enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  };
  async function pkSupported() {
    // Browsers refuse passkeys on an IP address (127.0.0.1, 192.168.x.x): only a real name like localhost or the site's domain works.
    if (/^[\d.]+$|:/.test(location.hostname)) return false;
    try { return !!(window.PublicKeyCredential && window.isSecureContext && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
  }
  const pkCancelled = (e) => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');
  async function passkeyRegister() {
    const { options: o, cid } = await api('/auth/passkey/register-options', { method: 'POST', body: {} });
    const cred = await navigator.credentials.create({ publicKey: { ...o, hints: ['client-device'], challenge: b64u.dec(o.challenge), user: { ...o.user, id: b64u.dec(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })) } });
    const r = cred.response;
    await api('/auth/passkey/register', { method: 'POST', body: { cid, response: { id: cred.id, rawId: b64u.enc(cred.rawId), type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined, clientExtensionResults: cred.getClientExtensionResults(),
      response: { clientDataJSON: b64u.enc(r.clientDataJSON), attestationObject: b64u.enc(r.attestationObject), transports: r.getTransports ? r.getTransports() : [] } } } });
    flagAccount(S.user.id, { pk: true, pkAsked: true });
  }
  // userId: that account only ("Continue as"); null: the device lists every ConnectNow account saved on it. Returns null when the account has none.
  async function passkeyLogin(userId) {
    // No single account: ask only for the screen-lock accounts saved in this browser (never the "use a phone" QR list).
    const body = userId ? { userId } : { userIds: accounts().filter((x) => x.pk).map((x) => x.id) };
    const o = await api('/auth/passkey/login-options', { method: 'POST', body });
    if (o.none) return null;
    const cred = await navigator.credentials.get({ publicKey: { ...o.options, hints: ['client-device'], challenge: b64u.dec(o.options.challenge),
      allowCredentials: (o.options.allowCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) })) } });
    const r = cred.response;
    return api('/auth/passkey/login', { method: 'POST', body: { cid: o.cid, deviceId: deviceId(), response: { id: cred.id, rawId: b64u.enc(cred.rawId), type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined, clientExtensionResults: cred.getClientExtensionResults(),
      response: { clientDataJSON: b64u.enc(r.clientDataJSON), authenticatorData: b64u.enc(r.authenticatorData), signature: b64u.enc(r.signature),
        userHandle: r.userHandle ? b64u.enc(r.userHandle) : undefined } } } });
  }
  const maskEmail = (e) => { const [n, d] = String(e || '').split('@'); return d ? n.slice(0, 1) + '****@' + d : ''; };
  function paintTop() {
    const u = S.user; if (!u) return;
    $('#top-coins').textContent = '💎 ' + u.diamonds; $('#top-free').textContent = '🎁 Free';
  }

  // ---------- socket ----------
  async function connectSocket() {
    if (S.socket) return S.socket;
    await loadScript(SERVER + '/socket.io/socket.io.js');
    const s = io(SERVER || undefined, { auth: { token: token() } });
    S.socket = s;
    s.on('connect_error', (e) => { if (/login|suspended/i.test(e.message)) logout(e.message); });
    s.on('kicked', ({ reason }) => { toast(reason || 'Disconnected', 'error'); if (/suspend|deleted/i.test(reason || '')) logout(reason); });
    s.on('wallet:changed', () => refresh().catch(() => {}));
    s.on('notice', (n) => toast('📢 ' + n.title + ': ' + n.body));
    return s;
  }
  const emit = (ev, data) => new Promise((resolve) => { const t = setTimeout(() => resolve({ error: 'No response from server' }), 8000); S.socket.emit(ev, data, (r) => { clearTimeout(t); resolve(r || {}); }); });

  // ---------- language (English / Tamil / Russian) ----------
  // The app is written in English; js/i18n.js shows it in Tamil or Russian. The choice is kept in this browser and in the account
  // (so it follows you to another device). t() names are English keys that i18n.js translates.
  const T = { home: 'Home', community: 'Community', wallet: 'Wallet', me: 'Me', random_chat: 'Random Chat', random_video: 'Random Video', community_chat: 'Community Chat', public_live: 'Public Live', daily: 'Daily Rewards', ranking: 'Ranking', discover: 'Discover', settings: 'Settings', help: 'Help & Support', language: 'Language' };
  const t = (k) => T[k] || k;
  function applyLang() {
    $$('#tabs button').forEach((b) => { const k = b.dataset.go; if (T[k]) { b.setAttribute('aria-label', t(k)); b.title = t(k); } });
  }
  async function setLang(code) {
    if (S.user) await api('/me/lang', { method: 'PUT', body: { lang: code } }).catch(() => {});
    CNI18n.set(code);
  }
  // Any language button (Profile, Settings, login page): data-setlang="en|ta|ru"
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-setlang]'); if (b && b.dataset.setlang !== CNI18n.lang) setLang(b.dataset.setlang); });

  // ---------- router ----------
  const screens = {};
  // ---------- Back button works like an app (phone back, browser ←, Alt+←, mouse back, 2-finger swipe) ----------
  // Home → back leaves the website. Main pages → back → Home. Inner pages → back → the page they were opened from
  // (Profile → Settings → back → Profile → back → Home → back → out). Popups close first. A running live / call asks first.
  // How: the browser's history holds exactly our "back path" (Home, then the main page, then inner pages), one entry each,
  // added only when the person taps to open a page. (Browsers skip entries a page adds by itself, so we never add one
  // while handling Back.) Back then simply lands on the right entry and we show that page.
  const MAIN_PAGES = new Set(['home', 'text', 'video', 'lives', 'live-host', 'group', 'me']);
  S.nav = []; // the back path: [{ name, params }], first is always Home; S.nav[i] = the history entry at depth i
  function navPlace(name, params) {
    const here = { name, params };
    if (name === 'home') S.nav = [here];
    else if (MAIN_PAGES.has(name)) S.nav = [{ name: 'home' }, here];
    else { const i = S.nav.findIndex((x) => x.name === name); if (i > 0) S.nav = S.nav.slice(0, i); if (!S.nav.length) S.nav = [{ name: 'home' }]; S.nav.push(here); }
  }
  const depth = () => (history.state && history.state.cn === 1 ? history.state.d : null);
  const entry = (d) => ({ cn: 1, d, name: S.nav[d].name, params: S.nav[d].params || null });
  let skipPops = 0;
  const historyGo = (n) => new Promise((done) => { skipPops++; S.popDone = done; history.go(n); setTimeout(done, 600); });
  // Make the browser's history match S.nav (called at the start of go(), while the tap still counts as the person's).
  async function syncHistory(name) {
    const t = S.nav.length - 1, c = depth(), h = '#/' + name;
    if (c === null) { history.replaceState({ cn: 1, d: 0, name: 'home', params: null }, '', '#/home'); if (t > 0) history.pushState(entry(t), '', h); else history.replaceState(entry(0), '', h); }
    else if (t === c + 1) history.pushState(entry(t), '', h);
    else if (t === c) history.replaceState(entry(t), '', h);
    else if (t < c) { await historyGo(t - c); history.replaceState(entry(t), '', h); }
    else history.replaceState(entry(t), '', h);
    window.dispatchEvent(new HashChangeEvent('hashchange')); // popups that close when the page changes
  }
  // An open popup / panel is closed first (true = something was closed).
  function closeTopOverlay() {
    const tap = (el) => { if (el) el.click(); return !!el; };
    const lock = $$('.mx-lock').pop(); if (lock) { const b = lock.querySelector('[data-x], [data-l="no"], [data-not]'); if (b) b.click(); else lock.remove(); return true; }
    if (tap($('.mx-cam [data-c="close"]'))) return true;
    const view = $('.mx-view'); if (view) { if (!tap(view.querySelector('[data-v="close"]'))) view.remove(); return true; }
    if (tap($('.gs [data-gsx]'))) return true;
    const pop = $$('.mx-pop').find((p) => !p.hidden); if (pop) { pop.hidden = true; return true; }
    const gd = $('#gdrop'); if (gd && !gd.hidden) return tap($('[data-gtoggle]'));
    const gifts = $('#gifts'); if (gifts && !gifts.hidden) return tap($('#bgift'));
    if ($('#panel.open')) return tap($('#ptog'));
    return false;
  }
  window.addEventListener('popstate', (e) => {
    if (skipPops) { skipPops--; if (S.popDone) S.popDone(); return; } // our own history.go
    if (!S.user || $('#app-shell').hidden) return; // login page: the browser's normal back
    const st = e.state && e.state.cn === 1 ? e.state : { d: 0, name: 'home', params: null };
    const cur = S.nav.length - 1;
    if (st.d >= cur) { if (st.d > cur && st.name) { navPlace(st.name, st.params); go(st.name, st.params, { back: true }); } return; } // forward button
    // Stay (popup open, or "No" to leaving a live): step forward again to the page's own entry.
    const stay = () => { skipPops++; history.go(cur - st.d); };
    if (closeTopOverlay()) return stay();
    const msg = S.leaveAsk && S.leaveAsk();
    if (msg && !confirm(msg)) return stay();
    S.nav = S.nav.slice(0, st.d + 1); const to = S.nav[st.d] || { name: 'home' };
    go(to.name, to.params, { back: true });
  });

  async function go(name, params, opts = {}) {
    const navigation = ++S.navigation;
    if (!opts.back) { navPlace(name, params); await syncHistory(name); }
    else window.dispatchEvent(new HashChangeEvent('hashchange'));
    S.leaveAsk = null; // the new page sets its own "are you sure?" question
    const cleanup = S.cleanup;
    S.cleanup = null;
    if (cleanup) { try { await cleanup(); } catch { /* ignore */ } }
    if (navigation !== S.navigation) return;
    if (S.screen !== name) S.prevScreen = S.screen; // for the Back button on profile pages
    S.screen = name;
    // Every screen keeps the sidebar / bottom tabs visible now (add a name here to hide them on a screen).
    const fullscreen = [].includes(name);
    $('#tabs').hidden = fullscreen;
    $('#desktop-nav').hidden = fullscreen;
    $('#app-shell').classList.toggle('immersive', fullscreen);
    ['#tabs', '#desktop-nav'].forEach((nav) => $$(nav + ' [data-go]').forEach((b) => {
      const active = b.dataset.go === name || (name === 'live-host' || name === 'live-watch') && b.dataset.go === 'lives';
      b.classList.toggle('on', active);
      if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }));
    const v = $('#view'); v.innerHTML = '<div class="loading-state" role="status"><span class="loader"></span><p>Preparing your space…</p></div>';
    try {
      const c = await screens[name](v, params);
      if (navigation !== S.navigation) { if (typeof c === 'function') await c(); return; }
      if (typeof c === 'function') S.cleanup = c;
      window.scrollTo(0, 0);
    } catch (e) {
      if (navigation !== S.navigation) return;
      v.innerHTML = `<div class="card error-state"><span class="state-icon">!</span><p class="err">${esc(e.message)}</p><button class="btn sec" data-retry>Try again</button> <button class="btn sec" data-go="home">Back home</button></div>`;
      v.querySelector('[data-retry]').onclick = () => go(name, params);
    }
  }
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (g && S.user) { e.preventDefault(); go(g.dataset.go); } });
  // [data-copy]: copy a user ID like "Shiva#4209"
  document.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]'); if (!c) return; e.preventDefault();
    try { await navigator.clipboard.writeText(c.dataset.copy); toast('Copied ' + c.dataset.copy, 'success'); }
    catch { prompt('Copy this ID:', c.dataset.copy); }
  });

  // ---------- auth screen ----------
  // A random id for this browser. It survives logout, so admins can see when one device makes several accounts.
  function deviceId() {
    let d = localStorage.getItem('cn_device');
    if (!/^[A-Za-z0-9-]{8,64}$/.test(d || '')) {
      d = crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('cn_device', d);
    }
    return d;
  }
  const G_LOGO = '<svg class="g-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

  function authScreen() {
    $('#app-shell').hidden = true; const box = $('#auth'); box.hidden = false;
    const refCode = new URLSearchParams(location.search).get('ref') || '';
    const lastEmail = localStorage.getItem('cn_last_email') || ''; // last account used on this device (never the password)
    const wantGmail = sessionStorage.getItem('cn_auth_mode') === 'gmail'; sessionStorage.removeItem('cn_auth_mode');
    let mode = refCode ? 'register' : (wantGmail || lastEmail) ? 'gmail' : 'guest';
    let gPending = null; // first Gmail login: { credential, email } until the profile step is done
    let gInit = false;
    let showEmail = false; // Gmail tab: the email + password form is behind a small link (the Google account popup comes first)
    let fillEmail = lastEmail;
    const notice = sessionStorage.getItem('cn_msg'); sessionStorage.removeItem('cn_msg');
    const floaters = ['💬', '🎥', '❤️', '👋', '✨', '🎁', '💬', '🎥', '❤️', '😊', '✨', '👋'];
    box.innerHTML = `<div class="auth-bg" aria-hidden="true"><i class="orb o1"></i><i class="orb o2"></i><i class="orb o3"></i>${floaters.map((f, i) => `<span class="float f${i}">${f}</span>`).join('')}</div>
      <div class="auth-card"><a class="auth-back" href="/">← Back</a>
        <img class="auth-logo" src="/img/logo.svg" alt="" width="120" height="120"><h1 class="auth-title">Connect<span>Now</span></h1><p class="auth-tag">Meet new people. Instantly.</p>
        ${notice ? `<p class="err center" role="alert">${esc(notice)}</p>` : ''}<div id="auth-body"></div>${CNI18n.buttons('auth-lang')}</div>`;
    const host = $('#auth-body');
    const enter = () => { box.hidden = true; box.innerHTML = ''; start(); };
    const finish = async (r, email, extra, quick) => {
      localStorage.setItem('cn_token', r.token); if (email) localStorage.setItem('cn_last_email', email);
      rememberAccount(r.user, r.guestKey, extra);
      S.user = r.user;
      // First login of this account on this device: offer screen lock for next time, inside the login card.
      const row = accounts().find((x) => x.id === r.user.id) || {};
      if (!quick && !row.pk && !row.pkAsked && await pkSupported()) return lockChoice(); // one-click "Continue as" goes straight Home
      enter();
    };
    const profileHtml = `<label for="dn">Display name (not your email)</label><input id="dn" name="displayName" maxlength="20" autocomplete="nickname">
      <div class="row"><div><label for="ag">Age</label><input id="ag" name="age" type="number" min="18" max="99" inputmode="numeric"></div>
      <div><label for="gn">Gender (optional)</label><select id="gn" name="gender"><option value="hidden">Prefer not to say</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></select></div></div>`;
    const adultHtml = `<label class="inline mt auth-check"><input type="checkbox" name="adult"> <span>I confirm I am 18 or older (self-declared) and agree to the <a href="/terms.html" target="_blank">Terms</a>, <a href="/privacy.html" target="_blank">Privacy Policy</a> and <a href="/guidelines.html" target="_blank">Community Guidelines</a>.</span></label>`;
    const pwHtml = (auto) => `<label for="pw">Password</label><div class="pw-wrap"><input id="pw" name="password" type="password" autocomplete="${auto}"><button type="button" class="pw-eye" aria-label="Show password">👁</button></div>`;
    const errHtml = '<p class="err" id="aerr" role="alert"></p>';

    const draw = () => {
      const tab = (m, label) => `<button type="button" role="tab" aria-selected="${mode === m}" data-m="${m}" class="${mode === m ? 'on' : ''}">${label}</button>`;
      let form;
      if (gPending) {
        form = `<p class="center small muted">Almost done! Creating your account for <b>${esc(gPending.email)}</b></p>
          <form id="af" novalidate>${profileHtml}${adultHtml}${errHtml}<button class="btn block" id="abtn">Continue</button><button type="button" class="btn sec block mt" id="gcancel">Cancel</button></form>`;
      } else if (mode === 'guest') {
        form = `<form id="af" novalidate>${profileHtml}${adultHtml}${errHtml}<button class="btn block" id="abtn">Continue as Guest</button>
          <p class="small muted center mt">Your guest account is remembered in this browser, so you can come back to it from this page.</p></form>`;
      } else if (mode === 'gmail') {
        form = `<button type="button" class="btn block pk-btn" id="pkgo" hidden>🔒 Screen lock</button>
          <div id="gbtn" class="g-wrap"><p class="small muted center" id="gnote">Loading Gmail login…</p></div>
          <p class="small muted center g-hint">Pick one of the Google accounts on this device. No password needed.</p>
          <button type="button" class="auth-link" id="showem"${showEmail ? ' hidden' : ''}>Log in with email &amp; password instead</button>
          <div id="embox"${showEmail ? '' : ' hidden'}><div class="auth-or"><span>email login</span></div>
          <form id="af" novalidate><label for="em">Email</label><input id="em" name="email" type="email" autocomplete="email" value="${esc(fillEmail)}">${pwHtml('current-password')}${errHtml}<button class="btn block" id="abtn">Login</button></form></div>`;
      } else {
        form = `<form id="af" novalidate>${profileHtml}<label for="em">Email</label><input id="em" name="email" type="email" autocomplete="email">${pwHtml('new-password')}
          <p class="small muted">8+ characters with letters and numbers.</p><label for="rf">Referral code (optional)</label><input id="rf" name="ref" value="${esc(refCode)}" maxlength="12">
          ${adultHtml}${errHtml}<button class="btn block" id="abtn">Create account</button></form>`;
      }
      const accs = gPending ? [] : accounts();
      const accHtml = accs.length ? `<div class="acc-list"><p class="acc-h">Continue as</p>${accs.map((a) => `<div class="acc-row">
          <button type="button" class="acc-go" data-acc="${a.id}"><span class="acc-av">${esc(a.avatar || '🙂')}</span><span class="acc-txt"><b>${esc(a.name)}</b>
          <small>${a.kind === 'guest' ? 'Guest · #' + esc(a.tag || '') : (a.kind === 'google' ? G_LOGO : '✉️ ') + esc(maskEmail(a.email))}${a.pk ? ' · 🔐' : ''}</small></span><span class="acc-arrow">›</span></button>
          <button type="button" class="acc-x" data-accx="${a.id}" aria-label="Remove ${esc(a.name)} from this device" title="Remove">✕</button></div>`).join('')}</div>
          <div class="auth-or"><span>or use another account</span></div>` : '';
      host.innerHTML = accHtml + (gPending ? '' : `<div class="seg auth-tabs" role="tablist">${tab('guest', 'Guest')}${tab('gmail', G_LOGO + '<span>Gmail</span>')}${tab('register', 'New account')}</div>`) + form;
      $$('[data-acc]', host).forEach((b) => b.onclick = () => useAccount(accs.find((a) => a.id === +b.dataset.acc), b));
      $$('[data-accx]', host).forEach((b) => b.onclick = () => removeAccount(accs.find((a) => a.id === +b.dataset.accx)));
      const sem = $('#showem'); if (sem) sem.onclick = () => { showEmail = true; draw(); const em = $('#em'); (em.value ? $('#pw') : em).focus(); };
      $$('[data-m]', host).forEach((b) => b.onclick = () => {
        if (mode === 'gmail' && b.dataset.m !== 'gmail' && window.google && google.accounts) google.accounts.id.cancel(); // close One Tap when leaving the Gmail tab
        mode = b.dataset.m; showEmail = false; draw();
      });
      const pkgo = $('#pkgo');
      if (pkgo) { if (accounts().some((a) => a.pk)) pkSupported().then((ok) => { pkgo.hidden = !ok; }); pkgo.onclick = () => deviceLogin(pkgo); }
      const eye = $('.pw-eye', host);
      if (eye) eye.onclick = () => { const p = $('#pw'), show = p.type === 'password'; p.type = show ? 'text' : 'password'; eye.textContent = show ? '🙈' : '👁'; eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); };
      const cancel = $('#gcancel'); if (cancel) cancel.onclick = () => { gPending = null; draw(); };
      $('#af').onsubmit = submit;
      if (mode === 'gmail' && !gPending) setupGoogle();
    };

    async function submit(e) {
      e.preventDefault(); const f = e.target, err = $('#aerr'); err.textContent = '';
      const body = { deviceId: deviceId() }; [...new FormData(f)].forEach(([k, v]) => { body[k] = v; });
      const needsProfile = !!gPending || mode !== 'gmail';
      if (needsProfile) { body.adult = f.elements.adult.checked; body.age = parseInt(body.age); if (!body.adult) { err.textContent = 'Please confirm you are 18 or older.'; return; } }
      if (!gPending && mode !== 'guest' && !/^\S+@\S+\.\S+$/.test(body.email || '')) { err.textContent = 'Enter a valid email.'; return; }
      if (gPending) { body.credential = gPending.credential; if (refCode) body.ref = refCode; }
      const path = gPending ? '/auth/google' : { guest: '/auth/guest', gmail: '/auth/login', register: '/auth/register' }[mode];
      await busy($('#abtn'), async () => {
        try { const r = await api(path, { method: 'POST', body }); finish(r, gPending ? gPending.email : body.email); }
        catch (er) { err.textContent = er.message; }
      });
    }

    async function setupGoogle() {
      const note = () => $('#gnote');
      try {
        if (!S.cfg) S.cfg = await api('/config');
        const cid = S.cfg.googleClientId;
        if (!cid) {
          // Without the Google client id the account list cannot open. The email form stays behind its small link.
          if (note()) note().textContent = 'Google account login is being set up. It will open here soon.';
          const h = $('.g-hint'); if (h) h.hidden = true;
          return;
        }
        await loadScript('https://accounts.google.com/gsi/client');
        if (!gInit) {
          // use_fedcm_for_button: "Continue with Google" opens the browser's own account dialog in the middle of the screen
          // (the way big sites do it): pick an ID and you are in, without Google's extra "confirm it's you" page that showed a phone QR code.
          // Browsers without it fall back to the Google popup window.
          google.accounts.id.initialize({ client_id: cid, callback: onGoogle, ux_mode: 'popup', auto_select: false,
            cancel_on_tap_outside: true, use_fedcm_for_prompt: true, use_fedcm_for_button: true, button_auto_select: false, context: 'signin' });
          gInit = true;
        }
        const slot = $('#gbtn'); if (!slot || mode !== 'gmail') return;
        slot.innerHTML = '';
        google.accounts.id.renderButton(slot, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'continue_with', width: Math.max(200, Math.min(slot.clientWidth || 320, 400)) });
        // One Tap: as soon as the Gmail tab opens, Google offers the accounts signed in on this device.
        // The "Continue with Google" button above stays as the fallback (Google may hide One Tap, e.g. after the user closes it).
        // No automatic One Tap corner popup: "Continue with Google" opens the Google window with every account on this device.
      } catch { if (note()) note().textContent = 'Gmail login could not load. Please log in with email.'; }
    }
    // "Continue as" row: guest → straight in with the device key; email → fill the email, ask the password; Google → the Google popup.
    function lockChoice() {
      flagAccount(S.user.id, { pkAsked: true });
      host.innerHTML = `<div class="lock-choice"><div class="mx-lock-ic">🔒</div><h3>Next time, how do you want to log in?</h3>
        <p class="small muted">Use this device's screen lock (PIN, fingerprint, face or Windows Hello). One tap, no password.</p>
        <button type="button" class="btn block" id="lcon">🔒 Screen lock</button><button type="button" class="btn sec block mt" id="lcskip">Skip</button></div>`;
      $('#lcskip').onclick = enter;
      $('#lcon').onclick = () => busy($('#lcon'), async () => {
        try { await passkeyRegister(); toast('Screen lock login is on for this device.', 'success'); enter(); }
        catch (er) { if (!pkCancelled(er)) toast(er.message || 'Could not turn it on', 'error'); }
      });
    }
    async function deviceLogin(btn) {
      const run = async () => {
        try {
          const r = await passkeyLogin(null);
          if (r) return finish(r, r.user.email, { pk: true });
          accounts().forEach((x) => x.pk && flagAccount(x.id, { pk: false })); draw();
          toast('Screen lock login is not set up on this device. Use Continue with Google.', 'error');
        }
        catch (er) { if (!pkCancelled(er)) toast(er.message || 'Device login failed', 'error'); }
      };
      return btn ? busy(btn, run) : run();
    }
    async function useAccount(a, btn) {
      if (!a) return;
      if (a.pk) {
        let r = null;
        try { r = await passkeyLogin(a.id); }
        catch (er) { if (pkCancelled(er)) return toast('Cancelled. Tap the account to try again.'); return toast(er.message, 'error'); }
        if (r) return finish(r, r.user.email, { pk: true });
        flagAccount(a.id, { pk: false }); a.pk = false; // no device lock on the server any more: fall back below
      }
      // One click: the device key opens the account straight away (guest or Gmail).
      if (a.key) {
        return busy(btn, async () => {
          try {
            const r = await api('/auth/device-resume', { method: 'POST', body: { id: a.id, key: a.key, rp: a.rp, deviceId: deviceId() } });
            if (r.user.id !== a.id) forgetAccount(a.id); // rebuilt under a new number
            finish(r, null, { key: a.key, ...(r.rp ? { rp: r.rp } : {}) }, true);
          }
          catch (er) {
            if (er.status !== 401) return toast(er.message, 'error');
            // The server does not know this device any more (logged out everywhere, or the account is gone).
            if (a.kind === 'guest') { forgetAccount(a.id); draw(); return toast('This guest account cannot be opened any more. Please start a new one.', 'error'); }
            flagAccount(a.id, { key: undefined }); a.key = undefined;
            if (a.kind === 'google') return googleFor(a);
            mode = 'gmail'; showEmail = true; fillEmail = a.email || ''; draw(); $('#pw').focus();
            toast('Please enter your password once more. Next time one tap will work again.');
          }
        });
      }
      if (a.kind === 'guest') { toast('This guest account was not saved on this device.', 'error'); forgetAccount(a.id); return draw(); }
      if (a.kind === 'google') return googleFor(a);
      mode = 'gmail'; showEmail = true; fillEmail = a.email || ''; draw(); $('#pw').focus();
    }
    // A Google row the server cannot open by itself: open Google straight away with that account picked
    // (no extra "Continue with Google" tap). If this browser already used it here, Google signs in with no click at all.
    // The Gmail tab with its button stays underneath as the fallback.
    let gHint = null;
    async function googleFor(a) {
      gHint = a; mode = 'gmail'; showEmail = false; draw();
      toast('Opening Google for ' + maskEmail(a.email) + '…');
      try {
        if (!S.cfg) S.cfg = await api('/config'); const cid = S.cfg.googleClientId; if (!cid) return;
        await loadScript('https://accounts.google.com/gsi/client');
        google.accounts.id.initialize({ client_id: cid, callback: onGoogle, ux_mode: 'popup', auto_select: true, login_hint: a.email || undefined,
          cancel_on_tap_outside: true, use_fedcm_for_prompt: true, use_fedcm_for_button: true, button_auto_select: false, context: 'signin' });
        gInit = true; google.accounts.id.prompt();
      } catch { /* the Google button is still there */ }
    }
    async function removeAccount(a) {
      if (!a) return;
      if (a.kind === 'guest' && !confirm(`Remove guest "${a.name}" from this device?\n\nA guest account has no email or password, so it can NEVER be opened again.`)) return;
      if (a.key) api('/auth/device-forget', { method: 'POST', body: { id: a.id, key: a.key } }).catch(() => {});
      forgetAccount(a.id); draw();
    }
    async function onGoogle(resp) {
      try {
        const r = await api('/auth/google', { method: 'POST', body: { credential: resp.credential, deviceId: deviceId(), ...(refCode ? { ref: refCode } : {}) } });
        if (r.needsProfile) {
          gPending = { credential: resp.credential, email: r.email }; draw();
          const dn = $('#dn'); if (dn && gHint && !dn.value) dn.value = gHint.name || ''; // the server lost this account: same name as before
          return;
        }
        finish(r, r.user.email, null, !!gHint); gHint = null;
      } catch (er) { const err = $('#aerr'); if (err && err.offsetParent) err.textContent = er.message; else toast(er.message, 'error'); }
    }
    draw();
  }

  // ---------- screens ----------
  screens.home = async (v) => {
    await refresh(); const u = S.user, c = S.cfg;
    const notes = await api('/notifications').catch(() => []); const seen = parseInt(localStorage.getItem('cn_seen') || '0');
    const fresh = notes.find((n) => n.id > seen); if (fresh) localStorage.setItem('cn_seen', fresh.id);
    // The animation runs softly in the page background; the big ad banner is at the top where the animation box was.
    v.innerHTML = `<div class="home">${fresh ? `<div class="notice">✦ <b>${esc(fresh.title)}</b> — ${esc(fresh.body)}</div>` : ''}
      <section class="home-art home-bg" aria-hidden="true">
        <i class="ha-glow"></i><i class="ha-ring r1"></i><i class="ha-ring r2"></i>
        <span class="ha-orbit o1"><b>💬</b></span><span class="ha-orbit o2"><b>🎥</b></span><span class="ha-orbit o3"><b>❤️</b></span><span class="ha-orbit o4"><b>✨</b></span>
        <img class="ha-logo" src="/img/logo.svg" alt="" width="150" height="150">
        <span class="ha-person p1"><span class="ha-av">${esc(u.avatar)}</span><span class="ha-say">Hi! 👋</span></span>
        <span class="ha-person p2"><span class="ha-av">😊</span><span class="ha-say">Hello!</span></span>
        <i class="ha-spark s1"></i><i class="ha-spark s2"></i><i class="ha-spark s3"></i><i class="ha-spark s4"></i><i class="ha-spark s5"></i>
      </section>
      ${CNAds.slot('home', 'hero')}
      <div class="tiles"><button class="tile feature-chat" data-go="text"><span>◌</span><b>${t('random_chat')}</b><small>A simple hello, one on one</small><i>Start a conversation ↗</i></button><button class="tile feature-video" data-go="video"><span>▣</span><b>${t('random_video')}</b><small>Meet face to face</small><i>Step into video ↗</i></button><button class="tile feature-party" data-go="group"><span>◎</span><b>${t('community_chat')}</b><small>Free · up to ${c.groupMax} people</small><i>Join the room ↗</i></button><button class="tile feature-live" data-go="lives"><span>◉</span><b>${t('public_live')}</b><small>Live conversations, shared</small><i>Explore live ↗</i></button></div>
      <section class="live-sec"><div class="live-head"><h2><span class="live-dot"></span> Live now</h2><p class="muted small">Tap anyone to join their live</p></div><div id="home-lives" class="live-grid"></div></section></div>`;
    // Live cards: refresh when someone starts/ends a live, and every 15 s for fresh camera snapshots.
    const box = $('#home-lives');
    const flag = (cc) => (cc && cc !== 'OT' ? String.fromCodePoint(...[...cc].map((ch) => 0x1F1E6 + ch.charCodeAt(0) - 65)) : '🌐');
    const short = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n));
    const drawLives = async () => {
      const list = await api('/lives').catch(() => null); if (!list || !box.isConnected) return;
      box.innerHTML = list.length ? list.map((l, k) => `<button class="live-card" data-live="${l.id}" style="--hue:${(l.host.id * 47) % 360}" aria-label="Join ${esc(l.host.displayName)}'s live">
          ${l.thumb ? `<img src="${esc(l.thumb)}" alt="" loading="lazy">` : `<span class="lc-ph">${esc(l.host.avatar)}</span>`}
          <span class="lc-live">● LIVE · 👁 ${l.viewers}</span><span class="lc-gifts">💎 ${short(l.gifts || 0)}</span>
          <span class="lc-info">${l.host.language ? `<b class="lc-lang">${esc(l.host.language)}</b>` : ''}<b class="lc-name">${esc(l.host.displayName)}</b><small class="lc-title">${esc(l.title)}</small>
            <span class="lc-meta">${flag(l.host.country)}<i class="lc-lv">★ Lv${l.host.level}</i></span></span></button>`).join('')
        : '<div class="live-empty"><p>Nobody is live right now.</p><button class="btn" data-go="live-host">🔴 Go live</button></div>';
      $$('[data-live]', box).forEach((b) => b.onclick = () => go('live-watch', { id: +b.dataset.live }));
    };
    await drawLives();
    const onLives = () => drawLives(); if (S.socket) S.socket.on('live:list-changed', onLives);
    const timer = setInterval(drawLives, 15000);
    return () => { clearInterval(timer); if (S.socket) S.socket.off('live:list-changed', onLives); };
  };

  screens.posts = async (v) => {
    const list = await api('/posts');
    v.innerHTML = `<h2>Community</h2><div class="card"><textarea id="pt" maxlength="300" rows="2" placeholder="Share something kind with everyone..."></textarea><button class="btn block mt" id="pb">Post</button></div><div id="pl"></div>`;
    const draw = (rows) => { $('#pl').innerHTML = rows.length ? rows.map((p) => `<div class="card"><div class="row"><span class="av fit">${esc(p.user.avatar)}</span><div><b>${esc(p.user.displayName)}</b> <span class="muted small">#${esc(p.user.tag)} · ${fmt(p.created_at)}</span></div></div><p class="notr" style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(p.text)}</p>
      ${p.user.id === S.user.id ? `<button class="btn sm sec" data-del="${p.id}">Delete</button>` : `<button class="btn sm sec" data-rep="${p.user.id}">⚑ Report</button> <button class="btn sm sec" data-blk="${p.user.id}">🚫 Block</button>`}</div>`).join('') : '<p class="muted center">No posts yet. Be the first!</p>'; };
    draw(list);
    $('#pb').onclick = (e) => busy(e.target, async () => { const t = $('#pt').value; await api('/posts', { method: 'POST', body: { text: t } }); $('#pt').value = ''; draw(await api('/posts')); });
    $('#pl').onclick = (e) => { const b = e.target; busy(b, async () => {
      if (b.dataset.del) { await api('/posts/' + b.dataset.del, { method: 'DELETE' }); draw(await api('/posts')); }
      if (b.dataset.rep) { const reason = prompt('Why are you reporting this person?'); if (reason) { await api('/report', { method: 'POST', body: { targetId: +b.dataset.rep, source: 'post', reason } }); toast('Report sent. Thank you.', 'success'); } }
      if (b.dataset.blk && confirm('Block this person? You will not see their posts.')) { await api('/blocks', { method: 'POST', body: { userId: +b.dataset.blk } }); draw(await api('/posts')); }
    }); };
  };

  async function recharge(pack) {
    const u = S.user;
    if (u.isGuest) return toast('Create a free account (Me → Save my account) to recharge.', 'error');
    if (!S.cfg.paymentsEnabled) return toast('Optional recharge is disabled. Only Razorpay test credentials are accepted; live payments require separate approval.', 'error');
    await loadScript('https://checkout.razorpay.com/v1/checkout.js');
    const o = await api('/payments/create', { method: 'POST', body: { packId: pack } });
    await new Promise((resolve) => {
      const rz = new Razorpay({ key: o.key_id, amount: o.amount, currency: 'INR', name: 'ConnectNow', description: o.description, order_id: o.razorpay_order_id, theme: { color: '#8b5cf6' },
        handler: async (resp) => { try { await api('/payments/verify', { method: 'POST', body: resp }); toast('Payment verified. Diamonds added!', 'success'); await refresh(); } catch (e) { toast(e.message, 'error'); } resolve(); },
        modal: { ondismiss: resolve } });
      rz.on('payment.failed', (r) => toast('Payment failed: ' + (r.error && r.error.description || 'try again'), 'error')); rz.open();
    });
  }

  screens.wallet = async (v) => {
    const [w, r] = await Promise.all([api('/wallet'), api('/rewards')]); await refresh(); const doneN = r.claimedToday ? ((r.streak - 1) % 7) + 1 : r.streak % 7; const c = S.cfg, u = S.user;
    const label = { reward: 'Daily reward', referral: 'Referral bonus', recharge: 'Recharge', textchat: 'Text chat', videochat: 'Video call', gift: 'Gift sent', admin: 'Admin', refund: 'Refund' };
    v.innerHTML = `<h2>Wallet</h2><div class="card"><div class="stats" style="display:grid;grid-template-columns:1fr 1fr;gap:10px"><div><span class="muted small">Bought 💎</span><br><b style="font-size:1.4rem">${w.paid}</b></div><div><span class="muted small">Bonus 💎</span><br><b style="font-size:1.4rem">${w.bonus}</b></div></div>
      <p class="small muted">Diamonds are virtual and have no cash value. Bonus diamonds are used first.</p></div>
      <div class="card"><h3>Daily Reward</h3><div class="rewards">${r.rewards.map((x, i) => `<div class="day ${i < doneN ? 'done' : ''} ${!r.claimedToday && i === doneN ? 'next' : ''}">Day ${i + 1}<br><b>+${x}</b></div>`).join('')}</div>
        <button class="btn block" id="claim" ${r.claimedToday ? 'disabled' : ''}>${r.claimedToday ? '✔ Claimed today — come back tomorrow' : 'Claim today\'s reward'}</button><p class="small muted">Streak: ${r.streak} day(s). Daily bonus limit: ${r.cap}💎.</p></div>
      <div class="card"><h3>Free core experience</h3><p class="small muted">Chats, video calls, community chat and live rooms are free. Optional recharge is available only when Razorpay test credentials are configured. Live payments remain blocked.</p></div>
      <div class="card"><h3>Optional recharge · test mode</h3><p class="small muted">Test transactions only. Live payment activation is blocked and requires a separate authorized review.</p>
        ${c.paymentsEnabled ? `<div class="list">${c.packs.map((p) => `<div class="item"><div class="grow"><b>${esc(p.name)}</b><br><span class="small muted">₹${Number(p.price)} → ${Number(p.diamonds)} 💎</span></div><button class="btn sm fit" data-pack="${esc(p.id)}">Test</button></div>`).join('')}</div>` : '<p class="small muted">Razorpay test credentials are not configured, so checkout is unavailable.</p>'}
      </div>
      <div class="card"><h3>Invite friends</h3><p class="small muted">Your code: <b>${esc(u.refCode)}</b> — you get ${50}💎 when a friend signs up with it and starts chatting.</p><button class="btn sec sm" id="cp">Copy invite link</button></div>
      <div class="card"><h3>History</h3>${w.tx.length ? `<div class="tw"><table>${w.tx.map((t) => `<tr><td>${esc(label[t.kind] || t.kind)}<br><span class="muted small">${fmt(t.created_at)}</span></td><td style="text-align:right;color:${t.paid_delta + t.bonus_delta >= 0 ? 'var(--ok)' : 'var(--bad)'}">${t.paid_delta + t.bonus_delta >= 0 ? '+' : ''}${t.paid_delta + t.bonus_delta}</td></tr>`).join('')}</table></div>` : '<p class="muted">No activity yet.</p>'}</div>`;
    $('#claim').onclick = (e) => busy(e.target, async () => { const x = await api('/rewards/claim', { method: 'POST' }); toast(x.amount ? `+${x.amount} 💎 added!` : 'Daily bonus limit reached', 'success'); go('wallet'); });
    $$('[data-pack]', v).forEach((b) => b.onclick = () => busy(b, () => recharge(b.dataset.pack)));
    $('#cp').onclick = () => { const link = `${location.origin}/app.html?ref=${u.refCode}`; (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(() => toast('Link copied', 'success'), () => prompt('Copy this link:', link)); };
  };

  screens.ranking = async (v) => {
    let type = 'users';
    const draw = async () => {
      const r = await api('/ranking?type=' + type);
      v.innerHTML = `<h2>🏆 Ranking <span class="muted small">${esc(r.month)} · resets monthly</span></h2><div class="seg"><button data-t="users" class="${type === 'users' ? 'on' : ''}">Top Users</button><button data-t="streamers" class="${type === 'streamers' ? 'on' : ''}">Streamers</button><button data-t="gifters" class="${type === 'gifters' ? 'on' : ''}">Gifters</button></div>
        <div class="card list">${r.rows.length ? r.rows.map((x, i) => `<div class="item"><b>${['🥇', '🥈', '🥉'][i] || i + 1}</b><span class="av fit">${esc(x.avatar)}</span><div class="grow"><b>${esc(x.displayName)}</b> <span class="muted small">Lv ${x.level}</span></div><b>${x.score}</b></div>`).join('') : '<p class="muted center">No one on the board yet this month.</p>'}</div>`;
      $$('[data-t]', v).forEach((b) => b.onclick = () => { type = b.dataset.t; draw(); });
    };
    await draw();
  };

  let installEvt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  // Profile: a header card (avatar, ID, account type, level progress, numbers), the language buttons, then everything else.
  // The edit form opens from "Edit profile" instead of filling the page.
  screens.me = async (v) => {
    const [u, blocks, fr] = await Promise.all([refresh(), api('/blocks'), api('/friends').catch(() => ({}))]);
    const L = u.level, from = 10 * (L - 1) ** 2, to = 10 * L ** 2, pct = Math.max(2, Math.min(100, Math.round(((u.points - from) / (to - from)) * 100)));
    const id = `${u.displayName}#${u.tag}`, friends = (fr.friends || []).length;
    const kind = u.gmail ? '<span class="pf-badge ok">✓ <span>Verified Gmail</span></span>' : u.isGuest ? '<span class="pf-badge warn"><span>Guest account</span></span>' : '<span class="pf-badge"><span>Email account</span></span>';
    const link = (go, ic, label) => `<button data-go="${go}"><span>${ic}</span>${label}</button>`;
    v.innerHTML = `<div class="pf">
      <section class="card pf-head"><div class="pf-cover" aria-hidden="true"></div>
        <div class="pf-av">${esc(u.avatar)}</div>
        <h2 class="pf-name">${esc(u.displayName)} <small>#${esc(u.tag)}</small></h2>
        <div class="pf-badges">${kind}<span class="pf-badge lv">★ <span>Level ${L}</span></span></div>
        <div class="pf-lv"><div class="pf-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div><span class="small muted">${to - u.points} points to level ${L + 1}</span></div>
        <div class="pf-stats"><button data-go="wallet"><b>💎 ${u.diamonds}</b><span>Diamonds</span></button><button data-go="ranking"><b>⭐ ${u.points}</b><span>Points</span></button><button data-go="friends"><b>🤝 ${friends}</b><span>Friends</span></button></div>
        <div class="pf-actions"><button type="button" class="btn" id="pfedit" aria-expanded="false" aria-controls="pf">✏️ <span>Edit profile</span></button><button type="button" class="btn sec" data-copy="${esc(id)}">📋 <span>Copy ID</span></button></div>
      </section>
      <form class="card pf-form" id="pf" novalidate hidden><h3>Edit profile</h3>
        <label>Avatar</label><div class="pf-avs" role="radiogroup" aria-label="Avatar">${['😀', '😎', '🦊', '🐼', '🦁', '🐯', '🌟', '🔥', '🐱', '🦄'].map((a) => `<label class="pf-avo"><input type="radio" name="avatar" value="${a}" ${a === u.avatar ? 'checked' : ''}><span>${a}</span></label>`).join('')}</div>
        <label for="dn">Display name</label><input id="dn" name="displayName" value="${esc(u.displayName)}" maxlength="20"><div class="row"><div><label for="ag">Age (18+)</label><input id="ag" name="age" type="number" value="${u.age || ''}"></div>
        <div><label for="gn">Gender</label><select id="gn" name="gender">${[['hidden', 'Prefer not to say'], ['male', 'Male'], ['female', 'Female'], ['other', 'Other']].map(([g, n]) => `<option ${g === u.gender ? 'selected' : ''} value="${g}">${n}</option>`).join('')}</select></div></div>
        <div class="row"><div><label for="lg">Language</label><select id="lg" name="language"><option value="">Choose…</option>${(S.cfg.languages || []).map((l) => `<option ${l === u.language ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
        <div><label for="ct">Country</label><select id="ct" name="country"><option value="">Choose…</option>${Object.entries(S.cfg.countries || {}).map(([k, n]) => `<option value="${k}" ${k === u.country ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div></div>
        <p class="small muted">Language and country are shown on your live card.</p>
        <div class="id-box"><span>My ID</span><b>${esc(id)}</b><button type="button" class="btn sm sec fit" data-copy="${esc(id)}">📋 Copy</button></div>
        <p class="small muted">Many people can have the same name. Share your ID so friends find exactly you (Friends → Find people). Your email is never shown to others.</p>
        <div class="row"><button type="button" class="btn sec" id="pfcancel">Cancel</button><button class="btn">Save profile</button></div></form>
      <section class="card pf-lang"><h3>🌐 Language</h3>${CNI18n.buttons()}
        <label class="tr-row"><span><b>💬 <span>Auto-translate chats</span></b><small>Other people's messages are shown in your language</small></span><input type="checkbox" id="autotr" class="sw" ${u.autoTr ? 'checked' : ''} ${u.trAvail ? '' : 'disabled'}></label>${u.trAvail ? '' : '<p class="small muted">Chat translation is not switched on yet.</p>'}</section>
      ${u.isGuest ? `<form class="card" id="up" novalidate><h3>Save my account</h3><p class="small muted">Add an email + password to keep this account and protect it across devices.</p><label for="e2">Email</label><input id="e2" name="email" type="email"><label for="p2">Password</label><input id="p2" name="password" type="password"><button class="btn block mt">Save</button></form>` : `<div class="card small muted pf-signed">Signed in as ${esc(u.email)}</div>`}
      <section class="card"><h3>Settings &amp; more</h3><div class="profile-links">
        ${link('friends', '🤝', 'Friends &amp; requests')}${link('wallet', '💎', 'Wallet &amp; rewards')}${link('ranking', '🏆', 'Community board')}${link('posts', '📝', 'Moments')}
        ${link('discover', '🧭', 'Discover')}${link('text', '💬', 'Random chat')}${link('settings', '⚙️', 'Settings')}${link('help', '❓', 'Help &amp; support')}</div></section>
      <details class="card pf-blocked"><summary><span>Blocked people</span> (${blocks.length})</summary>${blocks.length ? blocks.map((b) => `<div class="item row"><span class="av fit">${esc(b.avatar)}</span><span>${esc(b.displayName)} #${esc(b.tag)}</span><button class="btn sm sec fit" data-unb="${b.id}">Unblock</button></div>`).join('') : '<p class="muted small">You have not blocked anyone.</p>'}</details>
      <section class="card"><button class="btn sec block" id="inst">📲 Install app on this phone</button><p class="small muted" id="insthelp"></p>
      <button class="btn sec block mt" id="pkon" hidden>🔐 Fingerprint / PIN login on this device</button>
      <p class="small center mt"><a href="/guidelines.html" target="_blank">Community Guidelines</a> · <a href="/privacy.html" target="_blank">Privacy</a> · <a href="/terms.html" target="_blank">Terms</a> · <a href="/about.html" target="_blank">About / Contact</a></p>
      <button class="btn sec block mt" id="lo">Logout</button><button class="btn danger block mt" id="del">Delete my account</button></section></div>`;
    const form = $('#pf'), openEdit = (on) => { form.hidden = !on; $('#pfedit').setAttribute('aria-expanded', on); if (on) form.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    $('#pfedit').onclick = () => openEdit(form.hidden); $('#pfcancel').onclick = () => openEdit(false);
    $('#pf').onsubmit = (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button:not([type])'), async () => { await api('/me', { method: 'PUT', body: { avatar: f.elements.avatar.value, displayName: f.elements.displayName.value, age: f.elements.age.value, gender: f.elements.gender.value, language: f.elements.language.value, country: f.elements.country.value } }); toast('Profile saved', 'success'); go('me'); }); };
    const up = $('#up'); if (up) up.onsubmit = (e) => { e.preventDefault(); busy(up.querySelector('button'), async () => { const r = await api('/auth/upgrade', { method: 'POST', body: { email: up.elements.email.value, password: up.elements.password.value } }); localStorage.setItem('cn_token', r.token); toast('Account saved!', 'success'); go('me'); }); };
    $('#autotr').onchange = async (e) => { const on = e.target.checked; try { await api('/me/translate', { method: 'PUT', body: { on } }); S.user.autoTr = on; toast(on ? 'Auto-translate is on' : 'Auto-translate is off', 'success'); } catch (er) { e.target.checked = !on; toast(er.message, 'error'); } };
    $$('[data-unb]', v).forEach((b) => b.onclick = () => busy(b, async () => { await api('/blocks/' + b.dataset.unb, { method: 'DELETE' }); go('me'); }));
    pkSupported().then((ok) => { const b = $('#pkon'); if (!b) return; const row = accounts().find((x) => x.id === u.id) || {}; b.hidden = !ok;
      if (row.pk) b.textContent = '🔐 Screen lock login is on · set it up again'; }); // set up again: e.g. it was saved on a phone, not this PC
    $('#pkon').onclick = () => busy($('#pkon'), async () => {
      try { await passkeyRegister(); toast('Done! Next time just use your fingerprint / PIN.', 'success'); go('me'); }
      catch (er) { if (!pkCancelled(er)) toast(er.message, 'error'); }
    });
    $('#lo').onclick = () => {
      if (u.isGuest && !confirm('You are using a Guest account. You can open it again from the login page, but only in this browser on this device (not after clearing browser data).\n\nLogout?')) return;
      logout();
    };
    $('#del').onclick = () => busy($('#del'), async () => {
      if (!confirm('Delete your account permanently? This cannot be undone.')) return;
      const body = u.hasPassword ? { password: prompt('Enter your password to confirm:') || '' } : {};
      await api('/me', { method: 'DELETE', body });
      if (localStorage.getItem('cn_last_email') === u.email) localStorage.removeItem('cn_last_email');
      forgetAccount(u.id);
      logout('Your account was deleted.');
    });
    $('#inst').onclick = async () => {
      if (installEvt) { installEvt.prompt(); installEvt = null; }
      else $('#insthelp').textContent = /iphone|ipad/i.test(navigator.userAgent) ? 'On iPhone: tap the Share button, then "Add to Home Screen".' : 'In Chrome: open the ⋮ menu, then "Install app" / "Add to Home screen". (Already installed, or not supported in this browser.)';
    };
  };

  screens.settings = async (v) => {
        v.innerHTML = `<h2>${t('settings')}</h2>
      <div class="card"><h3>${t('language')}</h3><p class="small muted">Choose your language</p>${CNI18n.buttons()}</div>
      <div class="card"><h3>Account</h3><button class="btn sec block" data-go="me">Edit profile</button></div>
      <div class="card"><h3>Privacy &amp; safety</h3><p class="small"><a href="/guidelines.html" target="_blank">Community Guidelines</a> · <a href="/privacy.html" target="_blank">Privacy</a> · <a href="/terms.html" target="_blank">Terms</a></p></div>`;
  };

  screens.help = async (v) => {
    const faq = [
      ['Is ConnectNow really free?', 'Yes. Random chat, random video calls, community chat and live rooms are free. Optional recharge is not needed and is disabled unless an authorized test-mode setup is configured.'],
      ['How do I report someone?', 'During a chat or on a community post, tap Report and choose a reason. The team reviews every report.'],
      ['How do I block someone?', 'During a chat or on a post, tap Block. Blocked people are never matched with you again. You can unblock them under Me → Blocked people.'],
      ['My video call will not connect', 'Allow camera and microphone access in your browser. On a phone the site must be opened over HTTPS. Try another network if it still fails.'],
      ['How do I delete my account?', 'Go to Me → Delete my account. This removes sign-in details, profile identity fields, posts, group messages and report evidence. Required wallet/payment or moderation metadata may remain for legal or fraud-prevention purposes.'],
      ['How do I contact the team?', 'Open About / Contact from the Me or Settings screen, or visit the About page of the website.'],
    ];
    v.innerHTML = `<h2>${t('help')}</h2>` + faq.map(([q, a]) => `<details class="faq card"><summary>${esc(q)}</summary><p class="small muted">${esc(a)}</p></details>`).join('') +
      `<div class="card"><p class="small"><a href="/about.html" target="_blank">About / Contact</a> · <a href="/guidelines.html" target="_blank">Guidelines</a></p></div>`;
  };

  screens.discover = async (v) => {
    const r = await api('/discover');
    const list = r.users || [];
    v.innerHTML = `<h2>${t('discover')}</h2><p class="small muted">${r.online || 0} online now. These people are here right now. Start a random chat to meet someone new.</p>` +
      (list.length
        ? `<div class="people">${list.map((u) => `<div class="card center"><div class="av">${esc(u.avatar)}</div><b>${esc(u.displayName)}</b><div class="small muted">#${esc(u.tag)}</div><span class="small ok">● Online</span></div>`).join('')}</div>`
        : '<div class="card center"><p class="muted">Nobody else is online right now.</p></div>') +
      `<div class="card center"><button class="btn block" data-go="text">Start Random Chat</button></div>`;
  };

  // ---------- someone's profile ----------
  const FLAG = (cc) => (cc && cc !== 'OT' ? String.fromCodePoint(...[...cc].map((ch) => 0x1F1E6 + ch.charCodeAt(0) - 65)) : '🌐');
  const backBtn = () => `<button class="btn sm sec fit" id="pback">← Back</button>`;
  const wireBack = () => { const b = $('#pback'); if (b) b.onclick = () => go(S.prevScreen && S.prevScreen !== S.screen && screens[S.prevScreen] ? S.prevScreen : 'home'); };
  screens.user = async (v, params) => {
    const id = params && +params.id; if (!id) return go('home');
    const draw = async () => {
      const r = await api('/users/' + id), u = r.user, self = r.relation === 'self';
      const lang = u.language ? esc(u.language) : '—', country = u.country ? `${FLAG(u.country)} ${esc((S.cfg.countries || {})[u.country] || u.country)}` : '—';
      const friendBtn = {
        none: '<button class="btn" data-f="add">➕ Add friend</button>',
        sent: '<button class="btn sec" data-f="cancel">⏳ Request sent · Cancel</button>',
        received: '<button class="btn" data-f="add">✔ Accept request</button><button class="btn sec" data-f="cancel">Decline</button>',
        friends: '<button class="btn sec" data-f="cancel">✓ Friends · Remove</button>',
      }[r.relation] || '';
      v.innerHTML = `<div class="up">${backBtn()}
        <div class="card up-card"><div class="up-av">${esc(u.avatar)}${u.online ? '<i class="up-on" title="Online"></i>' : ''}</div>
          <h2>${esc(u.displayName)} <small>#${esc(u.tag)}</small> <button type="button" class="id-copy" data-copy="${esc(u.displayName)}#${esc(u.tag)}" aria-label="Copy ID" title="Copy ID">📋</button></h2>
          <p class="muted small">${u.online ? '<span class="ok">● Online now</span>' : 'Offline'}</p>
          <div class="up-stats"><div><b>★ ${u.level}</b><span>Level</span></div><div><b>${r.friends}</b><span>Friends</span></div><div><b>${lang}</b><span>Language</span></div><div><b>${country}</b><span>Country</span></div></div>
          ${self ? '<button class="btn block" data-go="me">Edit my profile</button>' : r.blocked
            ? '<p class="small muted">You blocked this person.</p><button class="btn sec block" data-f="unblock">Unblock</button>'
            : `<div class="up-actions">${friendBtn}</div><div class="up-actions"><button class="btn sec" data-f="report">⚑ Report</button><button class="btn danger" data-f="block">🚫 Block</button></div>`}
        </div></div>`;
      wireBack();
      $$('[data-f]', v).forEach((b) => b.onclick = () => busy(b, async () => {
        const a = b.dataset.f;
        if (a === 'add') { await api('/friends/' + id, { method: 'POST' }); toast(r.relation === 'received' ? 'You are now friends!' : 'Friend request sent', 'success'); }
        if (a === 'cancel') { if (r.relation === 'friends' && !confirm('Remove this friend?')) return; await api('/friends/' + id, { method: 'DELETE' }); }
        if (a === 'report') { const reason = prompt('Why are you reporting this person?'); if (!reason) return; await api('/report', { method: 'POST', body: { targetId: id, source: 'group', reason } }); toast('Report sent. Thank you.', 'success'); return; }
        if (a === 'block') { if (!confirm('Block this person? You will not see each other any more.')) return; await api('/blocks', { method: 'POST', body: { userId: id } }); toast('Blocked', 'success'); }
        if (a === 'unblock') await api('/blocks/' + id, { method: 'DELETE' });
        await draw();
      }));
    };
    await draw();
  };

  // ---------- my friends + requests ----------
  // "2h ago" for last seen (server times are UTC "YYYY-MM-DD HH:MM:SS")
  const ago = (s) => {
    const t = Date.parse(String(s || '').replace(' ', 'T') + 'Z'); if (!t) return 'offline';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    return m < 2 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
  };
  screens.friends = async (v, params) => {
    let fq = (params && params.q) || '', fOffset = 0, fTimer = null, fSeq = 0;
    const findRow = (u) => {
      const btn = { none: `<button class="btn sm fit" data-add="${u.id}">➕ Add</button>`, sent: '<span class="small muted">⏳ Requested</span>',
        received: `<button class="btn sm fit" data-add="${u.id}">✔ Accept</button>`, friends: '<span class="small ok">✓ Friends</span>' }[u.relation] || '';
      const bits = [u.online ? '<span class="ok">● online</span>' : `<span>${ago(u.lastSeen)}</span>`, `★ Lv ${u.level}`];
      if (u.country) bits.push(FLAG(u.country));
      if (u.mutual) bits.push(`👥 ${u.mutual} mutual`);
      return `<div class="item fr-row"><button class="fr-who" data-u="${u.id}"><span class="av fit">${esc(u.avatar)}</span><span><b>${esc(u.displayName)}</b> <small class="muted">#${esc(u.tag)}</small><br><small class="muted fr-bits">${bits.join(' · ')}</small></span></button>${btn}</div>`;
    };
    async function find(more) {
      const box = $('#fres'); if (!box) return;
      const needle = fq.trim(); const seq = ++fSeq;
      if (!more) fOffset = 0;
      if ([...needle.replace(/^[@#]/, '')].length < 2 && !/#\d/.test(needle)) { box.innerHTML = '<p class="muted small">Type a name, or a full ID like <b>Shiva#4209</b> to find one exact person.</p>'; return; }
      if (!more) box.innerHTML = '<p class="muted small">Searching…</p>';
      try {
        const r = await api('/users/search?q=' + encodeURIComponent(needle) + '&offset=' + fOffset);
        if (seq !== fSeq) return; // a newer search started
        const html = r.users.map(findRow).join('');
        const old = more ? box.innerHTML.replace(/<button[^>]*id="fmore"[^>]*>.*?<\/button>/, '') : '';
        box.innerHTML = (old + html) || '<p class="muted small">No one found. Check the spelling, or ask for their ID (Name#1234).</p>';
        if (r.more) box.insertAdjacentHTML('beforeend', '<button type="button" class="btn sec block mt" id="fmore">Load more</button>');
        fOffset += r.users.length;
      } catch (e) { if (seq === fSeq) box.innerHTML = `<p class="err small">${esc(e.message)}</p>`; }
    }
    const draw = async () => {
      const r = await api('/friends');
      const row = (u, btns) => `<div class="item fr-row"><button class="fr-who" data-u="${u.id}"><span class="av fit">${esc(u.avatar)}</span><span><b>${esc(u.displayName)}</b> <small class="muted">#${esc(u.tag)}</small><br><small class="muted">★ Lv ${u.level}</small></span></button>${btns}</div>`;
      v.innerHTML = `<div class="up">${backBtn()}<h2>Friends</h2>
        <div class="card"><h3>🔎 Find people</h3><input type="search" id="fq" placeholder="Name or ID (e.g. Shiva#4209)" autocomplete="off" aria-label="Find people by name or ID" value="${esc(fq)}"><div id="fres" class="mt"></div></div>
        <div class="card"><h3>Friend requests ${r.requests.length ? `<span class="pill">${r.requests.length}</span>` : ''}</h3>${r.requests.length ? r.requests.map((u) => row(u, `<button class="btn sm fit" data-acc="${u.id}">Accept</button><button class="btn sm sec fit" data-dec="${u.id}">Decline</button>`)).join('') : '<p class="muted small">No new requests.</p>'}</div>
        <div class="card"><h3>My friends (${r.friends.length})</h3>${r.friends.length ? r.friends.map((u) => row(u, '')).join('') : '<p class="muted small">No friends yet. Open someone\'s profile in the Community and tap Add friend.</p>'}</div></div>`;
      wireBack();
      v.onclick = (e) => {
        const u = e.target.closest('[data-u]'); if (u) return go('user', { id: +u.dataset.u });
        const a = e.target.closest('[data-add]'); if (a) return busy(a, async () => { await api('/friends/' + a.dataset.add, { method: 'POST' }); toast('Done', 'success'); await draw(); });
        if (e.target.closest('#fmore')) find(true);
      };
      $('#fq').oninput = (e) => { fq = e.target.value; clearTimeout(fTimer); fTimer = setTimeout(() => find(false), 300); };
      find(false);
      $$('[data-acc]', v).forEach((b) => b.onclick = () => busy(b, async () => { await api('/friends/' + b.dataset.acc, { method: 'POST' }); toast('You are now friends!', 'success'); await draw(); }));
      $$('[data-dec]', v).forEach((b) => b.onclick = () => busy(b, async () => { await api('/friends/' + b.dataset.dec, { method: 'DELETE' }); await draw(); }));
    };
    await draw();
    const on = () => draw().catch(() => {}); S.socket && S.socket.on('friends:changed', on);
    return () => S.socket && S.socket.off('friends:changed', on);
  };

  // ---------- start ----------
  async function start() {
    $('#auth').hidden = true; $('#app-shell').hidden = false;
    try { S.cfg = await api('/config'); await refresh(); await connectSocket(); }
    catch (e) { toast(e.message, 'error'); }
    // One-click "Continue as" after logout: this device gets its own key (guest and Gmail accounts, not staff).
    if (S.user && S.user.role === 'user' && !(accounts().find((x) => x.id === S.user.id) || {}).key) {
      api('/auth/device-key', { method: 'POST', body: {} }).then((r) => rememberAccount(S.user, r.guestKey)).catch(() => {});
    }
    // Keep this device's restore pass fresh (guest and Google accounts).
    if (S.user && S.user.role === 'user') { const uid = S.user.id; api('/auth/restore-pass').then((r) => { if (r.rp) flagAccount(uid, { rp: r.rp }); }).catch(() => {}); }
    // A group invite link looks like /app.html?g=<code>: open that group (after login if needed).
    const invite = new URLSearchParams(location.search).get('g');
    if (invite) { history.replaceState(null, '', location.pathname + '#/group'); return go('group', { slug: invite }); }
    const n = (location.hash.replace('#/', '') || 'home'); go(screens[n] ? n : 'home');
    setTimeout(askCameraOnce, 1500);
  }

  // Once per browser, after login: ask for camera + microphone up front, so Random Video / Live start straight away.
  // (Photos and files never need a permission on the web: the phone's picker or the computer's file window opens instead.)
  async function askCameraOnce() {
    try { if (localStorage.getItem('cn_cam_asked')) return; } catch { return; }
    if (!S.user || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.isSecureContext) return;
    try { // already allowed or blocked: nothing to ask
      const [c, m] = await Promise.all(['camera', 'microphone'].map((name) => navigator.permissions.query({ name }).then((p) => p.state)));
      if (c !== 'prompt' && m !== 'prompt') { localStorage.setItem('cn_cam_asked', '1'); return; }
    } catch { /* some browsers cannot tell: ask */ }
    if (document.querySelector('.mx-lock')) return setTimeout(askCameraOnce, 3000); // another popup is open
    localStorage.setItem('cn_cam_asked', '1');
    const box = document.createElement('div'); box.className = 'mx-lock'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    box.innerHTML = `<div class="mx-lock-card"><div class="mx-lock-ic">📷🎤</div><h3>Allow camera &amp; microphone</h3>
      <p>Needed for Random Video and Public Live. Your browser will ask once, then video chats start straight away.</p>
      <button type="button" class="btn block" data-l="go">Allow</button><button type="button" class="btn sec block mt" data-l="no">Later</button></div>`;
    document.body.appendChild(box);
    box.onclick = async (e) => {
      if (e.target === box || e.target.closest('[data-l="no"]')) return box.remove();
      if (!e.target.closest('[data-l="go"]')) return;
      box.remove();
      try {
        const st = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        st.getTracks().forEach((t) => t.stop()); // only the permission was needed
        toast('Camera and microphone allowed 👍', 'success');
      } catch (er) {
        toast(er && er.name === 'NotAllowedError' ? 'Blocked. You can allow it later from the 🔒 icon next to the address.' : 'No camera or microphone found.', 'error');
      }
    };
  }
  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    applyLang();
    if (token()) {
      S.booting = true;
      try { await refresh(); S.booting = false; return start(); }
      catch (e) {
        S.booting = false;
        // Forget the saved login only when the server says it is no longer valid (expired, suspended, deleted).
        // A network or server problem keeps the user logged in and offers a retry instead.
        if (e.status === 401 || e.status === 403) {
          if (e.status === 401 && await silentResume()) return start(); // the server lost the account: rebuild it, straight Home
          localStorage.removeItem('cn_token');
        } else return offlineScreen(e.message);
      }
    }
    authScreen();
  }
  // Logged in on this device, but the server says the login is no longer valid: if this browser has the account's
  // device key + restore pass, open it again quietly instead of showing the login page.
  async function silentResume() {
    let id = 0; try { id = JSON.parse(atob(token().split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).id; } catch { return false; }
    const a = accounts().find((x) => x.id === id); if (!a || !a.key) return false;
    try {
      const r = await api('/auth/device-resume', { method: 'POST', body: { id: a.id, key: a.key, rp: a.rp, deviceId: deviceId() } });
      localStorage.setItem('cn_token', r.token); if (r.user.id !== a.id) forgetAccount(a.id);
      rememberAccount(r.user, a.key, r.rp ? { rp: r.rp } : null); S.user = r.user; return true;
    } catch { return false; }
  }
  function offlineScreen(msg) {
    $('#app-shell').hidden = true; const box = $('#auth'); box.hidden = false;
    box.innerHTML = `<div class="card center"><h2>Connection problem</h2><p class="muted">${esc(msg)}</p><p class="muted small">You are still logged in. Please try again.</p><button class="btn block mt" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => location.reload();
  }
  return { S, $, $$, esc, api, toast, busy, go, screens, emit, fmt, refresh, boot, loadScript, connectSocket, logout };
})();
document.addEventListener('DOMContentLoaded', () => CN.boot());
