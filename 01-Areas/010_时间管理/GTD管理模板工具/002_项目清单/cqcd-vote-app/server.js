const express = require('express');
const multer = require('multer');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { createStore } = require('./lib/store');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const IS_DEV_INSECURE = process.env.DEV_INSECURE_COOKIE === '1';
if (process.env.NODE_ENV === 'production' && IS_DEV_INSECURE) {
  throw new Error('DEV_INSECURE_COOKIE=1 is forbidden when NODE_ENV=production');
}
const COOKIE_NAME = IS_DEV_INSECURE ? 'sid' : '__Host-sid';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const IMAGE_DIR = fs.existsSync(path.join(ROOT, 'assets', 'images'))
  ? path.join(ROOT, 'assets', 'images')
  : path.join(ROOT, 'public', 'images');
const AUTH_PATH = process.env.AUTH_FILE || path.join(DATA_DIR, 'auth.json');

let authConfig;
if (process.env.AUTH_JSON) {
  authConfig = JSON.parse(process.env.AUTH_JSON);
} else if (fs.existsSync(AUTH_PATH)) {
  authConfig = JSON.parse(fs.readFileSync(AUTH_PATH, 'utf8'));
} else {
  console.error(`Missing AUTH_JSON env or auth file at ${AUTH_PATH}. Run: node scripts/gen-auth.js`);
  process.exit(1);
}

const ADMIN_MEMBER = authConfig.admin || '';
const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = crypto.scryptSync('dummy-invalid-secret', DUMMY_SALT, 64, { N: 16384, r: 8, p: 1 });

const seed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'seed.json'), 'utf8'));
const MEMBERS = seed.members;
const CATS = seed.cats;
const store = createStore(seed, ROOT);

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
);
if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
  allowedOrigins.add(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
}
if (process.env.VERCEL_URL) {
  allowedOrigins.add(`https://${process.env.VERCEL_URL}`);
}
if (process.env.VERCEL_BRANCH_URL) {
  allowedOrigins.add(`https://${process.env.VERCEL_BRANCH_URL}`);
}
if (allowedOrigins.size === 0 && IS_DEV_INSECURE) {
  allowedOrigins.add(`http://127.0.0.1:${PORT}`);
  allowedOrigins.add(`http://localhost:${PORT}`);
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
    }
  };
}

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

function detectImageType(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: '.jpg', ct: 'image/jpeg' };
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return { ext: '.png', ct: 'image/png' };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { ext: '.gif', ct: 'image/gif' };
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { ext: '.webp', ct: 'image/webp' };
  return null;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

async function handleUpload(req, res, next) {
  const lim = uploadLimiter.check(req.session.member);
  if (!lim.ok) {
    res.setHeader('Retry-After', String(lim.retrySec));
    return res.status(429).json({ error: '上传过于频繁，请稍后再试' });
  }
  const quotaErr = await store.checkUploadQuota();
  if (quotaErr) return res.status(400).json({ error: quotaErr });

  upload.single('photo')(req, res, async err => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '图片不能超过 4MB' });
      return res.status(400).json({ error: '图片上传失败' });
    }
    if (!req.file) return next();
    uploadLimiter.hit(req.session.member);
    const detected = detectImageType(req.file.buffer);
    if (!detected) {
      return res.status(400).json({ error: '仅支持真实 JPEG/PNG/WebP/GIF 图片' });
    }
    const finalName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${detected.ext}`;
    try {
      await store.saveUpload(finalName, req.file.buffer, detected.ct);
      req.uploadedFilename = finalName;
      next();
    } catch (e) {
      res.status(500).json({ error: '图片保存失败' });
    }
  });
}

async function getSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies[COOKIE_NAME];
  if (!sid) return null;
  return store.getSession(sha256Hex(sid));
}

async function requireAuth(req, res, next) {
  const sess = await getSession(req);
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

const safe = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
app.use((_, res, next) => {
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Robots-Tag','noindex, nofollow');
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

app.get('/uploads/:filename', safe(requireAuth), safe(async (req, res) => {
  const name = path.basename(req.params.filename || '');
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) return res.status(400).end();
  const data = await store.readUpload(name);
  if (!data) return res.status(404).end();
  res.setHeader('Content-Type', data.contentType);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(data.buffer);
}));

app.use('/images', safe(requireAuth), express.static(IMAGE_DIR, { fallthrough: false, setHeaders: res => {
  res.setHeader('Cache-Control','private, max-age=3600');
  res.setHeader('Vary','Cookie');
} }));
app.get('/', (_, res) => {
  // Only the public shell is shared. No session data or member state in HTML.
  res.setHeader('Cache-Control','public, max-age=0, must-revalidate');
  res.setHeader('Vercel-CDN-Cache-Control','public, s-maxage=3600');
  res.sendFile(path.join(ROOT, 'public', 'index.html'));
});
app.get('/style.css', (_, res) => res.sendFile(path.join(ROOT, 'public', 'style.css')));
app.get('/app.js', (_, res) => res.sendFile(path.join(ROOT, 'public', 'app.js')));

async function initialState(req, member) {
  if (req.query.initial !== '1') return undefined;
  try {
    return { ...await store.getFullState(), me: member, isAdmin: member === ADMIN_MEMBER };
  } catch {
    // Let the client retry via the normal state endpoint.
    return undefined;
  }
}

app.get('/api/auth/me', safe(async (req, res) => {
  const sess = await getSession(req);
  if (!sess) return res.json({ authenticated: false, members: MEMBERS });
  res.json({
    authenticated: true,
    member: sess.member,
    isAdmin: sess.member === ADMIN_MEMBER,
    csrfToken: sess.csrf_token,
    initial: await initialState(req, sess.member)
  });
}));

app.post('/api/auth/login', safe(async (req, res) => {
  if (!checkOrigin(req)) return res.status(403).json({ error: '非法请求来源' });
  const ip = req.ip || 'unknown';
  const member = String(req.body?.member || '').trim();
  const secret = String(req.body?.secret || '');
  const windowMs = 15 * 60 * 1000;

  const [ipCheck,memCheck] = await Promise.all([
    store.checkLoginLimit(`ip:${ip}`, 10, windowMs),
    store.checkLoginLimit(`m:${member || '_empty_'}`, 5, windowMs)
  ]);
  if (!ipCheck.ok) {
    res.setHeader('Retry-After', String(ipCheck.retrySec));
    return res.status(429).json({ error: '尝试次数过多，请稍后再试' });
  }
  if (!memCheck.ok) {
    res.setHeader('Retry-After', String(memCheck.retrySec));
    return res.status(429).json({ error: '尝试次数过多，请稍后再试' });
  }

  if (!verifyCredential(member, secret)) {
    await store.hitLoginLimit(`ip:${ip}`, windowMs);
    await store.hitLoginLimit(`m:${member || '_empty_'}`, windowMs);
    return res.status(401).json({ error: '成员或凭据错误' });
  }



  const sid = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await Promise.all([
    store.resetLoginLimit(`ip:${ip}`),
    store.resetLoginLimit(`m:${member}`),
    store.createSession({
    sid_hash: sha256Hex(sid),
    member,
    csrf_token: csrfToken,
    expires_at: now + SESSION_TTL_MS,
    created_at: now
  })]);

  setSessionCookie(res, sid);
  res.json({ ok: true, member, isAdmin: member === ADMIN_MEMBER, csrfToken, initial: await initialState(req, member) });
}));

app.post('/api/auth/logout', safe(requireAuth), requireCsrf, safe(async (req, res) => {
  await store.deleteSession(req.session.sid_hash);
  clearSessionCookie(res);
  res.json({ ok: true });
}));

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

app.get('/api/state', safe(requireAuth), safe(async (req, res) => {
  const full = await store.getFullState();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ...full,
    me: req.session.member,
    isAdmin: req.session.member === ADMIN_MEMBER
  });
}));

app.post('/api/votes', safe(requireAuth), requireCsrf, requireWriteLimit, safe(async (req, res) => {
  const member = req.session.member;
  const { item_id, score } = req.body || {};
  if (!item_id) return res.status(400).json({ error: '无效的地点' });
  const exists = await store.getItem(String(item_id));
  if (!exists) return res.status(404).json({ error: '未找到该地点' });

  const n = Number(score);
  if (!Number.isInteger(n) || n < 0 || n > 5) {
    return res.status(400).json({ error: '分数需为 0-5 的整数' });
  }
  await store.setVote(member, String(item_id), n);
  res.json({ ok: true, member });
}));

app.post('/api/items', safe(requireAuth), requireCsrf, requireWriteLimit, safe(handleUpload), safe(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    if (req.uploadedFilename) await store.deleteUpload(req.uploadedFilename);
    return res.status(400).json({ error: '景点名称不能为空' });
  }

  const video = sanitizeHttpUrl(b.video);
  const customMap = sanitizeHttpUrl(b.map);
  if (video === null || customMap === null) {
    if (req.uploadedFilename) await store.deleteUpload(req.uploadedFilename);
    return res.status(400).json({ error: '外部链接仅支持 http:// 或 https://' });
  }

  const city = [0, 1, 2].includes(Number(b.city)) ? Number(b.city) : 0;
  const kind = b.kind === 'meal' ? 'meal' : (b.kind === 'snow' ? 'snow' : 'spot');
  const prefix = city === 0 ? '渝' : city === 1 ? '蓉' : (kind === 'meal' ? '餐' : '雪');
  const maxOrder = await store.getMaxSortOrder();
  const id = `${prefix}+${crypto.randomBytes(2).toString('hex')}`;
  const poi = String(b.poi || name).trim();
  const cityName = city === 0 ? '重庆市' : '成都市';
  const mapUrl = customMap ||
    `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&city=${encodeURIComponent(cityName)}&view=map&callnative=0`;
  const photo = req.uploadedFilename ? `/uploads/${req.uploadedFilename}` : '';

  const item = {
    id,
    sort_order: maxOrder + 1,
    city,
    kind,
    name,
    tag: String(b.tag || '小'),
    why: String(b.why || '').trim(),
    level: ['轻', '中', '高', '远'].includes(b.level) ? b.level : '轻',
    poi,
    note: String(b.note || '').trim(),
    group: String(b.group || '新增备选').trim(),
    title: String(b.title || name).trim(),
    by: String(b.by || req.session.member).trim(),
    video,
    source: '',
    credit: String(b.by || req.session.member).trim(),
    lic: '',
    map: mapUrl,
    photo,
    lat: null,
    lng: null,
    is_custom: true,
    created_by: req.session.member
  };

  try {
    await store.saveItem(item);
    res.json({ ok: true, id });
  } catch (e) {
    if (req.uploadedFilename) await store.deleteUpload(req.uploadedFilename);
    res.status(400).json({ error: e.message });
  }
}));

app.put('/api/items/:id', safe(requireAuth), requireCsrf, requireWriteLimit, safe(handleUpload), safe(async (req, res) => {
  const id = req.params.id;
  const old = await store.getItem(id);
  if (!old) {
    if (req.uploadedFilename) await store.deleteUpload(req.uploadedFilename);
    return res.status(404).json({ error: '未找到该地点' });
  }
  const isAdmin = req.session.member === ADMIN_MEMBER;
  const canEdit = isAdmin || (Boolean(old.is_custom) && old.created_by === req.session.member);
  if (!canEdit) {
    if (req.uploadedFilename) await store.deleteUpload(req.uploadedFilename);
    return res.status(403).json({ error: '仅创建者或组织者可修改该地点' });
  }

  const b = req.body || {};
  const video = b.video !== undefined ? sanitizeHttpUrl(b.video) : old.video;
  const customMap = b.map !== undefined ? sanitizeHttpUrl(b.map) : '';
  if (video === null || customMap === null) {
    if (req.uploadedFilename) await store.deleteUpload(req.uploadedFilename);
    return res.status(400).json({ error: '外部链接仅支持 http:// 或 https://' });
  }

  const newPhoto = req.uploadedFilename ? `/uploads/${req.uploadedFilename}` : old.photo;
  const name = b.name !== undefined ? String(b.name).trim() || old.name : old.name;
  const poi = b.poi !== undefined ? String(b.poi).trim() || name : old.poi;
  const city = b.city !== undefined && [0, 1, 2].includes(Number(b.city)) ? Number(b.city) : old.city;
  const cityName = city === 0 ? '重庆市' : '成都市';
  const mapUrl = customMap || (poi !== old.poi
    ? `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&city=${encodeURIComponent(cityName)}&view=map&callnative=0`
    : old.map);

  const updated = {
    ...old,
    name,
    city,
    level: ['轻', '中', '高', '远'].includes(b.level) ? b.level : old.level,
    group: b.group !== undefined ? String(b.group).trim() || old.group : old.group,
    why: b.why !== undefined ? String(b.why).trim() : old.why,
    note: b.note !== undefined ? String(b.note).trim() : old.note,
    poi,
    video,
    by: b.by !== undefined ? String(b.by).trim() : old.by,
    map: mapUrl,
    photo: newPhoto
  };

  await store.saveItem(updated);
  if (req.uploadedFilename && old.photo && old.photo.startsWith('/uploads/') && old.photo !== newPhoto) {
    await store.deleteUpload(path.basename(old.photo));
  }
  res.json({ ok: true });
}));

app.delete('/api/items/:id', safe(requireAuth), requireCsrf, requireWriteLimit, safe(async (req, res) => {
  const id = req.params.id;
  const row = await store.getItem(id);
  if (!row) return res.status(404).json({ error: '未找到该地点' });
  if (!row.is_custom) return res.status(403).json({ error: '初始预设地点不可删除' });
  const isAdmin = req.session.member === ADMIN_MEMBER;
  if (!isAdmin && row.created_by !== req.session.member) {
    return res.status(403).json({ error: '仅创建者或组织者可删除该地点' });
  }
  await store.deleteItem(id);
  if (row.photo && row.photo.startsWith('/uploads/')) {
    await store.deleteUpload(path.basename(row.photo));
  }
  res.json({ ok: true });
}));

app.post('/api/budget', safe(requireAuth), requireCsrf, requireWriteLimit, safe(async (req, res) => {
  const { buffer, values } = req.body || {};
  const buf = Number(buffer) === 20 ? 20 : 15;
  const arr = Array.isArray(values) ? values.slice(0, CATS.length * 2).map(v => String(v ?? '').slice(0, 20)) : [];
  await store.saveBudget(buf, arr);
  res.json({ ok: true });
}));

app.post('/api/preferences', safe(requireAuth), requireCsrf, requireWriteLimit, safe(async (req, res) => {
  const member = req.session.member;
  const { must_keep, wake_time, walk_limit, ride_limit } = req.body || {};
  await store.savePreferences(member, {
    must_keep: String(must_keep || '').slice(0, 200),
    wake_time: String(wake_time || '').slice(0, 50),
    walk_limit: String(walk_limit || '').slice(0, 50),
    ride_limit: String(ride_limit || '').slice(0, 50)
  });
  res.json({ ok: true, member });
}));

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

app.get('/api/export/markdown', safe(requireAuth), safe(async (_, res) => {
  const md = buildMarkdown(await store.getFullState());
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('重庆成都旅行投票汇总.md')}`);
  res.send(md);
}));

app.get('/api/export/excel', safe(requireAuth), safe(async (_, res) => {
  const state = await store.getFullState();
  const rows = buildSummary(state);
  const ExcelJS = require('exceljs');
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
}));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const code = err.status === 404 ? 404 : err.status === 400 ? 400 : 503;
  console.error('request error',req.method,err.name,code);
  res.status(code).json({error:code === 503 ? '同步暂时失败，请重试' : '请求无效'});
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`cqcd-vote-app running on http://${HOST}:${PORT} (store: ${store.mode}, cookie: ${COOKIE_NAME})`);
  });
}

module.exports = app;
