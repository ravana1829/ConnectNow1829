const crypto = require('crypto');
const db = require('./db');

const DEFAULTS = {
  free_connections: 1000,     // FREE model: connections are free (counter is only a safety buffer)
  text_cost: 0,               // FREE model: no Diamonds needed for chats
  video_cost: 0,              // FREE model: no Diamonds needed for video calls
  free_video_seconds: 3600,   // FREE model: video calls up to 1 hour
  group_max: 50, live_max_viewers: 8,
  packs: [{ id: 'p30', name: 'Starter', price: 30, diamonds: 100 }, { id: 'p100', name: 'Silver', price: 100, diamonds: 1000 },
    { id: 'p200', name: 'Gold', price: 200, diamonds: 2500 }, { id: 'p500', name: 'Platinum', price: 500, diamonds: 5000 }],
  daily_rewards: [10, 15, 20, 25, 30, 40, 100], daily_bonus_cap: 150,
  referral_reward: 50, referral_max: 20,
  gifts: { rose: 10, heart: 50, crown: 200 },
};
let cache = null;
const getSettings = () => {
  if (cache) return cache;
  const s = { ...DEFAULTS };
  for (const r of db.prepare('SELECT * FROM settings').all()) { try { s[r.key] = JSON.parse(r.value); } catch { /* ignore */ } }
  return (cache = s);
};
const setSetting = (k, v) => { db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v)); cache = null; };
const clearSettingsCache = () => { cache = null; };

const httpErr = (status, message, extra) => Object.assign(new Error(message), { status, extra, expose: true });
const clean = (v, max = 255) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
const istDate = (offsetDays = 0) => new Date(Date.now() + 5.5 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10);
const level = (points) => Math.floor(Math.sqrt(points / 10)) + 1;

// Profile choices shown on live cards. Countries are ISO codes (the app turns them into flags).
const LANGUAGES = ['English', 'Tamil', 'Hindi', 'Telugu', 'Malayalam', 'Kannada', 'Bengali', 'Urdu', 'Arabic', 'Sinhala', 'Other'];
const COUNTRIES = { IN: 'India', LK: 'Sri Lanka', BD: 'Bangladesh', PK: 'Pakistan', NP: 'Nepal', AE: 'UAE', SA: 'Saudi Arabia', QA: 'Qatar',
  MY: 'Malaysia', SG: 'Singapore', GB: 'United Kingdom', US: 'United States', CA: 'Canada', AU: 'Australia', OT: 'Other' };

// Gmail login. A Google client ID is public (every login page shows it), so the project's own ID is the default;
// GOOGLE_CLIENT_ID in .env / Render still overrides it.
const googleClientId = () => process.env.GOOGLE_CLIENT_ID || '420090215995-ieh79k73ugkue824dh5r6shpuj590ckv.apps.googleusercontent.com';
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id);
const publicUser = (u) => ({ id: u.id, displayName: u.display_name, tag: u.tag, avatar: u.avatar, level: level(u.points),
  language: u.language || null, country: u.country || null, uiLang: u.ui_lang || 'en' });
// Gmail extras (emoji, GIFs, photos, videos): Google sign-in, or a non-guest account whose email is a Gmail address.
const hasGmail = (u) => !!(u && !u.is_guest && (u.google_sub || /@(gmail|googlemail)\.com$/i.test(u.email || '')));
const selfUser = (u) => ({ ...publicUser(u), uid: u.uid, email: u.email, isGuest: !!u.is_guest, age: u.age, gender: u.gender, role: u.role,
  paid: u.diamonds_paid, bonus: u.diamonds_bonus, diamonds: u.diamonds_paid + u.diamonds_bonus, points: u.points, freeLeft: u.free_left,
  streak: u.streak, refCode: u.ref_code, hasPassword: !!u.password_hash, gmail: hasGmail(u), uiLang: u.ui_lang || null,
  autoTr: u.auto_tr !== '0', trAvail: require('./lib/translate').enabled() });

const addWallet = db.transaction((userId, { paid = 0, bonus = 0 }, kind, reason, ref = null) => {
  db.prepare('UPDATE users SET diamonds_paid=diamonds_paid+?, diamonds_bonus=diamonds_bonus+? WHERE id=?').run(paid, bonus, userId);
  db.prepare('INSERT INTO wallet_tx(user_id,kind,paid_delta,bonus_delta,reason,ref) VALUES(?,?,?,?,?,?)').run(userId, kind, paid, bonus, reason || '', ref);
});
// spend uses bonus diamonds first, then purchased ones. Returns false if not enough.
const spend = db.transaction((userId, amount, kind, reason, ref = null) => {
  const u = getUser(userId);
  if (!u || amount < 0 || u.diamonds_paid + u.diamonds_bonus < amount) return false;
  const fromBonus = Math.min(u.diamonds_bonus, amount), fromPaid = amount - fromBonus;
  db.prepare('UPDATE users SET diamonds_paid=diamonds_paid-?, diamonds_bonus=diamonds_bonus-? WHERE id=?').run(fromPaid, fromBonus, userId);
  db.prepare('INSERT INTO wallet_tx(user_id,kind,paid_delta,bonus_delta,reason,ref) VALUES(?,?,?,?,?,?)').run(userId, kind, -fromPaid, -fromBonus, reason || '', ref);
  return true;
});
const addPoints = (userId, pts, reason) => {
  if (!pts) return;
  db.prepare('UPDATE users SET points=points+? WHERE id=?').run(pts, userId);
  db.prepare('INSERT INTO points_log(user_id,points,reason,month,day) VALUES(?,?,?,?,?)').run(userId, pts, reason, istDate().slice(0, 7), istDate());
};
const isBlockedEitherWay = (a, b) => !!db.prepare('SELECT 1 FROM blocks WHERE (user_id=? AND blocked_id=?) OR (user_id=? AND blocked_id=?)').get(a, b, b, a);
const newCode = (n = 8) => crypto.randomBytes(n).toString('hex').slice(0, n).toUpperCase();

function fileReport(reporterId, targetId, source, reason, evidence) {
  if (reporterId === targetId) throw httpErr(400, 'You cannot report yourself');
  if (!getUser(targetId)) throw httpErr(404, 'User not found');
  const dup = db.prepare("SELECT 1 FROM reports WHERE reporter_id=? AND target_id=? AND status='open' AND created_at>datetime('now','-1 hour')").get(reporterId, targetId);
  if (dup) return { duplicate: true };
  db.prepare('INSERT INTO reports(reporter_id,target_id,source,reason,evidence) VALUES(?,?,?,?,?)')
    .run(reporterId, targetId, source, clean(reason, 300) || 'No reason', evidence ? String(evidence).slice(0, 4000) : null);
  return { ok: true };
}

module.exports = { googleClientId, LANGUAGES, COUNTRIES, getSettings, setSetting, clearSettingsCache, httpErr, clean, istDate, level, getUser, publicUser, selfUser, hasGmail, addWallet, spend, addPoints, isBlockedEitherWay, newCode, fileReport, DEFAULTS };
