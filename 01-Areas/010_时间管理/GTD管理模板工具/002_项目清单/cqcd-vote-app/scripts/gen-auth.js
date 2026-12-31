const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const SEED_PATH = path.join(DATA_DIR, 'seed.json');
const AUTH_PATH = process.env.AUTH_FILE || path.join(DATA_DIR, 'auth.json');

const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
const members = seed.members;
const admin = process.env.ADMIN_MEMBER && members.includes(process.env.ADMIN_MEMBER)
  ? process.env.ADMIN_MEMBER
  : members[0];

const users = {};
const plain = [];

for (const m of members) {
  const secret = crypto.randomBytes(16).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(secret, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  users[m] = { salt, hash };
  plain.push({ member: m, secret });
}

fs.mkdirSync(path.dirname(AUTH_PATH), { recursive: true });
fs.writeFileSync(AUTH_PATH, JSON.stringify({ admin, users, created_at: new Date().toISOString() }, null, 2), { mode: 0o600 });

console.log(`Auth hash file written to ${AUTH_PATH} (mode 0600, admin: ${admin})`);
console.log('--- Distribute each credential privately (shown once) ---');
for (const p of plain) {
  console.log(`${p.member}: ${p.secret}`);
}
