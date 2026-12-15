const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { sign, auth } = require('../middleware');
const { httpErr, clean, selfUser, getUser, newCode, getSettings } = require('../lib');
const { recordLogin } = require('../lib/devices');

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } });
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120;
const strong = (p) => p.length >= 8 && /[A-Za-z]/.test(p) && /\d/.test(p);
const GENDERS = ['male', 'female', 'other', 'hidden'];

function profileFields(b) {
  const displayName = clean(b.displayName, 20);
  if (!/^[\p{L}\p{N} _.-]{3,20}$/u.test(displayName) || displayName.includes('@')) throw httpErr(400, 'Display name: 3-20 letters/numbers (no email, no @)');
  const age = parseInt(b.age);
  if (!(age >= 18 && age <= 99)) throw httpErr(400, 'ConnectNow is only for people aged 18 or above');
  if (b.adult !== true && b.adult !== undefined) throw httpErr(400, 'Please confirm you are 18 or older');
  const gender = GENDERS.includes(b.gender) ? b.gender : 'hidden';
  return { displayName, age, gender };
}
function makeUser({ email = null, hash = null, guest, displayName, age, gender, referredBy = null }) {
  let tag, tries = 0;
  do { tag = String(1000 + crypto.randomInt(9000)); tries++; } while (db.prepare('SELECT 1 FROM users WHERE display_name=? AND tag=?').get(displayName, tag) && tries < 50);
  const avatars = ['😀', '😎', '🦊', '🐼', '🦁', '🐯', '🌟', '🔥'];
  const i = db.prepare(`INSERT INTO users(uid,email,password_hash,is_guest,display_name,tag,age,gender,avatar,free_left,ref_code,referred_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(crypto.randomUUID(), email, hash, guest ? 1 : 0, displayName, tag, age, gender, avatars[crypto.randomInt(avatars.length)],
    getSettings().free_connections, newCode(8), referredBy);
  return getUser(i.lastInsertRowid);
}
const reply = (res, u, code = 200) => res.status(code).json({ token: sign(u), user: selfUser(u) });

router.post('/guest', limiter, (req, res) => {
  if (req.body.adult !== true) throw httpErr(400, 'Please confirm that you are 18 or older');
  const u = makeUser({ guest: true, ...profileFields(req.body) });
  recordLogin(req, u, 'guest'); reply(res, u, 201);
});
router.post('/register', limiter, (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase(), password = String(req.body.password || '');
  if (req.body.adult !== true) throw httpErr(400, 'Please confirm that you are 18 or older');
  const f = profileFields(req.body);
  if (!isEmail(email)) throw httpErr(400, 'Please enter a valid email');
  if (!strong(password)) throw httpErr(400, 'Password needs 8+ characters with letters and numbers');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw httpErr(409, 'This email is already registered. Please login.');
  const ref = clean(req.body.ref, 12).toUpperCase();
  const referrer = ref ? db.prepare('SELECT id FROM users WHERE ref_code=? AND deleted=0').get(ref) : null;
  const u = makeUser({ email, hash: bcrypt.hashSync(password, 10), guest: false, ...f, referredBy: referrer ? referrer.id : null });
  recordLogin(req, u, 'register'); reply(res, u, 201);
});
router.post('/login', limiter, (req, res) => {
  const email = clean(req.body.email, 120).toLowerCase();
  const u = db.prepare('SELECT * FROM users WHERE email=? AND deleted=0').get(email);
  if (!u || !u.password_hash || !bcrypt.compareSync(String(req.body.password || ''), u.password_hash)) {
    throw httpErr(401, u && u.google_sub && !u.password_hash ? 'This account uses Gmail login. Please use the Gmail button.' : 'Incorrect email or password');
  }
  if (u.banned) throw httpErr(403, 'Your account is suspended. ' + (u.ban_reason || ''));
  db.prepare("UPDATE users SET last_seen=datetime('now') WHERE id=?").run(u.id);
  recordLogin(req, u, 'login'); reply(res, u);
});

// ---- Gmail (Google) one-click login ----
// The browser gets a signed ID token from Google; we ask Google to check it and that it was made for our client id.
async function verifyGoogle(credential) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw httpErr(503, 'Gmail login is not set up on this server yet');
  if (typeof credential !== 'string' || credential.length < 20 || credential.length > 4096) throw httpErr(400, 'Invalid Gmail sign-in. Please try again.');
  let r;
  try { r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential), { signal: AbortSignal.timeout(8000) }); }
  catch { throw httpErr(502, 'Could not reach Google. Please try again.'); }
  const t = await r.json().catch(() => ({}));
  const verified = t.email_verified === true || t.email_verified === 'true';
  if (!r.ok || t.aud !== clientId || !['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)
    || !t.sub || !verified || !(Number(t.exp) * 1000 > Date.now())) throw httpErr(401, 'Gmail sign-in failed. Please try again.');
  return { sub: String(t.sub), email: clean(t.email, 120).toLowerCase() };
}
router.post('/google', limiter, async (req, res) => {
  const g = await verifyGoogle(req.body.credential);
  let u = db.prepare('SELECT * FROM users WHERE google_sub=? AND deleted=0').get(g.sub);
  if (!u && g.email) {
    // An existing email account with the same (Google-verified) address is linked to this Google account.
    u = db.prepare('SELECT * FROM users WHERE email=? AND deleted=0').get(g.email);
    if (u && u.role !== 'user') throw httpErr(403, 'Staff accounts must use their own login page');
    if (u) db.prepare('UPDATE users SET google_sub=? WHERE id=?').run(g.sub, u.id);
  }
  if (u) {
    if (u.banned) throw httpErr(403, 'Your account is suspended. ' + (u.ban_reason || ''));
    db.prepare("UPDATE users SET last_seen=datetime('now') WHERE id=?").run(u.id);
    recordLogin(req, u, 'google'); return reply(res, getUser(u.id));
  }
  // First Gmail login: the app must ask for the profile (name, age, 18+) before the account is created.
  if (req.body.displayName === undefined) return res.json({ needsProfile: true, email: g.email });
  if (req.body.adult !== true) throw httpErr(400, 'Please confirm that you are 18 or older');
  const f = profileFields(req.body);
  const ref = clean(req.body.ref, 12).toUpperCase();
  const referrer = ref ? db.prepare('SELECT id FROM users WHERE ref_code=? AND deleted=0').get(ref) : null;
  const created = db.transaction(() => {
    const nu = makeUser({ email: g.email || null, guest: false, ...f, referredBy: referrer ? referrer.id : null });
    db.prepare('UPDATE users SET google_sub=? WHERE id=?').run(g.sub, nu.id);
    return getUser(nu.id);
  })();
  recordLogin(req, created, 'google'); reply(res, created, 201);
});
// A guest can keep the same account by adding email + password
router.post('/upgrade', auth, limiter, (req, res) => {
  if (!req.user.is_guest) throw httpErr(400, 'This account already has an email');
  const email = clean(req.body.email, 120).toLowerCase(), password = String(req.body.password || '');
  if (!isEmail(email)) throw httpErr(400, 'Please enter a valid email');
  if (!strong(password)) throw httpErr(400, 'Password needs 8+ characters with letters and numbers');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw httpErr(409, 'This email is already registered');
  db.prepare('UPDATE users SET email=?, password_hash=?, is_guest=0 WHERE id=?').run(email, bcrypt.hashSync(password, 10), req.user.id);
  reply(res, getUser(req.user.id));
});
module.exports = router;
module.exports.profileFields = profileFields;
