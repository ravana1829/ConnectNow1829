// Uses the SQLite built into Node.js 22.13+ (also Node 24). No C++ tools needed.
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const db = new DatabaseSync(path.join(__dirname, 'connectnow.db'));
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

// Report evidence is operationally necessary for only a bounded moderation period.
db.exec("UPDATE reports SET evidence=NULL, evidence_deleted_at=datetime('now') WHERE evidence IS NOT NULL AND evidence_deleted_at IS NULL AND created_at < datetime('now','-90 days')");
module.exports = db;
