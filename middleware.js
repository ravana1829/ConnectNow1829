const jwt = require('jsonwebtoken');
const db = require('./db');
const { stillBanned, suspendedMessage } = require('./lib/bans');
// The token carries the account's random uid too. If the online database was wiped and the same id now belongs to
// someone else, the uid does not match and the token is refused (older tokens without a uid are refused as well).
const sign = (u) => jwt.sign({ id: u.id, uid: u.uid }, process.env.JWT_SECRET, { expiresIn: '30d' });
function userFromToken(token) {
  const p = jwt.verify(token, process.env.JWT_SECRET);
  if (p.t) throw new Error('Not a login token'); // e.g. a restore pass
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(p.id);
  if (!u || u.deleted || !p.uid || u.uid !== p.uid) throw new Error('Account not available');
  return u;
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'Please login first' });
  try {
    const u = userFromToken(h.slice(7));
    if (stillBanned(u)) return res.status(403).json({ error: suspendedMessage(u) });
    req.user = u; next();
  } catch { res.status(401).json({ error: 'Session expired. Please login again' }); }
}
// The Super Admin can do everything an admin can (and more, in routes/super-admin.js).
const adminOnly = (req, res, next) => (req.user.role === 'admin' || req.user.role === 'superadmin' ? next() : res.status(403).json({ error: 'Admin access only' }));
const superadminOnly = (req, res, next) => (req.user.role === 'superadmin' ? next() : res.status(403).json({ error: 'Super Admin access only' }));
module.exports = { sign, userFromToken, auth, adminOnly, superadminOnly };
