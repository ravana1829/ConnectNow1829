/* Real-time part: random matching, chat, video signaling, community group chat, public live. */
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { userFromToken } = require('./middleware');
const lib = require('./lib');
const { validateMedia, mediaLabel } = require('./lib/media');
const { stillBanned, leftText, UNTIL_SQL, BAN_HOURS } = require('./lib/bans');
const { getSettings, publicUser, getUser, spend, addWallet, addPoints, isBlockedEitherWay, fileReport, clean, istDate } = lib;

module.exports = function attach(httpServer, corsCheck) {
  const io = new Server(httpServer, { cors: { origin: corsCheck }, maxHttpBufferSize: 1e5 });
  const online = new Map();            // userId -> state
  const queues = { text: [], video: [] };
  const lives = new Map();             // liveId -> {id, hostId, title, viewers:Set, startedAt}
  const rooms = new Map();            // community groups: groupId (0 = Public Group) -> Set of userIds
  let liveSeq = 1, roomSeq = 1;
  // Lives are kept in memory: after a restart, lives that were still running are closed in the history.
  db.prepare("UPDATE live_sessions SET ended_at=datetime('now'), end_reason='Server restarted' WHERE ended_at IS NULL").run();

  const S = (id) => online.get(id);
  // Going live (public or in a group) is only for accounts signed in with Gmail. Watching, comments and gifts are for everyone.
  const GMAIL_LIVE = 'Live is only for Gmail accounts. Sign in with Gmail to go live.';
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
  // thumb: a small camera snapshot the host's app sends every few seconds, shown on the live cards (kept in memory only).
  const liveInfo = (l) => ({ id: l.id, title: l.title, host: publicUser(getUser(l.hostId)), viewers: l.viewers.size, startedAt: l.startedAt,
    gifts: l.gifts, thumb: l.thumb, paused: !!l.paused, peak: l.peak || 0, comments: l.comments || 0 });
  function stopLive(id, reason) {
    const l = lives.get(id); if (!l) return; lives.delete(id);
    if (l.dbId) db.prepare("UPDATE live_sessions SET ended_at=datetime('now'), seconds=?, peak_viewers=?, total_viewers=?, gifts=?, comments=?, end_reason=? WHERE id=?")
      .run(Math.round((Date.now() - l.startedAt) / 1000), l.peak || 0, l.seen ? l.seen.size : 0, l.gifts || 0, l.comments || 0, reason || 'Live ended', l.dbId);
    io.to('live:' + id).emit('live:ended', { liveId: id, reason: reason || 'Live ended' });
    for (const v of l.viewers) { const st = S(v); if (st) { st.watching = null; st.socket.leave('live:' + id); } }
    const h = S(l.hostId); if (h) { h.hosting = null; h.socket.leave('live:' + id); }
  }
  function leaveLive(userId, reason) {
    const st = S(userId); if (!st) return;
    if (st.hosting) stopLive(st.hosting, reason || 'The host ended the live');
    if (st.watching) { const l = lives.get(st.watching); if (l) { l.viewers.delete(userId); emitTo(l.hostId, 'live:viewer-left', { viewerId: userId }); io.to('live:' + l.id).emit('live:count', { viewers: l.viewers.size }); } st.socket.leave('live:' + st.watching); st.watching = null; }
  }
  // ---------- community groups: members list + group-only lives ----------
  // Everyone enters the Public Group (id 0) first and can move to other groups from there. One group at a time.
  // gLives: hostId -> { cam: camera on?, viewers: Set }. These lives stay inside the group, never on the home page.
  const gLives = new Map();
  // Chat history: normal users see only the messages from the 15 minutes before they joined (then everything new).
  // Admins and Super Admins see the whole history, 50 at a time, and may enter private groups without the password.
  const HISTORY_MINUTES = 15, PAGE = 50;
  // A short network drop is not 'leaving': within 2 minutes the app rejoins the same group and gets the missed messages.
  const RESUME_MS = 120000, recentGroup = new Map(); // userId -> { gid, at }
  const isStaff = (uid) => { const u = getUser(uid); return !!u && (u.role === 'admin' || u.role === 'superadmin'); };
  const parseMedia = (j) => { try { return j ? JSON.parse(j) : null; } catch { return null; } };
  const msgShape = (r) => ({ id: r.id, text: r.text, media: parseMedia(r.media), t: r.created_at, user: publicUser(getUser(r.user_id)) });
  const blockedSet = (id) => new Set(db.prepare('SELECT blocked_id b FROM blocks WHERE user_id=? UNION SELECT user_id b FROM blocks WHERE blocked_id=?').all(id, id).map((r) => r.b));
  const member = (uid) => { const u = getUser(uid); if (!u) return null; const g = gLives.get(uid);
    return { ...publicUser(u), gender: u.gender || 'hidden', live: !!g, cam: g ? g.cam : false }; };
  const gidOf = (uid) => { const s = S(uid); return s ? s.gid : null; };
  const groupRow = (gid) => (gid ? db.prepare('SELECT * FROM groups WHERE id=?').get(gid) : null);
  const groupInfo = (g, uid) => (g ? { id: g.id, slug: g.slug, name: g.name, avatar: g.avatar, private: !!g.is_private, mine: g.owner_id === uid, description: g.description || '', theme: g.theme || 'default' }
    : { id: 0, slug: null, name: 'Public Group', avatar: '🌐', private: false, mine: false, main: true });
  // Each member gets the list without people they blocked (or who blocked them).
  function groupMembers(gid) {
    const set = rooms.get(gid); if (!set) return;
    const all = [...set].map(member).filter(Boolean);
    for (const uid of set) { const s2 = S(uid); if (!s2) continue; const bl = blockedSet(uid);
      s2.socket.emit('group:members', { count: set.size, members: all.filter((m) => !bl.has(m.id)) }); }
  }
  function stopGroupLive(hostId) {
    const g = gLives.get(hostId); if (!g) return; gLives.delete(hostId);
    for (const v of g.viewers) { emitTo(v, 'group:live-ended', { hostId }); const s2 = S(v); if (s2 && s2.gwatch === hostId) s2.gwatch = null; }
  }
  function unwatchGroup(id) {
    const st = S(id); if (!st || !st.gwatch) return; const g = gLives.get(st.gwatch);
    if (g && g.viewers.delete(id)) emitTo(st.gwatch, 'group:viewer-left', { viewerId: id });
    st.gwatch = null;
  }
  function leaveGroup(id) {
    const st = S(id); if (!st || st.gid == null) return; const gid = st.gid; st.gid = null;
    const set = rooms.get(gid); if (set) { set.delete(id); if (!set.size) rooms.delete(gid); }
    st.socket.leave('group:' + gid); stopGroupLive(id); unwatchGroup(id); groupMembers(gid);
  }
  // Move everyone out of a group (deleted group, or one person removed by the owner).
  function closeGroup(gid, reason) { for (const uid of [...(rooms.get(gid) || [])]) { emitTo(uid, 'group:kicked', { groupId: gid, reason }); leaveGroup(uid); } }

  // Live tracking for the Super Admin dashboard (memory only: starts again after a server restart).
  // series: how many people were online, one point a minute for the last hour. peak: the most online at once today.
  const series = [], peak = { day: istDate(), n: 0, at: null };
  function notePeak() { const d = istDate(); if (peak.day !== d) Object.assign(peak, { day: d, n: 0, at: null }); if (online.size > peak.n) Object.assign(peak, { n: online.size, at: new Date().toISOString() }); }
  setInterval(() => { series.push({ t: Date.now(), n: online.size }); if (series.length > 60) series.shift(); }, 60000).unref();
  function liveTrack() {
    const pairs = new Set(); let waiting = 0, inGroups = 0, liveViewers = 0;
    for (const s of online.values()) if (s.room && !s.room.ended) pairs.add(s.room);
    for (const m of ['text', 'video']) waiting += queues[m].length;
    for (const set of rooms.values()) inGroups += set.size;
    for (const l of lives.values()) liveViewers += l.viewers.size;
    const chat = [...pairs].filter((r) => r.mode !== 'video').length; notePeak();
    return { online: online.size, chatPairs: chat, videoPairs: pairs.size - chat, waiting, lives: lives.size, liveViewers, inGroups,
      groupsActive: [...rooms.values()].filter((s) => s.size).length, groupLives: gLives.size, series: [...series, { t: Date.now(), n: online.size }], peak: { n: peak.n, at: peak.at } };
  }

  io.use((socket, next) => {
    try {
      const u = userFromToken(String(socket.handshake.auth && socket.handshake.auth.token || ''));
      if (stillBanned(u)) return next(new Error('Account suspended'));
      socket.data.userId = u.id; next();
    } catch { next(new Error('Please login again')); }
  });

  io.on('connection', (socket) => {
    const id = socket.data.userId;
    const old = S(id); if (old) { old.socket.emit('kicked', { reason: 'Opened in another tab/device' }); old.socket.disconnect(true); }
    const st = { socket, room: null, queued: null, hosting: null, watching: null, gid: null, gwatch: null, gpass: new Set() };
    online.set(id, st); notePeak();
    socket.emit('ready', { online: online.size });

    socket.on('queue:join', ({ mode } = {}, ack = () => {}) => {
      if (!['text', 'video'].includes(mode)) return ack({ error: 'Invalid mode' });
      if (st.room) return ack({ error: 'You are already in a chat' });
      const u = getUser(id), c = canJoin(u, mode); if (!c.ok) return ack({ error: c.msg });
      leaveLive(id); removeFromQueues(id); queues[mode].push(id); st.queued = mode; ack({ ok: true }); tryMatch(mode);
    });
    socket.on('queue:leave', (_, ack = () => {}) => { removeFromQueues(id); ack({ ok: true }); });
    socket.on('chat:msg', ({ text, media } = {}, ack = () => {}) => {
      const room = st.room; if (!room) return ack({ error: 'Not in a chat' });
      text = clean(text, 500); media = validateMedia(id, media); if (!text && !media) return ack({ error: 'Empty message' });
      if (!rateOk(st, 'msg', 8, 5000)) return ack({ error: 'Slow down a little' });
      const m = { from: id, text: [mediaLabel(media), text].filter(Boolean).join(' '), t: Date.now() }; room.log.push(m); if (room.log.length > 30) room.log.shift();
      emitTo(partnerOf(room, id), 'chat:msg', { text, media, t: m.t }); ack({ ok: true });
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
    socket.on('group:join', ({ gid, password, sinceId } = {}, ack = () => {}) => {
      gid = parseInt(gid) || 0; const g = groupRow(gid);
      const rec = recentGroup.get(id); recentGroup.delete(id);
      const resumed = !!(sinceId != null && rec && rec.gid === gid && Date.now() - rec.at < RESUME_MS);
      if (resumed) st.gpass.add(gid);
      if (gid && !g) return ack({ error: 'This group does not exist any more' });
      if (g && g.banned && stillBanned(g)) return ack({ error: `This group was banned by the ConnectNow team. It opens again in ${leftText(g.ban_until)}.` });
      const gb = g && db.prepare("SELECT until FROM group_bans WHERE group_id=? AND user_id=? AND (until IS NULL OR until>datetime('now'))").get(gid, id);
      if (gb) return ack({ error: `The owner removed you from this group. You can come back in ${leftText(gb.until)}.` });
      const staff = isStaff(id);
      if (g && g.is_private && g.owner_id !== id && !staff && st.gid !== gid && !st.gpass.has(gid)) { // gpass: private groups unlocked during this visit
        if (!password) return ack({ error: 'This private group needs a password', needPassword: true });
        if (!rateOk(st, 'gpw', 6, 60000)) return ack({ error: 'Too many tries. Wait a minute.', needPassword: true });
        if (!bcrypt.compareSync(String(password), g.password_hash || '')) return ack({ error: 'Wrong password', needPassword: true });
        st.gpass.add(gid);
      }
      const max = getSettings().group_max, set = rooms.get(gid);
      if (st.gid !== gid && set && set.size >= max) return ack({ error: `This group is full (${max} people). Try again soon.` });
      if (st.gid !== gid) { leaveGroup(id); if (!rooms.has(gid)) rooms.set(gid, new Set()); rooms.get(gid).add(id); st.gid = gid; socket.join('group:' + gid); groupMembers(gid); }
      const rows = resumed
        ? db.prepare('SELECT * FROM group_messages WHERE group_id IS ? AND id > ? ORDER BY id LIMIT 300').all(gid || null, parseInt(sinceId) || 0)
        : staff
        ? db.prepare('SELECT * FROM group_messages WHERE group_id IS ? ORDER BY id DESC LIMIT ?').all(gid || null, PAGE + 1).reverse()
        : db.prepare("SELECT * FROM group_messages WHERE group_id IS ? AND created_at >= datetime('now', ?) ORDER BY id DESC LIMIT 300").all(gid || null, `-${HISTORY_MINUTES} minutes`).reverse();
      const hasMore = !resumed && staff && rows.length > PAGE; if (hasMore) rows.shift();
      const bl = blockedSet(id), room = rooms.get(gid);
      ack({ ok: true, group: groupInfo(g, id), count: room.size, members: [...room].map(member).filter((m) => m && !bl.has(m.id)),
        history: rows.filter((r) => !bl.has(r.user_id)).map(msgShape), staff, hasMore, resumed, latestId: (db.prepare('SELECT MAX(id) m FROM group_messages WHERE group_id IS ?').get(gid || null).m || 0), historyMinutes: HISTORY_MINUTES });
    });
    // Admin / Super Admin: older messages of the current group, before a message id.
    socket.on('group:history', ({ beforeId } = {}, ack = () => {}) => {
      if (st.gid == null || !isStaff(id)) return ack({ error: 'Not allowed' });
      const rows = db.prepare('SELECT * FROM group_messages WHERE group_id IS ? AND id < ? ORDER BY id DESC LIMIT ?').all(st.gid || null, parseInt(beforeId) || 0, PAGE + 1).reverse();
      const hasMore = rows.length > PAGE; if (hasMore) rows.shift();
      ack({ ok: true, history: rows.map(msgShape), hasMore });
    });
    socket.on('group:leave', (_, ack = () => {}) => { leaveGroup(id); ack({ ok: true }); });
    socket.on('group:msg', ({ text, media } = {}, ack = () => {}) => {
      if (st.gid == null) return ack({ error: 'Join a group first' });
      text = clean(text, 400); media = validateMedia(id, media); if (!text && !media) return ack({ error: 'Empty message' });
      if (!rateOk(st, 'group', 5, 8000)) return ack({ error: 'You are sending too fast' });
      const i = db.prepare('INSERT INTO group_messages(user_id,text,group_id,media) VALUES(?,?,?,?)').run(id, text, st.gid || null, media ? JSON.stringify(media) : null);
      const msg = { id: Number(i.lastInsertRowid), text, media, t: new Date().toISOString(), user: publicUser(getUser(id)) };
      for (const uid of rooms.get(st.gid) || []) { const s2 = S(uid); if (s2 && !db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?').get(uid, id)) s2.socket.emit('group:msg', msg); }
      ack({ ok: true, id: msg.id });
    });
    // The owner of a group can remove someone. ban: they cannot come back for ${BAN_HOURS} hours; otherwise they may rejoin
    // (a private group asks them for the password again).
    socket.on('group:kick', ({ userId, ban } = {}, ack = () => {}) => {
      userId = parseInt(userId); const g = groupRow(st.gid);
      if (!g || g.owner_id !== id) return ack({ error: 'Only the group owner can remove people' });
      if (userId === id) return ack({ error: 'You cannot remove yourself' });
      if (ban) db.prepare(`INSERT INTO group_bans(group_id,user_id,until) VALUES(?,?,${UNTIL_SQL}) ON CONFLICT(group_id,user_id) DO UPDATE SET until=excluded.until`).run(g.id, userId);
      const sk = S(userId); if (sk) sk.gpass.delete(g.id);
      if (gidOf(userId) === g.id) { emitTo(userId, 'group:kicked', { groupId: g.id, reason: (ban ? `The owner banned you for ${BAN_HOURS} hours from ` : 'The owner removed you from ') + g.name }); leaveGroup(userId); }
      ack({ ok: true });
    });
    // Group live: start / camera on-off / stop. Only group members, only one live per person.
    socket.on('group:live-start', (_, ack = () => {}) => {
      if (!lib.hasGmail(getUser(id))) return ack({ error: GMAIL_LIVE, needGmail: true });
      if (st.gid == null) return ack({ error: 'Join a group first' });
      if (st.hosting) return ack({ error: 'End your public live first' });
      if (!gLives.has(id)) { unwatchGroup(id); gLives.set(id, { cam: true, viewers: new Set() }); groupMembers(st.gid); }
      ack({ ok: true });
    });
    socket.on('group:cam', ({ on } = {}, ack = () => {}) => {
      const g = gLives.get(id); if (!g) return ack({ error: 'You are not live' });
      g.cam = !!on; for (const v of g.viewers) emitTo(v, 'group:cam', { hostId: id, on: g.cam });
      groupMembers(st.gid); ack({ ok: true });
    });
    socket.on('group:live-stop', (_, ack = () => {}) => { stopGroupLive(id); groupMembers(st.gid); ack({ ok: true }); });
    socket.on('group:watch', ({ hostId } = {}, ack = () => {}) => {
      hostId = parseInt(hostId); const g = gLives.get(hostId);
      if (st.gid == null) return ack({ error: 'Join a group first' });
      if (!g || gidOf(hostId) !== st.gid) return ack({ error: 'This live has ended' });
      if (hostId === id) return ack({ error: 'This is your own live' });
      if (isBlockedEitherWay(id, hostId)) return ack({ error: 'You cannot watch this live' });
      if (st.gwatch !== hostId) {
        if (g.viewers.size >= getSettings().live_max_viewers) return ack({ error: 'This live is full right now' });
        unwatchGroup(id); g.viewers.add(id); st.gwatch = hostId; emitTo(hostId, 'group:viewer', { viewerId: id });
      }
      ack({ ok: true, cam: g.cam, host: publicUser(getUser(hostId)) });
    });
    socket.on('group:unwatch', (_, ack = () => {}) => { unwatchGroup(id); ack({ ok: true }); });
    socket.on('group:signal', ({ to, data } = {}) => { // only a group live host <-> one of its viewers
      to = parseInt(to); if (!data) return;
      const mine = gLives.get(id), theirs = gLives.get(to);
      if ((mine && mine.viewers.has(to)) || (theirs && theirs.viewers.has(id) && st.gwatch === to)) emitTo(to, 'group:signal', { from: id, data });
    });

    // ----- public live -----
    socket.on('live:start', ({ title } = {}, ack = () => {}) => {
      if (!lib.hasGmail(getUser(id))) return ack({ error: GMAIL_LIVE, needGmail: true });
      if (st.hosting) return ack({ error: 'You are already live' });
      title = clean(title, 60); if (title.length < 3) title = `${getUser(id).display_name}'s live`;
      removeFromQueues(id); endRoom(st.room, 'left', id); leaveLive(id);
      const l = { id: liveSeq++, hostId: id, title, viewers: new Set(), startedAt: Date.now(), gifts: 0, thumb: null, thumbAt: 0, paused: false, peak: 0, seen: new Set(), comments: 0 }; lives.set(l.id, l);
      l.dbId = Number(db.prepare('INSERT INTO live_sessions(host_id,title) VALUES(?,?)').run(id, title).lastInsertRowid); st.hosting = l.id; socket.join('live:' + l.id);
      ack({ ok: true, liveId: l.id }); io.emit('live:list-changed', {});
    });
    socket.on('live:end', (_, ack = () => {}) => { if (st.hosting) stopLive(st.hosting, 'The host ended the live'); ack({ ok: true }); io.emit('live:list-changed', {}); });
    socket.on('live:pause', ({ paused } = {}, ack = () => {}) => {
      const l = lives.get(st.hosting); if (!l) return ack({ error: 'You are not live' });
      l.paused = !!paused; io.to('live:' + l.id).emit('live:paused', { paused: l.paused }); io.emit('live:list-changed', {}); ack({ ok: true });
    });
    socket.on('live:thumb', ({ image } = {}) => { // host only, small JPEG data URL, at most one every 4 seconds
      const l = lives.get(st.hosting); if (!l || l.paused || typeof image !== 'string') return;
      if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image) || image.length > 120000 || Date.now() - l.thumbAt < 4000) return;
      const first = !l.thumb; l.thumb = image; l.thumbAt = Date.now();
      if (first) io.emit('live:list-changed', {});
    });
    socket.on('live:join', ({ liveId } = {}, ack = () => {}) => {
      const l = lives.get(parseInt(liveId)); if (!l) return ack({ error: 'This live has ended' });
      if (l.hostId === id) return ack({ error: 'This is your own live' });
      if (isBlockedEitherWay(id, l.hostId)) return ack({ error: 'You cannot join this live' });
      if (l.viewers.size >= getSettings().live_max_viewers) return ack({ error: 'This live is full right now' });
      removeFromQueues(id); endRoom(st.room, 'left', id); leaveLive(id);
      l.viewers.add(id); l.seen.add(id); l.peak = Math.max(l.peak, l.viewers.size); st.watching = l.id; socket.join('live:' + l.id);
      emitTo(l.hostId, 'live:viewer', { viewerId: id }); io.to('live:' + l.id).emit('live:count', { viewers: l.viewers.size });
      ack({ ok: true, live: liveInfo(l) }); io.emit('live:list-changed', {});
    });
    socket.on('live:leave', (_, ack = () => {}) => { leaveLive(id); ack({ ok: true }); io.emit('live:list-changed', {}); });
    socket.on('live:signal', ({ to, data } = {}) => { // only host <-> viewer of the same live may talk
      to = parseInt(to); const l = lives.get(st.hosting || st.watching); if (!l || !data) return;
      const ok = (l.hostId === id && l.viewers.has(to)) || (l.viewers.has(id) && to === l.hostId);
      if (ok) emitTo(to, 'live:signal', { from: id, data });
    });
    socket.on('live:comment', ({ text, media } = {}, ack = () => {}) => {
      const lid = st.hosting || st.watching; if (!lid) return ack({ error: 'Not in a live' });
      text = clean(text, 150); media = validateMedia(id, media); if (!text && !media) return ack({ error: 'Empty message' }); if (!rateOk(st, 'lc', 5, 8000)) return ack({ error: 'Too fast' });
      const lc = lives.get(lid); if (lc) lc.comments++;
      io.to('live:' + lid).emit('live:comment', { user: publicUser(getUser(id)), text, media }); ack({ ok: true });
    });
    socket.on('live:gift', ({ gift } = {}, ack = () => {}) => {
      const l = lives.get(st.watching); if (!l) return ack({ error: 'Join a live first' });
      const price = getSettings().gifts[gift]; if (!price) return ack({ error: 'Unknown gift' });
      if (!spend(id, price, 'gift', `Gift ${gift} to live #${l.id}`)) return ack({ error: `Not enough Diamonds (${price} needed)` });
      addPoints(l.hostId, price, 'gift_received'); // streamers earn Points (not cash)
      l.gifts += price;
      io.to('live:' + l.id).emit('live:gift', { user: publicUser(getUser(id)), gift, price }); emitTo(l.hostId, 'wallet:changed', {}); ack({ ok: true });
    });

    socket.on('disconnect', () => {
      if (S(id) !== st) return;
      removeFromQueues(id); endRoom(st.room, 'partner_left', id); leaveLive(id, 'The host disconnected');
      if (st.gid != null) recentGroup.set(id, { gid: st.gid, at: Date.now() });
      leaveGroup(id); online.delete(id);
      for (const [uid, r] of recentGroup) if (Date.now() - r.at > RESUME_MS) recentGroup.delete(uid);
    });
  });

  return {
    io, onlineCount: () => online.size, onlineIds: () => [...online.keys()], broadcast: (ev, d) => io.emit(ev, d),
    listLives: (forUser) => [...lives.values()].filter((l) => !forUser || !isBlockedEitherWay(forUser, l.hostId)).map(liveInfo),
    stopLive: (lid, reason) => { stopLive(lid, reason); io.emit('live:list-changed', {}); },
    kick(userId, reason) { const s = S(userId); if (s) { s.socket.emit('kicked', { reason }); s.socket.disconnect(true); } },
    afterBlock(a, b) {
      const s = S(a); if (s && s.room && partnerOf(s.room, a) === b) endRoom(s.room, 'blocked', a);
      for (const [x, y] of [[a, b], [b, a]]) { const sx = S(x); if (sx && sx.gwatch === y) { unwatchGroup(x); emitTo(x, 'group:live-ended', { hostId: y }); } }
      const ga = gidOf(a), gb = gidOf(b); if (ga != null) groupMembers(ga); if (gb != null && gb !== ga) groupMembers(gb);
    },
    notify: (userId, ev, d) => emitTo(userId, ev, d),
    groupCounts: () => Object.fromEntries([...rooms].map(([gid, set]) => [gid, set.size])),
    groupMemberList: (gid) => [...(rooms.get(gid) || [])].map(member).filter(Boolean),
    kickFromGroup(gid, uid, reason) { if (gidOf(uid) === gid) { emitTo(uid, 'group:kicked', { groupId: gid, reason }); leaveGroup(uid); return true; } return false; },
    closeGroup, liveTrack,
    groupChanged(gid, relock) { const g = groupRow(gid); if (relock) for (const s2 of online.values()) if (s2.gid !== gid) s2.gpass.delete(gid); for (const uid of rooms.get(gid) || []) emitTo(uid, 'group:info', { group: groupInfo(g, uid) }); },
  };
};
