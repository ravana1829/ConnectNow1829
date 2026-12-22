const router = require('express').Router();
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { auth } = require('../middleware');
const { LANGUAGES, COUNTRIES, httpErr, clean, istDate, getUser, publicUser, selfUser, addWallet, addPoints, getSettings, fileReport, level, isBlockedEitherWay, googleClientId } = require('../lib');
const { profileFields } = require('./auth');
const { deleteGroup, deleteAccount } = require('../lib/accounts');
const { stillBanned, leftText } = require('../lib/bans');

// people online right now (for the Discover screen)
router.get('/discover', auth, (req, res) => {
  const rt = req.app.get('rt'), me = req.user.id;
  const users = rt.onlineIds().filter((id) => id !== me && !isBlockedEitherWay(me, id))
    .map(getUser).filter((u) => u && !u.banned).slice(0, 30).map(publicUser);
  res.json({ users, online: rt.onlineCount() });
});

// public info (no login needed)
router.get('/config', (req, res) => {
  const s = getSettings();
  const key = process.env.RAZORPAY_KEY_ID || '';
  const testPayments = !!(key.startsWith('rzp_test_') && process.env.RAZORPAY_KEY_SECRET && process.env.PAYMENTS_LIVE_ENABLED !== 'true');
  const ice = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.TURN_URL) ice.push({ urls: process.env.TURN_URL, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  res.json({ packs: s.packs, textCost: s.text_cost, videoCost: s.video_cost, freeConnections: s.free_connections, freeVideoSeconds: s.free_video_seconds,
    gifts: s.gifts, groupMax: s.group_max, dailyRewards: s.daily_rewards, iceServers: ice,
    paymentsEnabled: testPayments, paymentMode: testPayments ? 'test' : 'disabled',
    livePaymentsBlocked: true, languages: LANGUAGES, countries: COUNTRIES, googleClientId: googleClientId() });
});

router.use(auth);
const postLimiter = rateLimit({ windowMs: 60e3, limit: 6, message: { error: 'You are posting too fast. Please wait a minute.' }, keyGenerator: (req) => 'u' + req.user.id, validate: false });

router.get('/me', (req, res) => res.json({ user: selfUser(getUser(req.user.id)) }));
router.put('/me', (req, res) => {
  const f = profileFields({ ...req.body, adult: undefined });
  const avatar = clean(req.body.avatar, 8) || req.user.avatar;
  const language = LANGUAGES.includes(req.body.language) ? req.body.language : null;
  const country = Object.hasOwn(COUNTRIES, req.body.country) ? req.body.country : null;
  db.prepare('UPDATE users SET display_name=?, age=?, gender=?, avatar=?, language=?, country=? WHERE id=?').run(f.displayName, f.age, f.gender, avatar, language, country, req.user.id);
  res.json({ user: selfUser(getUser(req.user.id)) });
});
// App language (English / Tamil / Russian): kept with the account so it follows the person to another device.
router.put('/me/lang', (req, res) => {
  const lang = ['en', 'ta', 'ru'].includes(req.body.lang) ? req.body.lang : null;
  if (!lang) throw httpErr(400, 'Unknown language');
  db.prepare('UPDATE users SET ui_lang=? WHERE id=?').run(lang, req.user.id); res.json({ ok: true });
});
// Chat auto-translate: on / off switch in Profile, and the translate call the chat screens make.
router.put('/me/translate', (req, res) => {
  db.prepare('UPDATE users SET auto_tr=? WHERE id=?').run(req.body.on ? null : '0', req.user.id); res.json({ ok: true });
});
const trLimit = rateLimit({ windowMs: 60e3, limit: 40, standardHeaders: true, legacyHeaders: false, message: { error: 'Slow down a little' } });
router.post('/translate', trLimit, async (req, res) => {
  const { translate } = require('../lib/translate');
  try { res.json({ items: await translate(req.user.id, req.body.texts, req.body.to) }); }
  catch (e) { if (!e.status) console.error('translate failed:', e.message); res.status(e.status || 502).json({ error: e.status ? e.message : 'Could not translate right now' }); }
});
router.delete('/me', (req, res) => {
  const u = req.user;
  // Guests and Gmail-only accounts have no password; they are already authenticated by their login token.
  if (u.password_hash && !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) throw httpErr(400, 'Enter your password to delete the account');
  deleteAccount(req.app.get('rt'), u.id);
  res.json({ ok: true });
});

// ---- wallet ----
router.get('/wallet', (req, res) => {
  const u = getUser(req.user.id);
  res.json({ paid: u.diamonds_paid, bonus: u.diamonds_bonus, total: u.diamonds_paid + u.diamonds_bonus, points: u.points, level: level(u.points),
    tx: db.prepare('SELECT kind,paid_delta,bonus_delta,reason,created_at FROM wallet_tx WHERE user_id=? ORDER BY id DESC LIMIT 40').all(u.id) });
});

// ---- daily rewards ----
router.get('/rewards', (req, res) => {
  const u = getUser(req.user.id), s = getSettings(), today = istDate();
  const claimedToday = u.last_claim === today;
  const live = u.last_claim === today || u.last_claim === istDate(-1) ? u.streak : 0;
  res.json({ rewards: s.daily_rewards, streak: live, claimedToday, nextDay: claimedToday ? live % 7 : live % 7, cap: s.daily_bonus_cap });
});
router.post('/rewards/claim', (req, res) => {
  const out = db.transaction(() => {
    const u = getUser(req.user.id), s = getSettings(), today = istDate();
    if (u.last_claim === today) throw httpErr(400, 'You already claimed today\'s reward. Come back tomorrow!');
    const streak = u.last_claim === istDate(-1) ? u.streak + 1 : 1;
    const base = s.daily_rewards[(streak - 1) % s.daily_rewards.length];
    const used = db.prepare("SELECT COALESCE(SUM(bonus_delta),0) v FROM wallet_tx WHERE user_id=? AND kind IN ('reward','referral') AND date(created_at,'+5 hours','+30 minutes')=?").get(u.id, today).v;
    const amount = Math.max(0, Math.min(base, s.daily_bonus_cap - used));
    db.prepare('UPDATE users SET streak=?, last_claim=? WHERE id=?').run(streak, today, u.id);
    if (amount > 0) addWallet(u.id, { bonus: amount }, 'reward', `Daily reward day ${((streak - 1) % 7) + 1}`);
    addPoints(u.id, 5, 'daily');
    return { amount, streak };
  })();
  res.json(out);
});

// ---- ranking (resets every month automatically) ----
router.get('/ranking', (req, res) => {
  const month = istDate().slice(0, 7), type = req.query.type;
  let rows;
  if (type === 'streamers') rows = db.prepare("SELECT user_id id, SUM(points) score FROM points_log WHERE month=? AND reason='gift_received' GROUP BY user_id ORDER BY score DESC LIMIT 20").all(month);
  else if (type === 'gifters') rows = db.prepare("SELECT user_id id, -SUM(bonus_delta+paid_delta) score FROM wallet_tx WHERE kind='gift' AND strftime('%Y-%m',created_at,'+5 hours','+30 minutes')=? GROUP BY user_id ORDER BY score DESC LIMIT 20").all(month);
  else rows = db.prepare('SELECT user_id id, SUM(points) score FROM points_log WHERE month=? GROUP BY user_id ORDER BY score DESC LIMIT 20').all(month);
  res.json({ month, rows: rows.map((r) => ({ ...publicUser(getUser(r.id)), score: r.score })).filter((r) => r.displayName !== 'Deleted user') });
});

// ---- community posts ----
const postShape = (p) => ({ id: p.id, text: p.text, created_at: p.created_at, user: publicUser(getUser(p.user_id)) });
router.get('/posts', (req, res) => res.json(db.prepare(`SELECT * FROM posts WHERE hidden=0 AND user_id NOT IN (SELECT blocked_id FROM blocks WHERE user_id=?) ORDER BY id DESC LIMIT 50`).all(req.user.id).map(postShape)));
router.post('/posts', postLimiter, (req, res) => {
  const text = clean(req.body.text, 300);
  if (text.length < 2) throw httpErr(400, 'Write at least 2 characters');
  const i = db.prepare('INSERT INTO posts(user_id,text) VALUES(?,?)').run(req.user.id, text);
  res.status(201).json(postShape(db.prepare('SELECT * FROM posts WHERE id=?').get(i.lastInsertRowid)));
});
router.delete('/posts/:id', (req, res) => {
  db.prepare('UPDATE posts SET hidden=1 WHERE id=? AND user_id=?').run(parseInt(req.params.id), req.user.id);
  res.json({ ok: true });
});

// ---- block / report / notifications ----
router.get('/blocks', (req, res) => res.json(db.prepare('SELECT blocked_id id FROM blocks WHERE user_id=?').all(req.user.id).map((r) => publicUser(getUser(r.id)))));
router.post('/blocks', (req, res) => {
  const id = parseInt(req.body.userId);
  if (!id || id === req.user.id || !getUser(id)) throw httpErr(400, 'Invalid user');
  db.prepare('INSERT OR IGNORE INTO blocks(user_id,blocked_id) VALUES(?,?)').run(req.user.id, id);
  removeFriendRows(req.user.id, id); // blocking also ends a friendship or request
  req.app.get('rt').afterBlock(req.user.id, id);
  req.app.get('rt').notify(id, 'friends:changed', {});
  res.json({ ok: true });
});
router.delete('/blocks/:id', (req, res) => { db.prepare('DELETE FROM blocks WHERE user_id=? AND blocked_id=?').run(req.user.id, parseInt(req.params.id)); res.json({ ok: true }); });
router.post('/report', (req, res) => {
  const source = ['post', 'live', 'group', 'chat'].includes(req.body.source) ? req.body.source : 'chat';
  res.status(201).json(fileReport(req.user.id, parseInt(req.body.targetId), source, req.body.reason, req.body.context));
});
router.get('/notifications', (req, res) => res.json(db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 5').all()));
router.get('/lives', (req, res) => res.json(req.app.get('rt').listLives(req.user.id)));

// ---- community groups ----
// id 0 is the default "Public Group" everyone enters first; other groups are rows in `groups`.
const GROUP_AVATARS = ['🌐', '💬', '🎮', '🎵', '📚', '⚽', '🎬', '💼', '❤️', '🔥', '🌟', '🍿', '✈️', '🍕'];
const MAX_GROUPS_PER_USER = 3;
const GROUP_THEMES = ['default', 'ocean', 'sunset', 'forest', 'night', 'rose', 'gold', 'plain'];
const groupShape = (g, me, counts) => ({ id: g.id, slug: g.slug, name: g.name, avatar: g.avatar, private: !!g.is_private,
  description: g.description || '', theme: g.theme || 'default', count: counts[g.id] || 0, mine: g.owner_id === me });
function groupFields(body, existing) {
  const name = clean(body.name, 30); if (name.length < 3) throw httpErr(400, 'Group name needs 3–30 characters');
  const avatar = GROUP_AVATARS.includes(body.avatar) ? body.avatar : GROUP_AVATARS[1];
  const isPrivate = !!body.isPrivate, password = String(body.password || '');
  let hash = existing && existing.is_private ? existing.password_hash : null;
  if (isPrivate) {
    if (password) { if (password.length < 4 || password.length > 30) throw httpErr(400, 'Password needs 4–30 characters'); hash = bcrypt.hashSync(password, 10); }
    if (!hash) throw httpErr(400, 'Set a password for the private group');
  } else hash = null;
  // Old screens do not send these: keep what the group already has.
  const description = body.description !== undefined ? clean(body.description, 150) : (existing && existing.description) || '';
  const theme = GROUP_THEMES.includes(body.theme) ? body.theme : (existing && existing.theme) || 'default';
  return { name, avatar, isPrivate: isPrivate ? 1 : 0, hash, description, theme };
}
const ownGroup = (me, id) => { const g = db.prepare('SELECT * FROM groups WHERE id=?').get(id); if (!g) throw httpErr(404, 'Group not found'); if (g.owner_id !== me) throw httpErr(403, 'Only the group owner can do this'); return g; };

router.get('/groups', (req, res) => {
  const counts = req.app.get('rt').groupCounts(), me = req.user.id;
  const rows = db.prepare('SELECT * FROM groups WHERE banned=0 OR owner_id=?').all(me).map((g) => groupShape(g, me, counts)) // a banned group is hidden (its owner still sees it)
    .sort((a, b) => (a.private - b.private) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  res.json({ groups: [{ id: 0, slug: null, name: 'Public Group', avatar: '🌐', private: false, count: counts[0] || 0, mine: false, main: true }, ...rows],
    avatars: GROUP_AVATARS, themes: GROUP_THEMES, canCreate: db.prepare('SELECT COUNT(*) n FROM groups WHERE owner_id=?').get(me).n < MAX_GROUPS_PER_USER });
});
router.get('/groups/link/:slug', (req, res) => {
  const g = db.prepare('SELECT * FROM groups WHERE slug=?').get(String(req.params.slug));
  if (!g) throw httpErr(404, 'This group link is not valid any more');
  if (g.banned && stillBanned(g)) throw httpErr(403, `This group was banned by the ConnectNow team. It opens again in ${leftText(g.ban_until)}.`);
  res.json({ group: groupShape(g, req.user.id, req.app.get('rt').groupCounts()) });
});
router.post('/groups', (req, res) => {
  const me = req.user.id;
  if (db.prepare('SELECT COUNT(*) n FROM groups WHERE owner_id=?').get(me).n >= MAX_GROUPS_PER_USER) throw httpErr(400, `You can create up to ${MAX_GROUPS_PER_USER} groups`);
  const f = groupFields(req.body), slug = require('crypto').randomBytes(6).toString('base64url');
  const i = db.prepare('INSERT INTO groups(slug,name,avatar,is_private,password_hash,owner_id,description,theme) VALUES(?,?,?,?,?,?,?,?)').run(slug, f.name, f.avatar, f.isPrivate, f.hash, me, f.description, f.theme);
  const g = db.prepare('SELECT * FROM groups WHERE id=?').get(Number(i.lastInsertRowid));
  res.status(201).json({ group: groupShape(g, me, {}), link: '/app.html?g=' + slug });
});
router.put('/groups/:id', (req, res) => {
  const g = ownGroup(req.user.id, parseInt(req.params.id)), f = groupFields(req.body, g);
  db.prepare('UPDATE groups SET name=?, avatar=?, is_private=?, password_hash=?, description=?, theme=? WHERE id=?').run(f.name, f.avatar, f.isPrivate, f.hash, f.description, f.theme, g.id);
  req.app.get('rt').groupChanged(g.id, !!req.body.password || !f.isPrivate);
  res.json({ group: groupShape(db.prepare('SELECT * FROM groups WHERE id=?').get(g.id), req.user.id, req.app.get('rt').groupCounts()) });
});
// Owner: people banned from the group, and unban.
router.get('/groups/:id/bans', (req, res) => {
  const g = ownGroup(req.user.id, parseInt(req.params.id));
  const rows = db.prepare('SELECT b.user_id, b.created_at, b.until FROM group_bans b JOIN users u ON u.id=b.user_id WHERE b.group_id=? AND u.deleted=0 ORDER BY b.created_at DESC LIMIT 200').all(g.id);
  res.json({ bans: rows.map((r) => ({ ...publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(r.user_id)), bannedAt: r.created_at, until: r.until })) });
});
router.delete('/groups/:id/bans/:uid', (req, res) => {
  const g = ownGroup(req.user.id, parseInt(req.params.id));
  db.prepare('DELETE FROM group_bans WHERE group_id=? AND user_id=?').run(g.id, parseInt(req.params.uid)); res.json({ ok: true });
});
router.delete('/groups/:id', (req, res) => { deleteGroup(req.app.get('rt'), ownGroup(req.user.id, parseInt(req.params.id))); res.json({ ok: true }); });

// ---- user profiles + friends ----
// relation of me to other: 'self' | 'friends' | 'sent' (I asked) | 'received' (they asked) | 'none'
function relation(me, other) {
  if (me === other) return 'self';
  const r = db.prepare('SELECT user_id, status FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)').get(me, other, other, me);
  if (!r) return 'none';
  if (r.status === 'accepted') return 'friends';
  return r.user_id === me ? 'sent' : 'received';
}
function removeFriendRows(a, b) { db.prepare('DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)').run(a, b, b, a); }
// A profile others may see: not deleted, not banned, and nobody blocked anybody (I can still open someone I blocked, to unblock).
function visibleUser(me, id) {
  const u = getUser(id);
  if (!u || u.deleted || u.banned || u.role !== 'user' && u.id !== me) throw httpErr(404, 'This profile is not available');
  if (db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?').get(id, me)) throw httpErr(404, 'This profile is not available');
  return u;
}
const friendIds = (me) => db.prepare(`SELECT CASE WHEN user_id=? THEN friend_id ELSE user_id END id FROM friends
  WHERE status='accepted' AND (user_id=? OR friend_id=?)`).all(me, me, me).map((r) => r.id);

// ---- Find people (Friends page): many users share a name, so the tag (#4209) picks the exact person ----
// q: "shiva" (name), "shiva#4209" / "shiva #42" (name + tag), "#4209" or "4209" (tag). Best matches first:
// friends, online, mutual friends, exact name, same country, same language, then A–Z.
const searchLimiter = rateLimit({ windowMs: 60e3, limit: 60, message: { error: 'Searching too fast. Please wait a moment.' }, keyGenerator: (req) => 'u' + req.user.id, validate: false });
router.get('/users/search', searchLimiter, (req, res) => {
  const me = req.user.id, rt = req.app.get('rt');
  const q = clean(req.query.q, 30).replace(/^@/, '').trim();
  const offset = Math.max(0, Math.min(200, parseInt(req.query.offset) || 0)), PAGE_SIZE = 20;
  const like = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);
  let where, args;
  const withTag = q.match(/^(.*?)\s*#\s*(\d{1,4})$/);
  if (withTag) { where = "display_name LIKE ? ESCAPE '\\' AND tag LIKE ?"; args = [like(withTag[1].trim()) + '%', withTag[2] + '%']; }
  else if (/^\d{4}$/.test(q)) { where = "(tag = ? OR display_name LIKE ? ESCAPE '\\')"; args = [q, '%' + like(q) + '%']; }
  else if ([...q].length >= 2) { where = "display_name LIKE ? ESCAPE '\\'"; args = ['%' + like(q) + '%']; }
  else return res.json({ users: [], more: false });
  const rows = db.prepare(`SELECT * FROM users WHERE ${where} AND id != ? AND deleted = 0 AND banned = 0 AND role = 'user'
    AND id NOT IN (SELECT blocked_id FROM blocks WHERE user_id = ?) AND id NOT IN (SELECT user_id FROM blocks WHERE blocked_id = ?) LIMIT 400`).all(...args, me, me, me);
  const mine = new Set(friendIds(me)), meU = req.user, online = new Set(rt.onlineIds());
  const pend = new Map(db.prepare("SELECT user_id, friend_id FROM friends WHERE status='pending' AND (user_id=? OR friend_id=?)").all(me, me)
    .map((r) => (r.user_id === me ? [r.friend_id, 'sent'] : [r.user_id, 'received'])));
  // mutual friends: one query over my friends' friendships
  const mutual = new Map();
  if (mine.size) {
    const list = [...mine].join(',');
    for (const r of db.prepare(`SELECT user_id a, friend_id b FROM friends WHERE status='accepted' AND (user_id IN (${list}) OR friend_id IN (${list}))`).all()) {
      for (const [x, y] of [[r.a, r.b], [r.b, r.a]]) if (mine.has(x) && y !== me) mutual.set(y, (mutual.get(y) || 0) + 1);
    }
  }
  const nameQ = (withTag ? withTag[1] : q).trim().toLowerCase();
  const scored = rows.map((u) => ({ u, friend: mine.has(u.id) ? 1 : 0, on: online.has(u.id) ? 1 : 0, mu: mutual.get(u.id) || 0,
    exact: u.display_name.toLowerCase() === nameQ ? 1 : 0, cc: meU.country && u.country === meU.country ? 1 : 0, lang: meU.language && u.language === meU.language ? 1 : 0 }));
  scored.sort((a, b) => b.friend - a.friend || b.on - a.on || b.mu - a.mu || b.exact - a.exact || b.cc - a.cc || b.lang - a.lang
    || a.u.display_name.localeCompare(b.u.display_name, undefined, { sensitivity: 'base' }) || String(a.u.tag).localeCompare(String(b.u.tag)));
  const page = scored.slice(offset, offset + PAGE_SIZE).map((s) => ({ ...publicUser(s.u), online: !!s.on, lastSeen: s.u.last_seen || null,
    mutual: s.mu, relation: s.friend ? 'friends' : pend.get(s.u.id) || 'none' }));
  res.json({ users: page, more: scored.length > offset + PAGE_SIZE });
});

router.get('/users/:id', (req, res) => {
  const me = req.user.id, u = visibleUser(me, parseInt(req.params.id));
  const rt = req.app.get('rt');
  res.json({ user: { ...publicUser(u), joined: u.created_at, online: rt.onlineIds().includes(u.id) }, relation: relation(me, u.id),
    blocked: !!db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND blocked_id=?').get(me, u.id), friends: friendIds(u.id).length });
});
router.get('/friends', (req, res) => {
  const me = req.user.id, live = (u) => u && !u.deleted && !u.banned;
  const requests = db.prepare("SELECT user_id id FROM friends WHERE friend_id=? AND status='pending' ORDER BY created_at DESC").all(me).map((r) => getUser(r.id)).filter(live).map(publicUser);
  const sent = db.prepare("SELECT friend_id id FROM friends WHERE user_id=? AND status='pending'").all(me).map((r) => r.id);
  res.json({ friends: friendIds(me).map(getUser).filter(live).map(publicUser), requests, sent });
});
// Send a request; if they already asked me, this accepts it.
router.post('/friends/:id', (req, res) => {
  const me = req.user.id, id = parseInt(req.params.id); if (id === me) throw httpErr(400, 'That is you');
  visibleUser(me, id);
  if (isBlockedEitherWay(me, id)) throw httpErr(400, 'Unblock this person first');
  const rel = relation(me, id);
  if (rel === 'received') db.prepare("UPDATE friends SET status='accepted' WHERE user_id=? AND friend_id=?").run(id, me);
  else if (rel === 'none') {
    const pending = db.prepare("SELECT COUNT(*) n FROM friends WHERE user_id=? AND status='pending'").get(me).n;
    if (pending >= 100) throw httpErr(429, 'Too many pending friend requests');
    db.prepare("INSERT INTO friends(user_id,friend_id,status) VALUES(?,?,'pending')").run(me, id);
  }
  req.app.get('rt').notify(id, 'friends:changed', {});
  res.json({ ok: true, relation: relation(me, id) });
});
// Cancel my request, decline theirs, or unfriend.
router.delete('/friends/:id', (req, res) => {
  const me = req.user.id, id = parseInt(req.params.id);
  removeFriendRows(me, id); req.app.get('rt').notify(id, 'friends:changed', {});
  res.json({ ok: true, relation: 'none' });
});

module.exports = router;
