const router = require('express').Router();
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { auth } = require('../middleware');
const { httpErr, clean, istDate, getUser, publicUser, selfUser, addWallet, addPoints, getSettings, fileReport, level, isBlockedEitherWay } = require('../lib');
const { profileFields } = require('./auth');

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
    livePaymentsBlocked: true });
});

router.use(auth);
const postLimiter = rateLimit({ windowMs: 60e3, limit: 6, message: { error: 'You are posting too fast. Please wait a minute.' }, keyGenerator: (req) => 'u' + req.user.id, validate: false });

router.get('/me', (req, res) => res.json({ user: selfUser(getUser(req.user.id)) }));
router.put('/me', (req, res) => {
  const f = profileFields({ ...req.body, adult: undefined });
  const avatar = clean(req.body.avatar, 8) || req.user.avatar;
  db.prepare('UPDATE users SET display_name=?, age=?, gender=?, avatar=? WHERE id=?').run(f.displayName, f.age, f.gender, avatar, req.user.id);
  res.json({ user: selfUser(getUser(req.user.id)) });
});
router.delete('/me', (req, res) => {
  const u = req.user;
  if (!u.is_guest && !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) throw httpErr(400, 'Enter your password to delete the account');
  db.transaction(() => {
    db.prepare(`UPDATE users SET deleted=1, deleted_at=datetime('now'), email=NULL, password_hash=NULL, display_name='Deleted user',
      avatar='👤', age=NULL, gender='hidden', ref_code=NULL, referred_by=NULL, ref_paid=0 WHERE id=?`).run(u.id);
    db.prepare('UPDATE posts SET hidden=1 WHERE user_id=?').run(u.id);
    db.prepare('DELETE FROM group_messages WHERE user_id=?').run(u.id);
    db.prepare('DELETE FROM blocks WHERE user_id=? OR blocked_id=?').run(u.id, u.id);
    db.prepare("UPDATE reports SET evidence=NULL, evidence_deleted_at=datetime('now') WHERE reporter_id=? OR target_id=?").run(u.id, u.id);
  })();
  req.app.get('rt').kick(u.id, 'Account deleted');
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
  req.app.get('rt').afterBlock(req.user.id, id);
  res.json({ ok: true });
});
router.delete('/blocks/:id', (req, res) => { db.prepare('DELETE FROM blocks WHERE user_id=? AND blocked_id=?').run(req.user.id, parseInt(req.params.id)); res.json({ ok: true }); });
router.post('/report', (req, res) => {
  const source = ['post', 'live', 'group', 'chat'].includes(req.body.source) ? req.body.source : 'chat';
  res.status(201).json(fileReport(req.user.id, parseInt(req.body.targetId), source, req.body.reason, req.body.context));
});
router.get('/notifications', (req, res) => res.json(db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 5').all()));
router.get('/lives', (req, res) => res.json(req.app.get('rt').listLives(req.user.id)));

module.exports = router;
