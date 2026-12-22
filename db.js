// Uses the SQLite built into Node.js 22.13+ (also Node 24). No C++ tools needed.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
// DATA_DIR: a folder that survives restarts and new deploys (e.g. a Render disk mounted at /var/data).
// Without it the database sits next to the code, which is fine on your own computer, but on Render's free plan
// that folder is wiped on every deploy / restart (all accounts, groups and messages would be lost).
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : __dirname;
require('fs').mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'connectnow.db'));
db.DATA_DIR = DATA_DIR;
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

let depth = 0; // nestable all-or-nothing transactions
db.transaction = (fn) => (...args) => {
  const sp = 'sp' + depth;
  db.exec(depth === 0 ? 'BEGIN' : 'SAVEPOINT ' + sp); depth++;
  try { const r = fn(...args); depth--; db.exec(depth === 0 ? 'COMMIT' : 'RELEASE ' + sp); return r; }
  catch (e) { depth--; db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`); throw e; }
};

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, email TEXT UNIQUE, password_hash TEXT,
  is_guest INTEGER NOT NULL DEFAULT 0, display_name TEXT NOT NULL, tag TEXT NOT NULL, age INTEGER, gender TEXT DEFAULT 'hidden',
  avatar TEXT DEFAULT '😀', role TEXT NOT NULL DEFAULT 'user', banned INTEGER NOT NULL DEFAULT 0, ban_reason TEXT,
  deleted INTEGER NOT NULL DEFAULT 0, diamonds_paid INTEGER NOT NULL DEFAULT 0, diamonds_bonus INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0, free_left INTEGER NOT NULL DEFAULT 10, streak INTEGER NOT NULL DEFAULT 0, last_claim TEXT,
  ref_code TEXT UNIQUE, referred_by INTEGER, ref_paid INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS wallet_tx(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL, paid_delta INTEGER NOT NULL DEFAULT 0,
  bonus_delta INTEGER NOT NULL DEFAULT 0, reason TEXT, ref TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS points_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, points INTEGER NOT NULL, reason TEXT NOT NULL,
  month TEXT NOT NULL, day TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, pack_id TEXT NOT NULL, amount INTEGER NOT NULL, diamonds INTEGER NOT NULL,
  razorpay_order_id TEXT UNIQUE, razorpay_payment_id TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'created',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT);
CREATE TABLE IF NOT EXISTS blocks(user_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(user_id, blocked_id));
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, target_id INTEGER NOT NULL, source TEXT NOT NULL, reason TEXT NOT NULL,
  evidence TEXT, status TEXT NOT NULL DEFAULT 'open', action TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS group_messages(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admin_logs(id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
`);
db.exec("INSERT INTO settings(key,value) VALUES('text_cost','0'),('video_cost','0') ON CONFLICT(key) DO UPDATE SET value='0'");

// Safe, additive migrations for existing SQLite databases.
const userColumns = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
if (!userColumns.includes('deleted_at')) db.exec('ALTER TABLE users ADD COLUMN deleted_at TEXT');
const reportColumns = db.prepare("PRAGMA table_info(reports)").all().map((c) => c.name);
if (!reportColumns.includes('evidence_deleted_at')) db.exec('ALTER TABLE reports ADD COLUMN evidence_deleted_at TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS payment_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT UNIQUE,
  razorpay_payment_id TEXT,
  razorpay_order_id TEXT,
  event_type TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  processed INTEGER NOT NULL DEFAULT 0
);
`);

// Gmail (Google) sign-in: the Google account id linked to a user. SQLite allows many NULLs in a UNIQUE index.
if (!userColumns.includes('language')) db.exec('ALTER TABLE users ADD COLUMN language TEXT');
if (!userColumns.includes('country')) db.exec('ALTER TABLE users ADD COLUMN country TEXT');
if (!userColumns.includes('google_sub')) db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT');
// Guest "Continue as" on the same device: only a hash of the browser's secret key is stored, plus when it was last used.
if (!userColumns.includes('guest_key_hash')) db.exec('ALTER TABLE users ADD COLUMN guest_key_hash TEXT');
if (!userColumns.includes('guest_key_at')) db.exec('ALTER TABLE users ADD COLUMN guest_key_at TEXT');
// Passkeys: log in with the device's own lock (fingerprint, face, PIN, Windows Hello). Only the public key is stored here.
db.exec(`CREATE TABLE IF NOT EXISTS passkeys(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, public_key BLOB NOT NULL, counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT, created_at TEXT DEFAULT (datetime('now')), last_used TEXT)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys(user_id)');
// "Continue as" one-click login on a device (guest and Gmail accounts, never staff): the browser keeps a random key,
// the server only its SHA-256 hash. One row per device; unused for 90 days → it stops working.
db.exec(`CREATE TABLE IF NOT EXISTS device_keys(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT DEFAULT (datetime('now')), last_used TEXT DEFAULT (datetime('now')))`);
db.exec('CREATE INDEX IF NOT EXISTS idx_device_keys_user ON device_keys(user_id)');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)');

// Login history per device, so moderators can see several accounts made on one device.
// device_id is a random id the app keeps in the browser; ip is shown to Super Admins only.
db.exec(`
CREATE TABLE IF NOT EXISTS login_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  device_id TEXT,
  ip TEXT,
  method TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_events_device ON login_events(device_id);
CREATE INDEX IF NOT EXISTS idx_login_events_user ON login_events(user_id);
`);
// Friends: one row per request (from user_id to friend_id). status 'pending' until the other person accepts.
db.exec(`
CREATE TABLE IF NOT EXISTS friends(
  user_id INTEGER NOT NULL,
  friend_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id, friend_id)
);
CREATE INDEX IF NOT EXISTS idx_friends_friend ON friends(friend_id);
`);
// Community groups made by users. The default "Public Group" is not a row: its messages have group_id NULL.
// slug is the random part of the invite link. Private groups need a password (stored hashed).
db.exec(`
CREATE TABLE IF NOT EXISTS groups(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  is_private INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT,
  owner_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_groups_owner ON groups(owner_id);
CREATE TABLE IF NOT EXISTS group_bans(group_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(group_id, user_id));
`);
// Group settings made by the owner: a short description and the chat background theme.
{ const gc = db.prepare('PRAGMA table_info(groups)').all().map((c) => c.name);
  if (!gc.includes('description')) db.exec("ALTER TABLE groups ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  if (!gc.includes('theme')) db.exec("ALTER TABLE groups ADD COLUMN theme TEXT NOT NULL DEFAULT 'default'");
  // The Super Admin can ban a whole group: nobody can enter it until it is unbanned.
  if (!gc.includes('banned')) db.exec('ALTER TABLE groups ADD COLUMN banned INTEGER NOT NULL DEFAULT 0');
  if (!gc.includes('ban_reason')) db.exec('ALTER TABLE groups ADD COLUMN ban_reason TEXT'); }
// Every ban lasts 12 hours, then opens again by itself (lib/bans.js): user accounts, whole groups, one person in a group.
// ban_until / until = when it opens (UTC, SQLite format). Bans from before this rule get 12 hours from now.
{ const add = (table, col) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`); };
  add('users', 'ban_until'); add('groups', 'ban_until'); add('group_bans', 'until');
  add('users', 'ui_lang'); // ui_lang: app language en / ta / ru
  add('users', 'auto_tr'); // auto_tr: '0' = the person turned chat auto-translate off (empty = on)
  // Chat auto-translate cache (lib/translate.js): h = hash of the message text, lang = reader language.
  db.exec(`CREATE TABLE IF NOT EXISTS translations(h TEXT NOT NULL, lang TEXT NOT NULL, out TEXT NOT NULL, same INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(h, lang));
    DELETE FROM translations WHERE created_at < datetime('now','-30 days');`);
  db.exec(`UPDATE users SET ban_until=datetime('now','+12 hours') WHERE banned=1 AND ban_until IS NULL;
    UPDATE groups SET ban_until=datetime('now','+12 hours') WHERE banned=1 AND ban_until IS NULL;
    UPDATE group_bans SET until=datetime('now','+12 hours') WHERE until IS NULL;`); }
// Public Live history (one row per live, filled in when it ends) for the Super Admin.
db.exec(`CREATE TABLE IF NOT EXISTS live_sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, host_id INTEGER NOT NULL, title TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')), ended_at TEXT, seconds INTEGER NOT NULL DEFAULT 0,
  peak_viewers INTEGER NOT NULL DEFAULT 0, total_viewers INTEGER NOT NULL DEFAULT 0, gifts INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0, end_reason TEXT);
CREATE INDEX IF NOT EXISTS idx_live_sessions_host ON live_sessions(host_id, id);`);
if (!db.prepare('PRAGMA table_info(group_messages)').all().some((c) => c.name === 'group_id')) db.exec('ALTER TABLE group_messages ADD COLUMN group_id INTEGER');
db.exec('CREATE INDEX IF NOT EXISTS idx_group_messages_group ON group_messages(group_id, id)');
if (!db.prepare('PRAGMA table_info(group_messages)').all().some((c) => c.name === 'media')) db.exec('ALTER TABLE group_messages ADD COLUMN media TEXT'); // JSON {url, kind}
// Device and IP history is kept for a bounded period only.
db.exec("DELETE FROM login_events WHERE created_at < datetime('now','-180 days')");

// Report evidence is operationally necessary for only a bounded moderation period.
db.exec("UPDATE reports SET evidence=NULL, evidence_deleted_at=datetime('now') WHERE evidence IS NOT NULL AND evidence_deleted_at IS NULL AND created_at < datetime('now','-90 days')");
module.exports = db;
