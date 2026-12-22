/* ConnectNow Super Admin console: full control of the site.
   Everything a normal admin can do (/api/admin) plus Super Admin only tools (/api/super-admin):
   IP addresses, user details, deleting accounts and groups, admin accounts and passwords, data purge.
   Every call is checked again on the server. */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'cn_super_admin';
  let token = sessionStorage.getItem(KEY), me = null, current = 'dash';
  const body = $('#sa-body');

  const toast = (msg, error = false) => {
    const n = $('#toast'); n.textContent = msg; n.className = 'sa-toast show' + (error ? ' error' : '');
    clearTimeout(toast.t); toast.t = setTimeout(() => { n.className = 'sa-toast'; }, 3500);
  };
  async function call(base, path, method = 'GET', data) {
    const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token, ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data ? JSON.stringify(data) : undefined });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { sessionStorage.removeItem(KEY); token = null; showLogin(); }
    if (!r.ok) throw new Error(d.error || 'Request failed. Please try again.');
    return d;
  }
  const A = (p, m, d) => call('/api/admin', p, m, d);        // admin tools (Super Admin allowed too)
  const SA = (p, m, d) => call('/api/super-admin', p, m, d); // Super Admin only
  const run = async (fn, ok) => { try { await fn(); if (ok) toast(ok); } catch (e) { toast(e.message, true); } };
  const table = (cols, rows, empty = 'Nothing here yet.') => rows.length
    ? `<div class="tw"><table><tr>${cols.map((c) => `<th>${c[0]}</th>`).join('')}</tr>${rows.map((r) => `<tr>${cols.map((c) => `<td>${c[1](r)}</td>`).join('')}</tr>`).join('')}</table></div>`
    : `<p class="sa-empty">${empty}</p>`;
  const card = (html, cls = '') => `<section class="card sa-card ${cls}">${html}</section>`;
  const search = (id, ph) => `<form class="sa-search" id="${id}"><input placeholder="${ph}" autocomplete="off"><button class="btn fit">Search</button></form>`;
  const who = (u) => `<b>${esc(u.display_name)}</b> <span class="muted">#${esc(u.tag)}</span>`;
  const strong = (pw) => pw.length >= 10 && /[A-Za-z]/.test(pw) && /\d/.test(pw);
  // Server times are UTC ('2026-12-22 06:42:19'): show them in this computer's local time.
  const when = (v) => { if (!v) return '—'; const d = new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z')); return isNaN(d) ? String(v) : d.toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  // Bans last 12 hours and then open by themselves: how long is left.
  const left = (until) => { if (!until) return ''; const m = Math.ceil((new Date(String(until).replace(' ', 'T') + 'Z') - Date.now()) / 60000); return m <= 0 ? 'opening now' : 'opens in ' + (m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'); };
  const dur = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`; };
  // Ended lives (the Lives page and a user's details)
  const histTable = (rows, showHost) => table([
    ...(showHost ? [['Host', (l) => `<button class="sa-link" data-view="${l.host_id}">${esc(l.display_name || 'User ' + l.host_id)}${l.tag ? ' #' + esc(l.tag) : ''}</button>`]] : []),
    ['Live', (l) => `<b>${esc(l.title)}</b><br><span class="muted small">${esc(when(l.started_at))} · ${esc(dur(l.seconds))}</span>`],
    ['Time', (l) => dur(l.seconds)], ['Viewers', (l) => `peak <b>${l.peak_viewers}</b><br><span class="muted small">${l.total_viewers} watched</span>`],
    ['💎', (l) => l.gifts], ['Ended', (l) => `<span class="small">${esc(l.end_reason || '—')}</span>`],
  ], rows, 'No lives in the history yet.');

  // ---- Live tracking panel on the dashboard (refreshed every 5 seconds) ----
  let dashTimer = null;
  const ago = (v) => { if (!v) return '—'; const t = new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z')).getTime();
    const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : when(v); };
  // Online people, last hour: a small line chart drawn as SVG.
  function chart(series) {
    const W = 600, H = 150, P = 6, max = Math.max(1, ...series.map((p) => p.n)), t0 = Date.now() - 3600000;
    const pts = series.map((p) => [P + ((Math.max(p.t, t0) - t0) / 3600000) * (W - 2 * P), H - P - (p.n / max) * (H - 2 * P - 14)]);
    if (pts.length === 1) pts.unshift([pts[0][0] - 2, pts[0][1]]); // tracking just started: no made-up history
    const line = pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
    return `<svg class="lt-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="People online in the last hour">
      <line x1="0" x2="${W}" y1="${H - P}" y2="${H - P}" class="lt-axis"/><line x1="0" x2="${W}" y1="${P + 14}" y2="${P + 14}" class="lt-grid"/>
      <polygon points="${pts[0][0].toFixed(1)},${H - P} ${line} ${pts[pts.length - 1][0].toFixed(1)},${H - P}" class="lt-area"/><polyline points="${line}" class="lt-line"/>
      <circle cx="${pts[pts.length - 1][0].toFixed(1)}" cy="${pts[pts.length - 1][1].toFixed(1)}" r="4" class="lt-dot"/></svg>
      <div class="lt-chart-x"><span>${series[0].t > t0 + 120000 ? "since " + new Date(series[0].t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "60 min ago"}</span><span>max ${max}</span><span>now</span></div>`;
  }
  const FEED = { signup: ['🆕', 'joined'], login: ['🔑', 'signed in'], live: ['🔴', 'started a live'], liveend: ['⏹', 'live ended'], group: ['👥', 'made a group'], report: ['⚑', 'was reported'], admin: ['🛡', ''] };
  function drawTrack(d) {
    const box = $('#lt'); if (!box) return;
    const keep = {}; $$('.lt-scroll', box).forEach((el) => { keep[el.dataset.k] = el.scrollTop; });
    const n = d.now, stat = (v, l, cls = '') => `<div class="lt-n ${cls}"><b>${v}</b><span>${l}</span></div>`;
    const busy = d.groups.filter((g) => !g.main && g.online).length;
    box.innerHTML = `<div class="lt-head"><h2><i class="lt-pulse"></i>Live tracking</h2><span class="muted small">updates every 5 s · ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</span></div>
      <div class="lt-nums">${stat(n.online, 'Online now', 'hot')}${stat(n.chatPairs, 'Chat pairs')}${stat(n.videoPairs, 'Video calls')}${stat(n.waiting, 'Waiting for a match')}
        ${stat(n.lives, `Lives · ${n.liveViewers} watching`)}${stat(n.inGroups, `In groups · ${n.groupsActive} active`)}${stat(n.groupLives, 'Group lives')}${stat(d.groupTotal, `Community groups · ${busy} busy`)}</div>
      <div class="lt-grid2">
        <div class="lt-box"><h3>📈 People online · last hour <span class="muted small">today's peak ${n.peak.n}${n.peak.at ? ' at ' + new Date(n.peak.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</span></h3>${chart(n.series)}</div>
        <div class="lt-box"><h3>🔴 Live now (${d.lives.length})</h3><div class="lt-scroll" data-k="lives">${d.lives.length ? d.lives.map((l) => `<div class="lt-row"><span><button class="sa-link" data-view="${l.host.id}">${esc(l.host.displayName)}</button> <span class="muted small">${esc(l.title)}</span></span>
          <span class="small">👁 ${l.viewers} · peak ${l.peak} · ${dur((Date.now() - l.startedAt) / 1000)}${l.paused ? ' · paused' : ''}</span></div>`).join('') + '<button class="btn sm sec mt" data-jump="lives">Open lives</button>' : '<p class="muted small">Nobody is live right now.</p>'}</div></div>
        <div class="lt-box"><h3>⚡ Latest activity</h3><div class="lt-scroll" data-k="feed">${d.feed.length ? d.feed.map((f) => { const [ic, verb] = FEED[f.k] || ['•', ''];
          return `<div class="lt-feed"><span class="lt-ic">${ic}</span><span class="lt-ft">${f.uid ? `<button class="sa-link" data-view="${f.uid}">${esc(f.name || 'User ' + f.uid)}</button>` : ''} ${verb}${f.d ? ` <span class="muted">${f.k === 'group' ? `<button class="sa-link" data-group="${f.gid}">${esc(f.d)}</button>` : esc(f.k === 'login' ? 'with ' + f.d : f.d)}</span>` : ''}</span><span class="muted small lt-t">${ago(f.t)}</span></div>`; }).join('') : '<p class="muted small">Nothing yet.</p>'}</div></div>
        <div class="lt-box"><h3>👥 Community groups (${d.groupTotal} + Public)</h3><div class="lt-scroll" data-k="groups">${d.groups.map((g) => `<button class="lt-grp" data-group="${g.id}">
          <span class="lt-gname">${esc(g.avatar)} <b>${esc(g.name)}</b> ${g.main ? '<span class="sa-tag">Everyone</span>' : g.banned ? '<span class="sa-tag bad">BANNED</span>' : g.is_private ? '<span class="sa-tag">🔒 Private</span>' : '<span class="sa-tag">Public</span>'}</span>
          <span class="lt-gmeta"><b class="${g.online ? 'ok-t' : 'muted'}">${g.online} in now</b><span class="muted small">${g.messages} msgs · last ${ago(g.last_msg)}</span></span></button>`).join('')}</div></div>
      </div>`;
    $$('.lt-scroll', box).forEach((el) => { if (keep[el.dataset.k]) el.scrollTop = keep[el.dataset.k]; });
  }

  // [key, menu name, icon, eyebrow, Super Admin only]
  const TABS = [
    ['dash', 'Dashboard', '◧', 'OVERVIEW'], ['users', 'Users', '👤', 'PEOPLE'], ['devices', 'Devices & IP', '📱', 'SAFETY', 1],
    ['reports', 'Reports', '⚑', 'MODERATION'], ['groups', 'Community groups', '👥', 'COMMUNITY', 1], ['lives', 'Lives & history', '◉', 'PUBLIC LIVE'],
    ['payments', 'Payments', '₹', 'MONEY'], ['settings', 'Settings', '⚙', 'APP RULES'], ['notify', 'Notifications', '🔔', 'MESSAGES'],
    ['admins', 'Admin accounts', '🛡', 'ACCESS', 1], ['logs', 'Audit log', '📜', 'HISTORY'], ['danger', 'Danger zone', '⚠', 'IRREVERSIBLE', 1],
  ];

  const views = {
    async dash() {
      const [s, admins, g] = await Promise.all([A('/stats'), SA('/admins'), SA('/groups')]);
      const c = (n, l, go, warn) => `<button class="sa-stat${warn ? ' warn' : ''}" ${go ? `data-jump="${go}"` : ''}><b>${n}</b><span>${l}</span></button>`;
      body.innerHTML = `<div class="sa-stats">${c(s.online, 'Online now')}${c(s.users, 'Users', 'users')}${c(s.guests, 'Guests', 'users')}${c(s.newToday, 'New today', 'users')}
        ${c(s.lives, 'Live now', 'lives')}${c(s.openReports, 'Open reports', 'reports', s.openReports > 0)}${c(s.banned, 'Banned', 'users')}${c(g.groups.length, 'Community groups', 'groups')}
        ${c(admins.length, 'Admins', 'admins')}${c(s.posts, 'Posts')}${c(s.paymentsPaid, 'Paid recharges', 'payments')}${c('₹' + s.revenue, 'Recharge revenue', 'payments')}</div>
        ${card(`<h2>Quick actions</h2><div class="sa-quick"><button class="btn sec" data-jump="reports">⚑ Check reports</button><button class="btn sec" data-jump="users">👤 Find a user</button><button class="btn sec" data-jump="notify">🔔 Message everyone</button><button class="btn sec" data-jump="admins">🛡 Manage admins</button></div>`)}
        <section class="card sa-card lt" id="lt"><p class="muted">Loading live tracking…</p></section>`;
      body.onclick = (e) => { const b = e.target.closest('[data-view],[data-group]'); if (!b) return;
        run(() => (b.dataset.view ? userDetail(+b.dataset.view) : groupDetail(+b.dataset.group, () => tick()))); };
      const tick = () => (current === 'dash' && $('#lt') ? SA('/live').then(drawTrack).catch(() => {}) : null);
      await tick(); clearInterval(dashTimer);
      dashTimer = setInterval(() => { if (current !== 'dash' || !$('#lt')) return clearInterval(dashTimer); if (!document.hidden) tick(); }, 5000);
    },

    async users() {
      body.innerHTML = card(`${search('uf', 'Search name, email or user ID')}<div id="ul" class="mt"></div>`);
      const load = async (q = '') => {
        const rows = await A('/users?q=' + encodeURIComponent(q));
        $('#ul').innerHTML = table([
          ['User', (u) => `${who(u)}<br><span class="muted small">ID ${u.id} · ${esc(u.email || (u.is_guest ? 'guest' : 'Gmail'))} · age ${esc(u.age)}</span>`],
          ['💎 / points', (u) => `${u.diamonds_paid} + ${u.diamonds_bonus} bonus<br><span class="muted small">${u.points} pts</span>`],
          ['Status', (u) => (u.banned ? `<span class="err">Banned</span> <span class="small muted">· ${left(u.ban_until)}</span><br><span class="small muted">${esc(u.ban_reason)}</span>` : u.role === 'admin' ? '<span class="sa-tag">Admin</span>' : '<span class="ok-t">OK</span>')],
          ['', (u) => `<div class="sa-acts"><button class="btn sm sec" data-view="${u.id}">View</button>${u.role === 'admin' ? '' : `<button class="btn sm sec" data-w="${u.id}">💎</button>${u.banned ? `<button class="btn sm ok" data-ub="${u.id}">Unban</button>` : `<button class="btn sm danger" data-b="${u.id}">Ban</button>`}<button class="btn sm danger" data-del="${u.id}" data-name="${esc(u.display_name)}">Delete</button>`}</div>`],
        ], rows, 'No users found.');
      };
      $('#uf').onsubmit = (e) => { e.preventDefault(); run(() => load($('#uf input').value)); };
      $('#ul').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; run(async () => {
        if (b.dataset.view) return userDetail(+b.dataset.view);
        if (b.dataset.b) { const reason = prompt('Ban for 12 hours. The account opens again by itself.\nReason (required):'); if (!reason) return; await A(`/users/${b.dataset.b}/ban`, 'POST', { ban: true, reason }); toast('User banned for 12 hours'); }
        if (b.dataset.ub) { await A(`/users/${b.dataset.ub}/ban`, 'POST', { ban: false }); toast('User unbanned'); }
        if (b.dataset.w) { const n = parseInt(prompt('Bonus Diamonds to add (a minus number removes):')); if (!n) return; const reason = prompt('Verified reason (required):'); if (!reason) return; await A(`/users/${b.dataset.w}/wallet`, 'POST', { bonus: n, reason }); toast('Wallet updated'); }
        if (b.dataset.del) {
          if (!confirm(`Delete ${b.dataset.name}'s account for good? Their profile, messages, friends and groups are removed. This cannot be undone.`)) return;
          const reason = prompt('Reason (required, kept in the audit log):'); if (!reason) return;
          await SA(`/users/${b.dataset.del}`, 'DELETE', { reason }); toast('Account deleted');
        }
        await load($('#uf input').value);
      }); };
      await load();
    },

    async devices() {
      body.innerHTML = card(`<p class="muted small">Accounts that logged in or signed up from the same device, with the IP addresses used. Only the Super Admin can see IP addresses.</p>${search('df', 'Search device ID, user name or user ID')}<div id="dl" class="mt"></div>`);
      const load = async (q = '') => {
        const rows = await SA('/devices?q=' + encodeURIComponent(q));
        $('#dl').innerHTML = table([
          ['Device', (d) => `<b title="${esc(d.device_id)}">#${esc(d.device_id.slice(0, 8))}</b><br><span class="muted small">last ${esc(d.last_seen)}</span>`],
          ['Accounts', (d) => `<b class="${d.accounts > 1 ? 'err' : ''}">${d.accounts}</b><br><span class="muted small">${d.logins} logins</span>`],
          ['Users', (d) => d.users.map((u) => `<button class="sa-link" data-view="${u.id}">${esc(u.display_name)} #${esc(u.tag)}</button> <span class="muted small">(ID ${u.id}${u.is_guest ? ' · guest' : ''}${u.banned ? ' · banned' : ''}${u.deleted ? ' · deleted' : ''})</span>`).join('<br>')],
          ['IP addresses', (d) => (d.ips || []).map((ip) => `${esc(ip.ip)} <span class="muted small">(${ip.logins}×, last ${esc(ip.last_seen)})</span>`).join('<br>') || '—'],
        ], rows, 'No device data yet.');
      };
      $('#df').onsubmit = (e) => { e.preventDefault(); run(() => load($('#df input').value)); };
      $('#dl').onclick = (e) => { const b = e.target.closest('[data-view]'); if (b) run(() => userDetail(+b.dataset.view)); };
      await load();
    },

    async reports() {
      const rows = await A('/reports');
      body.innerHTML = card(table([['#', (r) => r.id], ['Report', (r) => `<b>${esc(r.target_name)}</b> (ID ${r.target_id}) reported by ${esc(r.reporter_name)}<br><span class="muted small">${esc(r.source)}: ${esc(r.reason)}</span>`],
        ['Evidence', (r) => (r.evidence ? `<details><summary>View</summary><pre class="sa-pre">${esc(r.evidence)}</pre></details>` : '—')],
        ['Action', (r) => (r.status === 'open' ? `<div class="sa-acts"><button class="btn sm sec" data-a="dismiss" data-id="${r.id}">Dismiss</button><button class="btn sm sec" data-a="warn" data-id="${r.id}">Warn</button><button class="btn sm danger" data-a="ban" data-id="${r.id}">Ban 12h</button></div>` : `<span class="muted">${esc(r.status)}: ${esc(r.action)}</span>`)]], rows, 'No reports. 🎉'));
      body.onclick = (e) => { const b = e.target.closest('[data-a]'); if (b) run(async () => { await A(`/reports/${b.dataset.id}/resolve`, 'POST', { action: b.dataset.a }); views.reports(); }, 'Report updated'); };
    },

    async groups() {
      body.innerHTML = card(`${search('gf', 'Search group name, owner or group ID')}<div id="gl" class="mt"></div>`);
      const load = async (q = '') => {
        const r = await SA('/groups?q=' + encodeURIComponent(q));
        $('#gl').innerHTML = `<p class="muted small">🌐 Public Group (everyone starts here): <b>${r.main}</b> online now · it cannot be deleted. <button class="btn sm sec" data-open="0">Open</button></p>` + table([
          ['Group', (g) => `<span class="sa-gav">${esc(g.avatar)}</span> <b>${esc(g.name)}</b>${g.is_private ? ' 🔒' : ''}${g.banned ? ` <span class="sa-tag bad">BANNED</span> <span class="muted small">${left(g.ban_until)}</span>` : ''}<br><span class="muted small">ID ${g.id} · made ${esc(g.created_at)}</span>`],
          ['Owner', (g) => (g.owner_name ? `<button class="sa-link" data-view="${g.owner_id}">${esc(g.owner_name)} #${esc(g.owner_tag)}</button><br><span class="muted small">ID ${g.owner_id}</span>` : `<span class="muted">ID ${g.owner_id}</span>`)],
          ['Online', (g) => `<b>${g.online}</b>`], ['Messages', (g) => g.messages], ['Banned', (g) => g.bans],
          ['', (g) => `<div class="sa-acts"><button class="btn sm sec" data-open="${g.id}">Open</button><button class="btn sm danger" data-gdel="${g.id}" data-name="${esc(g.name)}">Delete</button></div>`],
        ], r.groups, 'No groups made by users yet.');
      };
      $('#gf').onsubmit = (e) => { e.preventDefault(); run(() => load($('#gf input').value)); };
      $('#gl').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; run(async () => {
        if (b.dataset.view) return userDetail(+b.dataset.view);
        if (b.dataset.open) return groupDetail(+b.dataset.open, () => load($('#gf input').value));
        if (b.dataset.gdel && confirm(`Delete the group "${b.dataset.name}"? Everyone in it is sent out and its messages are removed.`)) { await SA('/groups/' + b.dataset.gdel, 'DELETE'); toast('Group deleted'); await load($('#gf input').value); }
      }); };
      await load();
    },

    async lives() {
      const [now, h] = await Promise.all([A('/lives'), SA('/lives/history')]);
      const host = (id, name, tag) => `<button class="sa-link" data-view="${id}">${esc(name || 'User ' + id)}${tag ? ' #' + esc(tag) : ''}</button>`;
      const stat = (n, l) => `<div class="sa-stat"><b>${n}</b><span>${l}</span></div>`;
      body.innerHTML = card(`<h2>🔴 Live now <span class="sa-count">${now.length}</span></h2>` + table([
        ['Host', (l) => `${host(l.host.id, l.host.displayName, l.host.tag)}<br><span class="muted small">${esc(l.title)}</span>`],
        ['Started', (l) => `${new Date(l.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}<br><span class="muted small">${dur((Date.now() - l.startedAt) / 1000)} so far</span>`],
        ['Viewers', (l) => `<b>${l.viewers}</b> now<br><span class="muted small">peak ${l.peak}</span>`], ['💎 Gifts', (l) => l.gifts], ['Comments', (l) => l.comments],
        ['State', (l) => (l.paused ? '<span class="sa-tag">⏸ Paused</span>' : '<span class="ok-t">● Live</span>')],
        ['', (l) => `<button class="btn sm danger" data-s="${l.id}">Stop live</button>`]], now, 'Nobody is live right now.') + '<button class="btn sm sec mt" id="rf">↻ Refresh</button>')
        + `<div class="sa-stats">${stat(h.today.n, 'Lives today')}${stat(dur(h.today.secs), 'Live time today')}${stat(h.today.peak, 'Best viewers today')}${stat(h.today.gifts, '💎 gifts today')}${stat(h.total, 'Lives in history')}</div>`
        + card(`<h2>🏆 Top hosts <span class="muted small">last 30 days</span></h2>${h.top.length ? h.top.map((t, i) => `<div class="sa-top"><b>${i + 1}</b> ${host(t.host_id, t.display_name, t.tag)} <span class="muted small">${t.lives} lives · ${dur(t.secs)}</span></div>`).join('') : '<p class="sa-empty">No lives yet.</p>'}`)
        + card(`<h2>📜 Live history</h2>${search('lf', 'Search host name, user ID, title or date (2026-12-22)')}<div id="lh" class="mt"></div>`);
      const draw = (rows) => { $('#lh').innerHTML = histTable(rows, true); };
      draw(h.rows);
      $('#lf').onsubmit = (e) => { e.preventDefault(); run(async () => draw((await SA('/lives/history?q=' + encodeURIComponent($('#lf input').value))).rows)); };
      $('#rf').onclick = () => run(views.lives);
      body.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.view) run(() => userDetail(+b.dataset.view)); if (b.dataset.s && confirm('Stop this live now?')) run(async () => { await A(`/lives/${b.dataset.s}/stop`, 'POST'); views.lives(); }, 'Live stopped'); };
    },

    async payments() {
      const rows = await A('/payments');
      body.innerHTML = card(`<p class="muted small">Test mode only. Diamonds are added only after a verified payment.</p>` + table([['Date', (p) => esc(p.created_at)], ['User', (p) => esc(p.display_name)], ['Pack', (p) => `₹${p.amount} → ${p.diamonds}💎`], ['Status', (p) => esc(p.status)], ['Payment ID', (p) => esc(p.razorpay_payment_id || '—')]], rows, 'No payments yet.'));
    },

    async settings() {
      const s = await A('/settings'); const f = (k, l) => `<label>${l}<input data-k="${k}" type="number" value="${esc(s[k])}"></label>`;
      body.innerHTML = card(`<form id="sf" class="sa-form"><div class="sa-grid2">${f('free_connections', 'Free connections for new users')}${f('free_video_seconds', 'Free video call length (seconds)')}${f('group_max', 'Community max people per group')}${f('live_max_viewers', 'Live max viewers')}${f('daily_bonus_cap', 'Daily bonus cap (💎)')}${f('referral_reward', 'Referral reward (💎)')}${f('referral_max', 'Max paid referrals per user')}</div>
        <label>7-day rewards (7 numbers, comma separated)<input id="dr" value="${esc(s.daily_rewards.join(','))}"></label>
        <label>Recharge packs (JSON: id, name, price ₹, diamonds)<textarea id="pk" rows="6">${esc(JSON.stringify(s.packs, null, 1))}</textarea></label>
        <button class="btn">Save settings</button></form>`);
      $('#sf').onsubmit = (e) => { e.preventDefault(); run(async () => {
        const b = {}; $$('[data-k]').forEach((i) => { b[i.dataset.k] = parseInt(i.value); });
        b.daily_rewards = $('#dr').value.split(',').map((x) => parseInt(x.trim())); b.packs = JSON.parse($('#pk').value); await A('/settings', 'PUT', b);
      }, 'Settings saved'); };
    },

    async notify() {
      body.innerHTML = card(`<form id="nf" class="sa-form"><label>Title<input id="nt" maxlength="60" required></label><label>Message<textarea id="nb" maxlength="300" rows="3" required></textarea></label><button class="btn">Send to everyone</button><p class="muted small">People online see it now; everyone else sees it the next time they open the app.</p></form>`);
      $('#nf').onsubmit = (e) => { e.preventDefault(); if (!confirm('Send this message to every user?')) return; run(async () => { await A('/notify', 'POST', { title: $('#nt').value, body: $('#nb').value }); $('#nf').reset(); }, 'Notification sent'); };
    },

    async admins() {
      const rows = await SA('/admins');
      body.innerHTML = `<div class="sa-cols">${card(`<h2>Create an admin</h2><p class="muted small">Admins can moderate users, reports, lives and settings. They cannot see IP addresses, delete accounts or groups, manage admins or purge data.</p>
        <form id="af" class="sa-form"><label>Display name<input name="displayName" maxlength="20" placeholder="Operations"></label><label>Email<input name="email" type="email" autocomplete="off" required></label><label>Password<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><p class="muted small">10+ characters with letters and numbers.</p><button class="btn">Create admin</button></form>`)}
        ${card(`<h2>Admins <span class="sa-count">${rows.length}</span></h2>${rows.length ? rows.map((a) => `<article class="sa-admin"><span class="sa-av">${esc((a.display_name || 'A').slice(0, 1).toUpperCase())}</span><span class="sa-ainfo"><b>${esc(a.display_name)}</b><small>${esc(a.email)}</small><small>last seen ${esc(a.last_seen || 'never')}</small></span>
          <span class="sa-acts"><button class="btn sm sec" data-pw="${a.id}" data-email="${esc(a.email)}">🔑 New password</button><button class="btn sm danger" data-rm="${a.id}" data-email="${esc(a.email)}">Remove</button></span></article>`).join('') : '<p class="sa-empty">No admins yet.</p>'}`)}</div>`;
      $('#af').onsubmit = (e) => { e.preventDefault(); const f = e.currentTarget; run(async () => {
        await SA('/admins', 'POST', { displayName: f.elements.displayName.value, email: f.elements.email.value, password: f.elements.password.value }); views.admins();
      }, 'Admin account created'); };
      body.onclick = (e) => { const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.pw) { const pw = prompt(`New password for ${b.dataset.email} (10+ characters, letters and numbers):`); if (!pw) return; if (!strong(pw)) return toast('Password needs 10+ characters with letters and numbers', true); run(() => SA(`/admins/${b.dataset.pw}/password`, 'POST', { password: pw }), 'Password changed'); }
        if (b.dataset.rm && confirm(`Remove ${b.dataset.email}? They lose access at once.`)) run(async () => { await SA('/admins/' + b.dataset.rm, 'DELETE'); views.admins(); }, 'Admin removed');
      };
    },

    async logs() {
      body.innerHTML = card(table([['When', (l) => esc(l.created_at)], ['Who', (l) => esc(l.display_name)], ['Action', (l) => `<span class="sa-tag">${esc(l.action)}</span>`], ['Detail', (l) => `<span class="small">${esc(l.detail)}</span>`]], await A('/logs'), 'No actions yet.'));
    },

    async danger() {
      body.innerHTML = card(`<h2>Clear application data</h2><p class="muted">Removes every other account, posts, messages, reports, payment records, wallet history, notices and audit logs. Keeps your Super Admin login and resets settings to defaults.</p>
        <form id="pf" class="sa-form"><label>Type <b>PURGE ALL DATA</b> to continue<input id="pw1" autocomplete="off" required></label><label>Your Super Admin password<input id="pw2" type="password" autocomplete="current-password" required></label><button class="btn danger block">Permanently purge data</button></form>`, 'sa-danger');
      $('#pf').onsubmit = (e) => { e.preventDefault(); if (!confirm('This permanently deletes all application data except your Super Admin account. Continue?')) return;
        run(async () => { await SA('/purge', 'POST', { confirmation: $('#pw1').value, password: $('#pw2').value }); $('#pf').reset(); }, 'Data purged. Default settings restored.'); };
    },
  };

  // One user in full (Super Admin): profile, wallet, groups and every recent login with device and IP.
  async function userDetail(id) {
    const d = await SA('/users/' + id); const u = d.user;
    $("#sa-modal-body").onclick = null;
    const row = (k, v) => `<div class="sa-kv"><span>${k}</span><b>${v}</b></div>`;
    $('#sa-modal-body').innerHTML = `<h2>${esc(u.display_name)} <span class="muted">#${esc(u.tag)}</span></h2>
      <div class="sa-kvs">${row('User ID', u.id)}${row('Login', u.is_guest ? 'Guest' : u.gmail ? 'Gmail' : 'Email')}${row('Email', esc(u.email || '—'))}${row('Age / gender', `${esc(u.age || '—')} / ${esc(u.gender || '—')}`)}
        ${row('Country / language', `${esc(u.country || '—')} / ${esc(u.language || '—')}`)}${row('Status', u.deleted ? 'Deleted' : u.banned ? `<span class="err">Banned</span> (${left(u.ban_until)}) ${esc(u.ban_reason || '')}` : u.role === 'admin' ? 'Admin' : 'OK')}
        ${row('Diamonds', `${u.diamonds_paid} + ${u.diamonds_bonus} bonus`)}${row('Points', u.points)}${row('Reported', `${d.reports} times`)}${row('Joined', esc(when(u.created_at)))}${row('Last seen', esc(when(u.last_seen)))}</div>
      <h3>Groups they own</h3>${d.groups.length ? d.groups.map((g) => `<span class="sa-chip">${esc(g.avatar)} ${esc(g.name)}${g.is_private ? ' 🔒' : ''}${g.banned ? ' · BANNED' : ''}</span>`).join(' ') : '<p class="muted small">None</p>'}
      <h3>Live history</h3>${histTable(d.lives, false)}
      <h3>Recent logins (device &amp; IP)</h3>${table([['When', (l) => esc(when(l.created_at))], ['How', (l) => esc(l.method)], ['Device', (l) => (l.device_id ? '#' + esc(l.device_id.slice(0, 8)) : '—')], ['IP', (l) => esc(l.ip || '—')]], d.logins, 'No logins recorded.')}`;
    $('#sa-modal').hidden = false;
  }
  // One community group (0 = Public Group): details, edit, ban the group, people inside, banned people, latest messages.
  async function groupDetail(id, refresh = () => {}) {
    const d = await SA('/groups/' + id); const g = d.group, mb = $('#sa-modal-body');
    const kv = (k, v) => `<div class="sa-kv"><span>${k}</span><b>${v}</b></div>`;
    const t = (s) => esc(when(s));
    mb.innerHTML = `<h2>${esc(g.avatar)} ${esc(g.name)}${g.private ? ' 🔒' : ''} ${g.banned ? '<span class="sa-tag bad">BANNED</span>' : ''}</h2>
      ${g.banned ? `<p class="err small">Banned for 12 hours (${left(g.ban_until)}): ${esc(g.ban_reason)}</p>` : ''}
      <div class="sa-kvs">${kv('Group ID', g.id)}${kv('Type', g.main ? 'Public Group · everyone' : g.private ? 'Private (password)' : 'Public')}
        ${kv('Owner', g.owner ? `<button class="sa-link" data-view="${g.owner.id}">${esc(g.owner.display_name)} #${esc(g.owner.tag)}</button>` : g.main ? 'ConnectNow' : '—')}
        ${kv('Made', t(g.created_at) || '—')}${kv('In it now', d.members.length)}${kv('Messages', d.total)}${g.slug ? kv('Invite code', esc(g.slug)) : ''}</div>
      ${g.description ? `<p class="muted small">${esc(g.description)}</p>` : ''}
      ${g.main ? '' : `<div class="sa-acts mt"><button class="btn sm sec" data-edit>✏ Edit group</button>${g.banned ? '<button class="btn sm ok" data-gunban>Unban group</button>' : '<button class="btn sm danger" data-gban>⛔ Ban group 12h</button>'}<button class="btn sm danger" data-gdel>🗑 Delete group</button></div>
      <form id="gedit" class="sa-form" hidden><label>Name<input name="name" maxlength="30" value="${esc(g.name)}"></label><label>Description<input name="description" maxlength="150" value="${esc(g.description)}"></label>
        <label class="sa-check"><input type="checkbox" name="isPrivate" ${g.private ? 'checked' : ''}> Private group (needs a password)</label><label>New password <span class="muted small">(leave empty to keep the old one)</span><input name="password" maxlength="30" autocomplete="off"></label><button class="btn">Save changes</button></form>`}
      <h3>In the group now (${d.members.length})</h3>${d.members.length ? d.members.map((m) => `<div class="sa-row"><span>${esc(m.avatar)} <button class="sa-link" data-view="${m.id}">${esc(m.displayName)} #${esc(m.tag)}</button>${m.live ? ' <span class="sa-tag">🔴 live</span>' : ''}</span>
        <span class="sa-acts"><button class="btn sm sec" data-kick="${m.id}">Send out</button>${g.main ? '' : `<button class="btn sm danger" data-kban="${m.id}">Ban 12h</button>`}</span></div>`).join('') : '<p class="muted small">Nobody right now.</p>'}
      ${g.main ? '' : `<h3>Banned from this group (${d.bans.length})</h3>${d.bans.length ? d.bans.map((b) => `<div class="sa-row"><span><button class="sa-link" data-view="${b.id}">${esc(b.display_name || 'User ' + b.id)}${b.tag ? ' #' + esc(b.tag) : ''}</button> <span class="muted small">${left(b.until)}</span></span><button class="btn sm ok" data-unban="${b.id}">Unban</button></div>`).join('') : '<p class="muted small">Nobody.</p>'}`}
      <h3>Latest messages (${Math.min(100, d.total)} of ${d.total})</h3><div class="sa-msgs">${d.messages.length ? d.messages.map((m) => `<div class="sa-msg"><span class="muted small">${t(m.created_at)}</span> <button class="sa-link" data-view="${m.user_id}">${esc(m.display_name || 'User ' + m.user_id)}</button>
        <span class="sa-mtext">${esc(m.text)}${m.media ? ` <a href="${esc(m.media.url)}" target="_blank" rel="noopener">[${esc(m.media.kind || 'media')}]</a>` : ''}</span><button class="sa-mdel" data-mdel="${m.id}" title="Delete message" aria-label="Delete message">🗑</button></div>`).join('') : '<p class="muted small">No messages.</p>'}</div>`;
    $('#sa-modal').hidden = false;
    const box = $('.sa-msgs', mb); if (box) box.scrollTop = box.scrollHeight;
    const again = async (msg) => { toast(msg); refresh(); await groupDetail(id, refresh); };
    mb.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; run(async () => {
      if (b.dataset.view) return userDetail(+b.dataset.view);
      if ('edit' in b.dataset) { $('#gedit').hidden = !$('#gedit').hidden; return; }
      if ('gban' in b.dataset) { const reason = prompt(`Ban "${g.name}" for 12 hours? Everyone is sent out and nobody can enter it until it opens again by itself.\nReason (required):`); if (!reason) return; await SA(`/groups/${id}/ban`, 'POST', { ban: true, reason }); return again('Group banned for 12 hours'); }
      if ('gunban' in b.dataset) { await SA(`/groups/${id}/ban`, 'POST', { ban: false }); return again('Group unbanned'); }
      if ('gdel' in b.dataset) { if (!confirm(`Delete "${g.name}" for good? Its messages are removed too.`)) return; await SA('/groups/' + id, 'DELETE'); $('#sa-modal').hidden = true; toast('Group deleted'); return refresh(); }
      if (b.dataset.kick) { await SA(`/groups/${id}/kick`, 'POST', { userId: +b.dataset.kick }); return again('Sent out of the group'); }
      if (b.dataset.kban) { if (!confirm('Ban this person from this group for 12 hours? They can come back after that.')) return; await SA(`/groups/${id}/kick`, 'POST', { userId: +b.dataset.kban, ban: true }); return again('Banned from the group for 12 hours'); }
      if (b.dataset.unban) { await SA(`/groups/${id}/bans/${b.dataset.unban}`, 'DELETE'); return again('Unbanned'); }
      if (b.dataset.mdel) { if (!confirm('Delete this message?')) return; await SA(`/groups/${id}/messages/${b.dataset.mdel}`, 'DELETE'); return again('Message deleted'); }
    }); };
    const form = $('#gedit');
    if (form) form.onsubmit = (e) => { e.preventDefault(); const f = form.elements; run(async () => {
      await SA('/groups/' + id, 'PUT', { name: f.name.value, description: f.description.value, isPrivate: f.isPrivate.checked, password: f.password.value }); await again('Group updated');
    }); };
  }
  $('#sa-close').onclick = () => { $('#sa-modal').hidden = true; };
  $('#sa-modal').onclick = (e) => { if (e.target.id === 'sa-modal') $('#sa-modal').hidden = true; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#sa-modal').hidden = true; });

  function show(t) {
    current = t; const tab = TABS.find((x) => x[0] === t);
    $$('#sa-tabs button').forEach((b) => { const on = b.dataset.t === t; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    $('#sa-eyebrow').textContent = tab[3]; $('#sa-title').textContent = tab[1];
    body.onclick = null; body.innerHTML = '<p class="muted">Loading…</p>'; history.replaceState(null, '', '#' + t);
    run(views[t]);
  }
  document.addEventListener('click', (e) => { const j = e.target.closest('[data-jump]'); if (j) show(j.dataset.jump); });
  function showLogin() { $('#login').hidden = false; $('#console').hidden = true; }
  function start(user) {
    me = user; $('#login').hidden = true; $('#console').hidden = false;
    $('#sa-me').textContent = '✦ ' + (me ? me.email || me.displayName : 'Super Admin');
    $('#sa-tabs').innerHTML = TABS.map(([k, n, i, , only]) => `<button data-t="${k}"><span>${i}</span>${n}${only ? '<i title="Super Admin only">✦</i>' : ''}</button>`).join('');
    $('#sa-tabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) show(b.dataset.t); };
    const want = location.hash.slice(1); show(TABS.some((x) => x[0] === want) ? want : 'dash');
  }
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault(); const err = $('#login-error'), btn = e.currentTarget.querySelector('button'); err.textContent = ''; btn.disabled = true;
    try {
      const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#email').value, password: $('#password').value }) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Could not sign in.');
      if (d.user.role !== 'superadmin') throw new Error('This account is not a Super Admin. Admins use /admin.html');
      token = d.token; sessionStorage.setItem(KEY, token); $('#password').value = ''; start(d.user);
    } catch (x) { err.textContent = x.message; token = null; sessionStorage.removeItem(KEY); } finally { btn.disabled = false; }
  };
  $('#logout').onclick = () => { sessionStorage.removeItem(KEY); token = null; showLogin(); };
  if (token) call('/api', '/me').then((d) => (d.user && d.user.role === 'superadmin' ? start(d.user) : showLogin())).catch(showLogin);
  else showLogin();
})();
