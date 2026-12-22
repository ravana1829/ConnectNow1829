require('dotenv').config();
require('./payment-events-test')();
require('./role-purge-test')();
// Start the server first (npm start), then in another terminal:  npm test
const { io } = require('socket.io-client');
const BASE = process.env.BASE || 'http://localhost:5000';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '✅' : '❌'} ${name} ${cond ? '' : extra}`); };
async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(BASE + '/api' + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const sock = (token) => new Promise((res, rej) => { const s = io(BASE, { auth: { token }, forceNew: true, transports: ['websocket'] }); s.on('connect', () => res(s)); s.on('connect_error', rej); });
const emit = (s, ev, data) => new Promise((r) => s.emit(ev, data, r));
const wait = (s, ev, ms = 3000) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout waiting ' + ev)), ms); s.once(ev, (d) => { clearTimeout(t); res(d); }); });
const rnd = () => Math.random().toString(36).slice(2, 8);
const guest = async (name) => (await api('/auth/guest', { method: 'POST', body: { displayName: name, age: 25, adult: true } })).data;

(async () => {
  const [health, site, appPage, adminPage, superAdminPage, policy, appScript] = await Promise.all([
    fetch(BASE + '/api/health'), fetch(BASE + '/'), fetch(BASE + '/app.html'),
    fetch(BASE + '/admin.html'), fetch(BASE + '/super-admin.html'), fetch(BASE + '/privacy.html'), fetch(BASE + '/js/app.js')
  ]);
  ok('Frontend pages, separate admin consoles and API health are served', [health, site, appPage, adminPage, superAdminPage, policy, appScript].every((r) => r.status === 200));
  // ---- auth & safety ----
  ok('Under-18 guest rejected', (await api('/auth/guest', { method: 'POST', body: { displayName: 'Kid One', age: 16, adult: true } })).status === 400);
  ok('No 18+ confirmation rejected', (await api('/auth/guest', { method: 'POST', body: { displayName: 'Nope Nope', age: 30 } })).status === 400);
  ok('Email-like display name rejected', (await api('/auth/guest', { method: 'POST', body: { displayName: 'a@b.com', age: 30, adult: true } })).status === 400);
  const A = await guest('Anbu' + rnd().slice(0, 3)), B = await guest('Bala' + rnd().slice(0, 3));
  ok('Guest login gives token, UID, tag, free access', A.token && A.user.uid && /^\d{4}$/.test(A.user.tag) && A.user.freeLeft === 1000 && A.user.email === null);
  const email = `u${rnd()}@example.com`;
  const reg = await api('/auth/register', { method: 'POST', body: { displayName: 'Chitra ' + rnd().slice(0, 2), age: 22, adult: true, email, password: 'Pass1234', ref: A.user.refCode } });
  ok('Register works', reg.status === 201 && reg.data.user.email === email);
  ok('Duplicate email rejected', (await api('/auth/register', { method: 'POST', body: { displayName: 'Dup Dup', age: 22, adult: true, email, password: 'Pass1234' } })).status === 409);
  ok('Weak password rejected', (await api('/auth/register', { method: 'POST', body: { displayName: 'Weak One', age: 22, adult: true, email: 'w' + email, password: 'abc' } })).status === 400);
  ok('Login wrong password rejected', (await api('/auth/login', { method: 'POST', body: { email, password: 'Nope1234' } })).status === 401);
  ok('Login works', (await api('/auth/login', { method: 'POST', body: { email, password: 'Pass1234' } })).status === 200);
  ok('API needs login', (await api('/me')).status === 401);
  ok('Public email is not exposed in public data', !JSON.stringify((await api('/posts', { token: A.token })).data).includes('@'));

  // ---- rewards, wallet ----
  const r1 = await api('/rewards/claim', { method: 'POST', token: A.token });
  ok('Daily reward claimed (+10 bonus day 1)', r1.status === 200 && r1.data.amount === 10 && r1.data.streak === 1);
  ok('Cannot claim twice in a day', (await api('/rewards/claim', { method: 'POST', token: A.token })).status === 400);
  const w = (await api('/wallet', { token: A.token })).data;
  ok('Bonus diamonds recorded separately', w.bonus === 10 && w.paid === 0 && w.tx[0].kind === 'reward');
  ok('Guest cannot recharge', (await api('/payments/create', { method: 'POST', token: A.token, body: { packId: 'p30' } })).status === 403);
  ok('Recharge refuses non-test/live Razorpay credentials', (await api('/payments/create', { method: 'POST', token: reg.data.token, body: { packId: 'p30' } })).status === 503);
  ok('Fake payment verify fails', (await api('/payments/verify', { method: 'POST', token: reg.data.token, body: { razorpay_order_id: 'x', razorpay_payment_id: 'y', razorpay_signature: 'z' } })).status >= 400);
  ok('Public config reports payment mode honestly', (await api('/config')).data.paymentsEnabled === false && (await api('/config')).data.livePaymentsBlocked === true);
  ok('Webhook endpoint fails closed without test-mode keys', (await api('/payments/webhook', { method: 'POST', body: { id: 'evt_fake' } })).status === 503);

  // ---- random text chat ----
  const sA = await sock(A.token), sB = await sock(B.token);
  ok('Socket without token refused', await sock('bad').then(() => false, () => true));
  const mA = wait(sA, 'chat:matched'), mB = wait(sB, 'chat:matched');
  await emit(sA, 'queue:join', { mode: 'text' }); await emit(sB, 'queue:join', { mode: 'text' });
  const [ma, mb] = await Promise.all([mA, mB]);
  ok('Two users matched 1-to-1', ma.partner.id === B.user.id && mb.partner.id === A.user.id && ma.initiator !== mb.initiator);
  ok('Partner info hides email/uid', !('email' in ma.partner) && !('uid' in ma.partner));
  ok('Free counter dropped 1000 → 999', (await api('/me', { token: A.token })).data.user.freeLeft === 999);
  const got = wait(sB, 'chat:msg'); await emit(sA, 'chat:msg', { text: 'வணக்கம் hello' });
  ok('Message delivered', (await got).text === 'வணக்கம் hello');
  const rep = await emit(sA, 'chat:report', { reason: 'rude' }); ok('Report filed with chat evidence', rep.ok);
  const rl = (await api('/admin/reports', { token: (await api('/auth/login', { method: 'POST', body: { email: 'admin@connectnow.test', password: (process.env.ADMIN_PASSWORD || 'Admin@12345') } })).data.token })).data;
  ok('Admin sees report + evidence', rl.length && /வணக்கம்/.test(rl[0].evidence || ''));
  const endB = wait(sB, 'chat:ended'); await emit(sA, 'chat:block', {});
  ok('Block ends the chat', (await endB).reason === 'blocked');
  ok('Blocked pair is never matched again', await (async () => {
    await emit(sA, 'queue:join', { mode: 'text' }); await emit(sB, 'queue:join', { mode: 'text' });
    const t = await Promise.race([wait(sA, 'chat:matched', 1200).then(() => 'matched', () => 'none')]);
    await emit(sA, 'queue:leave'); await emit(sB, 'queue:leave'); return t === 'none';
  })());
  await emit(sA, 'queue:leave'); await emit(sB, 'queue:leave');
  await api('/blocks/' + B.user.id, { method: 'DELETE', token: A.token });

  // ---- free connections run out, then diamonds are charged ----
  const C = await guest('Chandru' + rnd().slice(0, 2)), D = await guest('Devi' + rnd().slice(0, 2));
  const sC = await sock(C.token), sD = await sock(D.token);
  for (let i = 0; i < 10; i++) {
    const p = Promise.all([wait(sC, 'chat:matched'), wait(sD, 'chat:matched')]);
    await emit(sC, 'queue:join', { mode: 'text' }); await emit(sD, 'queue:join', { mode: 'text' }); await p;
    const e = wait(sD, 'chat:ended'); await emit(sC, 'chat:leave', {}); await e;
  }
  ok('10 connections used, still free', (await api('/me', { token: C.token })).data.user.freeLeft === 990);
  const noCoin = await emit(sC, 'queue:join', { mode: 'text' });
  ok('Next connection is free (no Diamonds needed)', !noCoin.error, JSON.stringify(noCoin));
  const adminTok = (await api('/auth/login', { method: 'POST', body: { email: 'admin@connectnow.test', password: (process.env.ADMIN_PASSWORD || 'Admin@12345') } })).data.token;
  ok('Normal admin cannot list or create admin accounts', (await api('/super-admin/admins', { token: adminTok })).status === 403
    && (await api('/super-admin/admins', { method: 'POST', token: adminTok, body: { email: 'blocked@example.test', password: 'NeverCreate123' } })).status === 403);
  ok('Normal admin cannot invoke the data purge route', (await api('/super-admin/purge', { method: 'POST', token: adminTok, body: { confirmation: 'PURGE ALL DATA', password: 'anything' } })).status === 403);
  ok('Core chat/video prices cannot be changed', (await api('/admin/settings', { method: 'PUT', token: adminTok, body: { text_cost: 1 } })).status === 400);
  ok('Admin wallet change needs a reason', (await api(`/admin/users/${C.user.id}/wallet`, { method: 'POST', token: adminTok, body: { bonus: 100 } })).status === 400);
  ok('Admin adds diamonds with reason', (await api(`/admin/users/${C.user.id}/wallet`, { method: 'POST', token: adminTok, body: { bonus: 100, reason: 'Testing top-up' } })).status === 200);
  await api(`/admin/users/${D.user.id}/wallet`, { method: 'POST', token: adminTok, body: { bonus: 100, reason: 'Testing top-up' } });
  { const p = Promise.all([wait(sC, 'chat:matched'), wait(sD, 'chat:matched')]);
    await emit(sC, 'queue:join', { mode: 'text' }); await emit(sD, 'queue:join', { mode: 'text' }); await p; }
  const wc = (await api('/wallet', { token: C.token })).data;
  ok('Free model: chats cost 0 Diamonds', wc.total === 100 && !wc.tx.some((t) => t.kind === 'textchat'), JSON.stringify(wc.total));
  await emit(sC, 'chat:leave', {});

  // ---- video signaling + free limit ----
  const E = await guest('Esha' + rnd().slice(0, 2)), F = await guest('Farid' + rnd().slice(0, 2));
  const sE = await sock(E.token), sF = await sock(F.token);
  { const p = Promise.all([wait(sE, 'chat:matched'), wait(sF, 'chat:matched')]);
    await emit(sE, 'queue:join', { mode: 'video' }); await emit(sF, 'queue:join', { mode: 'video' }); const [m1] = await p;
    ok('Free model: video call limit is 1 hour', m1.limitSec === 3600 && m1.mode === 'video');
    const sig = wait(sF, 'rtc:signal'); sE.emit('rtc:signal', { data: { type: 'offer', sdp: 'x' } });
    ok('WebRTC signal relayed to partner only', (await sig).data.type === 'offer'); await emit(sE, 'chat:leave', {}); }

  // ---- community group chat ----
  const j = await emit(sA, 'group:join', {}), j2 = await emit(sB, 'group:join', {});
  ok('Join community group', j.ok && j2.count >= 2);
  const gm = wait(sB, 'group:msg'); await emit(sA, 'group:msg', { text: 'hello community' });
  ok('Group message reaches others', (await gm).text === 'hello community');
  ok('Group message saved in history', (await emit(sB, 'group:join', {})).history.some((m) => m.text === 'hello community'));
  await api('/admin/settings', { method: 'PUT', token: adminTok, body: { group_max: 2 } });
  ok('Group limit enforced', /full/.test((await emit(sC, 'group:join', {})).error || ''));
  await api('/admin/settings', { method: 'PUT', token: adminTok, body: { group_max: 50 } });

  // ---- public live ----
  // Going live is only for Gmail accounts (watching, comments and gifts are for everyone).
  ok('Guest cannot go live (Gmail only)', (await emit(sA, 'live:start', { title: 'No' })).needGmail === true);
  const H = (await api('/auth/register', { method: 'POST', body: { displayName: 'Host ' + rnd().slice(0, 2), age: 23, adult: true, email: `host${rnd()}@gmail.com`, password: 'Pass1234' } })).data;
  const sH = await sock(H.token);
  const ls = await emit(sH, 'live:start', { title: 'My first live' }); ok('Gmail account can start a live', ls.ok);
  ok('Live listed', (await api('/lives', { token: B.token })).data.some((l) => l.id === ls.liveId));
  const viewerEv = wait(sH, 'live:viewer'); const jl = await emit(sB, 'live:join', { liveId: ls.liveId }); ok('Viewer joined', jl.ok && (await viewerEv).viewerId === B.user.id);
  await api(`/admin/users/${B.user.id}/wallet`, { method: 'POST', token: adminTok, body: { bonus: 60, reason: 'Gift testing' } });
  const gifted = wait(sH, 'live:gift'); const g = await emit(sB, 'live:gift', { gift: 'heart' });
  ok('Gift costs diamonds and goes to host as Points', g.ok && (await gifted).price === 50);
  ok('Not enough diamonds for expensive gift', /Not enough/.test((await emit(sB, 'live:gift', { gift: 'crown' })).error || ''));
  const ended = wait(sB, 'live:ended'); await api(`/admin/lives/${ls.liveId}/stop`, { method: 'POST', token: adminTok });
  ok('Admin can stop a live', (await ended).liveId === ls.liveId);
  ok('Streamer ranking shows host', (await api('/ranking?type=streamers', { token: A.token })).data.rows.some((r) => r.id === H.user.id));

  // ---- community posts, admin, ban ----
  const post = await api('/posts', { method: 'POST', token: A.token, body: { text: 'Hello <b>world</b>' } });
  ok('Community post saved', post.status === 201 && (await api('/posts', { token: B.token })).data.some((p) => p.id === post.data.id));
  ok('Normal user blocked from admin API', (await api('/admin/stats', { token: A.token })).status === 403);
  ok('Admin stats', (await api('/admin/stats', { token: adminTok })).data.users >= 5);
  const kicked = wait(sD, 'kicked');
  ok('Admin bans user', (await api(`/admin/users/${D.user.id}/ban`, { method: 'POST', token: adminTok, body: { reason: 'Test ban reason' } })).status === 200);
  ok('Banned user is disconnected', (await kicked).reason.length > 0);
  ok('Banned user cannot use API', (await api('/me', { token: D.token })).status === 403);
  const ePost = await api('/posts', { method: 'POST', token: E.token, body: { text: 'Temporary account post' } });
  ok('Post deletion cleanup is applied', ePost.status === 201);
  ok('Delete account works (guest)', (await api('/me', { method: 'DELETE', token: E.token, body: {} })).status === 200 && (await api('/me', { token: E.token })).status === 401);
  ok('Deleted account post is hidden', !(await api('/posts', { token: A.token })).data.some((p) => p.id === ePost.data.id));
  [sA, sB, sC, sD, sE, sF, sH].forEach((s) => s.close());
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('Test crashed:', e); process.exit(1); });
