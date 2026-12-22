const { DEFAULTS, clearSettingsCache } = require('../lib');

const DATA_TABLES = [
  'wallet_tx',
  'points_log',
  'payments',
  'payment_events',
  'blocks',
  'reports',
  'group_messages',
  'posts',
  'notifications',
  'admin_logs',
  'login_events',
  'friends',
  'group_bans',
  'groups',
  'media',
  'passkeys',
  'device_keys',
  'live_sessions',
];

function purgeApplicationData(db, superadminId) {
  const purge = db.transaction(() => {
    const account = db.prepare("SELECT id FROM users WHERE id=? AND role='superadmin' AND deleted=0").get(superadminId);
    if (!account) throw new Error('Super Admin account not found');
    for (const table of DATA_TABLES) db.exec(`DELETE FROM ${table}`);
    db.prepare('DELETE FROM users WHERE id<>?').run(superadminId);
    db.prepare(`UPDATE users SET is_guest=0, banned=0, ban_reason=NULL, deleted=0, deleted_at=NULL,
      diamonds_paid=0, diamonds_bonus=0, points=0, free_left=?, streak=0, last_claim=NULL,
      ref_code=NULL, referred_by=NULL, ref_paid=0 WHERE id=?`).run(DEFAULTS.free_connections, superadminId);
    db.exec("DELETE FROM sqlite_sequence WHERE name!='users'");
    db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='users'").run(superadminId);
    db.exec('DELETE FROM settings');
    const setting = db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');
    for (const [key, value] of Object.entries(DEFAULTS)) setting.run(key, JSON.stringify(value));
    clearSettingsCache();
  });
  purge();
}

module.exports = { purgeApplicationData };
