/* Real-time part: random matching, chat, video signaling, community group chat, public live. */
const { Server } = require('socket.io');
const db = require('./db');
const { userFromToken } = require('./middleware');
const lib = require('./lib');
const { getSettings, publicUser, getUser, spend, addWallet, addPoints, isBlockedEitherWay, fileReport, clean, istDate } = lib;

module.exports = function attach(httpServer, corsCheck) {
  const io = new Server(httpServer, { cors: { origin: corsCheck }, maxHttpBufferSize: 1e5 });
  const online = new Map();            // userId -> state
  const queues = { text: [], video: [] };
  const lives = new Map();             // liveId -> {id, hostId, title, viewers:Set, startedAt}
  const group = new Set();
  let liveSeq = 1, roomSeq = 1;

  const S = (id) => online.get(id);
  const emitTo = (id, ev, data) => { const s = S(id); if (s) s.socket.emit(ev, data); };
  const rateOk = (st, key, max, ms) => { const now = Date.now(); st.rate = st.rate || {}; const a = (st.rate[key] = (st.rate[key] || []).filter((t) => now - t < ms)); if (a.length >= max) return false; a.push(now); return true; };

  // ---------- random chat ----------
  function canJoin(u, mode) {
    const s = getSettings(), cost = mode === 'video' ? s.video_cost : s.text_cost;
    if (u.free_left > 0) return { ok: true };
    if (u.diamonds_paid + u.diamonds_bonus >= cost) return { ok: true };
    return { ok: false, msg: `You need ${cost} Diamonds for the next ${mode} connection. Please recharge or claim rewards.` };
  }
  const removeFromQueues = (id) => { for (const m of ['text', 'video']) queues[m] = queues[m].filter((x) => x !== id); const st = S(id); if (st) st.queued = null; };

  function charge(userId, mode) { // returns {free:boolean} or null if cannot pay
    return db.transaction(() => {
      const u = getUser(userId), s = getSettings();
      if (u.free_left > 0) { db.prepare('UPDATE users SET free_left=free_left-1 WHERE id=?').run(userId); return { free: true }; }
      const cost = mode === 'video' ? s.video_cost : s.text_cost;
      return spend(userId, cost, mode + 'chat', `Random ${mode} connection`) ? { free: false, cost } : null;
    })();
  }
  function afterConnection(userId) {
    const day = istDate();
    const n = db.prepare("SELECT COUNT(*) v FROM points_log WHERE user_id=? AND reason='connection' AND day=?").get(userId, day).v;
    if (n < 10) addPoints(userId, 2, 'connection');
    const u = getUser(userId), s = getSettings();
    if (u.referred_by && !u.ref_paid && !u.is_guest) { // reward the inviter once the new user really used the app
      db.prepare('UPDATE users SET ref_paid=1 WHERE id=?').run(userId);
      const paidCount = db.prepare('SELECT COUNT(*) v FROM users WHERE referred_by=? AND ref_paid=1').get(u.referred_by).v;
      if (paidCount <= s.referral_max && s.referral_reward > 0) { addWallet(u.referred_by, { bonus: s.referral_reward }, 'referral', 'Friend joined via your code'); emitTo(u.referred_by, 'wallet:changed', {}); }
    }
  }
  function tryMatch(mode) {
    const q = queues[mode];
    for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) {
      const a = q[i], b = q[j];
      if (isBlockedEitherWay(a, b)) continue;
      queues[mode] = q.filter((x) => x !== a && x !== b);
      startRoom(a, b, mode); return tryMatch(mode);
    }
  }
  function startRoom(aId, bId, mode) {
    const sa = S(aId), sb = S(bId); if (!sa || !sb) return;
    sa.queued = sb.queued = null;
    const ca = charge(aId, mode);
    if (!ca) { sa.socket.emit('chat:error', { error: 'Not enough Diamonds. Please recharge.' }); queues[mode].push(bId); sb.queued = mode; return; }
    const cb = charge(bId, mode);
    if (!cb) { // refund a's connection
      if (ca.free) db.prepare('UPDATE users SET free_left=free_left+1 WHERE id=?').run(aId); else addWallet(aId, { bonus: ca.cost }, 'refund', 'Connection failed');
      sb.socket.emit('chat:error', { error: 'Not enough Diamonds. Please recharge.' }); queues[mode].push(aId); sa.queued = mode; emitTo(aId, 'wallet:changed', {}); return;
    }
    const room = { id: 'r' + roomSeq++, mode, a: aId, b: bId, log: [], start: Date.now(), timer: null };
    const freeVideo = mode === 'video' && (ca.free || cb.free);
    const limit = freeVideo ? getSettings().free_video_seconds : 0;
    if (limit) room.timer = setTimeout(() => endRoom(room, 'free_limit'), limit * 1000);
    sa.room = sb.room = room;
    sa.socket.emit('chat:matched', { roomId: room.id, mode, partner: publicUser(getUser(bId)), initiator: true, limitSec: ca.free ? limit : 0 });
    sb.socket.emit('chat:matched', { roomId: room.id, mode, partner: publicUser(getUser(aId)), initiator: false, limitSec: cb.free ? limit : 0 });
    [aId, bId].forEach((id) => { afterConnection(id); emitTo(id, 'wallet:changed', {}); });
  }
  function endRoom(room, reason, byId) {
    if (!room || room.ended) return; room.ended = true; clearTimeout(room.timer);
    [room.a, room.b].forEach((id) => { const st = S(id); if (st && st.room === room) { st.room = null; st.socket.emit('chat:ended', { reason, byPartner: byId !== undefined && byId !== id }); } });
  }
  const partnerOf = (room, id) => (room.a === id ? room.b : room.a);

  // ---------- live ----------
  const liveInfo = (l) => ({ id: l.id, title: l.title, host: publicUser(getUser(l.hostId)), viewers: l.viewers.size, startedAt: l.startedAt });
  function stopLive(id, reason) {
    const l = lives.get(id); if (!l) return; lives.delete(id);
    io.to('live:' + id).emit('live:ended', { liveId: id, reason: reason || 'Live ended' });
    for (const v of l.viewers) { const st = S(v); if (st) { st.watching = null; st.socket.leave('live:' + id); } }
    const h = S(l.hostId); if (h) { h.hosting = null; h.socket.leave('live:' + id); }
  }
  function leaveLive(userId) {
    const st = S(userId); if (!st) return;
    if (st.hosting) stopLive(st.hosting, 'The host ended the live');
    if (st.watching) { const l = lives.get(st.watching); if (l) { l.viewers.delete(userId); emitTo(l.hostId, 'live:viewer-left', { viewerId: userId }); io.to('live:' + l.id).emit('live:count', { viewers: l.viewers.size }); } st.socket.leave('live:' + st.watching); st.watching = null; }
  }
  const groupCount = () => io.to('group').emit('group:count', { count: group.size });
  const leaveGroup = (id) => { if (group.delete(id)) { const st = S(id); if (st) st.socket.leave('group'); groupCount(); } };

  io.use((socket, next) => {
    try {
      const u = userFromToken(String(socket.handshake.auth && socket.handshake.auth.token || ''));
      if (u.banned) return next(new Error('Account suspended'));
      socket.data.userId = u.id; next();
    } catch { next(new Error('Please login again')); }
  });

  io.on('connection', (socket) => {
    const id = socket.data.userId;
    const old = S(id); if (old) { old.socket.emit('kicked', { reason: 'Opened in another tab/device' }); old.socket.disconnect(true); }
    const st = { socket, room: null, queued: null, hosting: null, watching: null };
    online.set(id, st);
    socket.emit('ready', { online: online.size });

    socket.on('queue:join', ({ mode } = {}, ack = () => {}) => {
      if (!['text', 'video'].includes(mode)) return ack({ error: 'Invalid mode' });
      if (st.room) return ack({ error: 'You are already in a chat' });
      const u = getUser(id), c = canJoin(u, mode); if (!c.ok) return ack({ error: c.msg });
      leaveLive(id); removeFromQueues(id); queues[mode].push(id); st.queued = mode; ack({ ok: true }); tryMatch(mode);
    });
    socket.on('queue:leave', (_, ack = () => {}) => { removeFromQueues(id); ack({ ok: true }); });
    socket.on('chat:msg', ({ text } = {}, ack = () => {}) => {
      const room = st.room; if (!room) return ack({ error: 'Not in a chat' });
      text = clean(text, 500); if (!text) return;
      if (!rateOk(st, 'msg', 8, 5000)) return ack({ error: 'Slow down a little' });
      const m = { from: id, text, t: Date.now() }; room.log.push(m); if (room.log.length > 30) room.log.shift();
      emitTo(partnerOf(room, id), 'chat:msg', { text, t: m.t }); ack({ ok: true });
    });
    socket.on('chat:next', (_, ack = () => {}) => {
      const room = st.room; if (room) endRoom(room, 'next', id);
      ack({ ok: true });
    });
    socket.on('chat:leave', (_, ack = () => {}) => { endRoom(st.room, 'left', id); removeFromQueues(id); ack({ ok: true }); });
    socket.on('rtc:signal', ({ data } = {}) => { const room = st.room; if (room && room.mode === 'video' && data) emitTo(partnerOf(room, id), 'rtc:signal', { data }); });
    socket.on('chat:report', ({ reason } = {}, ack = () => {}) => {
      const room = st.room; if (!room) return ack({ error: 'No active chat to report' });
      try {
        const evidence = room.log.map((m) => `${m.from === id ? 'reporter' : 'reported'}: ${m.text}`).join('\n');
        fileReport(id, partnerOf(room, id), 'chat', reason || 'Reported during chat', evidence); ack({ ok: true });
      } catch (e) { ack({ error: e.message }); }
    });
    socket.on('chat:block', (_, ack = () => {}) => {
      const room = st.room; if (!room) return ack({ error: 'No active chat' });
      const other = partnerOf(room, id); db.prepare('INSERT OR IGNORE INTO blocks(user_id,blocked_id) VALUES(?,?)').run(id, other);
      endRoom(room, 'blocked', id); ack({ ok: true });
    });

    // ----- community group chat -----
    socket.on('group:join', (_, ack = () => {}) => {
      if (!group.has(id) && group.size >= getSettings().group_max) return ack({ error: `ConnectNow Community is full (${getSettings().group_max} users). Try again soon.` });
      group.add(id); socket.join('group'); groupCount();
      const rows = db.prepare('SELECT * FROM group_messages ORDER BY id DESC LIMIT 50').all().reverse();
      const blocked = new Set(db.prepare('SELECT blocked_id b FROM blocks WHERE user_id=?').all(id).map((r) => r.b));
      ack({ ok: true, count: group.size, history: rows.filter((r) => !blocked.has(r.user_id)).map((r) => ({ id: r.id, text: r.text, t: r.created_at, user: publicUser(getUser(r.user_id)) })) });
    });
    socket.on('group:leave', (_, ack = () => {}) => { leaveGroup(id); ack({ ok: true }); });
    socket.on('group:msg', ({ text } = {}, ack = () => {}) => {
      if (!group.has(id)) return ack({ error: 'Join the community first' });
      text = clean(text, 400); if (!text) return;
      if (!rateOk(st, 'group', 5, 8000)) return ack({ error: 'You are sending too fast' });
      const i = db.prepare('INSERT INTO group_messages(user_id,text) VALUES(?,?)').run(id, text);
      const msg = { id: Number(i.lastInsertRowid), text, t: new Date().toISOString(), user: publicUser(getUser(id)) };
      for (const gid of group) { const s2 = S(gid); if (s2 && !db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?').get(gid, id)) s2.socket.emit('group:msg', msg); }
      ack({ ok: true });
    });

    // ----- public live -----
    socket.on('live:start', ({ title } = {}, ack = () => {}) => {
      if (st.hosting) return ack({ error: 'You are already live' });
      title = clean(title, 60); if (title.length < 3) return ack({ error: 'Give your live a title (3+ characters)' });
      removeFromQueues(id); endRoom(st.room, 'left', id); leaveLive(id);
      const l = { id: liveSeq++, hostId: id, title, viewers: new Set(), startedAt: Date.now() }; lives.set(l.id, l); st.hosting = l.id; socket.join('live:' + l.id);
      ack({ ok: true, liveId: l.id }); io.emit('live:list-changed', {});
    });
    socket.on('live:end', (_, ack = () => {}) => { if (st.hosting) stopLive(st.hosting); ack({ ok: true }); io.emit('live:list-changed', {}); });
    socket.on('live:join', ({ liveId } = {}, ack = () => {}) => {
      const l = lives.get(parseInt(liveId)); if (!l) return ack({ error: 'This live has ended' });
      if (l.hostId === id) return ack({ error: 'This is your own live' });
      if (isBlockedEitherWay(id, l.hostId)) return ack({ error: 'You cannot join this live' });
      if (l.viewers.size >= getSettings().live_max_viewers) return ack({ error: 'This live is full right now' });
      removeFromQueues(id); endRoom(st.room, 'left', id); leaveLive(id);
      l.viewers.add(id); st.watching = l.id; socket.join('live:' + l.id);
      emitTo(l.hostId, 'live:viewer', { viewerId: id }); io.to('live:' + l.id).emit('live:count', { viewers: l.viewers.size });
      ack({ ok: true, live: liveInfo(l) }); io.emit('live:list-changed', {});
    });
    socket.on('live:leave', (_, ack = () => {}) => { leaveLive(id); ack({ ok: true }); io.emit('live:list-changed', {}); });
    socket.on('live:signal', ({ to, data } = {}) => { // only host <-> viewer of the same live may talk
      to = parseInt(to); const l = lives.get(st.hosting || st.watching); if (!l || !data) return;
      const ok = (l.hostId === id && l.viewers.has(to)) || (l.viewers.has(id) && to === l.hostId);
      if (ok) emitTo(to, 'live:signal', { from: id, data });
    });
    socket.on('live:comment', ({ text } = {}, ack = () => {}) => {
      const lid = st.hosting || st.watching; if (!lid) return ack({ error: 'Not in a live' });
      text = clean(text, 150); if (!text) return; if (!rateOk(st, 'lc', 5, 8000)) return ack({ error: 'Too fast' });
      io.to('live:' + lid).emit('live:comment', { user: publicUser(getUser(id)), text }); ack({ ok: true });
    });
    socket.on('live:gift', ({ gift } = {}, ack = () => {}) => {
      const l = lives.get(st.watching); if (!l) return ack({ error: 'Join a live first' });
      const price = getSettings().gifts[gift]; if (!price) return ack({ error: 'Unknown gift' });
      if (!spend(id, price, 'gift', `Gift ${gift} to live #${l.id}`)) return ack({ error: `Not enough Diamonds (${price} needed)` });
      addPoints(l.hostId, price, 'gift_received'); // streamers earn Points (not cash)
      io.to('live:' + l.id).emit('live:gift', { user: publicUser(getUser(id)), gift, price }); emitTo(l.hostId, 'wallet:changed', {}); ack({ ok: true });
    });

    socket.on('disconnect', () => {
      if (S(id) !== st) return;
      removeFromQueues(id); endRoom(st.room, 'partner_left', id); leaveLive(id); leaveGroup(id); online.delete(id);
    });
  });

  return {
    io, onlineCount: () => online.size, onlineIds: () => [...online.keys()], broadcast: (ev, d) => io.emit(ev, d),
    listLives: (forUser) => [...lives.values()].filter((l) => !forUser || !isBlockedEitherWay(forUser, l.hostId)).map(liveInfo),
    stopLive: (lid, reason) => { stopLive(lid, reason); io.emit('live:list-changed', {}); },
    kick(userId, reason) { const s = S(userId); if (s) { s.socket.emit('kicked', { reason }); s.socket.disconnect(true); } },
    afterBlock(a, b) { const s = S(a); if (s && s.room && partnerOf(s.room, a) === b) endRoom(s.room, 'blocked', a); },
  };
};
