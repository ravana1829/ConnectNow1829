const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { adminOnly, superadminOnly } = require('../middleware');
const { DEFAULTS } = require('../lib');
const { purgeApplicationData } = require('../lib/data-management');

function runGate(middleware, role) {
  let result = { status: 200 };
  middleware({ user: { role } }, {
    status(code) { result = { status: code }; return this; },
    json(value) { result.body = value; return this; },
  }, () => {});
  return result;
}

function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users(
      id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, email TEXT, password_hash TEXT, is_guest INTEGER, display_name TEXT,
      role TEXT, banned INTEGER DEFAULT 0, ban_reason TEXT, deleted INTEGER DEFAULT 0, deleted_at TEXT,
      diamonds_paid INTEGER DEFAULT 0, diamonds_bonus INTEGER DEFAULT 0, points INTEGER DEFAULT 0,
      free_left INTEGER DEFAULT 0, streak INTEGER DEFAULT 0, last_claim TEXT, ref_code TEXT, referred_by INTEGER, ref_paid INTEGER DEFAULT 0
    );
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE wallet_tx(id INTEGER PRIMARY KEY);
    CREATE TABLE points_log(id INTEGER PRIMARY KEY);
    CREATE TABLE payments(id INTEGER PRIMARY KEY);
    CREATE TABLE payment_events(id INTEGER PRIMARY KEY);
    CREATE TABLE blocks(id INTEGER PRIMARY KEY);
    CREATE TABLE reports(id INTEGER PRIMARY KEY);
    CREATE TABLE group_messages(id INTEGER PRIMARY KEY);
    CREATE TABLE posts(id INTEGER PRIMARY KEY AUTOINCREMENT);
    CREATE TABLE notifications(id INTEGER PRIMARY KEY);
    CREATE TABLE admin_logs(id INTEGER PRIMARY KEY);
    CREATE TABLE login_events(id INTEGER PRIMARY KEY);
    CREATE TABLE friends(id INTEGER PRIMARY KEY);
    CREATE TABLE group_bans(id INTEGER PRIMARY KEY);
    CREATE TABLE groups(id INTEGER PRIMARY KEY);
    CREATE TABLE media(id INTEGER PRIMARY KEY);
    CREATE TABLE passkeys(id INTEGER PRIMARY KEY);
    CREATE TABLE device_keys(id INTEGER PRIMARY KEY);
    CREATE TABLE live_sessions(id INTEGER PRIMARY KEY);
  `);
  db.transaction = (fn) => (...args) => {
    db.exec('BEGIN');
    try { const result = fn(...args); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  return db;
}

function run() {
  assert.equal(runGate(adminOnly, 'admin').status, 200);
  assert.equal(runGate(adminOnly, 'superadmin').status, 200); // the Super Admin has full control, admin tools included
  assert.equal(runGate(adminOnly, 'user').status, 403);
  assert.equal(runGate(superadminOnly, 'admin').status, 403);
  assert.equal(runGate(superadminOnly, 'user').status, 403);
  assert.equal(runGate(superadminOnly, 'superadmin').status, 200);

  const db = fixtureDb();
  try {
      db.prepare(`INSERT INTO users(id,uid,email,password_hash,is_guest,display_name,role,diamonds_paid,diamonds_bonus,points,free_left,streak,ref_code)
        VALUES(1,'root','root@example.test','hash',0,'Root','superadmin',25,20,99,4,3,'ROOT')`).run();
      db.prepare(`INSERT INTO users(id,uid,email,password_hash,is_guest,display_name,role)
        VALUES(2,'member','member@example.test','hash',0,'Member','user')`).run();
      db.prepare("INSERT INTO settings(key,value) VALUES('text_cost','99')").run();
      for (const table of ['wallet_tx', 'points_log', 'payments', 'payment_events', 'blocks', 'reports', 'group_messages', 'posts', 'notifications', 'admin_logs', 'login_events', 'friends', 'group_bans', 'groups', 'media', 'passkeys', 'device_keys']) {
        db.exec(`INSERT INTO ${table} DEFAULT VALUES`);
      }

      assert.throws(() => purgeApplicationData(db, 2), /Super Admin account not found/);
      assert.equal(db.prepare('SELECT COUNT(*) count FROM posts').get().count, 1);
      purgeApplicationData(db, 1);

      const users = db.prepare('SELECT * FROM users').all();
      assert.equal(users.length, 1);
      assert.equal(users[0].role, 'superadmin');
      assert.equal(users[0].email, 'root@example.test');
      assert.equal(users[0].password_hash, 'hash');
      assert.equal(users[0].diamonds_paid, 0);
      assert.equal(users[0].diamonds_bonus, 0);
      assert.equal(users[0].points, 0);
      assert.equal(users[0].free_left, DEFAULTS.free_connections);
      assert.equal(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='text_cost'").get().value), 0);
      assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='packs'").get().value), DEFAULTS.packs);
      assert.equal(db.prepare("SELECT COUNT(*) count FROM sqlite_sequence WHERE name='posts'").get().count, 0);
      assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get().seq, 1);
      for (const table of ['wallet_tx', 'points_log', 'payments', 'payment_events', 'blocks', 'reports', 'group_messages', 'posts', 'notifications', 'admin_logs', 'login_events', 'friends', 'group_bans', 'groups', 'media', 'passkeys', 'device_keys']) {
        assert.equal(db.prepare(`SELECT COUNT(*) count FROM ${table}`).get().count, 0, `${table} was not purged`);
      }
    console.log('✅ Super Admin role boundaries and isolated data-purge tests');
  } finally { db.close(); }
}

module.exports = run;
