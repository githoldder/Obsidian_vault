const fs = require('node:fs');
const path = require('node:path');

const MAX_UPLOAD_FILES = 100;
const MAX_UPLOAD_TOTAL_BYTES = 200 * 1024 * 1024;

function hexKey(s) {
  return Buffer.from(String(s), 'utf8').toString('hex');
}

function createBlobStore(seed) {
  const { put, get, del, list } = require('@vercel/blob');
  const MEMBERS = seed.members;
  const CATS = seed.cats;
  const seedItems = seed.items.map((it, idx) => ({
    id: it.id,
    sort_order: idx,
    city: it.city ?? 0,
    kind: it.kind || 'spot',
    name: it.name || '',
    tag: it.tag || '小',
    why: it.why || '',
    level: it.level || '轻',
    poi: it.poi || it.name || '',
    note: it.note || '',
    group: it.group || '其他',
    title: it.title || '',
    by: it.by || '',
    video: it.video || '',
    source: it.source || '',
    credit: it.credit || '',
    lic: it.lic || '',
    map: it.map || '',
    photo: it.photo || '',
    lat: it.lat ?? null,
    lng: it.lng ?? null,
    is_custom: false,
    created_by: ''
  }));
  const seedById = new Map(seedItems.map(it => [it.id, it]));

  async function readJson(pathname, fallback = null) {
    const res = await get(pathname, { access: 'private', useCache: false });
    if (res === null) return fallback;
    if (res.statusCode !== 200 || !res.stream) throw Error('Storage read failed');
    return new Response(res.stream).json();
  }

  // Never overwrite a ballot with a stale copy, even across serverless instances.
  async function updateVote(member, id, score) {
    const key = 'state/votes/' + hexKey(member) + '.json';
    for (let attempt = 0; attempt < 6; attempt++) {
      const current = await get(key, {access:'private',useCache:false});
      if (current && (current.statusCode !== 200 || !current.blob?.etag || !current.stream)) throw Error('Incomplete ballot');
      const marks = current ? await new Response(current.stream).json() : {};
      if (!marks || typeof marks !== 'object' || Array.isArray(marks)) throw Error('Invalid ballot');
      if ((marks[id] || 0) === score) return;
      if (score === 0) delete marks[id]; else marks[id] = score;
      try {
        await put(key, JSON.stringify(marks), {
          access:'private', addRandomSuffix:false, contentType:'application/json',
          ...(current ? {ifMatch:current.blob.etag} : {allowOverwrite:false})
        });
        return;
      } catch (e) {
        if (attempt === 5 || !/precondition|already exists|etag|conflict|conditional/i.test(e.name + ' ' + e.message)) throw e;
        await new Promise(resolve=>setTimeout(resolve,80 * (attempt+1) + Math.random()*120));
      }
    }
  }

  async function writeJson(pathname, data) {
    await put(pathname, JSON.stringify(data), {
      access: 'private',
      allowOverwrite: true,
      addRandomSuffix: false,
      contentType: 'application/json'
    });
  }

  async function listAll(prefix) {
    const out = [];
    let cursor;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      out.push(...page.blobs);
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  }

  return {
    mode: 'vercel-blob',
    async getSession(sidHash) {
      const sess = await readJson(`state/sessions/${sidHash}.json`, null);
      if (!sess) return null;
      if (sess.expires_at < Date.now()) {
        await del(`state/sessions/${sidHash}.json`);
        return null;
      }
      return sess;
    },
    async createSession(sess) {
      await writeJson(`state/sessions/${sess.sid_hash}.json`, sess);
    },
    async deleteSession(sidHash) {
      await del(`state/sessions/${sidHash}.json`);
    },
    async checkLoginLimit(key, maxHits, windowMs) {
      const p = `state/ratelimit/${hexKey(key)}.json`;
      const now = Date.now();
      const rec = await readJson(p, { hits: [] });
      const hits = (rec.hits || []).filter(t => now - t < windowMs);
      if (hits.length >= maxHits) {
        return { ok: false, retrySec: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)) };
      }
      return { ok: true, retrySec: 0 };
    },
    async hitLoginLimit(key, windowMs) {
      const p = `state/ratelimit/${hexKey(key)}.json`;
      const now = Date.now();
      const rec = await readJson(p, { hits: [] });
      const hits = (rec.hits || []).filter(t => now - t < windowMs);
      hits.push(now);
      await writeJson(p, { hits });
    },
    async resetLoginLimit(key) {
      await del(`state/ratelimit/${hexKey(key)}.json`).catch(() => {});
    },
    async getItem(id) {
      const stored = await readJson(`state/items/${hexKey(id)}.json`, null);
      if (stored) return stored;
      return seedById.get(id) || null;
    },
    async getMaxSortOrder() {
      const blobs = await listAll('state/items/');
      let max = seedItems.length - 1;
      const loaded = await Promise.all(blobs.map(b => readJson(b.pathname, null)));
      for (const it of loaded) {
        if (it && typeof it.sort_order === 'number' && it.sort_order > max) max = it.sort_order;
      }
      return max;
    },
    async saveItem(item) {
      await writeJson(`state/items/${hexKey(item.id)}.json`, item);
    },
    async deleteItem(id) {
      await del(`state/items/${hexKey(id)}.json`).catch(() => {});
      await Promise.all(MEMBERS.map(m => updateVote(m,id,0)));
    },
    setVote: updateVote,
    async saveBudget(buffer, values) {
      await writeJson('state/budget.json', { buffer, values, updated_at: new Date().toISOString() });
    },
    async savePreferences(member, prefs) {
      await writeJson(`state/prefs/${hexKey(member)}.json`, { ...prefs, updated_at: new Date().toISOString() });
    },
    async getFullState() {
      const [itemBlobs, budgetDoc, voteDocs, prefDocs] = await Promise.all([
        listAll('state/items/'),
        readJson('state/budget.json', { buffer: 15, values: [] }),
        Promise.all(MEMBERS.map(m => readJson(`state/votes/${hexKey(m)}.json`, {}))),
        Promise.all(MEMBERS.map(m => readJson(`state/prefs/${hexKey(m)}.json`, null)))
      ]);
      const customItems = (await Promise.all(itemBlobs.map(b => readJson(b.pathname, null)))).filter(Boolean);
      const merged = new Map(seedItems.map(it => [it.id, it]));
      for (const it of customItems) merged.set(it.id, it);
      const items = Array.from(merged.values()).sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));

      const votes = {};
      MEMBERS.forEach((m, i) => { votes[m] = voteDocs[i] || {}; });

      const preferences = {};
      MEMBERS.forEach((m, i) => {
        const p = prefDocs[i] || {};
        preferences[m] = {
          must_keep: p.must_keep || '',
          wake_time: p.wake_time || '',
          walk_limit: p.walk_limit || '',
          ride_limit: p.ride_limit || ''
        };
      });

      return {
        members: MEMBERS,
        cats: CATS,
        items,
        votes,
        budget: { buffer: budgetDoc.buffer || 15, values: Array.isArray(budgetDoc.values) ? budgetDoc.values : [] },
        preferences
      };
    },
    async checkUploadQuota() {
      const blobs = await listAll('uploads/');
      if (blobs.length >= MAX_UPLOAD_FILES) return '上传图片数量已达上限';
      const total = blobs.reduce((s, b) => s + (b.size || 0), 0);
      if (total >= MAX_UPLOAD_TOTAL_BYTES) return '上传目录空间已达上限';
      return null;
    },
    async saveUpload(filename, buffer, contentType) {
      await put(`uploads/${filename}`, buffer, {
        access: 'private',
        allowOverwrite: false,
        addRandomSuffix: false,
        contentType
      });
    },
    async readUpload(filename) {
      const res = await get(`uploads/${filename}`, { access: 'private' });
      if (!res || res.statusCode !== 200 || !res.stream) return null;
      const buf = Buffer.from(await new Response(res.stream).arrayBuffer());
      return { buffer: buf, contentType: res.blob?.contentType || 'application/octet-stream' };
    },
    async deleteUpload(filename) {
      await del(`uploads/${filename}`).catch(() => {});
    }
  };
}

function createSqliteStore(seed, rootDir) {
  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = path.join(rootDir, 'data');
  const UPLOAD_DIR = path.join(rootDir, 'public', 'uploads');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  const MEMBERS = seed.members;
  const CATS = seed.cats;
  const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      sort_order INTEGER NOT NULL,
      city INTEGER NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      tag TEXT DEFAULT '小',
      why TEXT DEFAULT '',
      level TEXT DEFAULT '轻',
      poi TEXT DEFAULT '',
      note TEXT DEFAULT '',
      group_name TEXT DEFAULT '自定义',
      title TEXT DEFAULT '',
      by_author TEXT DEFAULT '',
      video TEXT DEFAULT '',
      source TEXT DEFAULT '',
      credit TEXT DEFAULT '',
      lic TEXT DEFAULT '',
      map_url TEXT DEFAULT '',
      photo TEXT DEFAULT '',
      lat REAL,
      lng REAL,
      is_custom INTEGER DEFAULT 0,
      created_by TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS votes (
      member TEXT NOT NULL,
      item_id TEXT NOT NULL,
      score INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (member, item_id)
    );
    CREATE TABLE IF NOT EXISTS budget (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      buffer INTEGER DEFAULT 15,
      values_json TEXT DEFAULT '[]',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS preferences (
      member TEXT PRIMARY KEY,
      must_keep TEXT DEFAULT '',
      wake_time TEXT DEFAULT '',
      walk_limit TEXT DEFAULT '',
      ride_limit TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      sid_hash TEXT PRIMARY KEY,
      member TEXT NOT NULL,
      csrf_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  const itemCols = db.prepare('PRAGMA table_info(items)').all().map(c => c.name);
  if (!itemCols.includes('created_by')) {
    db.exec("ALTER TABLE items ADD COLUMN created_by TEXT DEFAULT ''");
  }
  if (db.prepare('SELECT COUNT(*) AS c FROM items').get().c === 0) {
    const ins = db.prepare(`
      INSERT INTO items (
        id, sort_order, city, kind, name, tag, why, level, poi, note,
        group_name, title, by_author, video, source, credit, lic, map_url, photo, is_custom, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '')
    `);
    seed.items.forEach((it, idx) => {
      ins.run(
        it.id, idx, it.city ?? 0, it.kind || 'spot', it.name || '', it.tag || '小',
        it.why || '', it.level || '轻', it.poi || it.name || '', it.note || '',
        it.group || '其他', it.title || '', it.by || '', it.video || '',
        it.source || '', it.credit || '', it.lic || '', it.map || '', it.photo || ''
      );
    });
  }
  if (!db.prepare('SELECT id FROM budget WHERE id = 1').get()) {
    db.prepare('INSERT INTO budget (id, buffer, values_json, updated_at) VALUES (1, 15, ?, ?)')
      .run('[]', new Date().toISOString());
  }

  const failMap = new Map();
  const mapRow = r => ({
    id: r.id, sort_order: r.sort_order, city: r.city, kind: r.kind, name: r.name, tag: r.tag,
    why: r.why, level: r.level, poi: r.poi, note: r.note, group: r.group_name, title: r.title,
    by: r.by_author, video: r.video, source: r.source, credit: r.credit, lic: r.lic,
    map: r.map_url, photo: r.photo, lat: r.lat, lng: r.lng, is_custom: Boolean(r.is_custom),
    created_by: r.created_by || ''
  });

  return {
    mode: 'sqlite',
    async getSession(sidHash) {
      const row = db.prepare('SELECT sid_hash, member, csrf_token, expires_at FROM sessions WHERE sid_hash = ?').get(sidHash);
      if (!row) return null;
      if (row.expires_at < Date.now()) {
        db.prepare('DELETE FROM sessions WHERE sid_hash = ?').run(row.sid_hash);
        return null;
      }
      return row;
    },
    async createSession(sess) {
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
      db.prepare('INSERT INTO sessions (sid_hash, member, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(sess.sid_hash, sess.member, sess.csrf_token, sess.expires_at, sess.created_at);
    },
    async deleteSession(sidHash) {
      db.prepare('DELETE FROM sessions WHERE sid_hash = ?').run(sidHash);
    },
    async checkLoginLimit(key, maxHits, windowMs) {
      const now = Date.now();
      const arr = (failMap.get(key) || []).filter(t => now - t < windowMs);
      failMap.set(key, arr);
      if (arr.length >= maxHits) {
        return { ok: false, retrySec: Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000)) };
      }
      return { ok: true, retrySec: 0 };
    },
    async hitLoginLimit(key, windowMs) {
      const now = Date.now();
      const arr = (failMap.get(key) || []).filter(t => now - t < windowMs);
      arr.push(now);
      failMap.set(key, arr);
    },
    async resetLoginLimit(key) {
      failMap.delete(key);
    },
    async getItem(id) {
      const r = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
      return r ? mapRow(r) : null;
    },
    async getMaxSortOrder() {
      return db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM items').get().m;
    },
    async saveItem(it) {
      db.prepare(`
        INSERT INTO items (
          id, sort_order, city, kind, name, tag, why, level, poi, note,
          group_name, title, by_author, video, source, credit, lic, map_url, photo, is_custom, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name, city = excluded.city, level = excluded.level,
          group_name = excluded.group_name, why = excluded.why, note = excluded.note,
          poi = excluded.poi, video = excluded.video, by_author = excluded.by_author,
          map_url = excluded.map_url, photo = excluded.photo
      `).run(
        it.id, it.sort_order, it.city, it.kind, it.name, it.tag || '小', it.why || '',
        it.level || '轻', it.poi || it.name, it.note || '', it.group || '新增备选',
        it.title || it.name, it.by || '', it.video || '', it.source || '',
        it.credit || '', it.lic || '', it.map || '', it.photo || '',
        it.is_custom ? 1 : 0, it.created_by || ''
      );
    },
    async deleteItem(id) {
      db.prepare('DELETE FROM votes WHERE item_id = ?').run(id);
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
    },
    async setVote(member, itemId, score) {
      if (score === 0) {
        db.prepare('DELETE FROM votes WHERE member = ? AND item_id = ?').run(member, itemId);
      } else {
        db.prepare(`
          INSERT INTO votes (member, item_id, score, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(member, item_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at
        `).run(member, itemId, score, new Date().toISOString());
      }
    },
    async saveBudget(buffer, values) {
      db.prepare('UPDATE budget SET buffer = ?, values_json = ?, updated_at = ? WHERE id = 1')
        .run(buffer, JSON.stringify(values), new Date().toISOString());
    },
    async savePreferences(member, prefs) {
      db.prepare(`
        INSERT INTO preferences (member, must_keep, wake_time, walk_limit, ride_limit, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(member) DO UPDATE SET
          must_keep = excluded.must_keep,
          wake_time = excluded.wake_time,
          walk_limit = excluded.walk_limit,
          ride_limit = excluded.ride_limit,
          updated_at = excluded.updated_at
      `).run(member, prefs.must_keep, prefs.wake_time, prefs.walk_limit, prefs.ride_limit, new Date().toISOString());
    },
    async getFullState() {
      const items = db.prepare('SELECT * FROM items ORDER BY sort_order ASC, id ASC').all().map(mapRow);
      const votes = {};
      MEMBERS.forEach(m => { votes[m] = {}; });
      for (const v of db.prepare('SELECT member, item_id, score FROM votes').all()) {
        if (!votes[v.member]) votes[v.member] = {};
        votes[v.member][v.item_id] = v.score;
      }
      const b = db.prepare('SELECT buffer, values_json FROM budget WHERE id = 1').get();
      let values = [];
      try { values = JSON.parse(b.values_json || '[]'); } catch {}
      const preferences = {};
      MEMBERS.forEach(m => { preferences[m] = { must_keep: '', wake_time: '', walk_limit: '', ride_limit: '' }; });
      for (const p of db.prepare('SELECT * FROM preferences').all()) {
        preferences[p.member] = {
          must_keep: p.must_keep || '',
          wake_time: p.wake_time || '',
          walk_limit: p.walk_limit || '',
          ride_limit: p.ride_limit || ''
        };
      }
      return { members: MEMBERS, cats: CATS, items, votes, budget: { buffer: b.buffer || 15, values }, preferences };
    },
    async checkUploadQuota() {
      const files = fs.readdirSync(UPLOAD_DIR);
      if (files.length >= MAX_UPLOAD_FILES) return '上传图片数量已达上限';
      let total = 0;
      for (const f of files) {
        try { total += fs.statSync(path.join(UPLOAD_DIR, f)).size; } catch {}
      }
      if (total >= MAX_UPLOAD_TOTAL_BYTES) return '上传目录空间已达上限';
      return null;
    },
    async saveUpload(filename, buffer) {
      fs.writeFileSync(path.join(UPLOAD_DIR, filename), buffer);
    },
    async readUpload(filename) {
      const target = path.resolve(UPLOAD_DIR, path.basename(filename));
      if (!target.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(target)) return null;
      const ext = path.extname(target).toLowerCase();
      const ct = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
      return { buffer: fs.readFileSync(target), contentType: ct };
    },
    async deleteUpload(filename) {
      const target = path.resolve(UPLOAD_DIR, path.basename(filename));
      if (target.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(target)) {
        try { fs.unlinkSync(target); } catch {}
      }
    }
  };
}

function createStore(seed, rootDir) {
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    return createBlobStore(seed);
  }
  if (process.env.VERCEL) throw Error('Missing persistent store');
  return createSqliteStore(seed, rootDir);
}

module.exports = { createStore };
