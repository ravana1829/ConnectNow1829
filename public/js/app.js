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
    if ((res.status === 401 || res.status === 403) && token() && path !== '/auth/login') { if (/suspended|expired|login/i.test(data.error || '')) { logout(data.error); } }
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
    const { user } = await api('/me'); S.user = user; paintTop(); return user;
  }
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

  // ---------- language (English / Tamil) ----------
  const LANG_KEY = 'cn_lang';
  let LANG = localStorage.getItem(LANG_KEY) || 'en';
  const T = {
    en: { home: 'Home', community: 'Community', wallet: 'Wallet', me: 'Me', random_chat: 'Random Chat', random_video: 'Random Video', community_chat: 'Community Chat', public_live: 'Public Live', daily: 'Daily Rewards', ranking: 'Ranking', discover: 'Discover', settings: 'Settings', help: 'Help & Support', language: 'Language' },
    ta: { home: 'முகப்பு', community: 'சமூகம்', wallet: 'வாலட்', me: 'நான்', random_chat: 'சீரற்ற அரட்டை', random_video: 'சீரற்ற வீடியோ', community_chat: 'சமூக அரட்டை', public_live: 'நேரலை', daily: 'தினசரி பரிசு', ranking: 'தரவரிசை', discover: 'கண்டறி', settings: 'அமைப்புகள்', help: 'உதவி & ஆதரவு', language: 'மொழி' },
  };
  const t = (k) => (T[LANG] && T[LANG][k]) || T.en[k] || k;
  function applyLang() {
    const keys = { home: 'home', posts: 'community', wallet: 'wallet', me: 'me' };
    $$('#tabs button').forEach((b) => { const k = keys[b.dataset.go]; if (k) b.lastChild.textContent = t(k); });
    document.documentElement.lang = LANG === 'ta' ? 'ta' : 'en';
  }
  function setLang(code) { LANG = code; localStorage.setItem(LANG_KEY, code); applyLang(); }

  // ---------- router ----------
  const screens = {};
  async function go(name, params) {
    const navigation = ++S.navigation;
    const cleanup = S.cleanup;
    S.cleanup = null;
    if (cleanup) { try { await cleanup(); } catch { /* ignore */ } }
    if (navigation !== S.navigation) return;
    S.screen = name; location.hash = '#/' + name;
    const fullscreen = ['text', 'video', 'group', 'live-host', 'live-watch'].includes(name);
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

  // ---------- auth screen ----------
  function authScreen() {
    $('#app-shell').hidden = true; const box = $('#auth'); box.hidden = false;
    const refCode = new URLSearchParams(location.search).get('ref') || '';
    let mode = refCode ? 'register' : 'guest';
    const draw = () => {
      const needsProfile = mode !== 'login', needsAcct = mode !== 'guest';
      box.innerHTML = `<div class="card"><h2 class="center">Connect<span style="color:var(--brand2)">Now</span></h2><p class="center muted small">Meet new people · புதிய நண்பர்களைச் சந்திக்கவும்</p>
      ${sessionStorage.getItem('cn_msg') ? `<p class="err center">${esc(sessionStorage.getItem('cn_msg'))}</p>` : ''}
      <div class="seg"><button data-m="guest" class="${mode === 'guest' ? 'on' : ''}">Guest</button><button data-m="login" class="${mode === 'login' ? 'on' : ''}">Login</button><button data-m="register" class="${mode === 'register' ? 'on' : ''}">Sign up</button></div>
      <form id="af" novalidate>
      ${needsProfile ? `<label for="dn">Display name (not your email)</label><input id="dn" name="displayName" maxlength="20" autocomplete="nickname">
        <div class="row"><div><label for="ag">Age</label><input id="ag" name="age" type="number" min="18" max="99" inputmode="numeric"></div>
        <div><label for="gn">Gender (optional)</label><select id="gn" name="gender"><option value="hidden">Prefer not to say</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option></select></div></div>` : ''}
      ${needsAcct ? `<label for="em">Email</label><input id="em" name="email" type="email" autocomplete="email"><label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}">` : ''}
      ${mode === 'register' ? `<label for="rf">Referral code (optional)</label><input id="rf" name="ref" value="${esc(refCode)}" maxlength="12">` : ''}
      ${needsProfile ? `<label class="inline mt"><input type="checkbox" name="adult"> <span>I self-declare that I am 18 or older. This checkbox is not identity or age verification. I agree to the <a href="/terms.html" target="_blank">Terms</a>, <a href="/privacy.html" target="_blank">Privacy Policy</a> and <a href="/guidelines.html" target="_blank">Community Guidelines</a>.</span></label>` : ''}
      <p class="err" id="aerr" role="alert"></p><button class="btn block" id="abtn">${mode === 'guest' ? 'Continue as Guest' : mode === 'login' ? 'Login' : 'Create account'}</button></form></div>`;
      sessionStorage.removeItem('cn_msg');
      $$('[data-m]', box).forEach((b) => b.onclick = () => { mode = b.dataset.m; draw(); });
      $('#af').onsubmit = async (e) => {
        e.preventDefault(); const f = e.target, err = $('#aerr'); err.textContent = '';
        const body = {}; [...new FormData(f)].forEach(([k, v]) => { body[k] = v; });
        if (needsProfile) { body.adult = f.elements.adult.checked; body.age = parseInt(body.age); if (!body.adult) { err.textContent = 'Please confirm you are 18 or older.'; return; } }
        if (needsAcct && !/^\S+@\S+\.\S+$/.test(body.email || '')) { err.textContent = 'Enter a valid email.'; return; }
        await busy($('#abtn'), async () => {
          try { const r = await api('/auth/' + mode, { method: 'POST', body }); localStorage.setItem('cn_token', r.token); S.user = r.user; box.hidden = true; start(); }
          catch (er) { err.textContent = er.message; }
        });
      };
    };
    draw();
  }

  // ---------- screens ----------
  screens.home = async (v) => {
    await refresh(); const u = S.user, c = S.cfg;
    const notes = await api('/notifications').catch(() => []); const seen = parseInt(localStorage.getItem('cn_seen') || '0');
    const fresh = notes.find((n) => n.id > seen); if (fresh) localStorage.setItem('cn_seen', fresh.id);
    v.innerHTML = `${fresh ? `<div class="notice">✦ <b>${esc(fresh.title)}</b> — ${esc(fresh.body)}</div>` : ''}
      <section class="welcome-hero"><div class="welcome-copy"><p class="eyebrow">YOUR ORBIT, YOUR PEOPLE</p><h1>Make a little room<br>for <span>good energy.</span></h1><p>Meet someone new, drop into a room, or share a moment with the community.</p><div class="welcome-actions"><button class="btn" data-go="discover">Explore people <span>↗</span></button><button class="btn sec" data-go="video">Start a video</button></div></div><div class="welcome-orbit"><div class="orbit-ring"></div><span class="orbit-emoji one">✦</span><span class="orbit-emoji two">${esc(u.avatar)}</span><span class="orbit-emoji three">◌</span><span class="orbit-core">C</span></div>
      <div class="welcome-profile"><span class="av fit">${esc(u.avatar)}</span><span><b>${esc(u.displayName)}</b><small>Level ${u.level} · ${u.points} points ${u.isGuest ? '· Guest' : ''}</small></span><span class="welcome-badge">● HERE NOW</span></div></section>
      <div class="section-title"><div><p class="eyebrow">FIND YOUR MOMENT</p><h2>Choose how to connect</h2></div><span class="muted small">A few ways to make a connection</span></div>
      <div class="tiles"><button class="tile feature-chat" data-go="text"><span>◌</span><b>${t('random_chat')}</b><small>A simple hello, one on one</small><i>Start a conversation ↗</i></button><button class="tile feature-video" data-go="video"><span>▣</span><b>${t('random_video')}</b><small>Meet face to face</small><i>Step into video ↗</i></button><button class="tile feature-party" data-go="group"><span>◎</span><b>${t('community_chat')}</b><small>Free · up to ${c.groupMax} people</small><i>Join the room ↗</i></button><button class="tile feature-live" data-go="lives"><span>◉</span><b>${t('public_live')}</b><small>Live conversations, shared</small><i>Explore live ↗</i></button><button class="tile feature-discover" data-go="discover"><span>✧</span><b>${t('discover')}</b><small>Find who's around now</small><i>See who's here ↗</i></button><button class="tile feature-moments" data-go="posts"><span>▤</span><b>Moments</b><small>Share something with everyone</small><i>Visit the feed ↗</i></button><button class="tile feature-rewards" data-go="wallet"><span>◇</span><b>${t('daily')}</b><small>A little something each day</small><i>View your wallet ↗</i></button><button class="tile feature-ranking" data-go="ranking"><span>↗</span><b>Community board</b><small>Celebrate active members</small><i>See the board ↗</i></button></div>
      <p class="small muted center mt">Be kind. Never share personal details with strangers. You can <b>Report</b> or <b>Block</b> anyone.</p>`;
  };

  screens.posts = async (v) => {
    const list = await api('/posts');
    v.innerHTML = `<h2>Community</h2><div class="card"><textarea id="pt" maxlength="300" rows="2" placeholder="Share something kind with everyone..."></textarea><button class="btn block mt" id="pb">Post</button></div><div id="pl"></div>`;
    const draw = (rows) => { $('#pl').innerHTML = rows.length ? rows.map((p) => `<div class="card"><div class="row"><span class="av fit">${esc(p.user.avatar)}</span><div><b>${esc(p.user.displayName)}</b> <span class="muted small">#${esc(p.user.tag)} · ${fmt(p.created_at)}</span></div></div><p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(p.text)}</p>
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
  screens.me = async (v) => {
    const u = await refresh(); const blocks = await api('/blocks');
    v.innerHTML = `<h2>Me</h2><form class="card" id="pf" novalidate><label for="av">Avatar</label><select id="av" name="avatar">${['😀', '😎', '🦊', '🐼', '🦁', '🐯', '🌟', '🔥', '🐱', '🦄'].map((a) => `<option ${a === u.avatar ? 'selected' : ''}>${a}</option>`).join('')}</select>
      <label for="dn">Display name</label><input id="dn" name="displayName" value="${esc(u.displayName)}" maxlength="20"><div class="row"><div><label for="ag">Age (18+)</label><input id="ag" name="age" type="number" value="${u.age || ''}"></div>
      <div><label for="gn">Gender</label><select id="gn" name="gender">${['hidden', 'male', 'female', 'other'].map((g) => `<option ${g === u.gender ? 'selected' : ''} value="${g}">${g === 'hidden' ? 'Prefer not to say' : g}</option>`).join('')}</select></div></div>
      <p class="small muted">Your name is shown as <b>${esc(u.displayName)} #${esc(u.tag)}</b>. Your email is never shown to others.</p><button class="btn block">Save profile</button></form>
      ${u.isGuest ? `<form class="card" id="up" novalidate><h3>Save my account</h3><p class="small muted">Add an email + password to keep this account and protect it across devices.</p><label for="e2">Email</label><input id="e2" name="email" type="email"><label for="p2">Password</label><input id="p2" name="password" type="password"><button class="btn block mt">Save</button></form>` : `<div class="card small muted">Signed in as ${esc(u.email)}</div>`}
      <div class="card"><h3>Blocked people</h3>${blocks.length ? blocks.map((b) => `<div class="item row"><span class="av fit">${esc(b.avatar)}</span><span>${esc(b.displayName)} #${esc(b.tag)}</span><button class="btn sm sec fit" data-unb="${b.id}">Unblock</button></div>`).join('') : '<p class="muted small">You have not blocked anyone.</p>'}</div>
      <div class="card"><h3>More</h3><div class="row"><button class="btn sec" data-go="settings">⚙️ ${t('settings')}</button><button class="btn sec" data-go="help">❓ ${t('help')}</button><button class="btn sec" data-go="discover">🧭 ${t('discover')}</button></div></div>
      <div class="card"><button class="btn sec block" id="inst">📲 Install app on this phone</button><p class="small muted" id="insthelp"></p>
      <p class="small"><a href="/guidelines.html" target="_blank">Community Guidelines</a> · <a href="/privacy.html" target="_blank">Privacy</a> · <a href="/terms.html" target="_blank">Terms</a> · <a href="/about.html" target="_blank">About / Contact</a></p>
      <button class="btn sec block" id="lo">Logout</button><button class="btn danger block mt" id="del">Delete my account</button></div>`;
    $('#pf').onsubmit = (e) => { e.preventDefault(); const f = e.target; busy(f.querySelector('button'), async () => { await api('/me', { method: 'PUT', body: { avatar: f.elements.avatar.value, displayName: f.elements.displayName.value, age: f.elements.age.value, gender: f.elements.gender.value } }); await refresh(); toast('Profile saved', 'success'); }); };
    const up = $('#up'); if (up) up.onsubmit = (e) => { e.preventDefault(); busy(up.querySelector('button'), async () => { const r = await api('/auth/upgrade', { method: 'POST', body: { email: up.elements.email.value, password: up.elements.password.value } }); localStorage.setItem('cn_token', r.token); toast('Account saved!', 'success'); go('me'); }); };
    $$('[data-unb]', v).forEach((b) => b.onclick = () => busy(b, async () => { await api('/blocks/' + b.dataset.unb, { method: 'DELETE' }); go('me'); }));
    $('#lo').onclick = () => logout();
    $('#del').onclick = () => busy($('#del'), async () => {
      if (!confirm('Delete your account permanently? This cannot be undone.')) return;
      const body = u.isGuest ? {} : { password: prompt('Enter your password to confirm:') || '' };
      await api('/me', { method: 'DELETE', body }); logout('Your account was deleted.');
    });
    $('#inst').onclick = async () => {
      if (installEvt) { installEvt.prompt(); installEvt = null; }
      else $('#insthelp').textContent = /iphone|ipad/i.test(navigator.userAgent) ? 'On iPhone: tap the Share button, then "Add to Home Screen".' : 'In Chrome: open the ⋮ menu, then "Install app" / "Add to Home screen". (Already installed, or not supported in this browser.)';
    };
  };

  screens.settings = async (v) => {
    const btn = (code, label) => `<button class="btn ${LANG === code ? '' : 'sec'}" data-lang="${code}" aria-pressed="${LANG === code}">${label}</button>`;
    v.innerHTML = `<h2>${t('settings')}</h2>
      <div class="card"><h3>${t('language')}</h3><p class="small muted">Choose your language · மொழியைத் தேர்ந்தெடுக்கவும்</p><div class="row">${btn('en', 'English')}${btn('ta', 'தமிழ்')}</div></div>
      <div class="card"><h3>Account</h3><button class="btn sec block" data-go="me">Edit profile</button></div>
      <div class="card"><h3>Privacy &amp; safety</h3><p class="small"><a href="/guidelines.html" target="_blank">Community Guidelines</a> · <a href="/privacy.html" target="_blank">Privacy</a> · <a href="/terms.html" target="_blank">Terms</a></p></div>`;
    $$('[data-lang]', v).forEach((b) => b.onclick = () => { setLang(b.dataset.lang); go('settings'); });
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

  // ---------- start ----------
  async function start() {
    $('#auth').hidden = true; $('#app-shell').hidden = false;
    try { S.cfg = await api('/config'); await refresh(); await connectSocket(); }
    catch (e) { toast(e.message, 'error'); }
    const n = (location.hash.replace('#/', '') || 'home'); go(screens[n] ? n : 'home');
  }
  async function boot() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    applyLang();
    if (token()) { try { await refresh(); return start(); } catch { localStorage.removeItem('cn_token'); } }
    authScreen();
  }
  return { S, $, $$, esc, api, toast, busy, go, screens, emit, fmt, refresh, boot, loadScript, connectSocket };
})();
document.addEventListener('DOMContentLoaded', () => CN.boot());
