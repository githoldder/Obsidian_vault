const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const ExcelJS = require('exceljs');

const ROOT = path.join(__dirname, '..');
const PORT = 3457;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const AUTH_FILE = path.join(ROOT, 'data', 'auth.test.json');
const DB_FILES = ['app.db', 'app.db-wal', 'app.db-shm'].map(f => path.join(ROOT, 'data', f));

function cleanup() {
  if (fs.existsSync(AUTH_FILE)) fs.unlinkSync(AUTH_FILE);
  for (const f of DB_FILES) if (fs.existsSync(f)) fs.unlinkSync(f);
  const upDir = path.join(ROOT, 'public', 'uploads');
  if (fs.existsSync(upDir)) {
    for (const f of fs.readdirSync(upDir)) fs.unlinkSync(path.join(upDir, f));
  }
}

cleanup();

const genOut = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'gen-auth.js')], {
  env: { ...process.env, AUTH_FILE, ADMIN_MEMBER: '巫师' },
  encoding: 'utf8'
});
const creds = {};
for (const line of genOut.split('\n')) {
  const m = line.match(/^([^:\s]+):\s+(\S+)$/);
  if (m && ['巫师', '乐子', '战神', '刺客'].includes(m[1])) creds[m[1]] = m[2];
}
assert.equal(Object.keys(creds).length, 4, 'Should generate 4 credentials');
const authDisk = fs.readFileSync(AUTH_FILE, 'utf8');
for (const sec of Object.values(creds)) {
  assert.ok(!authDisk.includes(sec), 'auth.json must NOT store plaintext secrets');
}

const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  env: {
    ...process.env,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    DEV_INSECURE_COOKIE: '1',
    ALLOWED_ORIGIN: ORIGIN,
    AUTH_FILE
  }
});
let logs = '';
srv.stdout.on('data', d => { logs += d; });
srv.stderr.on('data', d => { logs += d; });

function extractCookie(res) {
  const sc = res.headers.get('set-cookie') || '';
  return sc.split(';')[0];
}

async function login(member, secret) {
  const res = await fetch(`${ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ member, secret })
  });
  const body = await res.json();
  return { res, body, cookie: extractCookie(res), rawSetCookie: res.headers.get('set-cookie') || '' };
}

(async () => {
  await new Promise(r => setTimeout(r, 1200));

  // 1. Unauthenticated checks
  for (const p of ['/api/state', '/api/export/markdown', '/api/export/excel', '/images/spot_00.jpg']) {
    const r = await fetch(`${ORIGIN}${p}`);
    assert.equal(r.status, 401, `Unauthenticated GET ${p} must return 401`);
  }
  const unauthVote = await fetch(`${ORIGIN}/api/votes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ item_id: '渝01', score: 5 })
  });
  assert.equal(unauthVote.status, 401, 'Unauthenticated vote must return 401');

  // 2. Security headers
  const home = await fetch(`${ORIGIN}/`);
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.ok(home.headers.get('content-security-policy'));

  // 3. Invalid login & uniform error + rate limit
  const bad1 = await login('巫师', 'wrong-secret');
  const badUser = await login('不存在的人', 'wrong-secret');
  assert.equal(bad1.res.status, 401);
  assert.equal(badUser.res.status, 401);
  assert.equal(bad1.body.error, badUser.body.error, 'Login errors must be uniform');

  // Trigger member rate limit (5 failures on 刺客)
  for (let i = 0; i < 5; i++) {
    const r = await login('刺客', 'bad-' + i);
    assert.equal(r.res.status, 401);
  }
  const throttled = await login('刺客', 'bad-6');
  assert.equal(throttled.res.status, 429, '6th failure on same member must return 429');
  assert.ok(Number(throttled.res.headers.get('retry-after')) >= 1);

  // 4. Valid login for 巫师 (admin) & 乐子
  const u1 = await login('巫师', creds['巫师']);
  assert.equal(u1.res.status, 200);
  assert.ok(u1.rawSetCookie.includes('HttpOnly'));
  assert.ok(u1.rawSetCookie.includes('SameSite=Lax'));
  assert.ok(u1.body.csrfToken);

  const u2 = await login('乐子', creds['乐子']);
  assert.equal(u2.res.status, 200);

  // Verify DB does not store plaintext sid
  const rawSid = decodeURIComponent(u1.cookie.split('=')[1]);
  const db = new DatabaseSync(path.join(ROOT, 'data', 'app.db'));
  const sessRows = db.prepare('SELECT sid_hash FROM sessions').all();
  assert.ok(sessRows.length >= 2);
  for (const r of sessRows) {
    assert.notEqual(r.sid_hash, rawSid, 'DB must store hashed sid, not plaintext');
  }
  db.close();

  // 5. CSRF checks
  const noCsrf = await fetch(`${ORIGIN}/api/votes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: u1.cookie },
    body: JSON.stringify({ item_id: '渝01', score: 5 })
  });
  assert.equal(noCsrf.status, 403, 'Missing X-CSRF-Token must return 403');

  const badOrigin = await fetch(`${ORIGIN}/api/votes`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil.example',
      Cookie: u1.cookie,
      'X-CSRF-Token': u1.body.csrfToken
    },
    body: JSON.stringify({ item_id: '渝01', score: 5 })
  });
  assert.equal(badOrigin.status, 403, 'Cross-origin POST must return 403');

  // 6. Session-bound voting identity (impersonation attempt)
  const spoofVote = await fetch(`${ORIGIN}/api/votes`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: ORIGIN,
      Cookie: u1.cookie,
      'X-CSRF-Token': u1.body.csrfToken
    },
    body: JSON.stringify({ member: '乐子', item_id: '渝01', score: 5 })
  });
  assert.equal(spoofVote.status, 200);
  const st = await (await fetch(`${ORIGIN}/api/state`, { headers: { Cookie: u1.cookie } })).json();
  assert.equal(st.votes['巫师']['渝01'], 5, 'Vote must bind to session member 巫师');
  assert.equal(st.votes['乐子']['渝01'], undefined, 'Client-supplied member 乐子 must be ignored');

  // 7. Upload hardening (fake jpg rejected, real PNG accepted) & XSS URL rejection
  const fakeFd = new FormData();
  fakeFd.append('name', '假图测试');
  fakeFd.append('photo', new File([Buffer.from('<script>alert(1)</script>')], 'fake.jpg', { type: 'image/jpeg' }));
  const fakeRes = await fetch(`${ORIGIN}/api/items`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: u1.cookie, 'X-CSRF-Token': u1.body.csrfToken },
    body: fakeFd
  });
  assert.equal(fakeRes.status, 400, 'Fake image magic bytes must be rejected');
  assert.equal(fs.readdirSync(path.join(ROOT, 'public', 'uploads')).length, 0, 'Rejected file must be deleted');

  const xssFd = new FormData();
  xssFd.append('name', '=1+1');
  xssFd.append('video', 'javascript:alert(1)');
  const xssRes = await fetch(`${ORIGIN}/api/items`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: u1.cookie, 'X-CSRF-Token': u1.body.csrfToken },
    body: xssFd
  });
  assert.equal(xssRes.status, 400, 'javascript: URL must be rejected');

  // Real 1x1 PNG + Excel formula-injection payload in name
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const okFd = new FormData();
  okFd.append('name', '=CMD|calc');
  okFd.append('why', '正常景点');
  okFd.append('photo', new File([tinyPng], 'ok.png', { type: 'image/png' }));
  const addRes = await fetch(`${ORIGIN}/api/items`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: u1.cookie, 'X-CSRF-Token': u1.body.csrfToken },
    body: okFd
  });
  assert.equal(addRes.status, 200);
  const { id: customId } = await addRes.json();

  // 8. Authorization: 乐子 cannot delete 巫师's custom item
  const unauthDel = await fetch(`${ORIGIN}/api/items/${encodeURIComponent(customId)}`, {
    method: 'DELETE',
    headers: { Origin: ORIGIN, Cookie: u2.cookie, 'X-CSRF-Token': u2.body.csrfToken }
  });
  assert.equal(unauthDel.status, 403, 'Non-creator non-admin must not delete custom item');

  // 9. Excel export formula neutralization
  const xlsxRes = await fetch(`${ORIGIN}/api/export/excel`, { headers: { Cookie: u1.cookie } });
  assert.equal(xlsxRes.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await xlsxRes.arrayBuffer()));
  const ws1 = wb.getWorksheet('选点打分汇总');
  let foundSafe = false;
  ws1.eachRow(row => {
    if (row.getCell(3).value === "'=CMD|calc") foundSafe = true;
  });
  assert.ok(foundSafe, 'Excel export must neutralize formula-starting cell with leading quote');

  // 10. Creator deletes custom item & uploaded photo is cleaned up
  const okDel = await fetch(`${ORIGIN}/api/items/${encodeURIComponent(customId)}`, {
    method: 'DELETE',
    headers: { Origin: ORIGIN, Cookie: u1.cookie, 'X-CSRF-Token': u1.body.csrfToken }
  });
  assert.equal(okDel.status, 200);
  assert.equal(fs.readdirSync(path.join(ROOT, 'public', 'uploads')).length, 0, 'Deleted item photo must be cleaned up');

  // 11. Logout invalidates session
  const outRes = await fetch(`${ORIGIN}/api/auth/logout`, {
    method: 'POST',
    headers: { Origin: ORIGIN, Cookie: u1.cookie, 'X-CSRF-Token': u1.body.csrfToken }
  });
  assert.equal(outRes.status, 200);
  const afterOut = await fetch(`${ORIGIN}/api/state`, { headers: { Cookie: u1.cookie } });
  assert.equal(afterOut.status, 401, 'Session must be invalidated after logout');

  // 12. Production cookie guard assertion
  const prodCheck = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, NODE_ENV: 'production', DEV_INSECURE_COOKIE: '1', AUTH_FILE, PORT: '3458' }
  });
  const prodExit = await new Promise(resolve => prodCheck.on('exit', resolve));
  assert.notEqual(prodExit, 0, 'Server must refuse DEV_INSECURE_COOKIE=1 in production');

  console.log('ALL_SECURITY_TESTS_PASSED (12/12 suites)');
  srv.kill();
  cleanup();
  process.exit(0);
})().catch(err => {
  console.error('SECURITY_TEST_FAILED:', err, '\nSERVER LOGS:\n', logs);
  srv.kill();
  cleanup();
  process.exit(1);
});
