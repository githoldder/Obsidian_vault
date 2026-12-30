const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const seed = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'seed.json'), 'utf8'));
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
    is_custom INTEGER DEFAULT 0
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
`);

const itemCount = db.prepare('SELECT COUNT(*) AS c FROM items').get().c;
if (itemCount === 0) {
  const ins = db.prepare(`
    INSERT INTO items (
      id, sort_order, city, kind, name, tag, why, level, poi, note,
      group_name, title, by_author, video, source, credit, lic, map_url, photo, is_custom
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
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

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOAD_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname || '.jpg').toLowerCase() || '.jpg';
    const safeExt = /^\.(jpg|jpeg|png|webp|gif|heic)$/.test(ext) ? ext : '.jpg';
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 10 * 1024 * 1024 } });

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(ROOT, 'public')));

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
    is_custom: Boolean(r.is_custom)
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
    return {
      item: it,
      scores,
      filledCount: filled.length,
      avg,
      allFilled,
      conflict,
      bucket: bucket(it)
    };
  }).sort((a, b) => a.bucket - b.bucket || (b.avg ?? -1) - (a.avg ?? -1) || a.item.sort_order - b.item.sort_order);
}

app.get('/api/state', (_, res) => {
  res.json(getFullState());
});

app.post('/api/votes', (req, res) => {
  const { member, item_id, score } = req.body || {};
  if (!MEMBERS.includes(member) || !item_id) {
    return res.status(400).json({ error: '无效的成员或地点' });
  }
  const n = Number(score);
  if (!Number.isInteger(n) || n < 0 || n > 5) {
    return res.status(400).json({ error: '分数需为 0-5 的整数' });
  }
  if (n === 0) {
    db.prepare('DELETE FROM votes WHERE member = ? AND item_id = ?').run(member, item_id);
  } else {
    db.prepare(`
      INSERT INTO votes (member, item_id, score, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(member, item_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at
    `).run(member, item_id, n, new Date().toISOString());
  }
  res.json({ ok: true });
});

app.post('/api/items', upload.single('photo'), (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: '景点名称不能为空' });

  const city = [0, 1, 2].includes(Number(b.city)) ? Number(b.city) : 0;
  const kind = b.kind === 'meal' ? 'meal' : (b.kind === 'snow' ? 'snow' : 'spot');
  const prefix = city === 0 ? '渝' : city === 1 ? '蓉' : (kind === 'meal' ? '餐' : '雪');
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM items').get().m;
  const customNum = db.prepare('SELECT COUNT(*) AS c FROM items WHERE is_custom = 1').get().c + 1;
  const id = String(b.id || '').trim() || `${prefix}+${String(customNum).padStart(2, '0')}`;
  const poi = String(b.poi || name).trim();
  const cityName = city === 0 ? '重庆市' : '成都市';
  const mapUrl = String(b.map || '').trim() ||
    `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&city=${encodeURIComponent(cityName)}&view=map&callnative=0`;
  const photo = req.file ? `/uploads/${req.file.filename}` : String(b.photo || '');
  const lat = b.lat !== '' && b.lat != null ? Number(b.lat) : null;
  const lng = b.lng !== '' && b.lng != null ? Number(b.lng) : null;

  try {
    db.prepare(`
      INSERT INTO items (
        id, sort_order, city, kind, name, tag, why, level, poi, note,
        group_name, title, by_author, video, source, credit, lic, map_url, photo, lat, lng, is_custom
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      id, maxOrder + 1, city, kind, name, String(b.tag || '小'),
      String(b.why || '').trim(), ['轻', '中', '高', '远'].includes(b.level) ? b.level : '轻',
      poi, String(b.note || '').trim(), String(b.group || '新增备选').trim(),
      String(b.title || name).trim(), String(b.by || '同伴推荐').trim(),
      String(b.video || '').trim(), '', String(b.by || '同伴上传').trim(), '',
      mapUrl, photo, Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null
    );
    res.json({ ok: true, id });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.put('/api/items/:id', upload.single('photo'), (req, res) => {
  const id = req.params.id;
  const old = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!old) return res.status(404).json({ error: '未找到该地点' });

  const b = req.body || {};
  const photo = req.file ? `/uploads/${req.file.filename}` : (b.photo !== undefined ? String(b.photo) : old.photo);
  const name = b.name !== undefined ? String(b.name).trim() || old.name : old.name;
  const poi = b.poi !== undefined ? String(b.poi).trim() || name : old.poi;
  const city = b.city !== undefined && [0, 1, 2].includes(Number(b.city)) ? Number(b.city) : old.city;
  const cityName = city === 0 ? '重庆市' : '成都市';
  const mapUrl = b.map !== undefined && String(b.map).trim()
    ? String(b.map).trim()
    : (poi !== old.poi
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
    b.video !== undefined ? String(b.video).trim() : old.video,
    b.by !== undefined ? String(b.by).trim() : old.by_author,
    mapUrl,
    photo,
    id
  );
  res.json({ ok: true });
});

app.delete('/api/items/:id', (req, res) => {
  const id = req.params.id;
  const row = db.prepare('SELECT is_custom FROM items WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: '未找到该地点' });
  if (!row.is_custom) return res.status(403).json({ error: '初始预设地点不可删除' });
  db.prepare('DELETE FROM votes WHERE item_id = ?').run(id);
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/budget', (req, res) => {
  const { buffer, values } = req.body || {};
  const buf = Number(buffer) === 20 ? 20 : 15;
  const arr = Array.isArray(values) ? values.map(v => String(v ?? '')) : [];
  db.prepare('UPDATE budget SET buffer = ?, values_json = ?, updated_at = ? WHERE id = 1')
    .run(buf, JSON.stringify(arr), new Date().toISOString());
  res.json({ ok: true });
});

app.post('/api/preferences', (req, res) => {
  const { member, must_keep, wake_time, walk_limit, ride_limit } = req.body || {};
  if (!MEMBERS.includes(member)) return res.status(400).json({ error: '无效成员' });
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
    String(must_keep || ''),
    String(wake_time || ''),
    String(walk_limit || ''),
    String(ride_limit || ''),
    new Date().toISOString()
  );
  res.json({ ok: true });
});

function buildMarkdown(state) {
  const rows = buildSummary(state);
  const mdTable = list => list.map(r => '| ' + r.join(' | ') + ' |').join('\n');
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

app.get('/api/export/markdown', (_, res) => {
  const md = buildMarkdown(getFullState());
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('重庆成都旅行投票汇总.md')}`);
  res.send(md);
});

app.get('/api/export/excel', async (_, res) => {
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
      id: r.item.id,
      cat: catNames[r.bucket],
      name: r.item.name,
      group: r.item.group,
      level: r.item.level,
      cnt: `${r.filledCount}/${MEMBERS.length}`,
      avg: r.avg ?? '',
      status: r.conflict ? '分歧待聊' : (r.allFilled ? '已齐' : '未齐'),
      why: r.item.why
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
    ws2.addRow({ member: m, ...p });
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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`cqcd-vote-app running on http://0.0.0.0:${PORT}`);
});
