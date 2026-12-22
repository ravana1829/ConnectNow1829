// Deleting a community group or a whole account. Used by the user themselves (routes/me.js) and by the Super Admin.
const db = require('../db');

function deleteGroup(rt, g) {
  rt.closeGroup(g.id, 'This group was deleted');
  db.prepare('DELETE FROM group_messages WHERE group_id=?').run(g.id);
  db.prepare('DELETE FROM group_bans WHERE group_id=?').run(g.id);
  db.prepare('DELETE FROM groups WHERE id=?').run(g.id);
}

// The account is anonymised (kept as "Deleted user" so old reports / payments still make sense); personal data goes.
function deleteAccount(rt, userId, reason = 'Account deleted') {
  for (const g of db.prepare('SELECT * FROM groups WHERE owner_id=?').all(userId)) deleteGroup(rt, g); // groups the user made go too
  require('./media').deleteUserMedia(userId); // their chat photos / videos
  db.transaction(() => {
    db.prepare(`UPDATE users SET deleted=1, deleted_at=datetime('now'), email=NULL, password_hash=NULL, google_sub=NULL, guest_key_hash=NULL, guest_key_at=NULL, display_name='Deleted user',
      avatar='👤', age=NULL, gender='hidden', ref_code=NULL, referred_by=NULL, ref_paid=0 WHERE id=?`).run(userId);
    db.prepare('UPDATE posts SET hidden=1 WHERE user_id=?').run(userId);
    db.prepare('DELETE FROM group_messages WHERE user_id=?').run(userId);
    db.prepare('DELETE FROM passkeys WHERE user_id=?').run(userId);
    db.prepare('DELETE FROM device_keys WHERE user_id=?').run(userId);
    db.prepare('DELETE FROM blocks WHERE user_id=? OR blocked_id=?').run(userId, userId);
    db.prepare('DELETE FROM friends WHERE user_id=? OR friend_id=?').run(userId, userId);
    db.prepare("UPDATE reports SET evidence=NULL, evidence_deleted_at=datetime('now') WHERE reporter_id=? OR target_id=?").run(userId, userId);
  })();
  rt.kick(userId, reason);
}

module.exports = { deleteGroup, deleteAccount };
