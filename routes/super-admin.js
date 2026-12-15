const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db');
const { auth, superadminOnly } = require('../middleware');
const { clean, httpErr, newCode, DEFAULTS } = require('../lib');
const { purgeApplicationData } = require('../lib/data-management');
const { listDevices } = require('../lib/devices');

router.use(auth, superadminOnly);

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

// Devices with their accounts and IP addresses (Super Admin only).
router.get('/devices', (req, res) => res.json(listDevices({ q: req.query.q, includeIp: true })));

router.post('/purge', (req, res) => {
  if (req.body.confirmation !== 'PURGE ALL DATA') throw httpErr(400, 'Type PURGE ALL DATA to confirm');
  if (!bcrypt.compareSync(String(req.body.password || ''), req.user.password_hash || '')) throw httpErr(400, 'Super Admin password is incorrect');
  purgeApplicationData(db, req.user.id);
  const rt = req.app.get('rt');
  for (const id of rt.onlineIds()) if (id !== req.user.id) rt.kick(id, 'The community was reset by a Super Admin');
  res.json({ ok: true, settingsReset: Object.keys(DEFAULTS).length });
});

module.exports = router;
