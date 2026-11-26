import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { Engine } from './engine.js';
import { Notifier } from './notify.js';
import { createServer } from './server.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// .env を読み込む（依存パッケージなし）
const envFile = path.join(rootDir, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined && m[2] !== '') process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const readJson = (f) => JSON.parse(fs.readFileSync(path.join(rootDir, 'config', f), 'utf8'));
const org = readJson('org.json');
const policy = readJson('policy.json');
const dataDir = path.join(rootDir, process.env.DATA_DIR || 'data');
const store = new Store(dataDir);

let token = process.env.DASHBOARD_TOKEN;
const tokenFile = path.join(dataDir, '.token');
if (!token) {
  if (fs.existsSync(tokenFile)) token = fs.readFileSync(tokenFile, 'utf8').trim();
  else {
    token = crypto.randomBytes(24).toString('base64url');
    fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  }
}

const engine = new Engine({ store, org, policy, rootDir, notifier: new Notifier() });
engine.start();

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8787);
createServer({ engine, store, org, rootDir, token }).listen(port, host, () => {
  console.log(`\n  ${org.company.name} 稼働中  →  http://${host}:${port}`);
  console.log(`  モード: ${process.env.AGENT_MODE === 'mock' ? 'mock（AIを呼ばないデモ）' : 'real（claude / codex CLI を使用）'}`);
  console.log(`  ログイントークン: ${process.env.DASHBOARD_TOKEN ? '(DASHBOARD_TOKEN)' : token}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { await engine.stop(); process.exit(0); });
}
