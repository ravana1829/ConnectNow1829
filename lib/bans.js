/* Bans are not forever: every ban (a user account, a whole community group, or one person in a group) lasts
   BAN_HOURS and then opens again by itself. The server clears ended bans every 30 seconds, and a login or
   request from an account whose ban just ended is let in straight away. */
const db = require('../db');

const BAN_HOURS = 12;
const UNTIL_SQL = `datetime('now','+${BAN_HOURS} hours')`; // use inside SQL when a ban is made

function liftExpiredBans() {
  const users = db.prepare("UPDATE users SET banned=0, ban_reason=NULL, ban_until=NULL WHERE banned=1 AND ban_until IS NOT NULL AND ban_until<=datetime('now')").run().changes;
  const groups = db.prepare("UPDATE groups SET banned=0, ban_reason=NULL, ban_until=NULL WHERE banned=1 AND ban_until IS NOT NULL AND ban_until<=datetime('now')").run().changes;
  const people = db.prepare("DELETE FROM group_bans WHERE until IS NOT NULL AND until<=datetime('now')").run().changes;
  return { users, groups, people };
}

const msLeft = (until) => (until ? Date.parse(String(until).replace(' ', 'T') + 'Z') - Date.now() : Infinity);
// "8h 20m" (at least "1m")
function leftText(until) {
  const m = Math.max(1, Math.ceil(msLeft(until) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
// Is this account still banned? A ban whose time is over is cleared here and now.
function stillBanned(u) {
  if (!u || !u.banned) return false;
  if (msLeft(u.ban_until) > 0) return true;
  liftExpiredBans(); u.banned = 0; u.ban_reason = null; u.ban_until = null;
  return false;
}
const suspendedMessage = (u) => `Your account is suspended for ${leftText(u.ban_until)} more. It opens again by itself.${u.ban_reason ? ' Reason: ' + u.ban_reason : ''}`;

module.exports = { BAN_HOURS, UNTIL_SQL, liftExpiredBans, leftText, msLeft, stillBanned, suspendedMessage };
