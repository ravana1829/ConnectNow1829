require('dotenv').config({ quiet: true });
const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('\n❌ JWT_SECRET missing/short. Copy .env.example to .env and set a long random JWT_SECRET.\n'); process.exit(1);
}
const db = require('./db');
const lib = require('./lib');

// The login in .env / Render "Environment" is the one that works: on every start the account with that email gets
// that password (it is created if missing). Changing the email or password there and restarting is enough.
const syncStaff = (email, password, role) => {
  const u = db.prepare('SELECT id,role,password_hash FROM users WHERE email=?').get(email);
  if (u && u.role !== role) return false; // the email belongs to another kind of account
  if (!u) {
    db.prepare(`INSERT INTO users(uid,email,password_hash,is_guest,display_name,tag,age,avatar,role,ref_code) VALUES(?,?,?,0,?,?,30,?,?,?)`)
      .run(require('crypto').randomUUID(), email, bcrypt.hashSync(password, 12), role === 'superadmin' ? 'Super Admin' : 'Admin', role === 'superadmin' ? '0000' : '0001', role === 'superadmin' ? '✦' : '🛡️', role, lib.newCode(8));
    console.log(`${role === 'superadmin' ? 'Super Admin' : 'Admin'} account created: ${email}`);
  } else if (!bcrypt.compareSync(password, u.password_hash || '')) {
    db.prepare('UPDATE users SET password_hash=?, deleted=0 WHERE id=?').run(bcrypt.hashSync(password, 12), u.id);
    console.log(`${role === 'superadmin' ? 'Super Admin' : 'Admin'} password updated from the environment: ${email}`);
  } else db.prepare('UPDATE users SET deleted=0 WHERE id=?').run(u.id);
  return true;
};
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
  if (!syncStaff(email, process.env.ADMIN_PASSWORD, 'admin')) console.error(`ADMIN_EMAIL ${email} is already used by a non-admin account; it was not changed.`);
}
// first admin account when none is configured (password printed once)
if (!db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) {
  const email = (process.env.ADMIN_EMAIL || 'admin@connectnow.test').toLowerCase(), pw = process.env.ADMIN_PASSWORD || lib.newCode(12) + 'a1';
  db.prepare("INSERT INTO users(uid,email,password_hash,is_guest,display_name,tag,age,avatar,role,ref_code) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(require('crypto').randomUUID(), email, bcrypt.hashSync(pw, 10), 0, 'Admin', '0001', 30, '🛡️', 'admin', lib.newCode(8));
  console.log(`Admin account created: ${email}${process.env.ADMIN_PASSWORD ? '' : '  password: ' + pw + '  (save it now!)'}`);
}

if (Boolean(process.env.SUPER_ADMIN_EMAIL) !== Boolean(process.env.SUPER_ADMIN_PASSWORD)) {
  console.error('\nSUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD must both be configured.\n'); process.exit(1);
}
if (process.env.SUPER_ADMIN_EMAIL && process.env.SUPER_ADMIN_PASSWORD) {
  const email = process.env.SUPER_ADMIN_EMAIL.trim().toLowerCase();
  const password = process.env.SUPER_ADMIN_PASSWORD;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    console.error('\nSuper Admin credentials need a valid email and a 12+ character password with letters and numbers.\n'); process.exit(1);
  }
  if (!syncStaff(email, password, 'superadmin')) {
    console.error('\nSUPER_ADMIN_EMAIL is already assigned to a non-Super Admin account. Choose a separate address.\n'); process.exit(1);
  }
  // Only the Super Admin in the environment can log in: an older Super Admin email stops working.
  const old = db.prepare("UPDATE users SET deleted=1 WHERE role='superadmin' AND email<>? AND deleted=0").run(email);
  if (old.changes) console.log(`Old Super Admin login switched off (${old.changes})`);
}

const allowed = (process.env.FRONTEND_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const corsCheck = (origin, cb) => {
  if (!origin || allowed.includes(origin) || (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) return cb(null, true);
  cb(new Error('Origin not allowed'));
};
const app = express();
app.set('trust proxy', 1); // needed behind Render's proxy so rate limits see the real IP
// Gmail login (Google Identity Services) needs accounts.google.com, a referrer and popups that can talk back.
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }, contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'", 'https://checkout.razorpay.com', 'https://accounts.google.com'], styleSrc: ["'self'", "'unsafe-inline'", 'https://accounts.google.com'],
  imgSrc: ["'self'", 'data:', 'blob:', 'https://media.tenor.com', 'https://*.giphy.com'], mediaSrc: ["'self'", 'blob:'], connectSrc: ["'self'", 'ws:', 'wss:', 'https://lumberjack.razorpay.com', 'https://accounts.google.com'],
  frameSrc: ['https://api.razorpay.com', 'https://checkout.razorpay.com', 'https://accounts.google.com'], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"] } } }));
app.use(cors({ origin: corsCheck }));

const server = http.createServer(app);
app.set('rt', require('./sockets')(server, corsCheck));
// Bans last 12 hours: clear the ones that are over (accounts, groups, people banned from a group).
{ const { liftExpiredBans } = require('./lib/bans'); liftExpiredBans(); setInterval(liftExpiredBans, 30000).unref(); }

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'ConnectNow' }));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/media', require('./routes/media')); // raw file uploads: before the small JSON body limit
app.use(express.json({ limit: '50kb' }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/super-admin', require('./routes/super-admin'));
app.use('/api', require('./routes/me'));
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
// Chat photos / videos / GIFs (random file names). Never run as a page: download-safe headers.
app.use('/media', express.static(require('./lib/media').MEDIA_DIR, { maxAge: '1d', setHeaders: (res) => { res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'"); res.setHeader('X-Content-Type-Options', 'nosniff'); } }));

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request data' });
  if (err.expose) { if (err.status >= 500) console.error(err.message); return res.status(err.status).json({ error: err.message, ...(err.extra || {}) }); }
  console.error(err); res.status(500).json({ error: 'Something went wrong. Please try again.' });
});
const port = parseInt(process.env.PORT) || 5000;
server.listen(port, () => console.log(`\n✅ ConnectNow running at http://localhost:${port}\n   Website: http://localhost:${port}   App: http://localhost:${port}/app.html   Admin: http://localhost:${port}/admin.html   Super Admin: http://localhost:${port}/super-admin.html\n`));
