import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { subscriptionEnv, clearBillingCache, isUsageLimitError } from '../src/billing.js';
import { runClaude } from '../src/adapters/claude-cli.js';
import { runCodex } from '../src/adapters/codex-cli.js';
import { Store } from '../src/store.js';
import { Engine } from '../src/engine.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(here, 'fixtures', 'fake-claude.cjs');
const FAKE_CODEX = path.join(here, 'fixtures', 'fake-codex.cjs');
const org = JSON.parse(fs.readFileSync(new URL('../config/org.json', import.meta.url)));
const policy = JSON.parse(fs.readFileSync(new URL('../config/policy.json', import.meta.url)));
org.director.heartbeatMinutes = 0;

let dir;
const saved = {};
const setEnv = (k, v) => { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-bill-'));
  clearBillingCache();
  setEnv('CLAUDE_BIN', FAKE_CLAUDE);
  setEnv('CODEX_BIN', FAKE_CODEX);
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; delete saved[k]; }
  fs.rmSync(dir, { recursive: true, force: true });
});

const opts = () => ({ prompt: 'x', cwd: dir, timeoutMs: 20_000 });

test('APIキー等の従量課金用の環境変数はAIに渡さない', async () => {
  assert.equal(subscriptionEnv({ ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', PATH: '/bin' }).ANTHROPIC_API_KEY, undefined);
  setEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
  setEnv('OPENAI_API_KEY', 'sk-test');
  const out = path.join(dir, 'env.json');
  setEnv('FAKE_ENV_OUT', out);
  const res = await runClaude(opts());
  assert.equal(res.structured.status, 'done');
  const keys = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.ok(!keys.includes('ANTHROPIC_API_KEY'));
  assert.ok(!keys.includes('OPENAI_API_KEY'));
});

test('Claude がAPIキーでログインしていたら実行しない', async () => {
  setEnv('FAKE_AUTH', 'api_key');
  await assert.rejects(runClaude(opts()), (e) => e.code === 'NOT_SUBSCRIPTION');
});

test('Codex がAPIキーでログインしていたら実行しない', async () => {
  setEnv('FAKE_CODEX_AUTH', 'apikey');
  await assert.rejects(runCodex(opts()), (e) => e.code === 'NOT_SUBSCRIPTION');
});

test('利用上限エラーを判別できる', () => {
  assert.ok(isUsageLimitError("You've hit your usage limit"));
  assert.ok(isUsageLimitError('Claude AI usage limit reached|1700000000'));
  assert.ok(!isUsageLimitError('file not found'));
});

function makeEngine() {
  const store = new Store(path.join(dir, 'data'));
  const engine = new Engine({ store, org: structuredClone(org), policy, rootDir: dir, adapterMode: 'real', tickMs: 10 });
  engine.start();
  return { store, engine };
}

test('サブスク以外のログインを検知したら全社を停止して知らせる', async () => {
  setEnv('FAKE_AUTH', 'api_key');
  const { store, engine } = makeEngine();
  const t = engine.createTask({ department: 'research', kind: 'research', title: '調査', description: '' }, 'user');
  await engine.idle();
  assert.equal(t.status, 'queued');
  assert.equal(t.retries, 0);
  assert.equal(store.state.settings.paused, true);
  assert.match(store.state.settings.billingIssue, /従量課金/);
  await engine.stop();
});

test('サブスクの利用上限に達したら追加料金を払わず休止して待つ', async () => {
  setEnv('FAKE_LIMIT', '1');
  const { store, engine } = makeEngine();
  const t = engine.createTask({ department: 'research', kind: 'research', title: '調査', description: '' }, 'user');
  await engine.idle();
  assert.equal(t.status, 'queued');
  assert.equal(t.retries, 0);
  assert.ok(engine.inCooldown());
  // 休止中はディレクターも動かない
  engine.userMessage('進捗は？');
  await engine.idle();
  assert.equal(engine.directorQueue.length, 1);
  // 休止明けに再開できる
  setEnv('FAKE_LIMIT', undefined);
  store.state.settings.cooldownUntil = new Date(Date.now() - 1000).toISOString();
  await engine.idle();
  assert.equal(t.status, 'done');
  await engine.stop();
});
