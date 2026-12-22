/* ConnectNow admin panel (admin accounts only; every API call is checked on the server) */
(() => {
  const SERVER = window.CN_SERVER || '';
  const $ = (s, el = document) => el.querySelector(s);
  // Bans last 12 hours and then open by themselves: how long is left.
  const left = (until) => { if (!until) return ''; const m = Math.ceil((new Date(String(until).replace(' ', 'T') + 'Z') - Date.now()) / 60000); return m <= 0 ? 'opening now' : 'opens in ' + (m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'); };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let token = sessionStorage.getItem('cn_admin');
  async function api(path, method = 'GET', body) {
    const r = await fetch(SERVER + '/api/admin' + path, { method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { sessionStorage.removeItem('cn_admin'); location.reload(); }
    if (!r.ok) throw new Error(d.error || 'Error'); return d;
  }
  const toast = (m, t = 'info') => { const d = document.createElement('div'); d.className = 'toast ' + t; d.textContent = m; document.body.appendChild(d); setTimeout(() => d.remove(), 3500); };
  const table = (cols, rows, empty = 'Nothing here.') => rows.length ? `<div class="tw"><table><tr>${cols.map((c) => `<th>${c[0]}</th>`).join('')}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${c[1](r)}</td>`).join('')}</tr>`).join('')}</table></div>` : `<p class="muted">${empty}</p>`;
  const TABS = [['dash', 'Dashboard'], ['users', 'Users'], ['devices', 'Devices'], ['reports', 'Reports'], ['payments', 'Payments'], ['lives', 'Lives'], ['settings', 'Rewards & Test Packs'], ['notify', 'Notifications'], ['logs', 'Audit log']];
  const body = $('#body');
  const run = async (fn, ok) => { try { await fn(); if (ok) toast(ok, 'success'); } catch (e) { toast(e.message, 'error'); } };

  const views = {
    async dash() {
      const s = await api('/stats'); const c = (n, l) => `<div class="card"><b>${n}</b><span class="muted small">${l}</span></div>`;
      body.innerHTML = `<div class="stats">${c(s.users, 'Users')}${c(s.guests, 'Guests')}${c(s.online, 'Online now')}${c(s.newToday, 'New today')}${c(s.lives, 'Live now')}${c(s.openReports, 'Open reports')}${c(s.banned, 'Banned')}${c(s.posts, 'Posts')}${c(s.paymentsPaid, 'Paid recharges')}${c('₹' + s.revenue, 'Recharge revenue')}</div>`;
    },
    async users() {
      body.innerHTML = `<form class="row" id="sf"><input id="q" placeholder="Search name, email or ID"><button class="btn fit">Search</button></form><div id="ul" class="mt"></div>`;
      const load = async (q = '') => {
        const rows = await api('/users?q=' + encodeURIComponent(q));
        $('#ul').innerHTML = table([['User', (u) => `<b>${esc(u.display_name)}</b> #${esc(u.tag)}<br><span class="muted small">ID ${u.id} · ${esc(u.email || 'guest')} · age ${u.age}</span>`], ['💎', (u) => `${u.diamonds_paid} + ${u.diamonds_bonus}b<br><span class="muted small">${u.points} pts</span>`],
          ['Status', (u) => (u.banned ? `<span class="err">Banned</span> <span class="small">· ${left(u.ban_until)}</span><br><span class="small">${esc(u.ban_reason)}</span>` : u.role === 'admin' ? 'Admin' : 'OK')],
          ['', (u) => u.role === 'admin' ? '' : `<button class="btn sm sec" data-w="${u.id}">💎 Adjust</button> ${u.banned ? `<button class="btn sm ok" data-ub="${u.id}">Unban</button>` : `<button class="btn sm danger" data-b="${u.id}">Ban</button>`}`]], rows);
      };
      $('#sf').onsubmit = (e) => { e.preventDefault(); run(() => load($('#q').value)); }; await load();
      $('#ul').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; run(async () => {
        if (b.dataset.b) { const reason = prompt('Ban for 12 hours. The account opens again by itself.\nReason (required):'); if (!reason) return; await api(`/users/${b.dataset.b}/ban`, 'POST', { ban: true, reason }); }
        if (b.dataset.ub) await api(`/users/${b.dataset.ub}/ban`, 'POST', { ban: false });
        if (b.dataset.w) { const n = parseInt(prompt('Bonus Diamonds to add (use a minus number to remove):')); if (!n) return; const reason = prompt('Verified reason (required):'); if (!reason) return; await api(`/users/${b.dataset.w}/wallet`, 'POST', { bonus: n, reason }); }
        await load($('#q').value);
      }, 'Done'); };
    },
    async devices() {
      body.innerHTML = `<h3>Devices</h3><p class="muted small">Accounts that logged in or signed up from the same device. Devices with the most accounts are shown first. IP addresses are visible to the Super Admin only.</p>
        <form class="row" id="df"><input id="dq" placeholder="Search device ID, user name or user ID"><button class="btn fit">Search</button></form><div id="dl" class="mt"></div>`;
      const load = async (q = '') => {
        const rows = await api('/devices?q=' + encodeURIComponent(q));
        $('#dl').innerHTML = table([
          ['Device', (d) => `<b title="${esc(d.device_id)}">#${esc(d.device_id.slice(0, 8))}</b><br><span class="muted small">first ${esc(d.first_seen)}<br>last ${esc(d.last_seen)}</span>`],
          ['Accounts', (d) => `<b class="${d.accounts > 1 ? 'err' : ''}">${d.accounts}</b><br><span class="muted small">${d.logins} logins</span>`],
          ['Users on this device', (d) => d.users.map((u) => `${esc(u.display_name)} #${esc(u.tag)} <span class="muted small">(ID ${u.id}${u.is_guest ? ' · guest' : ''}${u.banned ? ' · <span class="err">banned</span>' : ''}${u.deleted ? ' · deleted' : ''})</span>`).join('<br>')]], rows, 'No device data yet.');
      };
      $('#df').onsubmit = (e) => { e.preventDefault(); run(() => load($('#dq').value)); }; await load();
    },
    async reports() {
      const rows = await api('/reports');
      body.innerHTML = '<h3>Chat / video / post reports</h3>' + table([['#', (r) => r.id], ['Report', (r) => `<b>${esc(r.target_name)}</b> (ID ${r.target_id}) reported by ${esc(r.reporter_name)}<br>${esc(r.source)}: ${esc(r.reason)}`],
        ['Evidence', (r) => (r.evidence ? `<details><summary>View</summary><pre style="white-space:pre-wrap;max-width:320px">${esc(r.evidence)}</pre></details>` : '-')],
        ['Status', (r) => (r.status === 'open' ? `<button class="btn sm sec" data-a="dismiss" data-id="${r.id}">Dismiss</button> <button class="btn sm sec" data-a="warn" data-id="${r.id}">Warn</button> <button class="btn sm danger" data-a="ban" data-id="${r.id}">Ban 12h</button>` : `${esc(r.status)}: ${esc(r.action)}`)]], rows, 'No reports.');
      body.onclick = (e) => { const b = e.target.closest('[data-a]'); if (b) run(async () => { await api(`/reports/${b.dataset.id}/resolve`, 'POST', { action: b.dataset.a }); views.reports(); }, 'Report updated'); };
    },
    async payments() {
      const rows = await api('/payments');
      body.innerHTML = '<h3>Recharge payments</h3><p class="muted small">Test-mode only. Live keys and activation remain blocked until separate authorized human approval. Diamonds are added only after verified, idempotent fulfillment.</p>' + table([['Date', (p) => esc(p.created_at)], ['User', (p) => esc(p.display_name)], ['Pack', (p) => `₹${p.amount} → ${p.diamonds}💎`], ['Status', (p) => esc(p.status)], ['Payment ID', (p) => esc(p.razorpay_payment_id || '-')]], rows, 'No payments yet.');
    },
    async lives() {
      const rows = await api('/lives');
      body.innerHTML = '<h3>Live streams now</h3>' + table([['Title', (l) => esc(l.title)], ['Host', (l) => `${esc(l.host.displayName)} #${esc(l.host.tag)} (ID ${l.host.id})`], ['Viewers', (l) => l.viewers], ['', (l) => `<button class="btn sm danger" data-s="${l.id}">Stop live</button>`]], rows, 'Nobody is live.') + '<button class="btn sm sec mt" id="rf">Refresh</button>';
      $('#rf').onclick = () => views.lives();
      body.onclick = (e) => { const b = e.target.closest('[data-s]'); if (b) run(async () => { await api(`/lives/${b.dataset.s}/stop`, 'POST'); views.lives(); }, 'Live stopped'); };
    },
    async settings() {
      const s = await api('/settings'); const f = (k, l) => `<label>${l}<input data-k="${k}" type="number" value="${s[k]}"></label>`;
      body.innerHTML = `<form class="card" id="sf"><p class="small muted">Chat and video remain free; no Diamonds are charged for connections.</p>${f('free_connections', 'Free connections for new users')}${f('free_video_seconds', 'Free video call length (seconds)')}${f('group_max', 'Community max users')}${f('live_max_viewers', 'Live max viewers')}${f('daily_bonus_cap', 'Daily bonus cap (💎)')}${f('referral_reward', 'Referral reward (💎)')}${f('referral_max', 'Max paid referrals per user')}
        <label>7-day rewards (comma separated, 7 numbers)<input id="dr" value="${s.daily_rewards.join(',')}"></label>
        <label>Recharge packs (JSON: id, name, price ₹, diamonds)<textarea id="pk" rows="6">${esc(JSON.stringify(s.packs, null, 1))}</textarea></label>
        <p class="muted small">New users get the "free connections" value; existing users keep what they have left. Virtual Diamonds have no cash value.</p><button class="btn">Save settings</button></form>`;
      $('#sf').onsubmit = (e) => { e.preventDefault(); run(async () => {
        const b = {}; document.querySelectorAll('[data-k]').forEach((i) => { b[i.dataset.k] = parseInt(i.value); });
        b.daily_rewards = $('#dr').value.split(',').map((x) => parseInt(x.trim())); b.packs = JSON.parse($('#pk').value); await api('/settings', 'PUT', b);
      }, 'Settings saved'); };
    },
    async notify() {
      body.innerHTML = `<form class="card" id="nf"><label>Title<input id="nt" maxlength="60"></label><label>Message<textarea id="nb" maxlength="300" rows="3"></textarea></label><button class="btn mt">Send to everyone online (and show on next open)</button></form>`;
      $('#nf').onsubmit = (e) => { e.preventDefault(); run(async () => { await api('/notify', 'POST', { title: $('#nt').value, body: $('#nb').value }); $('#nf').reset(); }, 'Notification sent'); };
    },
    async logs() { body.innerHTML = '<h3>Admin actions</h3>' + table([['When', (l) => esc(l.created_at)], ['Admin', (l) => esc(l.display_name)], ['Action', (l) => esc(l.action)], ['Detail', (l) => esc(l.detail)]], await api('/logs'), 'No actions yet.'); },
  };
  function show(t) { $('#tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.t === t)); body.onclick = null; body.innerHTML = '<p class="muted">Loading...</p>'; run(views[t]); }
  function start() {
    $('#login').hidden = true; $('#panel').hidden = false;
    $('#tabs').innerHTML = TABS.map(([k, n]) => `<button data-t="${k}">${n}</button>`).join(''); $('#tabs').onclick = (e) => e.target.dataset.t && show(e.target.dataset.t);
    $('#out').onclick = () => { sessionStorage.removeItem('cn_admin'); location.reload(); }; show('dash');
  }
  $('#lf').onsubmit = async (e) => {
    e.preventDefault(); $('#le').textContent = '';
    try {
      const r = await fetch(SERVER + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#e').value, password: $('#p').value }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error); if (d.user.role !== 'admin') throw new Error('This account is not an admin.');
      token = d.token; sessionStorage.setItem('cn_admin', token); start();
    } catch (er) { $('#le').textContent = er.message; }
  };
  if (token) api('/stats').then(start).catch(() => {});
})();
