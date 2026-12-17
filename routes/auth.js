const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const jwt = require('jsonwebtoken');
const { sign, auth } = require('../middleware');
const { httpErr, clean, selfUser, getUser, newCode, getSettings, googleClientId } = require('../lib');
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

// ---- "Continue as" on the same device: one click back into a guest or Gmail account ----
// The browser keeps a random key; the server keeps only its SHA-256 hash (one per device). Unused for 90 days → it stops working.
// Staff accounts never get one: they always log in with their password.
const KEY_DAYS = 90, MAX_KEYS = 10;
const keyHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
function newDeviceKey(userId) {
  const key = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO device_keys(user_id, key_hash) VALUES(?,?)').run(userId, keyHash(key));
  db.prepare('DELETE FROM device_keys WHERE user_id=? AND id NOT IN (SELECT id FROM device_keys WHERE user_id=? ORDER BY last_used DESC, id DESC LIMIT ?)').run(userId, userId, MAX_KEYS);
  return key;
}
// Returns { u, keyId } when the key is valid for that account.
function userByKey(id, key) {
  if (typeof key !== 'string' || key.length < 30 || key.length > 100) return null;
  const u = getUser(parseInt(id) || 0);
  if (!u || u.deleted || u.role !== 'user') return null;
  const h = keyHash(key);
  const row = db.prepare(`SELECT id FROM device_keys WHERE user_id=? AND key_hash=? AND last_used >= datetime('now','-${KEY_DAYS} days')`).get(u.id, h);
  if (row) return { u, keyId: row.id };
  // Older guest key (kept on the user row before device_keys existed): move it over.
  if (u.is_guest && u.guest_key_hash === h && db.prepare(`SELECT 1 FROM users WHERE id=? AND guest_key_at >= datetime('now','-${KEY_DAYS} days')`).get(u.id)) {
    const i = db.prepare('INSERT OR IGNORE INTO device_keys(user_id, key_hash) VALUES(?,?)').run(u.id, h);
    db.prepare('UPDATE users SET guest_key_hash=NULL, guest_key_at=NULL WHERE id=?').run(u.id);
    return { u, keyId: i.lastInsertRowid || db.prepare('SELECT id FROM device_keys WHERE key_hash=?').get(h).id };
  }
  return null;
}
// ---- restore pass: "Continue as" still works after the online database was wiped ----
// A signed copy of the basic profile (guest and Google accounts only), kept in the browser next to the device key.
// It only rebuilds an account that is completely gone from the server (same uid); it never opens an account that
// still exists, so "✕" on the login page, an expired key, a deletion or a ban are not undone by it.
const RP_DAYS = 180;
function restorePass(u) {
  if (!u || u.role !== 'user' || u.deleted || !(u.is_guest || u.google_sub)) return null;
  return jwt.sign({ t: 'rp', id: u.id, uid: u.uid, p: { n: u.display_name, tag: u.tag, av: u.avatar, g: u.gender, age: u.age, c: u.country || null, l: u.language || null,
    em: u.is_guest ? null : u.email, gs: u.google_sub || null, guest: u.is_guest ? 1 : 0 } }, process.env.JWT_SECRET, { expiresIn: RP_DAYS + 'd' });
}
function restoreFromPass(rp, id, key) {
  let x; try { x = jwt.verify(String(rp || ''), process.env.JWT_SECRET); } catch { return null; }
  if (x.t !== 'rp' || x.id !== (parseInt(id) || 0) || !x.uid || !x.p) return null;
  if (typeof key !== 'string' || key.length < 30 || key.length > 100) return null;
  if (db.prepare('SELECT 1 FROM users WHERE uid=?').get(x.uid)) return null; // the account still exists: normal rules apply
  const p = x.p;
  let u = p.gs ? db.prepare('SELECT * FROM users WHERE google_sub=?').get(p.gs) : null; // signed in with Google again meanwhile
  if (u && (u.deleted || u.role !== 'user')) return null;
  if (!u) {
    let tag = String(p.tag || ''); // same Name#tag if still free
    if (!/^\d{4}$/.test(tag) || db.prepare('SELECT 1 FROM users WHERE display_name=? AND tag=?').get(p.n, tag)) {
      let tries = 0; do { tag = String(1000 + crypto.randomInt(9000)); tries++; } while (db.prepare('SELECT 1 FROM users WHERE display_name=? AND tag=?').get(p.n, tag) && tries < 50);
    }
    const email = p.em && !db.prepare('SELECT 1 FROM users WHERE email=?').get(p.em) ? p.em : null;
    const freeId = !db.prepare('SELECT 1 FROM users WHERE id=?').get(x.id); // keep the same id when nobody has it
    const cols = ['uid', 'email', 'is_guest', 'google_sub', 'display_name', 'tag', 'age', 'gender', 'avatar', 'country', 'language', 'free_left', 'ref_code'];
    const vals = [x.uid, email, p.guest ? 1 : 0, p.gs, p.n, tag, p.age, p.g || 'hidden', p.av || '😀', p.c, p.l, getSettings().free_connections, newCode(8)];
    if (freeId) { cols.unshift('id'); vals.unshift(x.id); }
    const i = db.prepare(`INSERT INTO users(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...vals);
    u = getUser(freeId ? x.id : Number(i.lastInsertRowid));
  }
  db.prepare('INSERT OR IGNORE INTO device_keys(user_id, key_hash) VALUES(?,?)').run(u.id, keyHash(key));
  return u;
}
router.get('/restore-pass', auth, (req, res) => res.json({ rp: restorePass(req.user) }));
const resumeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } });

router.post('/guest', limiter, (req, res) => {
  if (req.body.adult !== true) throw httpErr(400, 'Please confirm that you are 18 or older');
  const u = makeUser({ guest: true, ...profileFields(req.body) });
  recordLogin(req, u, 'guest');
  res.status(201).json({ token: sign(u), user: selfUser(u), guestKey: newDeviceKey(u.id) });
});
// A logged-in account without a key on this device gets one ("/guest-key" is the older name).
function issueKey(req, res) {
  if (req.user.role !== 'user') throw httpErr(400, 'Staff accounts log in with their password');
  res.json({ guestKey: newDeviceKey(req.user.id) });
}
router.post('/device-key', auth, limiter, issueKey);
router.post('/guest-key', auth, limiter, issueKey);
function resume(req, res) {
  let k = userByKey(req.body.id, req.body.key);
  if (!k) { // the server lost this account (database wiped): rebuild it from the signed restore pass
    const u = restoreFromPass(req.body.rp, req.body.id, req.body.key);
    if (u) { k = userByKey(u.id, req.body.key); if (k) k.restored = true; }
  }
  if (!k) throw httpErr(401, 'This account can no longer be opened from this device. Please log in again.');
  if (k.u.banned) throw httpErr(403, 'Your account is suspended. ' + (k.u.ban_reason || ''));
  db.prepare("UPDATE device_keys SET last_used=datetime('now') WHERE id=?").run(k.keyId);
  db.prepare("UPDATE users SET last_seen=datetime('now') WHERE id=?").run(k.u.id);
  recordLogin(req, k.u, k.u.is_guest ? 'guest' : 'device');
  const u = getUser(k.u.id); res.json({ token: sign(u), user: selfUser(u), restored: !!k.restored, rp: restorePass(u) });
}
router.post('/device-resume', resumeLimiter, resume);
router.post('/guest-resume', resumeLimiter, resume);
// "✕" on the login page: this device's key stops working for good.
function forget(req, res) {
  const k = userByKey(req.body.id, req.body.key);
  if (k) db.prepare('DELETE FROM device_keys WHERE id=?').run(k.keyId);
  res.json({ ok: true });
}
router.post('/device-forget', resumeLimiter, forget);
router.post('/guest-forget', resumeLimiter, forget);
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
  const clientId = googleClientId();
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
  db.prepare('UPDATE users SET email=?, password_hash=?, is_guest=0, guest_key_hash=NULL, guest_key_at=NULL WHERE id=?').run(email, bcrypt.hashSync(password, 10), req.user.id);
  reply(res, getUser(req.user.id));
});
// ---- Passkeys: log in with the device lock (fingerprint, face, PIN, Windows Hello) ----
// The device keeps the private key and checks the person; the server stores only the public key and checks the signature.
const wa = require('@simplewebauthn/server');
const challenges = new Map(); // id -> { challenge, userId, kind, exp }
const CHALLENGE_MS = 5 * 60 * 1000;
function putChallenge(data) {
  const now = Date.now();
  if (challenges.size > 5000) for (const [k, v] of challenges) if (v.exp < now) challenges.delete(k);
  const id = crypto.randomBytes(16).toString('base64url'); challenges.set(id, { ...data, exp: now + CHALLENGE_MS }); return id;
}
function takeChallenge(id, kind) {
  const c = challenges.get(String(id || '')); challenges.delete(String(id || ''));
  if (!c || c.kind !== kind || c.exp < Date.now()) throw httpErr(400, 'This request expired. Please try again.');
  return c;
}
// The page that asks must be on this server's own host name (localhost on any port during development).
function rpFor(req) {
  let origin; try { origin = new URL(req.get('origin') || ''); } catch { throw httpErr(400, 'Passkeys need a page origin'); }
  const local = (h) => h === 'localhost' || h === '127.0.0.1';
  if (origin.hostname !== req.hostname && !(local(origin.hostname) && local(req.hostname))) throw httpErr(400, 'Passkeys are not allowed from this page');
  return { rpID: origin.hostname, origin: origin.origin };
}
const pkRows = (userId) => db.prepare('SELECT * FROM passkeys WHERE user_id=?').all(userId);
const pkDesc = (r) => ({ id: r.id, transports: r.transports ? JSON.parse(r.transports) : undefined });
// Logging in on the same device: only this device's own lock (no "use a phone" QR code).
const pkHere = (r) => ({ id: r.id, transports: ['internal'] });
const pkLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } });

// Turn on: the logged-in user adds this device.
router.post('/passkey/register-options', auth, pkLimiter, async (req, res) => {
  const { rpID } = rpFor(req), u = req.user;
  if (pkRows(u.id).length >= 10) throw httpErr(400, 'Too many devices. Remove one first.');
  const options = await wa.generateRegistrationOptions({
    rpName: 'ConnectNow', rpID, userName: u.email || `${u.display_name}#${u.tag}`, userDisplayName: u.display_name,
    userID: new TextEncoder().encode(String(u.id)), attestationType: 'none', excludeCredentials: pkRows(u.id).map(pkDesc),
    // Only ES256 + RS256: what Windows Hello, Android, iPhone and Mac all support. (The library's newer defaults made Windows offer a phone QR code instead of its PIN.)
    supportedAlgorithmIDs: [-7, -257],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
  });
  res.json({ options, cid: putChallenge({ challenge: options.challenge, userId: u.id, kind: 'reg' }) });
});
router.post('/passkey/register', auth, pkLimiter, async (req, res) => {
  const c = takeChallenge(req.body.cid, 'reg'); if (c.userId !== req.user.id) throw httpErr(400, 'This request expired. Please try again.');
  const { rpID, origin } = rpFor(req);
  let v; try { v = await wa.verifyRegistrationResponse({ response: req.body.response, expectedChallenge: c.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }); }
  catch { throw httpErr(400, 'Could not turn on device lock login. Please try again.'); }
  if (!v.verified) throw httpErr(400, 'Could not turn on device lock login. Please try again.');
  const cr = v.registrationInfo.credential;
  db.prepare('INSERT OR REPLACE INTO passkeys(id,user_id,public_key,counter,transports) VALUES(?,?,?,?,?)')
    .run(cr.id, req.user.id, Buffer.from(cr.publicKey), cr.counter || 0, JSON.stringify(cr.transports || []));
  res.json({ ok: true });
});
// Log in: userId = that account ("Continue as"); userIds = the accounts this browser saved (Gmail tab "Screen lock").
router.post('/passkey/login-options', pkLimiter, async (req, res) => {
  const { rpID } = rpFor(req);
  const userId = parseInt(req.body.userId) || null;
  const ids = userId ? [userId] : (Array.isArray(req.body.userIds) ? req.body.userIds : []).map((x) => parseInt(x)).filter((x) => x > 0).slice(0, 5);
  const rows = ids.flatMap((id) => pkRows(id));
  if (!rows.length) return res.json({ none: true });
  const options = await wa.generateAuthenticationOptions({ rpID, userVerification: 'required', allowCredentials: rows.map(pkHere) });
  res.json({ options, cid: putChallenge({ challenge: options.challenge, userId, userIds: ids, kind: 'auth' }) });
});
router.post('/passkey/login', pkLimiter, async (req, res) => {
  const c = takeChallenge(req.body.cid, 'auth'), resp = req.body.response || {};
  const row = db.prepare('SELECT * FROM passkeys WHERE id=?').get(String(resp.id || ''));
  if (!row || (c.userId && row.user_id !== c.userId) || (c.userIds && !c.userIds.includes(row.user_id))) throw httpErr(401, 'This device lock is not linked to a ConnectNow account. Please log in another way.');
  const { rpID, origin } = rpFor(req);
  let v; try { v = await wa.verifyAuthenticationResponse({ response: resp, expectedChallenge: c.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    credential: { id: row.id, publicKey: new Uint8Array(row.public_key), counter: row.counter, transports: pkDesc(row).transports } }); }
  catch { throw httpErr(401, 'Device lock check failed. Please try again.'); }
  if (!v.verified) throw httpErr(401, 'Device lock check failed. Please try again.');
  const u = getUser(row.user_id);
  if (!u || u.deleted) throw httpErr(401, 'This account no longer exists.');
  if (u.banned) throw httpErr(403, 'Your account is suspended. ' + (u.ban_reason || ''));
  db.prepare("UPDATE passkeys SET counter=?, last_used=datetime('now') WHERE id=?").run(v.authenticationInfo.newCounter, row.id);
  db.prepare("UPDATE users SET last_seen=datetime('now') WHERE id=?").run(u.id);
  if (u.is_guest) db.prepare("UPDATE users SET guest_key_at=datetime('now') WHERE id=?").run(u.id);
  recordLogin(req, u, 'passkey'); reply(res, getUser(u.id));
});

module.exports = router;
module.exports.profileFields = profileFields;
