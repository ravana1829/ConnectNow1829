/* Photos, videos and GIFs in chats (Gmail accounts only).
   Files are saved in /uploads with random names and served at /media/<name>.
   Random chat / live files are deleted after 24 hours, community files after 30 days,
   except files that are part of a report (kept as evidence for the moderators). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../db');
const { getUser, hasGmail } = require('../lib');

const MEDIA_DIR = process.env.DATA_DIR ? path.join(path.resolve(process.env.DATA_DIR), 'uploads') : path.join(__dirname, '..', 'uploads');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

db.exec(`
CREATE TABLE IF NOT EXISTS media(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  file TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_media_created ON media(created_at);
`);

const LIMITS = { image: 5 * 1024 * 1024, gif: 8 * 1024 * 1024, video: 25 * 1024 * 1024 };
const SCOPES = ['chat', 'video', 'group', 'live'];
const KEEP = { chat: '-1 day', video: '-1 day', live: '-1 day', group: '-30 days' };

// Look at the first bytes, never trust the file name or the browser's type.
function detect(buf) {
  if (buf.length < 12) return null;
  const hex = buf.subarray(0, 12).toString('hex'), ascii = buf.subarray(0, 12).toString('latin1');
  if (hex.startsWith('ffd8ff')) return { kind: 'image', ext: 'jpg', mime: 'image/jpeg' };
  if (hex.startsWith('89504e470d0a1a0a')) return { kind: 'image', ext: 'png', mime: 'image/png' };
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return { kind: 'gif', ext: 'gif', mime: 'image/gif' };
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') {
    const animated = buf.includes(Buffer.from('ANIM')); // an animated WEBP counts as a GIF
    return { kind: animated ? 'gif' : 'image', ext: 'webp', mime: 'image/webp' };
  }
  if (ascii.slice(4, 8) === 'ftyp') {
    const brand = ascii.slice(8, 12);
    return { kind: 'video', ext: brand.startsWith('qt') ? 'mov' : 'mp4', mime: brand.startsWith('qt') ? 'video/quicktime' : 'video/mp4' };
  }
  if (hex.startsWith('1a45dfa3')) return { kind: 'video', ext: 'webm', mime: 'video/webm' };
  return null;
}

const isGmail = (userId) => { const u = getUser(userId); return !!(u && hasGmail(u) && !u.deleted && !u.banned); };

function saveUpload(userId, buf, scope, only) {
  const t = detect(buf);
  if (!t) return { error: 'This file type is not allowed. Use a photo, a video or a GIF.' };
  if (only === 'gif' && t.kind !== 'gif') return { error: 'Files: only GIF or animated pictures.' };
  if (buf.length > LIMITS[t.kind]) return { error: `Too big. Max ${Math.round(LIMITS[t.kind] / 1024 / 1024)} MB for ${t.kind === 'gif' ? 'GIFs' : t.kind + 's'}.` };
  const file = crypto.randomBytes(16).toString('hex') + '.' + t.ext;
  fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
  db.prepare('INSERT INTO media(user_id,file,kind,mime,size,scope) VALUES(?,?,?,?,?,?)').run(userId, file, t.kind, t.mime, buf.length, SCOPES.includes(scope) ? scope : 'chat');
  return { url: '/media/' + file, kind: t.kind };
}

// GIFs from the GIF service may only come from its own image servers.
const GIF_HOST = /^https:\/\/(media\.tenor\.com|media\d*\.giphy\.com|i\.giphy\.com)\/[\w\-./%]+$/;
// A media item in a message: one of my own uploads, or a GIF from the GIF service. Anything else is dropped.
function validateMedia(userId, m) {
  if (!m || typeof m !== 'object' || !isGmail(userId)) return null;
  const url = String(m.url || '');
  const own = /^\/media\/([a-f0-9]{32}\.(jpg|png|gif|webp|mp4|mov|webm))$/.exec(url);
  if (own) { const row = db.prepare('SELECT kind FROM media WHERE file=? AND user_id=?').get(own[1], userId); return row ? { url, kind: row.kind } : null; }
  if (GIF_HOST.test(url) && url.length < 500) return { url, kind: 'gif' };
  return null;
}
const mediaLabel = (m) => (m ? `[${m.kind}] ${m.url}` : '');

// Delete old files; files mentioned in a report stay as evidence.
function cleanupMedia() {
  for (const [scope, keep] of Object.entries(KEEP)) {
    const rows = db.prepare('SELECT id, file FROM media WHERE scope=? AND created_at < datetime(\'now\', ?)').all(scope, keep);
    for (const r of rows) {
      if (db.prepare('SELECT 1 FROM reports WHERE evidence LIKE ?').get('%' + r.file + '%')) continue;
      try { fs.unlinkSync(path.join(MEDIA_DIR, r.file)); } catch { /* already gone */ }
      db.prepare('DELETE FROM media WHERE id=?').run(r.id);
    }
  }
}
cleanupMedia();
setInterval(cleanupMedia, 60 * 60 * 1000).unref();

// ---- GIF search (Tenor or GIPHY, whichever key is set) ----
async function searchGifs(q) {
  q = String(q || '').trim().slice(0, 50);
  const tenor = process.env.TENOR_API_KEY, giphy = process.env.GIPHY_API_KEY;
  if (tenor) {
    const u = new URL(q ? 'https://tenor.googleapis.com/v2/search' : 'https://tenor.googleapis.com/v2/featured');
    Object.entries({ key: tenor, client_key: 'connectnow', limit: '24', media_filter: 'tinygif,gif', contentfilter: 'medium', ...(q ? { q } : {}) }).forEach(([k, v]) => u.searchParams.set(k, v));
    const d = await (await fetch(u, { signal: AbortSignal.timeout(6000) })).json();
    return (d.results || []).map((r) => ({ preview: r.media_formats?.tinygif?.url, url: r.media_formats?.gif?.url || r.media_formats?.tinygif?.url })).filter((g) => g.preview && GIF_HOST.test(g.url));
  }
  if (giphy) {
    const u = new URL(q ? 'https://api.giphy.com/v1/gifs/search' : 'https://api.giphy.com/v1/gifs/trending');
    Object.entries({ api_key: giphy, limit: '24', rating: 'pg-13', ...(q ? { q } : {}) }).forEach(([k, v]) => u.searchParams.set(k, v));
    const d = await (await fetch(u, { signal: AbortSignal.timeout(6000) })).json();
    return (d.data || []).map((r) => ({ preview: r.images?.fixed_width_small?.url, url: r.images?.downsized?.url || r.images?.fixed_width?.url })).filter((g) => g.preview && GIF_HOST.test(g.url));
  }
  return null; // no GIF service set up
}

// Account deleted: remove the person's files (except report evidence).
function deleteUserMedia(userId) {
  for (const r of db.prepare('SELECT id, file FROM media WHERE user_id=?').all(userId)) {
    if (db.prepare('SELECT 1 FROM reports WHERE evidence LIKE ?').get('%' + r.file + '%')) continue;
    try { fs.unlinkSync(path.join(MEDIA_DIR, r.file)); } catch { /* already gone */ }
    db.prepare('DELETE FROM media WHERE id=?').run(r.id);
  }
}

module.exports = { deleteUserMedia, MEDIA_DIR, isGmail, saveUpload, validateMedia, mediaLabel, searchGifs, detect };
