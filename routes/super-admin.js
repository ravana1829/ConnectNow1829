const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db');
const { auth, superadminOnly } = require('../middleware');
const { clean, httpErr, newCode, DEFAULTS } = require('../lib');
const { purgeApplicationData } = require('../lib/data-management');
const { listDevices } = require('../lib/devices');
const { deleteGroup, deleteAccount } = require('../lib/accounts');
const { UNTIL_SQL, BAN_HOURS } = require('../lib/bans');

router.use(auth, superadminOnly);
const log = (adminId, action, detail) => db.prepare('INSERT INTO admin_logs(admin_id,action,detail) VALUES(?,?,?)').run(adminId, action, String(detail).slice(0, 500));

router.get('/admins', (req, res) => {
  res.json(db.prepare(`SELECT id,display_name,email,created_at,last_seen FROM users
    WHERE role='admin' AND deleted=0 ORDER BY id`).all());
});

router.post('/admins', (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const password = String(req.body.password || '');
  const displayName = clean(req.body.displayName, 20) || 'Admin';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw httpErr(400, 'Enter a valid email address');
  if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw httpErr(400, 'Password needs 10+ characters with letters and numbers');
  }
  if (!/^[\p{L}\p{N} _.-]{3,20}$/u.test(displayName) || displayName.includes('@')) {
    throw httpErr(400, 'Display name must be 3-20 letters/numbers (no email or @)');
  }
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw httpErr(409, 'That email is already in use');
  let tag;
  do { tag = String(1000 + crypto.randomInt(9000)); }
  while (db.prepare('SELECT 1 FROM users WHERE display_name=? AND tag=?').get(displayName, tag));
  const result = db.prepare(`INSERT INTO users(uid,email,password_hash,is_guest,display_name,tag,age,avatar,role,ref_code)
    VALUES(?,?,?,0,?,?,30,'✦','admin',?)`).run(crypto.randomUUID(), email, bcrypt.hashSync(password, 10), displayName, tag, newCode(8));
  db.prepare('INSERT INTO admin_logs(admin_id,action,detail) VALUES(?,?,?)').run(req.user.id, 'admin-create', `admin ${result.lastInsertRowid} (${email})`);
  res.status(201).json({ id: Number(result.lastInsertRowid), email, displayName });
});

router.delete('/admins/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id < 1) throw httpErr(400, 'Invalid admin ID');
  const admin = db.prepare("SELECT id,email FROM users WHERE id=? AND role='admin' AND deleted=0").get(id);
  if (!admin) throw httpErr(404, 'Admin account not found');
  db.transaction(() => {
    db.prepare('DELETE FROM admin_logs WHERE admin_id=?').run(id);
    db.prepare('DELETE FROM users WHERE id=? AND role=\'admin\'').run(id);
    db.prepare('INSERT INTO admin_logs(admin_id,action,detail) VALUES(?,?,?)').run(req.user.id, 'admin-delete', `admin ${id} (${admin.email})`);
  })();
  res.json({ ok: true });
});

// A new password for a normal admin (they use it at their next login).
router.post('/admins/:id/password', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const password = String(req.body.password || '');
  if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) throw httpErr(400, 'Password needs 10+ characters with letters and numbers');
  const admin = db.prepare("SELECT id,email FROM users WHERE id=? AND role='admin' AND deleted=0").get(id);
  if (!admin) throw httpErr(404, 'Admin account not found');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password, 10), id);
  log(req.user.id, 'admin-password', `admin ${id} (${admin.email})`);
  res.json({ ok: true });
});

// Devices with their accounts and IP addresses (Super Admin only).
router.get('/devices', (req, res) => res.json(listDevices({ q: req.query.q, includeIp: true })));

// One user in full: profile, wallet, devices and the IP address of every recent login.
router.get('/users/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const u = db.prepare(`SELECT id,display_name,tag,email,is_guest,age,gender,country,language,role,banned,ban_reason,ban_until,deleted,diamonds_paid,diamonds_bonus,points,
    google_sub IS NOT NULL gmail,created_at,last_seen FROM users WHERE id=? AND role!='superadmin'`).get(id);
  if (!u) throw httpErr(404, 'User not found');
  res.json({ user: u,
    logins: db.prepare('SELECT device_id,ip,method,created_at FROM login_events WHERE user_id=? ORDER BY id DESC LIMIT 30').all(id),
    groups: db.prepare('SELECT id,name,avatar,is_private,banned,created_at FROM groups WHERE owner_id=? ORDER BY id').all(id),
    lives: db.prepare('SELECT id,title,started_at,ended_at,seconds,peak_viewers,total_viewers,gifts,end_reason FROM live_sessions WHERE host_id=? ORDER BY id DESC LIMIT 20').all(id),
    reports: db.prepare("SELECT COUNT(*) n FROM reports WHERE target_id=?").get(id).n });
});

// Delete a user's account for good (personal data removed; they are logged out at once).
router.delete('/users/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  const reason = clean(req.body && req.body.reason, 200);
  if (reason.length < 3) throw httpErr(400, 'Please give a reason');
  const u = db.prepare('SELECT id,display_name,tag,role,deleted FROM users WHERE id=?').get(id);
  if (!u || u.deleted) throw httpErr(404, 'User not found');
  if (u.role !== 'user') throw httpErr(400, 'Admins are removed from the Admin accounts page');
  deleteAccount(req.app.get('rt'), id, 'Your account was deleted by the ConnectNow team');
  log(req.user.id, 'user-delete', `user ${id} (${u.display_name}#${u.tag}): ${reason}`);
  res.json({ ok: true });
});

// Community groups: every group with its owner and how many people are in it right now.
// Live tracking for the dashboard (the page asks every 5 seconds): what is happening right now, every community group,
// and the latest things that happened on the site. Random chat and video messages are never shown, only counts.
router.get('/live', (req, res) => {
  const rt = req.app.get('rt'), counts = rt.groupCounts();
  const groups = db.prepare(`SELECT g.id,g.name,g.avatar,g.is_private,g.banned,g.created_at,u.display_name owner_name,
    (SELECT COUNT(*) FROM group_messages m WHERE m.group_id=g.id) messages, (SELECT MAX(created_at) FROM group_messages m WHERE m.group_id=g.id) last_msg
    FROM groups g LEFT JOIN users u ON u.id=g.owner_id`).all().map((g) => ({ ...g, online: counts[g.id] || 0 }));
  const main = db.prepare('SELECT COUNT(*) messages, MAX(created_at) last_msg FROM group_messages WHERE group_id IS NULL').get();
  groups.push({ id: 0, name: 'Public Group', avatar: '🌐', main: true, is_private: 0, banned: 0, online: counts[0] || 0, ...main });
  groups.sort((a, b) => b.online - a.online || String(b.last_msg || '').localeCompare(String(a.last_msg || '')) || b.id - a.id);
  const N = 15, feed = [
    ...db.prepare("SELECT 'signup' k, id uid, display_name name, created_at t, CASE WHEN is_guest=1 THEN 'as a guest' ELSE '' END d FROM users WHERE role='user' ORDER BY id DESC LIMIT ?").all(N),
    ...db.prepare("SELECT 'login' k, e.user_id uid, u.display_name name, e.created_at t, e.method d FROM login_events e LEFT JOIN users u ON u.id=e.user_id ORDER BY e.id DESC LIMIT ?").all(N),
    ...db.prepare("SELECT 'live' k, l.host_id uid, u.display_name name, l.started_at t, l.title d FROM live_sessions l LEFT JOIN users u ON u.id=l.host_id ORDER BY l.id DESC LIMIT ?").all(N),
    ...db.prepare("SELECT 'liveend' k, l.host_id uid, u.display_name name, l.ended_at t, l.end_reason d FROM live_sessions l LEFT JOIN users u ON u.id=l.host_id WHERE l.ended_at IS NOT NULL ORDER BY l.ended_at DESC LIMIT ?").all(N),
    ...db.prepare("SELECT 'group' k, g.owner_id uid, u.display_name name, g.created_at t, g.name d, g.id gid FROM groups g LEFT JOIN users u ON u.id=g.owner_id ORDER BY g.id DESC LIMIT ?").all(N),
    ...db.prepare("SELECT 'report' k, r.target_id uid, u.display_name name, r.created_at t, r.reason d FROM reports r LEFT JOIN users u ON u.id=r.target_id ORDER BY r.id DESC LIMIT ?").all(N),
    ...db.prepare("SELECT 'admin' k, a.admin_id uid, u.display_name name, a.created_at t, a.action || ': ' || COALESCE(a.detail,'') d FROM admin_logs a LEFT JOIN users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT ?").all(N),
  ].filter((x) => x.t).sort((a, b) => String(b.t).localeCompare(String(a.t))).slice(0, 25);
  res.json({ now: rt.liveTrack(), lives: rt.listLives().map(({ thumb, ...l }) => l), groups: groups.slice(0, 100), groupTotal: groups.length - 1, feed });
});

router.get('/groups', (req, res) => {
  const counts = req.app.get('rt').groupCounts();
  const q = `%${clean(req.query.q, 40)}%`;
  const rows = db.prepare(`SELECT g.id,g.name,g.avatar,g.is_private,g.slug,g.created_at,g.owner_id,g.banned,g.ban_reason,g.ban_until,u.display_name owner_name,u.tag owner_tag,
    (SELECT COUNT(*) FROM group_messages m WHERE m.group_id=g.id) messages, (SELECT COUNT(*) FROM group_bans b WHERE b.group_id=g.id) bans
    FROM groups g LEFT JOIN users u ON u.id=g.owner_id WHERE g.name LIKE ? OR u.display_name LIKE ? OR CAST(g.id AS TEXT)=? ORDER BY g.id DESC LIMIT 200`).all(q, q, clean(req.query.q, 40));
  res.json({ main: counts[0] || 0, groups: rows.map((g) => ({ ...g, online: counts[g.id] || 0 })) });
});
// One group in full (0 = the Public Group): details, who is in it now, banned people and the latest messages
// (public and private groups alike).
const groupOr404 = (id) => { const g = db.prepare('SELECT * FROM groups WHERE id=?').get(id); if (!g) throw httpErr(404, 'Group not found'); return g; };
router.get('/groups/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10) || 0, rt = req.app.get('rt');
  const g = id ? groupOr404(id) : null;
  const owner = g ? db.prepare('SELECT id,display_name,tag FROM users WHERE id=?').get(g.owner_id) : null;
  const messages = db.prepare(`SELECT m.id,m.text,m.media,m.created_at,m.user_id,u.display_name,u.tag FROM group_messages m LEFT JOIN users u ON u.id=m.user_id
    WHERE m.group_id IS ? ORDER BY m.id DESC LIMIT 100`).all(id || null).reverse();
  res.json({
    group: g ? { id: g.id, name: g.name, avatar: g.avatar, private: !!g.is_private, description: g.description || '', theme: g.theme || 'default', slug: g.slug,
      created_at: g.created_at, banned: !!g.banned, ban_reason: g.ban_reason || '', ban_until: g.ban_until, owner } : { id: 0, name: 'Public Group', avatar: '🌐', private: false, main: true, description: 'Everyone starts here' },
    members: rt.groupMemberList(id),
    bans: g ? db.prepare('SELECT b.user_id id,b.created_at,b.until,u.display_name,u.tag FROM group_bans b LEFT JOIN users u ON u.id=b.user_id WHERE b.group_id=? ORDER BY b.created_at DESC').all(g.id) : [],
    messages: messages.map((m) => ({ ...m, media: m.media ? (() => { try { return JSON.parse(m.media); } catch { return null; } })() : null })),
    total: db.prepare('SELECT COUNT(*) n FROM group_messages WHERE group_id IS ?').get(id || null).n,
  });
});
// Edit a group: name, description, public / private (a private group needs a password).
router.put('/groups/:id', (req, res) => {
  const g = groupOr404(Number.parseInt(req.params.id, 10));
  const name = clean(req.body.name, 30); if (name.length < 3) throw httpErr(400, 'Group name needs 3–30 characters');
  const description = clean(req.body.description, 150), isPrivate = !!req.body.isPrivate, password = String(req.body.password || '');
  let hash = g.is_private ? g.password_hash : null;
  if (isPrivate) { if (password) { if (password.length < 4 || password.length > 30) throw httpErr(400, 'Password needs 4–30 characters'); hash = bcrypt.hashSync(password, 10); } if (!hash) throw httpErr(400, 'Set a password for the private group'); } else hash = null;
  db.prepare('UPDATE groups SET name=?, description=?, is_private=?, password_hash=? WHERE id=?').run(name, description, isPrivate ? 1 : 0, hash, g.id);
  req.app.get('rt').groupChanged(g.id, isPrivate && (!g.is_private || !!password));
  log(req.user.id, 'group-edit', `group ${g.id}: ${g.name} -> ${name}${isPrivate ? ' (private)' : ''}`);
  res.json({ ok: true });
});
// Ban a whole group (everyone is sent out, nobody can enter, it is hidden from the list) or unban it.
router.post('/groups/:id/ban', (req, res) => {
  const g = groupOr404(Number.parseInt(req.params.id, 10)), ban = req.body.ban !== false, reason = clean(req.body.reason, 200);
  if (ban && reason.length < 3) throw httpErr(400, 'Please give a reason for the ban');
  db.prepare(`UPDATE groups SET banned=?, ban_reason=?, ban_until=${ban ? UNTIL_SQL : 'NULL'} WHERE id=?`).run(ban ? 1 : 0, ban ? reason : null, g.id); // 12 hours
  if (ban) req.app.get('rt').closeGroup(g.id, `This group was banned by the ConnectNow team for ${BAN_HOURS} hours`);
  log(req.user.id, ban ? 'group-ban' : 'group-unban', `group ${g.id} (${g.name})${ban ? ': ' + reason : ''}`);
  res.json({ ok: true });
});
// Send one person out of a group (0 = Public Group too); ban: they cannot come back to that group.
router.post('/groups/:id/kick', (req, res) => {
  const id = Number.parseInt(req.params.id, 10) || 0, userId = Number.parseInt(req.body.userId, 10);
  const g = id ? groupOr404(id) : null;
  if (req.body.ban && g) db.prepare(`INSERT INTO group_bans(group_id,user_id,until) VALUES(?,?,${UNTIL_SQL}) ON CONFLICT(group_id,user_id) DO UPDATE SET until=excluded.until`).run(g.id, userId);
  const out = req.app.get('rt').kickFromGroup(id, userId, `The ConnectNow team ${req.body.ban ? `banned you for ${BAN_HOURS} hours from` : 'removed you from'} ${g ? g.name : 'the Public Group'}`);
  log(req.user.id, req.body.ban ? 'group-user-ban' : 'group-kick', `user ${userId} from group ${id}`);
  res.json({ ok: true, wasInside: out });
});
router.delete('/groups/:id/bans/:uid', (req, res) => {
  const g = groupOr404(Number.parseInt(req.params.id, 10));
  db.prepare('DELETE FROM group_bans WHERE group_id=? AND user_id=?').run(g.id, Number.parseInt(req.params.uid, 10));
  log(req.user.id, 'group-user-unban', `user ${req.params.uid} in group ${g.id}`);
  res.json({ ok: true });
});
router.delete('/groups/:id/messages/:mid', (req, res) => {
  const m = db.prepare('SELECT id,user_id,group_id,text FROM group_messages WHERE id=?').get(Number.parseInt(req.params.mid, 10));
  if (!m || (m.group_id || 0) !== (Number.parseInt(req.params.id, 10) || 0)) throw httpErr(404, 'Message not found');
  db.prepare('DELETE FROM group_messages WHERE id=?').run(m.id);
  log(req.user.id, 'group-msg-delete', `message ${m.id} by user ${m.user_id} in group ${m.group_id || 0}: ${m.text}`);
  res.json({ ok: true });
});

// Public Live history: every live that ended, newest first, with a short summary.
router.get('/lives/history', (req, res) => {
  const q = clean(req.query.q, 40), like = `%${q}%`;
  const rows = db.prepare(`SELECT s.*, u.display_name, u.tag FROM live_sessions s LEFT JOIN users u ON u.id=s.host_id
    WHERE s.ended_at IS NOT NULL AND (?='' OR u.display_name LIKE ? OR CAST(s.host_id AS TEXT)=? OR s.title LIKE ? OR date(s.started_at)=?)
    ORDER BY s.id DESC LIMIT 200`).all(q, like, q, like, q);
  const today = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(seconds),0) secs, COALESCE(MAX(peak_viewers),0) peak, COALESCE(SUM(gifts),0) gifts FROM live_sessions WHERE date(started_at)=date('now')").get();
  const top = db.prepare(`SELECT s.host_id, u.display_name, u.tag, COUNT(*) lives, SUM(s.seconds) secs FROM live_sessions s LEFT JOIN users u ON u.id=s.host_id
    WHERE s.started_at >= datetime('now','-30 days') GROUP BY s.host_id ORDER BY secs DESC LIMIT 5`).all();
  res.json({ rows, today, top, total: db.prepare('SELECT COUNT(*) n FROM live_sessions').get().n });
});

router.delete('/groups/:id', (req, res) => {
  const g = db.prepare('SELECT * FROM groups WHERE id=?').get(Number.parseInt(req.params.id, 10));
  if (!g) throw httpErr(404, 'Group not found');
  deleteGroup(req.app.get('rt'), g);
  log(req.user.id, 'group-delete', `group ${g.id} (${g.name}) of user ${g.owner_id}`);
  res.json({ ok: true });
});

router.post('/purge', (req, res) => {
  if (req.body.confirmation !== 'PURGE ALL DATA') throw httpErr(400, 'Type PURGE ALL DATA to confirm');
  if (!bcrypt.compareSync(String(req.body.password || ''), req.user.password_hash || '')) throw httpErr(400, 'Super Admin password is incorrect');
  purgeApplicationData(db, req.user.id);
  const rt = req.app.get('rt');
  for (const id of rt.onlineIds()) if (id !== req.user.id) rt.kick(id, 'The community was reset by a Super Admin');
  res.json({ ok: true, settingsReset: Object.keys(DEFAULTS).length });
});

module.exports = router;
