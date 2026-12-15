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

// first admin account (created once)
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
  const account = db.prepare('SELECT id,role FROM users WHERE email=?').get(email);
  if (account && account.role !== 'superadmin') {
    console.error('\nSUPER_ADMIN_EMAIL is already assigned to a non-Super Admin account. Choose a separate address.\n'); process.exit(1);
  }
  if (!account) {
    db.prepare(`INSERT INTO users(uid,email,password_hash,is_guest,display_name,tag,age,avatar,role,ref_code)
      VALUES(?,?,?,0,'Super Admin','0000',30,'✦','superadmin',?)`)
      .run(crypto.randomUUID(), email, bcrypt.hashSync(password, 12), lib.newCode(8));
    console.log(`Super Admin account created: ${email}`);
  }
}

const allowed = (process.env.FRONTEND_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const corsCheck = (origin, cb) => {
  if (!origin || allowed.includes(origin) || (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) return cb(null, true);
  cb(new Error('Origin not allowed'));
};
const app = express();
app.set('trust proxy', 1); // needed behind Render's proxy so rate limits see the real IP
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' }, contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'", 'https://checkout.razorpay.com'], styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:', 'blob:'], mediaSrc: ["'self'", 'blob:'], connectSrc: ["'self'", 'ws:', 'wss:', 'https://lumberjack.razorpay.com'],
  frameSrc: ['https://api.razorpay.com', 'https://checkout.razorpay.com'], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"] } } }));
app.use(cors({ origin: corsCheck }));

const server = http.createServer(app);
app.set('rt', require('./sockets')(server, corsCheck));

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'ConnectNow' }));
app.use('/api/payments', require('./routes/payments'));
app.use(express.json({ limit: '50kb' }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/super-admin', require('./routes/super-admin'));
app.use('/api', require('./routes/me'));
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request data' });
  if (err.expose) { if (err.status >= 500) console.error(err.message); return res.status(err.status).json({ error: err.message, ...(err.extra || {}) }); }
  console.error(err); res.status(500).json({ error: 'Something went wrong. Please try again.' });
});
const port = parseInt(process.env.PORT) || 5000;
server.listen(port, () => console.log(`\n✅ ConnectNow running at http://localhost:${port}\n   Website: http://localhost:${port}   App: http://localhost:${port}/app.html   Admin: http://localhost:${port}/admin.html   Super Admin: http://localhost:${port}/super-admin.html\n`));
