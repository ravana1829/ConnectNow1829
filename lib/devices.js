// Device tracking: which accounts log in from which device.
// Normal admins see device ids and account names; only Super Admins see IP addresses.
const db = require('../db');

const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;

function recordLogin(req, user, method) {
  const raw = String((req.body && req.body.deviceId) || '');
  const deviceId = DEVICE_ID.test(raw) ? raw : null;
  const ip = String(req.ip || '').slice(0, 64) || null;
  db.prepare('INSERT INTO login_events(user_id,device_id,ip,method) VALUES(?,?,?,?)').run(user.id, deviceId, ip, method);
}

// Devices (most accounts first), each with the accounts used on it. Search by device id, user name or user ID.
function listDevices({ q = '', includeIp = false } = {}) {
  const search = String(q || '').trim().slice(0, 64);
  const like = `%${search}%`;
  const devices = db.prepare(`SELECT e.device_id, COUNT(DISTINCT e.user_id) accounts, COUNT(*) logins, MIN(e.created_at) first_seen, MAX(e.created_at) last_seen
    FROM login_events e JOIN users u ON u.id=e.user_id
    WHERE e.device_id IS NOT NULL AND u.role='user'
      AND (?='' OR e.device_id LIKE ? OR e.device_id IN (
        SELECT e2.device_id FROM login_events e2 JOIN users u2 ON u2.id=e2.user_id
        WHERE u2.display_name LIKE ? OR CAST(u2.id AS TEXT)=?))
    GROUP BY e.device_id ORDER BY accounts DESC, last_seen DESC LIMIT 100`).all(search, like, like, search);
  const users = db.prepare(`SELECT u.id, u.display_name, u.tag, u.is_guest, u.banned, u.deleted, COUNT(*) logins, MAX(e.created_at) last_login
    FROM login_events e JOIN users u ON u.id=e.user_id WHERE e.device_id=? AND u.role='user' GROUP BY u.id ORDER BY last_login DESC`);
  const ips = db.prepare(`SELECT ip, COUNT(*) logins, MAX(created_at) last_seen FROM login_events
    WHERE device_id=? AND ip IS NOT NULL GROUP BY ip ORDER BY last_seen DESC LIMIT 20`);
  return devices.map((d) => ({ ...d, users: users.all(d.device_id), ...(includeIp ? { ips: ips.all(d.device_id) } : {}) }));
}

module.exports = { recordLogin, listDevices };
