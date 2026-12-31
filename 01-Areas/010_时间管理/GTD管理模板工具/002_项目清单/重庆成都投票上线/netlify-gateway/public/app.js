const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const label = { 轻: '少走路', 中: '需步行', 高: '坡坎多', 远: '远郊专程' };
const layout = [
  [[0, 303, 165, '解放碑'], [3, 432, 40, '两岸夜景'], [5, 465, 179, '朝天门'], [7, 292, 253, '下半城'], [9, 142, 186, '枇杷山'], [10, 436, 322, '南岸老街'], [13, 15, 115, '鹅岭一带'], [16, 186, 76, '人民广场'], [17, 35, 311, '黄桷坪'], [18, 104, 417, '大足'], [19, 360, 417, '武隆']],
  [[20, 218, 183, '少城 · 成博'], [23, 105, 85, '宽窄巷子'], [25, 9, 191, '浣花溪'], [27, 115, 283, '武侯祠'], [29, 237, 366, '玉林'], [32, 357, 15, '熊猫基地'], [33, 360, 231, '春熙路'], [35, 424, 341, '望江楼'], [36, 311, 108, '望平街'], [37, 463, 140, '东郊记忆'], [38, 9, 476, '三星堆'], [39, 159, 476, '都江堰'], [40, 309, 476, '西岭雪山'], [41, 459, 476, '室内雪场']]
];

let state = { members: [], cats: [], items: [], votes: {}, budget: { buffer: 15, values: [] }, preferences: {} };
let me = '', isAdmin = false, csrfToken = '';
let city = 0, filter = '全部', mc = 0, selected = 0, userLoc = null, currentTab = 'pick';
let pollTimer = null;
let voteQueue = Promise.resolve(), pendingVotes = 0, revision = 0;
let reading = false;
document.addEventListener('visibilitychange',()=>{if(!document.hidden && me) fetchState(true)});
window.addEventListener('online',()=>fetchState(true));

function setSync(text, ok = true) {
  const el = $('syncStatus');
  el.textContent = text;
  el.className = 'badge ' + (ok ? 'ok' : 'warn');
}

function showLogin(members = []) {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  me = ''; isAdmin = false; csrfToken = '';
  $('appRoot').hidden = true;
  $('loginScreen').hidden = false;
  if (members.length && $('loginMember').options.length === 0) {
    members.forEach(m => $('loginMember').add(new Option(m, m)));
  }
  $('loginSecret').value = '';
}

function showApp() {
  $('loginScreen').hidden = true;
  $('appRoot').hidden = false;
  $('meBadge').textContent = `当前：${me}${isAdmin ? '（组织者）' : ''}`;
  if (!pollTimer) pollTimer = setInterval(() => { if(!document.hidden) fetchState(true) }, 15000);
}

async function apiFetch(url, options = {}) {
  const opts = { ...options, credentials: 'same-origin', headers: { ...(options.headers || {}) } };
  const method = (opts.method || 'GET').toUpperCase();
  if (['POST', 'PUT', 'DELETE'].includes(method) && csrfToken) {
    opts.headers['X-CSRF-Token'] = csrfToken;
  }
  const res = await fetch(url, opts);
  if (res.status === 401 && url !== '/api/auth/login') {
    const info = await fetch('/api/auth/me').then(r => r.json()).catch(() => ({}));
    showLogin(info.members || state.members);
    throw new Error('会话已过期，请重新登录');
  }
  return res;
}

function safeHref(url) {
  if (!url) return '';
  try {
    const u = new URL(url, location.origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u.toString() : '';
  } catch { return ''; }
}

function cityNameOf(item) {
  if (item.city === 0) return '重庆市';
  if (item.city === 1) return '成都市';
  return item.kind === 'meal' ? '重庆市' : '成都市';
}

function amapUrl(item) {
  const poi = item.poi || item.name;
  const cn = cityNameOf(item);
  if (userLoc) {
    return `https://uri.amap.com/navigation?from=${userLoc.lng},${userLoc.lat},我的位置&to=,,${encodeURIComponent(poi)}&mode=bus&src=cqcd&callnative=1`;
  }
  return safeHref(item.map) || `https://uri.amap.com/search?keyword=${encodeURIComponent(poi)}&city=${encodeURIComponent(cn)}&view=map&callnative=1`;
}

function baiduUrl(item) {
  const poi = item.poi || item.name;
  const cn = cityNameOf(item);
  if (userLoc) {
    return `https://api.map.baidu.com/direction?origin=latlng:${userLoc.lat},${userLoc.lng}|name:我的位置&destination=name:${encodeURIComponent(poi)}|region:${encodeURIComponent(cn)}&mode=transit&output=html&src=webapp.cqcd`;
  }
  return `https://api.map.baidu.com/geocoder?address=${encodeURIComponent(cn + poi)}&output=html&src=webapp.cqcd`;
}

function link(url, t) {
  const clean = safeHref(url);
  if (!clean) return '';
  return `<a target="_blank" rel="noopener noreferrer" href="${esc(clean)}">${esc(t)} ↗</a>`;
}

function myVotes() {
  return (me && state.votes[me]) ? state.votes[me] : {};
}

function canEditItem(it) {
  return isAdmin || (Boolean(it.is_custom) && it.created_by === me);
}

function getSummary() {
  const bucket = it => (it.city === 0 ? 0 : it.city === 1 ? 1 : it.kind === 'snow' ? 2 : 3);
  return state.items.map(it => {
    const arr = state.members.map(m => Number(state.votes[m]?.[it.id] || 0));
    const filled = arr.filter(Boolean);
    const avg = filled.length ? Number((filled.reduce((a, b) => a + b, 0) / filled.length).toFixed(2)) : null;
    return {
      item: it,
      scores: arr,
      filledCount: filled.length,
      avg,
      allFilled: filled.length === state.members.length,
      conflict: arr.includes(1) && arr.includes(5),
      bucket: bucket(it)
    };
  }).sort((a, b) => a.bucket - b.bucket || (b.avg ?? -1) - (a.avg ?? -1) || a.item.sort_order - b.item.sort_order);
}

function avgMap() {
  const m = {};
  for (const r of getSummary()) m[r.item.id] = r.avg;
  return m;
}

function rateHtml(item) {
  const v = Number(myVotes()[item.id] || 0);
  return '<div class="rate">' + [1, 2, 3, 4, 5].map(n =>
    `<button data-item="${esc(item.id)}" data-n="${n}" aria-pressed="${v === n}" aria-label="${esc(item.name)} ${n}分">${n}</button>`
  ).join('') + '</div>';
}

function cardHtml(r) {
  const img = r.photo
    ? `<img loading="lazy" alt="${esc(r.name)}" src="${esc(r.photo)}">`
    : `<div class="placeholder">暂无实景图</div>`;
  const vid = r.video ? link(r.video, (r.by || '攻略')) : `<span class="dim">${esc(r.by || '')}</span>`;
  return `
    <article class="card" id="item-${esc(r.id)}">
      <button class="photo" data-photo="${esc(r.id)}" aria-label="放大${esc(r.name)}">
        ${img}
        <span>${esc(r.id)}　${esc(r.group)}</span>
      </button>
      <div class="copy">
        <div class="row">
          <h3>${esc(r.name)}</h3>
          <span class="tag ${'高远'.includes(r.level) ? 'hard' : ''}">${label[r.level] || r.level}</span>
        </div>
        <p>${esc(r.why)}</p>
        <div class="dim">${esc(r.note)}</div>
        <div class="links">
          <div>${vid}</div>
          <div class="map-links">
            ${link(amapUrl(r), '高德')}
            ${link(baiduUrl(r), '百度')}
            ${canEditItem(r) ? `<button class="edit-btn" data-edit="${esc(r.id)}">编辑</button>` : ''}
          </div>
        </div>
        ${rateHtml(r)}
      </div>
    </article>`;
}

function updateCounts() {
  const mv = myVotes();
  const mainItems = state.items.filter(it => it.city === 0 || it.city === 1);
  const extraItems = state.items.filter(it => it.city === 2);
  const mainDone = mainItems.filter(it => mv[it.id]).length;
  const extraDone = extraItems.filter(it => mv[it.id]).length;
  const cqCount = state.items.filter(it => it.city === 0).length;
  const cdCount = state.items.filter(it => it.city === 1).length;
  $('cq').textContent = `重庆 ${cqCount}`;
  $('cd').textContent = `成都 ${cdCount}`;
  $('extras').textContent = `吃喝与雪 ${extraItems.length}`;
  $('count').textContent = city === 2 ? `${extraDone} / ${extraItems.length} 附加` : `${mainDone} / ${mainItems.length}`;
  $('left').textContent = mainDone === mainItems.length ? '主票已齐' : '找未填';
  const prog = document.querySelector('progress');
  prog.max = mainItems.length || 1;
  prog.value = mainDone;
}

function drawPick() {
  document.querySelectorAll('[data-city]').forEach(b => b.classList.toggle('active', +b.dataset.city === city));
  document.querySelectorAll('[data-filter]').forEach(b => b.classList.toggle('active', b.dataset.filter === filter));
  $('filters').hidden = city === 2;
  $('special').hidden = $('food').hidden = city !== 2;

  const mv = myVotes();
  const query = $('search').value.trim().toLowerCase();
  const cardItems = state.items.filter(it => {
    if (city === 2) return it.city === 2 && it.kind !== 'meal';
    if (it.city !== city) return false;
    if (filter === '轻' && it.level !== '轻') return false;
    if (filter === '未填' && mv[it.id]) return false;
    if (filter === '高分' && !(mv[it.id] >= 4)) return false;
    if (query && ![it.name, it.group, it.id, it.why, it.note].join(' ').toLowerCase().includes(query)) return false;
    return true;
  });

  $('list').innerHTML = cardItems.map(cardHtml).join('') || '<p class="dim">没有符合条件的地点。</p>';

  if (city === 2) {
    const mealItems = state.items.filter(it => it.city === 2 && it.kind === 'meal');
    $('meals').innerHTML = mealItems.map(m => `
      <article class="meal" id="item-${esc(m.id)}">
        <div class="row" style="justify-content:space-between">
          <h3>${esc(m.id)} ${esc(m.name)}</h3>
          <div class="map-links">
            ${m.video ? link(m.video, m.by || '攻略') : ''}
            ${link(amapUrl(m), '高德')}
            ${link(baiduUrl(m), '百度')}
            ${canEditItem(m) ? `<button class="edit-btn" data-edit="${esc(m.id)}">编辑</button>` : ''}
          </div>
        </div>
        <p class="dim" style="margin:6px 0">${esc(m.why)}</p>
        ${rateHtml(m)}
      </article>`).join('');
  }
  updateCounts();
}

function membersOfNode(i) {
  const seedItems = state.items.filter(it => !it.is_custom && it.kind !== 'meal');
  if (!seedItems[i]) return [];
  if (i === 36 || i === 37) return [seedItems[i]];
  const g = seedItems[i].group;
  return state.items.filter(it => it.group === g && it.kind !== 'meal');
}

function drawAtlas() {
  const isAll = $('scope').value === 'all';
  const am = avgMap();
  const mv = myVotes();
  const valOf = it => isAll ? (am[it.id] || 0) : Number(mv[it.id] || 0);

  $('scopeTip').textContent = isAll
    ? '当前显示四人实时均分（按已打分人数计算）。'
    : `正在看 ${me} 的个人票，可在右侧直接打分。`;

  document.querySelectorAll('[data-m]').forEach(b => b.classList.toggle('active', +b.dataset.m === mc));
  const lines = mc
    ? '<path class="river" d="M -20 54 Q 110 40 100 218 T 355 307 Q 470 295 422 187 T 550 -10"/><path class="road" d="M 32 252 L 495 173 M 248 0 L 315 430"/>'
    : '<path class="river" d="M -10 90 Q 270 -20 579 132 Q 450 268 338 332 T -10 250 M 579 132 L 620 142"/><path class="road" d="M 28 156 L 453 215 M 270 65 L 324 342"/>';

  $('map').innerHTML = `<svg aria-label="片区示意" viewBox="0 0 610 ${mc ? 556 : 500}">${lines}<text x="16" y="25" font-size="15" fill="#416458">北 ↑</text><path d="M0 ${mc ? 449 : 393} h610" stroke="#8ba79a" stroke-dasharray="5 5"/><text x="10" y="${mc ? 469 : 410}" font-size="14" fill="#416458">远郊 · 整日备选</text>` +
    layout[mc].map(([i, x, y, n]) => {
      const list = membersOfNode(i);
      const best = Math.max(0, ...list.map(valOf));
      return `<g class="node ${selected === i ? 'chosen' : ''}" transform="translate(${x} ${y})" role="button" tabindex="0" data-id="${i}"><rect width="137" height="62" rx="12"/><text x="68" y="25" text-anchor="middle">${n}</text><text class="score" x="68" y="47" text-anchor="middle">${list.length} 项 · ${best ? best + ' 分' : '未评'}</text></g>`;
    }).join('') + '</svg>';

  const cur = layout[mc].find(a => a[0] === selected) || layout[mc][0];
  selected = cur[0];
  const list = membersOfNode(selected);
  $('area').innerHTML = `<h3>${cur[3]}</h3>` + list.map(r => `
    <div class="place">
      <div class="row">
        ${r.photo ? `<img loading="lazy" decoding="async" alt="${esc(r.name)}" src="${esc(r.photo)}">` : ''}
        <div><b>${esc(r.id)} ${esc(r.name)}</b><br>${label[r.level] || r.level} · ${valOf(r) || '—'} 分</div>
      </div>
      <p>${esc(r.note || r.why)}</p>
      ${!isAll ? rateHtml(r) : ''}
      <div class="row note">
        <button data-open="${esc(r.id)}">查看卡片</button>
        ${link(amapUrl(r), '高德')}
        ${link(baiduUrl(r), '百度')}
      </div>
    </div>`).join('');
}

function drawGroup() {
  const totalItems = state.items.length;
  $('memberProgress').innerHTML = state.members.map(m => {
    const cnt = Object.keys(state.votes[m] || {}).length;
    return `<span class="badge ${cnt >= 40 ? 'ok' : ''}">${esc(m)}：${cnt} / ${totalItems}</span>`;
  }).join('');

  const rows = getSummary();
  const head = ['地点', ...state.members, '已评', '均分', '片区'];
  $('results').innerHTML = `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(r => `<tr${r.conflict ? ' data-conflict' : ''}>
      <td><button data-open="${esc(r.item.id)}">${esc(r.item.id)} ${esc(r.item.name)}</button></td>
      ${r.scores.map(s => `<td>${s || '—'}</td>`).join('')}
      <td>${r.filledCount}/${state.members.length}</td>
      <td class="avg">${r.avg === null ? '—' : r.avg.toFixed(2)}</td>
      <td>${esc(r.item.group)}</td>
    </tr>`).join('') + '</tbody></table>';

  $('prefBody').innerHTML = state.members.map(m => {
    const p = state.preferences[m] || {};
    const dis = m === me ? '' : 'disabled';
    return `<tr data-pref-member="${esc(m)}">
      <td><b>${esc(m)}${m === me ? '（我）' : ''}</b></td>
      <td><input ${dis} data-pf="must_keep" value="${esc(p.must_keep || '')}" placeholder="如：渝18 交通茶馆"></td>
      <td><input ${dis} data-pf="wake_time" value="${esc(p.wake_time || '')}" placeholder="如：9:00"></td>
      <td><input ${dis} data-pf="walk_limit" value="${esc(p.walk_limit || '')}" placeholder="如：1万步"></td>
      <td><input ${dis} data-pf="ride_limit" value="${esc(p.ride_limit || '')}" placeholder="如：2小时"></td>
    </tr>`;
  }).join('');
}

function drawBudget() {
  $('buffer').value = String(state.budget.buffer || 15);
  const vals = state.budget.values || [];
  if (!$('costs').children.length) {
    $('costs').innerHTML = state.cats.map((c, i) =>
      `<tr><td>${esc(c)}</td><td><input type="number" min="0" step=".01" inputmode="decimal" data-bi="${i * 2}" placeholder="待填"></td><td><input type="number" min="0" step=".01" inputmode="decimal" data-bi="${i * 2 + 1}" placeholder="待填"></td></tr>`
    ).join('');
  }
  document.querySelectorAll('#costs input').forEach(inp => {
    const i = +inp.dataset.bi;
    if (document.activeElement !== inp) inp.value = vals[i] ?? '';
  });
  calcBudgetView();
}

function calcBudgetView() {
  const fields = Array.from(document.querySelectorAll('#costs input'));
  const raw = fields.map(f => f.value);
  const rate = Number($('buffer').value) / 100;
  const sum = n => raw.reduce((s, v, i) => s + (i % 2 === n ? Math.round(Number(v || 0) * 100) : 0), 0);
  const base = sum(0), actual = sum(1), total = Math.round(base / (1 - rate)), reserve = total - base;
  const cash = c => '¥' + (c / 100).toFixed(2);
  const has = n => raw.some((x, i) => x !== '' && i % 2 === n);
  const show = (n, c) => has(n) ? cash(c) : '待填';
  $('totals').innerHTML = [
    ['含备用金预算', show(0, total)],
    ['人均预算', show(0, total / (state.members.length || 4))],
    ['已花合计', show(1, actual)]
  ].map(([t, v]) => `<div><small>${t}</small><p class="money">${v}</p></div>`).join('');
  $('balance').textContent = `已填 ${raw.filter((x, i) => i % 2 === 0 && x !== '').length} / ${state.cats.length} 项预算。备用金 ${show(0, reserve)}。` +
    (has(0) && has(1) ? `按已填金额${actual > total ? '超支 ' : '剩余 '}${cash(Math.abs(total - actual))}。` : '');
}

function buildPrintHtml() {
  const rows = getSummary();
  const vals = state.budget.values || [];
  const rate = (state.budget.buffer || 15) / 100;
  const sum = n => vals.reduce((s, v, i) => s + (i % 2 === n ? Math.round(Number(v || 0) * 100) : 0), 0);
  const base = sum(0), actual = sum(1), total = Math.round(base / (1 - rate)), reserve = total - base;
  const cash = c => '¥' + (c / 100).toFixed(2);

  $('printOnly').innerHTML = `
    <h1>重庆成都四人旅行投票汇总报告</h1>
    <p>导出时间：${new Date().toLocaleString('zh-CN')}</p>
    <h2>一、选点打分汇总</h2>
    <table>
      <thead><tr><th>编号</th><th>地点</th>${state.members.map(m => `<th>${esc(m)}</th>`).join('')}<th>均分</th><th>片区</th><th>状态</th></tr></thead>
      <tbody>${rows.map(r => `<tr${r.conflict ? ' style="background:#fde8d6"' : ''}>
        <td>${esc(r.item.id)}</td><td>${esc(r.item.name)}</td>
        ${r.scores.map(s => `<td>${s || '—'}</td>`).join('')}
        <td><b>${r.avg === null ? '—' : r.avg.toFixed(2)}</b></td>
        <td>${esc(r.item.group)}</td>
        <td>${r.conflict ? '分歧待聊' : (r.allFilled ? '已齐' : '未齐')}</td>
      </tr>`).join('')}</tbody>
    </table>
    <h2>二、成员个人偏好</h2>
    <table>
      <thead><tr><th>成员</th><th>最舍不得删</th><th>最早起床</th><th>步行上限</th><th>单程车程</th></tr></thead>
      <tbody>${state.members.map(m => {
        const p = state.preferences[m] || {};
        return `<tr><td>${esc(m)}</td><td>${esc(p.must_keep || '—')}</td><td>${esc(p.wake_time || '—')}</td><td>${esc(p.walk_limit || '—')}</td><td>${esc(p.ride_limit || '—')}</td></tr>`;
      }).join('')}</tbody>
    </table>
    <h2>三、四人预算</h2>
    <table>
      <thead><tr><th>项目</th><th>计划合计</th><th>实际合计</th></tr></thead>
      <tbody>
        ${state.cats.map((c, i) => `<tr><td>${esc(c)}</td><td>${esc(vals[i * 2] || '待填')}</td><td>${esc(vals[i * 2 + 1] || '待填')}</td></tr>`).join('')}
        <tr><td>备用金（${state.budget.buffer}%）</td><td>${base ? cash(reserve) : '待填'}</td><td>—</td></tr>
        <tr><td><b>合计</b></td><td><b>${base ? cash(total) : '待填'}</b></td><td><b>${actual ? cash(actual) : '待填'}</b></td></tr>
        <tr><td><b>人均</b></td><td><b>${base ? cash(total / 4) : '待填'}</b></td><td><b>${actual ? cash(actual / 4) : '待填'}</b></td></tr>
      </tbody>
    </table>`;
}

function renderAll() {
  drawPick();
  if (currentTab === 'atlasPage') drawAtlas();
  if (currentTab === 'group') drawGroup();
  if (currentTab === 'budget') drawBudget();
}

async function fetchState(silent = false) {
  if (!me || reading || pendingVotes) return;
  const start = revision, user = me;
  reading = true;
  if (!silent) setSync('同步中...', true);
  try {
    const res = await apiFetch('/api/state');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const fresh = await res.json();
    if(start !== revision || pendingVotes || me !== user) return;
    if (fresh.me !== user) return location.reload();
    const changed = JSON.stringify(state) !== JSON.stringify(fresh);
    state = fresh;
    if(changed || !silent) renderAll();
    setSync('已同步', true);
  } catch {
    if(!pendingVotes) setSync('同步失败，稍后自动重试', false);
  } finally { reading = false; }
}

async function submitVote(itemId, score) {
  if (!me) return;
  $('notice').textContent = '';
  if (!state.votes[me]) state.votes[me] = {};
  const prev = state.votes[me][itemId] || 0;
  const next = prev === score ? 0 : score;
  if (next === 0) delete state.votes[me][itemId];
  else state.votes[me][itemId] = next;

  renderAll();
  setSync('保存中...', true);
  const actor = me, session = csrfToken;
  pendingVotes++; revision++;
  voteQueue = voteQueue.then(async () => {
    try {
      if (me !== actor || session !== csrfToken) return;
      const res = await apiFetch('/api/votes', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({item_id:itemId,score:next}), keepalive:true
      });
      if (!res.ok || !(await res.json()).ok) throw Error('save failed');
    } catch {
      $('notice').textContent = '有评分未能确认，正在刷新云端记录。请核对后重新打分。';
    } finally {
      pendingVotes--;
      if (!pendingVotes && me === actor) {
        if ($('notice').textContent) fetchState(false);
        else setSync('已同步',true);
      }
    }
  });
  return voteQueue;
}

function showPhoto(id) {
  const r = state.items.find(it => it.id === id);
  if (!r) return;
  $('popTitle').textContent = `${r.id} · ${r.name}`;
  $('popContent').innerHTML = `
    ${r.photo ? `<img alt="${esc(r.name)}" src="${esc(r.photo)}">` : '<p class="dim">暂无实景图</p>'}
    <p>${esc(r.why)}</p>
    <p class="dim">${esc(r.note)}</p>
    <p>${r.video ? link(r.video, `${r.by || '攻略'} · ${r.title || r.name}`) : ''}</p>
    <p class="row" style="justify-content:flex-start">${link(amapUrl(r), '高德地图导航')}　${link(baiduUrl(r), '百度地图导航')}${canEditItem(r) ? `　<button data-edit="${esc(r.id)}">编辑 / 换图</button>` : ''}</p>
    ${r.source ? `<p class="dim">图源：${link(r.source, r.credit || '查看出处')}</p>` : ''}`;
  $('pop').showModal();
}

function openItemModal(editItem = null) {
  $('itemForm').reset();
  $('fPreview').style.display = 'none';
  if (editItem) {
    $('modalTitle').textContent = `编辑 · ${editItem.id} ${editItem.name}`;
    $('editId').value = editItem.id;
    $('fCity').value = String(editItem.city);
    $('fKind').value = editItem.kind;
    $('fName').value = editItem.name;
    $('fGroup').value = editItem.group;
    $('fLevel').value = editItem.level;
    $('fPoi').value = editItem.poi;
    $('fWhy').value = editItem.why;
    $('fNote').value = editItem.note;
    $('fVideo').value = editItem.video;
    $('fBy').value = editItem.by;
    if (editItem.photo) {
      $('fPreview').src = editItem.photo;
      $('fPreview').style.display = 'block';
    }
    $('deleteItemBtn').hidden = !(editItem.is_custom && canEditItem(editItem));
  } else {
    $('modalTitle').textContent = '新增景点 / 吃喝';
    $('editId').value = '';
    $('fCity').value = String(city);
    $('fKind').value = city === 2 ? 'meal' : 'spot';
    $('fBy').value = me;
    $('deleteItemBtn').hidden = true;
  }
  $('itemModal').showModal();
}

async function compressImage(file) {
  if (!file || !file.type.startsWith('image/')) return file;
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const max = 1280;
      let w = img.width, h = img.height;
      if (w > max || h > max) {
        if (w >= h) { h = Math.round(h * max / w); w = max; }
        else { w = Math.round(w * max / h); h = max; }
      }
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      c.toBlob(blob => resolve(blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file), 'image/jpeg', 0.82);
    };
    img.onerror = () => resolve(file);
    img.src = URL.createObjectURL(file);
  });
}

function switchTab(id) {
  currentTab = id;
  for (const b of document.querySelectorAll('[data-tab]')) {
    b.classList.toggle('active', b.dataset.tab === id);
    $(b.dataset.tab).hidden = b.dataset.tab !== id;
  }
  fetchState(true);
  window.scrollTo(0, 0);
}

function openItemCard(itemId) {
  const it = state.items.find(x => x.id === itemId);
  if (!it) return;
  city = it.city;
  filter = '全部';
  $('search').value = '';
  switchTab('pick');
  setTimeout(() => {
    const el = $('item-' + itemId);
    if (el) el.scrollIntoView({ block: 'center' });
  }, 80);
}

$('loginForm').onsubmit = async e => {
  e.preventDefault();
  $('loginErr').textContent = '';
  $('loginBtn').disabled = true;
  try {
    const res = await fetch('/api/auth/login?initial=1', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member: $('loginMember').value, secret: $('loginSecret').value })
    });
    const data = await res.json();
    if (!res.ok) {
      $('loginErr').textContent = data.error || '登录失败';
      return;
    }
    me = data.member;
    isAdmin = Boolean(data.isAdmin);
    csrfToken = data.csrfToken;
    await startApp(data.initial);
  } catch {
    $('loginErr').textContent = '网络异常，请重试';
  } finally {
    $('loginBtn').disabled = false;
  }
};

$('logoutBtn').onclick = async () => {
  try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch {}
  showLogin(state.members);
};

document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.tab) switchTab(d.tab);
  if (d.city !== undefined) { city = +d.city; filter = '全部'; $('search').value = ''; drawPick(); }
  if (d.filter) { filter = d.filter; drawPick(); }
  if (d.photo) showPhoto(d.photo);
  if (d.edit) {
    if ($('pop').open) $('pop').close();
    openItemModal(state.items.find(x => x.id === d.edit));
  }
  if (d.open) openItemCard(d.open);
  if (d.m !== undefined) { mc = +d.m; selected = mc ? 20 : 0; drawAtlas(); }
  if (d.item && d.n) submitVote(d.item, +d.n);
});

$('search').oninput = drawPick;
$('scope').onchange = drawAtlas;
$('closePop').onclick = () => $('pop').close();
$('addSpotBtn').onclick = () => openItemModal(null);
$('closeModal').onclick = $('cancelModal').onclick = () => $('itemModal').close();
$('refreshBtn').onclick = () => fetchState(false);
$('mapAll').onclick = () => { $('scope').value = 'all'; switchTab('atlasPage'); };

$('left').onclick = () => {
  const mv = myVotes();
  const next = state.items.find(it => (it.city === 0 || it.city === 1) && !mv[it.id]);
  if (next) openItemCard(next.id);
  else switchTab('group');
};

$('locBtn').onclick = () => {
  if (!navigator.geolocation) {
    $('notice').textContent = '当前浏览器不支持定位，地图链接仍可直接打开高德/百度。';
    return;
  }
  $('locBtn').textContent = '定位中...';
  navigator.geolocation.getCurrentPosition(pos => {
    userLoc = { lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) };
    $('locBtn').textContent = '已定位';
    $('locBtn').classList.add('active');
    $('notice').textContent = '已获取当前位置，高德/百度链接将直接规划路线。';
    renderAll();
  }, () => {
    $('locBtn').textContent = '定位';
    $('notice').textContent = '未能获取浏览器定位（非 HTTPS 环境或未授权），点高德/百度仍可直接在地图 App 内导航。';
  }, { timeout: 8000 });
};

$('map').onclick = e => {
  const node = e.target.closest('[data-id]');
  if (!node) return;
  selected = +node.dataset.id;
  drawAtlas();
  if (innerWidth < 930) $('area').scrollIntoView({ block: 'nearest' });
};

$('fPhoto').onchange = () => {
  const f = $('fPhoto').files[0];
  if (f) {
    $('fPreview').src = URL.createObjectURL(f);
    $('fPreview').style.display = 'block';
  }
};

$('itemForm').onsubmit = async e => {
  e.preventDefault();
  $('saveItemBtn').disabled = true;
  $('saveItemBtn').textContent = '上传中...';
  try {
    const fd = new FormData($('itemForm'));
    const file = $('fPhoto').files[0];
    if (file) fd.set('photo', await compressImage(file));
    const editId = $('editId').value;
    const url = editId ? `/api/items/${encodeURIComponent(editId)}` : '/api/items';
    const method = editId ? 'PUT' : 'POST';
    const res = await apiFetch(url, { method, body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '保存失败');
    $('itemModal').close();
    await fetchState(false);
  } catch (err) {
    alert(err.message || '保存失败');
  } finally {
    $('saveItemBtn').disabled = false;
    $('saveItemBtn').textContent = '保存';
  }
};

$('deleteItemBtn').onclick = async () => {
  const id = $('editId').value;
  if (!id || !confirm('确认删除这个自定义地点吗？')) return;
  const res = await apiFetch(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (res.ok) {
    $('itemModal').close();
    await fetchState(false);
  }
};

let prefTimer = null;
$('prefBody').addEventListener('input', e => {
  const tr = e.target.closest('tr[data-pref-member]');
  if (!tr || tr.dataset.prefMember !== me) return;
  const payload = {};
  tr.querySelectorAll('input[data-pf]').forEach(inp => { payload[inp.dataset.pf] = inp.value; });
  state.preferences[me] = payload;
  clearTimeout(prefTimer);
  setSync('保存中...', true);
  prefTimer = setTimeout(async () => {
    await apiFetch('/api/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    setSync('已同步', true);
  }, 500);
});

let budgetTimer = null;
function saveBudget() {
  calcBudgetView();
  const fields = Array.from(document.querySelectorAll('#costs input'));
  const values = fields.map(f => f.value);
  const buffer = Number($('buffer').value);
  state.budget = { buffer, values };
  clearTimeout(budgetTimer);
  setSync('保存中...', true);
  budgetTimer = setTimeout(async () => {
    await apiFetch('/api/budget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buffer, values })
    });
    setSync('已同步', true);
  }, 500);
}
$('costs').addEventListener('input', saveBudget);
$('buffer').onchange = saveBudget;

$('exportXlsx').onclick = () => { location.href = '/api/export/excel'; };
$('exportMd').onclick = () => { location.href = '/api/export/markdown'; };
$('exportPdf').onclick = $('exportBudgetPdf').onclick = () => { buildPrintHtml(); window.print(); };

$('copyAll').onclick = async () => {
  const res = await apiFetch('/api/export/markdown');
  const text = await res.text();
  await navigator.clipboard.writeText(text);
  $('copyAll').textContent = '已复制 Markdown';
  setTimeout(() => { $('copyAll').textContent = '复制 Obsidian 表格'; }, 2000);
};

$('copyMoney').onclick = async () => {
  const res = await apiFetch('/api/export/markdown');
  const text = await res.text();
  const idx = text.indexOf('## 三、四人预算');
  await navigator.clipboard.writeText(idx >= 0 ? text.slice(idx) : text);
  $('copyMoney').textContent = '已复制预算';
  setTimeout(() => { $('copyMoney').textContent = '复制预算到 Obsidian'; }, 2000);
};

async function startApp(initial) {
  showApp();
  if (!initial || initial.me !== me) return fetchState(false);
  state = initial;
  renderAll();
  setSync('已同步',true);
}

(async function boot() {
  try {
    const info = await fetch('/api/auth/me?initial=1', { credentials: 'same-origin' }).then(r => r.json());
    if (info.authenticated) {
      me = info.member;
      isAdmin = Boolean(info.isAdmin);
      csrfToken = info.csrfToken;
      await startApp(info.initial);
    } else {
      showLogin(info.members || []);
    }
  } catch {
    showLogin(['巫师', '乐子', '战神', '刺客']);
  }
})();
