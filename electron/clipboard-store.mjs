// Clipboard history store: node:sqlite (built into Electron's Node, so no
// native module to rebuild) with every clip body sealed by AES-256-GCM. The
// data key is wrapped by the OS keychain via safeStorage; without it, nothing
// is stored. Only ids, timestamps, sizes and flags are plaintext.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeSettings } from './clipboard-policy.mjs';

export function openClipboardStore(dir, { wrapKey, unwrapKey }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dir, 'clipboard.db'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS clips (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL, sync_allowed INTEGER NOT NULL, fingerprint TEXT NOT NULL UNIQUE, body BLOB NOT NULL);`);
  const meta = key => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value;
  const setMeta = (key, value) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  let wrapped = meta('key');
  if (!wrapped) { wrapped = wrapKey(randomBytes(32)); setMeta('key', wrapped); }
  const key = unwrapKey(Buffer.from(wrapped));
  if (key.length !== 32) throw new Error('clipboard key is invalid');

  const seal = value => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  };
  const open = blob => {
    const buffer = Buffer.from(blob);
    const decipher = createDecipheriv('aes-256-gcm', key, buffer.subarray(0, 12));
    decipher.setAuthTag(buffer.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8'));
  };
  // Keyed, so the dedupe column cannot be used to guess short clips.
  const fingerprint = clip => createHmac('sha256', key).update(clip.text).update('\0').update(clip.png ?? '').digest('hex');
  const row = r => {
    const body = open(r.body);
    return { id: r.id, createdAt: r.created_at, usedAt: r.used_at, pinned: !!r.pinned, bytes: r.bytes, syncAllowed: !!r.sync_allowed,
      text: body.text, html: body.html, png: body.png, source: body.source };
  };

  const store = {
    settings() {
      const raw = meta('settings');
      return normalizeSettings(raw ? JSON.parse(Buffer.from(raw).toString('utf8')) : {});
    },
    saveSettings(next) {
      const settings = normalizeSettings({ ...store.settings(), ...next });
      setMeta('settings', Buffer.from(JSON.stringify(settings)));
      store.prune();
      return settings;
    },
    /** Returns the stored id; a repeat copy moves the existing clip to the top. */
    add(clip, now = Date.now()) {
      const print = fingerprint(clip);
      const existing = db.prepare('SELECT id FROM clips WHERE fingerprint = ?').get(print);
      if (existing) { db.prepare('UPDATE clips SET used_at = ? WHERE id = ?').run(now, existing.id); return existing.id; }
      const id = randomUUID();
      db.prepare('INSERT INTO clips (id, created_at, used_at, bytes, sync_allowed, fingerprint, body) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, now, now, clip.bytes, clip.syncAllowed ? 1 : 0, print,
          seal({ text: clip.text, html: clip.html || '', png: clip.png ? Buffer.from(clip.png).toString('base64') : null, source: clip.source }));
      store.prune(now);
      return id;
    },
    get(id) { const r = db.prepare('SELECT * FROM clips WHERE id = ?').get(id); return r ? row(r) : null; },
    // ponytail: decrypts every row per search; fine at the size cap, add an
    // encrypted token index if histories grow past tens of thousands.
    list({ query = '', limit = 200 } = {}) {
      const needle = String(query).toLowerCase();
      return db.prepare('SELECT * FROM clips ORDER BY pinned DESC, used_at DESC').all().map(row)
        .filter(c => !needle || c.text.toLowerCase().includes(needle) || (c.source ?? '').toLowerCase().includes(needle))
        .slice(0, Math.max(1, Math.min(500, limit)));
    },
    touch(id, now = Date.now()) { db.prepare('UPDATE clips SET used_at = ? WHERE id = ?').run(now, id); },
    pin(id, pinned) { db.prepare('UPDATE clips SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id); },
    remove(id) { return db.prepare('DELETE FROM clips WHERE id = ?').run(id).changes > 0; },
    clear() { db.exec('DELETE FROM clips; VACUUM;'); },
    /** Retention and size cap never drop pinned clips. */
    prune(now = Date.now()) {
      const { retentionDays, maxBytes } = store.settings();
      db.prepare('DELETE FROM clips WHERE pinned = 0 AND used_at < ?').run(now - retentionDays * 86_400_000);
      let total = db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM clips').get().n;
      for (const r of db.prepare('SELECT id, bytes FROM clips WHERE pinned = 0 ORDER BY used_at ASC').all()) {
        if (total <= maxBytes) break;
        db.prepare('DELETE FROM clips WHERE id = ?').run(r.id);
        total -= r.bytes;
      }
    },
    close() { db.close(); },
  };
  return store;
}
