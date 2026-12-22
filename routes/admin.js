const router = require('express').Router();
const db = require('../db');
const { UNTIL_SQL, BAN_HOURS } = require('../lib/bans');
const { auth, adminOnly } = require('../middleware');
const { httpErr, clean, getUser, addWallet, getSettings, setSetting, DEFAULTS } = require('../lib');
const { listDevices } = require('../lib/devices');
router.use(auth, adminOnly);
const log = (adminId, action, detail) => db.prepare('INSERT INTO admin_logs(admin_id,action,detail) VALUES(?,?,?)').run(adminId, action, String(detail).slice(0, 500));
const one = (sql, ...a) => db.prepare(sql).get(...a).v;

router.get('/stats', (req, res) => {
  const rt = req.app.get('rt');
  res.json({ users: one("SELECT COUNT(*) v FROM users WHERE deleted=0 AND role='user'"), guests: one('SELECT COUNT(*) v FROM users WHERE is_guest=1 AND deleted=0'),
    banned: one('SELECT COUNT(*) v FROM users WHERE banned=1'), online: rt.onlineCount(), lives: rt.listLives().length,
    openReports: one("SELECT COUNT(*) v FROM reports WHERE status='open'"), paymentsPaid: one("SELECT COUNT(*) v FROM payments WHERE status='paid'"),
    revenue: one("SELECT COALESCE(SUM(amount),0) v FROM payments WHERE status='paid'"), posts: one('SELECT COUNT(*) v FROM posts WHERE hidden=0'),
    newToday: one("SELECT COUNT(*) v FROM users WHERE date(created_at)=date('now')") });
});
router.get('/users', (req, res) => {
  const q = `%${clean(req.query.q, 40)}%`;
  res.json(db.prepare(`SELECT id,display_name,tag,email,is_guest,age,gender,role,banned,ban_reason,ban_until,diamonds_paid,diamonds_bonus,points,created_at FROM users
    WHERE deleted=0 AND role!='superadmin' AND (display_name LIKE ? OR email LIKE ? OR CAST(id AS TEXT)=?) ORDER BY id DESC LIMIT 100`).all(q, q, clean(req.query.q, 40)));
});
function setBan(req, id, ban, reason) {
  const u = getUser(id);
  if (!u) throw httpErr(404, 'User not found');
  if (u.role === 'admin' || u.role === 'superadmin') throw httpErr(400, 'Cannot ban an administrator');
  db.prepare(`UPDATE users SET banned=?, ban_reason=?, ban_until=${ban ? UNTIL_SQL : 'NULL'} WHERE id=?`).run(ban ? 1 : 0, ban ? reason : null, id); // 12 hours, then it opens by itself
  if (ban) req.app.get('rt').kick(id, `Your account was suspended for ${BAN_HOURS} hours`);
  log(req.user.id, ban ? 'ban' : 'unban', `user ${id}: ${reason || ''}`);
}
router.post('/users/:id/ban', (req, res) => {
  const ban = req.body.ban !== false, reason = clean(req.body.reason, 200);
  if (ban && reason.length < 3) throw httpErr(400, 'Please give a reason for the ban');
  setBan(req, parseInt(req.params.id), ban, reason); res.json({ ok: true });
});
router.post('/users/:id/wallet', (req, res) => {
  const id = parseInt(req.params.id), paid = parseInt(req.body.paid) || 0, bonus = parseInt(req.body.bonus) || 0, reason = clean(req.body.reason, 200);
  const target = getUser(id);
  if (!target || target.deleted || target.role === 'superadmin') throw httpErr(404, 'User not found');
  if (reason.length < 5) throw httpErr(400, 'A verified reason (5+ characters) is required');
  if (!paid && !bonus) throw httpErr(400, 'Enter a diamond amount');
  if (Math.abs(paid) > 100000 || Math.abs(bonus) > 100000) throw httpErr(400, 'Amount too large');
  const u = getUser(id);
  if (u.diamonds_paid + paid < 0 || u.diamonds_bonus + bonus < 0) throw httpErr(400, 'Balance cannot go below zero');
  addWallet(id, { paid, bonus }, 'admin', 'Admin: ' + reason);
  log(req.user.id, 'wallet', `user ${id} paid ${paid} bonus ${bonus}: ${reason}`);
  res.json({ ok: true });
});
router.get('/payments', (req, res) => res.json(db.prepare(`SELECT p.*, u.display_name FROM payments p JOIN users u ON u.id=p.user_id ORDER BY p.id DESC LIMIT 100`).all()));
router.get('/reports', (req, res) => res.json(db.prepare(`SELECT r.*, a.display_name reporter_name, t.display_name target_name, t.banned target_banned, t.ban_until target_ban_until FROM reports r
  JOIN users a ON a.id=r.reporter_id JOIN users t ON t.id=r.target_id ORDER BY (r.status='open') DESC, r.id DESC LIMIT 100`).all()));
router.post('/reports/:id/resolve', (req, res) => {
  const r = db.prepare('SELECT * FROM reports WHERE id=?').get(parseInt(req.params.id));
  if (!r) throw httpErr(404, 'Report not found');
  const action = ['dismiss', 'warn', 'ban'].includes(req.body.action) ? req.body.action : null;
  if (!action) throw httpErr(400, 'Choose dismiss, warn or ban');
  if (action === 'ban') setBan(req, r.target_id, true, 'Community guideline violation (report #' + r.id + ')');
  db.prepare("UPDATE reports SET status='resolved', action=? WHERE id=?").run(action, r.id);
  log(req.user.id, 'report', `#${r.id} ${action}`); res.json({ ok: true });
});
router.get('/lives', (req, res) => res.json(req.app.get('rt').listLives()));
router.post('/lives/:id/stop', (req, res) => { req.app.get('rt').stopLive(parseInt(req.params.id), 'Stopped by admin'); log(req.user.id, 'live-stop', req.params.id); res.json({ ok: true }); });
router.get('/settings', (req, res) => res.json(getSettings()));
router.put('/settings', (req, res) => {
  const b = req.body, n = (k, min, max) => { if (b[k] === undefined) return; const v = parseInt(b[k]); if (!(v >= min && v <= max)) throw httpErr(400, `${k} must be ${min}-${max}`); setSetting(k, v); };
  n('free_connections', 0, 1000); n('text_cost', 0, 0); n('video_cost', 0, 0); n('free_video_seconds', 10, 3600); n('group_max', 2, 500);
  n('live_max_viewers', 1, 20); n('daily_bonus_cap', 0, 10000); n('referral_reward', 0, 10000); n('referral_max', 0, 1000);
  if (b.packs) {
    if (!Array.isArray(b.packs) || b.packs.length < 1 || b.packs.length > 8 || b.packs.some((p) => !(p.price >= 1 && p.diamonds >= 1) || !/^[a-z0-9]{2,12}$/.test(p.id))) throw httpErr(400, 'Invalid packs');
    setSetting('packs', b.packs.map((p) => ({ id: p.id, name: clean(p.name, 20), price: parseInt(p.price), diamonds: parseInt(p.diamonds) })));
  }
  if (b.daily_rewards) { if (!Array.isArray(b.daily_rewards) || b.daily_rewards.length !== 7 || b.daily_rewards.some((x) => !(x >= 0 && x <= 10000))) throw httpErr(400, 'Need 7 reward values'); setSetting('daily_rewards', b.daily_rewards.map(Number)); }
  log(req.user.id, 'settings', JSON.stringify(b)); res.json(getSettings());
});
router.post('/notify', (req, res) => {
  const title = clean(req.body.title, 60), body = clean(req.body.body, 300);
  if (title.length < 3 || body.length < 3) throw httpErr(400, 'Enter a title and message');
  db.prepare('INSERT INTO notifications(title,body) VALUES(?,?)').run(title, body);
  req.app.get('rt').broadcast('notice', { title, body }); log(req.user.id, 'notify', title); res.json({ ok: true });
});
// Devices with the accounts used on them. IP addresses only for the Super Admin, never for normal admins.
router.get('/devices', (req, res) => res.json(listDevices({ q: req.query.q, includeIp: req.user.role === 'superadmin' })));
router.get('/logs', (req, res) => res.json(db.prepare('SELECT l.*, u.display_name FROM admin_logs l JOIN users u ON u.id=l.admin_id ORDER BY l.id DESC LIMIT 50').all()));
module.exports = router;
