const jwt = require('jsonwebtoken');
const db = require('./db');
const sign = (u) => jwt.sign({ id: u.id }, process.env.JWT_SECRET, { expiresIn: '30d' });
function userFromToken(token) {
  const p = jwt.verify(token, process.env.JWT_SECRET);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(p.id);
  if (!u || u.deleted) throw new Error('Account not available');
  return u;
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'Please login first' });
  try {
    const u = userFromToken(h.slice(7));
    if (u.banned) return res.status(403).json({ error: 'Your account is suspended. ' + (u.ban_reason || '') });
    req.user = u; next();
  } catch { res.status(401).json({ error: 'Session expired. Please login again' }); }
}
const adminOnly = (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admin access only' }));
const superadminOnly = (req, res, next) => (req.user.role === 'superadmin' ? next() : res.status(403).json({ error: 'Super Admin access only' }));
module.exports = { sign, userFromToken, auth, adminOnly, superadminOnly };
