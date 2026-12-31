const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const IS_DEV_INSECURE = process.env.DEV_INSECURE_COOKIE === '1';
if (process.env.NODE_ENV === 'production' && IS_DEV_INSECURE) {
  throw new Error('DEV_INSECURE_COOKIE=1 is forbidden when NODE_ENV=production');
}
const COOKIE_NAME = IS_DEV_INSECURE ? 'sid' : '__Host-sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_FILES = 100;
const MAX_UPLOAD_TOTAL_BYTES = 200 * 1024 * 1024;

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');
const IMAGE_DIR = path.join(ROOT, 'public', 'images');
const AUTH_PATH = process.env.AUTH_FILE || path.join(DATA_DIR, 'auth.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

if (!fs.existsSync(AUTH_PATH)) {
  console.error(`Missing auth file at ${AUTH_PATH}. Run: node scripts/gen-auth.js`);
  process.exit(1);
}
const authConfig = JSON.parse(fs.readFileSync(AUTH_PATH, 'utf8'));
const ADMIN_MEMBER = authConfig.admin || '';
const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = crypto.scryptSync('dummy-invalid-secret', DUMMY_SALT, 64, { N: 16384, r: 8, p: 1 });

const seed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'seed.json'), 'utf8'));
const MEMBERS = seed.members;
const CATS = seed.cats;

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
);
if (allowedOrigins.size === 0 && IS_DEV_INSECURE) {
  allowedOrigins.add(`http://127.0.0.1:${PORT}`);
  allowedOrigins.add(`http://localhost:${PORT}`);
}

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

const itemCount = db.prepare('SELECT COUNT(*) AS c FROM items').get().c;
if (itemCount === 0) {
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

const budgetRow = db.prepare('SELECT id FROM budget WHERE id = 1').get();
if (!budgetRow) {
  db.prepare('INSERT INTO budget (id, buffer, values_json, updated_at) VALUES (1, 15, ?, ?)')
    .run('[]', new Date().toISOString());
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function verifyCredential(member, secret) {
  const entry = authConfig.users?.[member];
  const salt = entry ? entry.salt : DUMMY_SALT;
  const expected = entry ? Buffer.from(entry.hash, 'hex') : DUMMY_HASH;
  const derived = crypto.scryptSync(String(secret || ''), salt, 64, { N: 16384, r: 8, p: 1 });
  const match = derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  return Boolean(entry && match);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function makeLimiter(maxHits, windowMs) {
  const map = new Map();
  return {
    check(key) {
      const now = Date.now();
      const arr = (map.get(key) || []).filter(t => now - t < windowMs);
      map.set(key, arr);
      if (arr.length >= maxHits) {
        const retrySec = Math.max(1, Math.ceil((windowMs - (now - arr[0])) / 1000));
        return { ok: false, retrySec };
      }
      return { ok: true, retrySec: 0 };
    },
    hit(key) {
      const now = Date.now();
      const arr = (map.get(key) || []).filter(t => now - t < windowMs);
      arr.push(now);
      map.set(key, arr);
    },
    reset(key) {
      map.delete(key);
    }
  };
}

const loginIpLimiter = makeLimiter(10, 15 * 60 * 1000);
const loginMemberLimiter = makeLimiter(5, 15 * 60 * 1000);
const writeLimiter = makeLimiter(60, 60 * 1000);
const uploadLimiter = makeLimiter(10, 10 * 60 * 1000);

function checkOrigin(req) {
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  let candidate = origin || '';
  if (!candidate && referer) {
    try { candidate = new URL(referer).origin; } catch { return false; }
  }
  if (!candidate) return false;
  if (allowedOrigins.size > 0) return allowedOrigins.has(candidate);
  const proto = req.protocol;
  const host = req.get('host');
  return candidate === `${proto}://${host}`;
}

function sanitizeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch {}
  return null;
}

function safeExcelCell(v) {
  if (typeof v !== 'string') return v;
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

function detectImageExt(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(12);
    const n = fs.readSync(fd, buf, 0, 12, 0);
    if (n >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
    if (n >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return '.png';
    if (n >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return '.gif';
    if (n >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function checkUploadQuota() {
  const files = fs.readdirSync(UPLOAD_DIR);
  if (files.length >= MAX_UPLOAD_FILES) return '上传图片数量已达上限';
  let total = 0;
  for (const f of files) {
    try { total += fs.statSync(path.join(UPLOAD_DIR, f)).size; } catch {}
  }
  if (total >= MAX_UPLOAD_TOTAL_BYTES) return '上传目录空间已达上限';
  return null;
}

function removeUploadedPhoto(photoUrl) {
  if (!photoUrl || !photoUrl.startsWith('/uploads/')) return;
  const target = path.resolve(UPLOAD_DIR, path.basename(photoUrl));
  if (target.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(target)) {
    try { fs.unlinkSync(target); } catch {}
  }
}

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOAD_DIR),
  filename: (_, __, cb) => {
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  }
});
const upload = multer({ storage, limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

function handleUpload(req, res, next) {
  const lim = uploadLimiter.check(req.session.member);
  if (!lim.ok) {
    res.setHeader('Retry-After', String(lim.retrySec));
    return res.status(429).json({ error: '上传过于频繁，请稍后再试' });
  }
  const quotaErr = checkUploadQuota();
  if (quotaErr) return res.status(400).json({ error: quotaErr });

  upload.single('photo')(req, res, err => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '图片不能超过 5MB' });
      return res.status(400).json({ error: '图片上传失败' });
    }
    if (!req.file) return next();
    uploadLimiter.hit(req.session.member);
    const ext = detectImageExt(req.file.path);
    if (!ext) {
      try { fs.unlinkSync(req.file.path); } catch {}
      return res.status(400).json({ error: '仅支持真实 JPEG/PNG/WebP/GIF 图片' });
    }
    const finalName = req.file.filename.replace(/\.tmp$/, ext);
    const finalPath = path.join(UPLOAD_DIR, finalName);
    fs.renameSync(req.file.path, finalPath);
    req.file.filename = finalName;
    req.file.path = finalPath;
    next();
  });
}

function getSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies[COOKIE_NAME];
  if (!sid) return null;
  const row = db.prepare('SELECT sid_hash, member, csrf_token, expires_at FROM sessions WHERE sid_hash = ?').get(sha256Hex(sid));
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE sid_hash = ?').run(row.sid_hash);
    return null;
  }
  return row;
}

function requireAuth(req, res, next) {
  const sess = getSession(req);
  if (!sess) return res.status(401).json({ error: '请先登录' });
  req.session = sess;
  next();
}

function requireCsrf(req, res, next) {
  if (!checkOrigin(req)) return res.status(403).json({ error: '非法请求来源' });
  const token = req.headers['x-csrf-token'];
  if (!req.session || !safeEqualStr(token, req.session.csrf_token)) {
    return res.status(403).json({ error: 'CSRF 校验失败，请刷新重试' });
  }
  next();
}

function requireWriteLimit(req, res, next) {
  const lim = writeLimiter.check(req.session.member);
  if (!lim.ok) {
    res.setHeader('Retry-After', String(lim.retrySec));
    return res.status(429).json({ error: '操作过于频繁，请稍后再试' });
  }
  writeLimiter.hit(req.session.member);
  next();
}

function setSessionCookie(res, sid) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(sid)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (!IS_DEV_INSECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  const parts = [`${COOKIE_NAME}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (!IS_DEV_INSECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((_, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'"
  );
  next();
});

app.use(express.json({ limit: '512kb' }));

app.use('/uploads', requireAuth, express.static(UPLOAD_DIR, { fallthrough: false }));
app.use('/images', requireAuth, express.static(IMAGE_DIR, { fallthrough: false }));
app.get('/', (_, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));
app.get('/style.css', (_, res) => res.sendFile(path.join(ROOT, 'public', 'style.css')));
app.get('/app.js', (_, res) => res.sendFile(path.join(ROOT, 'public', 'app.js')));

app.get('/api/auth/me', (req, res) => {
  const sess = getSession(req);
  if (!sess) return res.json({ authenticated: false, members: MEMBERS });
  res.json({
    authenticated: true,
    member: sess.member,
    isAdmin: sess.member === ADMIN_MEMBER,
    csrfToken: sess.csrf_token
  });
});

app.post('/api/auth/login', (req, res) => {
  if (!checkOrigin(req)) return res.status(403).json({ error: '非法请求来源' });
  const ip = req.ip || 'unknown';
  const member = String(req.body?.member || '').trim();
  const secret = String(req.body?.secret || '');

  const ipCheck = loginIpLimiter.check(ip);
  if (!ipCheck.ok) {
    res.setHeader('Retry-After', String(ipCheck.retrySec));
    return res.status(429).json({ error: '尝试次数过多，请稍后再试' });
  }
  const memCheck = loginMemberLimiter.check(member || '_empty_');
  if (!memCheck.ok) {
    res.setHeader('Retry-After', String(memCheck.retrySec));
    return res.status(429).json({ error: '尝试次数过多，请稍后再试' });
  }

  if (!verifyCredential(member, secret)) {
    loginIpLimiter.hit(ip);
    loginMemberLimiter.hit(member || '_empty_');
    return res.status(401).json({ error: '成员或凭据错误' });
  }

  loginIpLimiter.reset(ip);
  loginMemberLimiter.reset(member);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());

  const sid = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (sid_hash, member, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(sha256Hex(sid), member, csrfToken, now + SESSION_TTL_MS, now);

  setSessionCookie(res, sid);
  res.json({ ok: true, member, isAdmin: member === ADMIN_MEMBER, csrfToken });
});

app.post('/api/auth/logout', requireAuth, requireCsrf, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE sid_hash = ?').run(req.session.sid_hash);
  clearSessionCookie(res);
  res.json({ ok: true });
});

function getFullState() {
  const items = db.prepare('SELECT * FROM items ORDER BY sort_order ASC, id ASC').all().map(r => ({
    id: r.id,
    sort_order: r.sort_order,
    city: r.city,
    kind: r.kind,
    name: r.name,
    tag: r.tag,
    why: r.why,
    level: r.level,
    poi: r.poi,
    note: r.note,
    group: r.group_name,
    title: r.title,
    by: r.by_author,
    video: r.video,
    source: r.source,
    credit: r.credit,
    lic: r.lic,
    map: r.map_url,
    photo: r.photo,
    lat: r.lat,
    lng: r.lng,
    is_custom: Boolean(r.is_custom),
    created_by: r.created_by || ''
  }));

  const voteRows = db.prepare('SELECT member, item_id, score FROM votes').all();
  const votes = {};
  MEMBERS.forEach(m => { votes[m] = {}; });
  for (const v of voteRows) {
    if (!votes[v.member]) votes[v.member] = {};
    votes[v.member][v.item_id] = v.score;
  }

  const b = db.prepare('SELECT buffer, values_json FROM budget WHERE id = 1').get();
  let values = [];
  try { values = JSON.parse(b.values_json || '[]'); } catch {}

  const prefRows = db.prepare('SELECT * FROM preferences').all();
  const preferences = {};
  MEMBERS.forEach(m => {
    preferences[m] = { must_keep: '', wake_time: '', walk_limit: '', ride_limit: '' };
  });
  for (const p of prefRows) {
    preferences[p.member] = {
      must_keep: p.must_keep || '',
      wake_time: p.wake_time || '',
      walk_limit: p.walk_limit || '',
      ride_limit: p.ride_limit || ''
    };
  }

  return { members: MEMBERS, cats: CATS, items, votes, budget: { buffer: b.buffer || 15, values }, preferences };
}

function buildSummary(state) {
  const bucket = it => (it.city === 0 ? 0 : it.city === 1 ? 1 : it.kind === 'snow' ? 2 : 3);
  return state.items.map(it => {
    const scores = MEMBERS.map(m => Number(state.votes[m]?.[it.id] || 0));
    const filled = scores.filter(Boolean);
    const avg = filled.length ? Number((filled.reduce((a, b) => a + b, 0) / filled.length).toFixed(2)) : null;
    const allFilled = filled.length === MEMBERS.length;
    const conflict = scores.includes(1) && scores.includes(5);
    return { item: it, scores, filledCount: filled.length, avg, allFilled, conflict, bucket: bucket(it) };
  }).sort((a, b) => a.bucket - b.bucket || (b.avg ?? -1) - (a.avg ?? -1) || a.item.sort_order - b.item.sort_order);
}

app.get('/api/state', requireAuth, (req, res) => {
  res.json({
    ...getFullState(),
    me: req.session.member,
    isAdmin: req.session.member === ADMIN_MEMBER
  });
});

app.post('/api/votes', requireAuth, requireCsrf, requireWriteLimit, (req, res) => {
  const member = req.session.member;
  const { item_id, score } = req.body || {};
  if (!item_id) return res.status(400).json({ error: '无效的地点' });
  const exists = db.prepare('SELECT id FROM items WHERE id = ?').get(String(item_id));
  if (!exists) return res.status(404).json({ error: '未找到该地点' });

  const n = Number(score);
  if (!Number.isInteger(n) || n < 0 || n > 5) {
    return res.status(400).json({ error: '分数需为 0-5 的整数' });
  }
  if (n === 0) {
    db.prepare('DELETE FROM votes WHERE member = ? AND item_id = ?').run(member, String(item_id));
  } else {
    db.prepare(`
      INSERT INTO votes (member, item_id, score, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(member, item_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at
    `).run(member, String(item_id), n, new Date().toISOString());
  }
  res.json({ ok: true, member });
});

app.post('/api/items', requireAuth, requireCsrf, requireWriteLimit, handleUpload, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    if (req.file) removeUploadedPhoto(`/uploads/${req.file.filename}`);
    return res.status(400).json({ error: '景点名称不能为空' });
  }

  const video = sanitizeHttpUrl(b.video);
  const customMap = sanitizeHttpUrl(b.map);
  if (video === null || customMap === null) {
    if (req.file) removeUploadedPhoto(`/uploads/${req.file.filename}`);
    return res.status(400).json({ error: '外部链接仅支持 http:// 或 https://' });
  }

  const city = [0, 1, 2].includes(Number(b.city)) ? Number(b.city) : 0;
  const kind = b.kind === 'meal' ? 'meal' : (b.kind === 'snow' ? 'snow' : 'spot');
  const prefix = city === 0 ? '渝' : city === 1 ? '蓉' : (kind === 'meal' ? '餐' : '雪');
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM items').get().m;
  const id = `${prefix}+${crypto.randomBytes(2).toString('hex')}`;
  const poi = String(b.poi || name).trim();
  const cityName = city === 0 ? '重庆市' : '成都市';
  const mapUrl = customMap ||
    `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&city=${encodeURIComponent(cityName)}&view=map&callnative=0`;
  const photo = req.file ? `/uploads/${req.file.filename}` : '';

  try {
    db.prepare(`
      INSERT INTO items (
        id, sort_order, city, kind, name, tag, why, level, poi, note,
        group_name, title, by_author, video, source, credit, lic, map_url, photo, is_custom, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      id, maxOrder + 1, city, kind, name, String(b.tag || '小'),
      String(b.why || '').trim(), ['轻', '中', '高', '远'].includes(b.level) ? b.level : '轻',
      poi, String(b.note || '').trim(), String(b.group || '新增备选').trim(),
      String(b.title || name).trim(), String(b.by || req.session.member).trim(),
      video, '', String(b.by || req.session.member).trim(), '',
      mapUrl, photo, req.session.member
    );
    res.json({ ok: true, id });
  } catch (e) {
    if (req.file) removeUploadedPhoto(`/uploads/${req.file.filename}`);
    res.status(400).json({ error: e.message });
  }
});

app.put('/api/items/:id', requireAuth, requireCsrf, requireWriteLimit, handleUpload, (req, res) => {
  const id = req.params.id;
  const old = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!old) {
    if (req.file) removeUploadedPhoto(`/uploads/${req.file.filename}`);
    return res.status(404).json({ error: '未找到该地点' });
  }
  const isAdmin = req.session.member === ADMIN_MEMBER;
  const canEdit = isAdmin || (Boolean(old.is_custom) && old.created_by === req.session.member);
  if (!canEdit) {
    if (req.file) removeUploadedPhoto(`/uploads/${req.file.filename}`);
    return res.status(403).json({ error: '仅创建者或组织者可修改该地点' });
  }

  const b = req.body || {};
  const video = b.video !== undefined ? sanitizeHttpUrl(b.video) : old.video;
  const customMap = b.map !== undefined ? sanitizeHttpUrl(b.map) : '';
  if (video === null || customMap === null) {
    if (req.file) removeUploadedPhoto(`/uploads/${req.file.filename}`);
    return res.status(400).json({ error: '外部链接仅支持 http:// 或 https://' });
  }

  const newPhoto = req.file ? `/uploads/${req.file.filename}` : old.photo;
  const name = b.name !== undefined ? String(b.name).trim() || old.name : old.name;
  const poi = b.poi !== undefined ? String(b.poi).trim() || name : old.poi;
  const city = b.city !== undefined && [0, 1, 2].includes(Number(b.city)) ? Number(b.city) : old.city;
  const cityName = city === 0 ? '重庆市' : '成都市';
  const mapUrl = customMap || (poi !== old.poi
    ? `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&city=${encodeURIComponent(cityName)}&view=map&callnative=0`
    : old.map_url);

  db.prepare(`
    UPDATE items SET
      name = ?, city = ?, level = ?, group_name = ?, why = ?, note = ?,
      poi = ?, video = ?, by_author = ?, map_url = ?, photo = ?
    WHERE id = ?
  `).run(
    name,
    city,
    ['轻', '中', '高', '远'].includes(b.level) ? b.level : old.level,
    b.group !== undefined ? String(b.group).trim() || old.group_name : old.group_name,
    b.why !== undefined ? String(b.why).trim() : old.why,
    b.note !== undefined ? String(b.note).trim() : old.note,
    poi,
    video,
    b.by !== undefined ? String(b.by).trim() : old.by_author,
    mapUrl,
    newPhoto,
    id
  );
  if (req.file && old.photo && old.photo !== newPhoto) removeUploadedPhoto(old.photo);
  res.json({ ok: true });
});

app.delete('/api/items/:id', requireAuth, requireCsrf, requireWriteLimit, (req, res) => {
  const id = req.params.id;
  const row = db.prepare('SELECT is_custom, created_by, photo FROM items WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '未找到该地点' });
  if (!row.is_custom) return res.status(403).json({ error: '初始预设地点不可删除' });
  const isAdmin = req.session.member === ADMIN_MEMBER;
  if (!isAdmin && row.created_by !== req.session.member) {
    return res.status(403).json({ error: '仅创建者或组织者可删除该地点' });
  }
  db.prepare('DELETE FROM votes WHERE item_id = ?').run(id);
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
  removeUploadedPhoto(row.photo);
  res.json({ ok: true });
});

app.post('/api/budget', requireAuth, requireCsrf, requireWriteLimit, (req, res) => {
  const { buffer, values } = req.body || {};
  const buf = Number(buffer) === 20 ? 20 : 15;
  const arr = Array.isArray(values) ? values.slice(0, CATS.length * 2).map(v => String(v ?? '').slice(0, 20)) : [];
  db.prepare('UPDATE budget SET buffer = ?, values_json = ?, updated_at = ? WHERE id = 1')
    .run(buf, JSON.stringify(arr), new Date().toISOString());
  res.json({ ok: true });
});

app.post('/api/preferences', requireAuth, requireCsrf, requireWriteLimit, (req, res) => {
  const member = req.session.member;
  const { must_keep, wake_time, walk_limit, ride_limit } = req.body || {};
  db.prepare(`
    INSERT INTO preferences (member, must_keep, wake_time, walk_limit, ride_limit, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(member) DO UPDATE SET
      must_keep = excluded.must_keep,
      wake_time = excluded.wake_time,
      walk_limit = excluded.walk_limit,
      ride_limit = excluded.ride_limit,
      updated_at = excluded.updated_at
  `).run(
    member,
    String(must_keep || '').slice(0, 200),
    String(wake_time || '').slice(0, 50),
    String(walk_limit || '').slice(0, 50),
    String(ride_limit || '').slice(0, 50),
    new Date().toISOString()
  );
  res.json({ ok: true, member });
});

function buildMarkdown(state) {
  const rows = buildSummary(state);
  const cleanCell = v => String(v ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
  const mdTable = list => list.map(r => '| ' + r.map(cleanCell).join(' | ') + ' |').join('\n');
  const lines = [
    '# 重庆成都四人旅行投票汇总',
    '',
    `> 导出时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`,
    '',
    '## 一、选点打分汇总',
    '',
    mdTable([
      ['编号', '地点', ...MEMBERS, '已评', '均分', '片区', '备注'],
      ['---', '---', ...MEMBERS.map(() => ':---:'), ':---:', ':---:', '---', '---'],
      ...rows.map(r => [
        r.item.id,
        r.item.name,
        ...r.scores.map(s => s || '—'),
        `${r.filledCount}/${MEMBERS.length}`,
        r.avg === null ? '—' : r.avg.toFixed(2),
        r.item.group,
        r.conflict ? '分歧待聊' : (r.allFilled ? '已齐' : '未齐')
      ])
    ]),
    '',
    '## 二、成员个人偏好',
    '',
    mdTable([
      ['成员', '最舍不得删的编号和原因', '最早愿意几点起床', '步行或台阶上限', '能接受的单程车程'],
      ['---', '---', '---', '---', '---'],
      ...MEMBERS.map(m => {
        const p = state.preferences[m] || {};
        return [m, p.must_keep || '—', p.wake_time || '—', p.walk_limit || '—', p.ride_limit || '—'];
      })
    ]),
    '',
    '## 三、四人预算',
    ''
  ];

  const raw = state.budget.values || [];
  const rate = (state.budget.buffer || 15) / 100;
  const sum = n => raw.reduce((s, v, i) => s + (i % 2 === n ? Math.round(Number(v || 0) * 100) : 0), 0);
  const base = sum(0), actual = sum(1);
  const total = Math.round(base / (1 - rate)), reserve = total - base;
  const cash = c => '¥' + (c / 100).toFixed(2);
  lines.push(mdTable([
    ['项目', '计划合计 / 元', '实际合计 / 元'],
    ['---', '---:', '---:'],
    ...CATS.map((c, i) => [c, raw[i * 2] || '待填', raw[i * 2 + 1] || '待填']),
    [`备用金（${state.budget.buffer}%）`, base ? cash(reserve) : '待填', '—'],
    ['合计', base ? cash(total) : '待填', actual ? cash(actual) : '待填'],
    ['人均', base ? cash(total / MEMBERS.length) : '待填', actual ? cash(actual / MEMBERS.length) : '待填']
  ]));
  return lines.join('\n') + '\n';
}

app.get('/api/export/markdown', requireAuth, (_, res) => {
  const md = buildMarkdown(getFullState());
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('重庆成都旅行投票汇总.md')}`);
  res.send(md);
});

app.get('/api/export/excel', requireAuth, async (_, res) => {
  const state = getFullState();
  const rows = buildSummary(state);
  const wb = new ExcelJS.Workbook();
  wb.creator = '重庆成都四人投票系统';

  const ws1 = wb.addWorksheet('选点打分汇总');
  ws1.columns = [
    { header: '编号', key: 'id', width: 10 },
    { header: '城市/分类', key: 'cat', width: 12 },
    { header: '地点', key: 'name', width: 22 },
    { header: '片区', key: 'group', width: 14 },
    { header: '体力', key: 'level', width: 10 },
    ...MEMBERS.map((m, i) => ({ header: m, key: `m${i}`, width: 9 })),
    { header: '已评人数', key: 'cnt', width: 10 },
    { header: '均分', key: 'avg', width: 10 },
    { header: '状态', key: 'status', width: 12 },
    { header: '体验说明', key: 'why', width: 36 }
  ];
  ws1.getRow(1).font = { bold: true };
  const catNames = ['重庆', '成都', '玩雪', '重庆吃喝'];
  for (const r of rows) {
    const obj = {
      id: safeExcelCell(r.item.id),
      cat: catNames[r.bucket],
      name: safeExcelCell(r.item.name),
      group: safeExcelCell(r.item.group),
      level: safeExcelCell(r.item.level),
      cnt: `${r.filledCount}/${MEMBERS.length}`,
      avg: r.avg ?? '',
      status: r.conflict ? '分歧待聊' : (r.allFilled ? '已齐' : '未齐'),
      why: safeExcelCell(r.item.why)
    };
    r.scores.forEach((s, i) => { obj[`m${i}`] = s || ''; });
    const row = ws1.addRow(obj);
    if (r.conflict) {
      row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE8D6' } };
    }
  }

  const ws2 = wb.addWorksheet('成员偏好');
  ws2.columns = [
    { header: '成员', key: 'member', width: 12 },
    { header: '最舍不得删的编号和原因', key: 'must_keep', width: 34 },
    { header: '最早愿意几点起床', key: 'wake_time', width: 18 },
    { header: '步行或台阶上限', key: 'walk_limit', width: 20 },
    { header: '能接受的单程车程', key: 'ride_limit', width: 20 }
  ];
  ws2.getRow(1).font = { bold: true };
  for (const m of MEMBERS) {
    const p = state.preferences[m] || {};
    ws2.addRow({
      member: m,
      must_keep: safeExcelCell(p.must_keep || ''),
      wake_time: safeExcelCell(p.wake_time || ''),
      walk_limit: safeExcelCell(p.walk_limit || ''),
      ride_limit: safeExcelCell(p.ride_limit || '')
    });
  }

  const ws3 = wb.addWorksheet('四人预算');
  ws3.columns = [
    { header: '项目', key: 'cat', width: 22 },
    { header: '计划合计（元）', key: 'plan', width: 16 },
    { header: '实际合计（元）', key: 'actual', width: 16 }
  ];
  ws3.getRow(1).font = { bold: true };
  const raw = state.budget.values || [];
  const rate = (state.budget.buffer || 15) / 100;
  let base = 0, actual = 0;
  CATS.forEach((c, i) => {
    const p = raw[i * 2] ? Number(raw[i * 2]) : '';
    const a = raw[i * 2 + 1] ? Number(raw[i * 2 + 1]) : '';
    if (typeof p === 'number' && !Number.isNaN(p)) base += p;
    if (typeof a === 'number' && !Number.isNaN(a)) actual += a;
    ws3.addRow({ cat: c, plan: p, actual: a });
  });
  const total = base ? Number((base / (1 - rate)).toFixed(2)) : '';
  const reserve = base ? Number((total - base).toFixed(2)) : '';
  ws3.addRow({ cat: `备用金（${state.budget.buffer}%）`, plan: reserve, actual: '' });
  ws3.addRow({ cat: '合计', plan: total, actual: actual || '' });
  ws3.addRow({
    cat: '人均',
    plan: total ? Number((total / MEMBERS.length).toFixed(2)) : '',
    actual: actual ? Number((actual / MEMBERS.length).toFixed(2)) : ''
  });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('重庆成都旅行投票汇总.xlsx')}`);
  await wb.xlsx.write(res);
  res.end();
});

app.listen(PORT, HOST, () => {
  console.log(`cqcd-vote-app running on http://${HOST}:${PORT} (cookie: ${COOKIE_NAME})`);
});
