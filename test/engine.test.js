import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { Engine } from '../src/engine.js';

process.env.MOCK_DELAY_MS = '0';
const org = JSON.parse(fs.readFileSync(new URL('../config/org.json', import.meta.url)));
const policy = JSON.parse(fs.readFileSync(new URL('../config/policy.json', import.meta.url)));
org.director.heartbeatMinutes = 0;

let dir, store, engine;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-'));
  store = new Store(path.join(dir, 'data'));
  engine = new Engine({ store, org: structuredClone(org), policy, rootDir: dir, adapterMode: 'mock', tickMs: 10 });
  engine.start();
});
afterEach(async () => { await engine.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

const tasks = () => Object.values(store.state.tasks);
const pending = () => Object.values(store.state.approvals).filter((a) => a.status === 'pending');

test('オーナーの依頼 → ディレクターが割り振り → 事業部が実行 → 完了報告', async () => {
  engine.userMessage('競合の市場調査をして');
  await engine.idle();
  const t = tasks();
  assert.equal(t.length, 1);
  assert.equal(t[0].department, 'research');
  assert.equal(t[0].status, 'done');
  assert.ok(fs.existsSync(path.join(dir, 'workspace', 'research', 'tasks', t[0].id, 'report.md')));
  assert.ok(store.state.messages.some((m) => m.role === 'director' && m.text.includes('完了')));
});

test('重要な仕事は承認されるまで着手しない', async () => {
  engine.createTask({ department: 'engineering', kind: 'code', title: '本番環境へのデプロイ準備', description: 'デプロイする' }, 'user');
  await engine.idle();
  const [t] = tasks();
  assert.equal(t.status, 'awaiting_approval');
  assert.equal(t.runs.length, 0);
  const [a] = pending();
  assert.equal(a.kind, 'task_start');

  // 着手承認 → 担当が外部操作の承認を要求 → 実行承認 → 完了
  engine.decideApproval(a.id, 'approve', 'OK');
  await engine.idle();
  assert.equal(t.status, 'awaiting_approval');
  const [b] = pending();
  assert.equal(b.kind, 'worker_action');
  engine.decideApproval(b.id, 'approve');
  await engine.idle();
  assert.equal(t.status, 'done');
  assert.equal(t.runs.length, 2);
});

test('却下されたタスクは実行されない', async () => {
  engine.createTask({ department: 'sales', kind: 'external_send', title: '顧客にメール送信', description: '' }, 'user');
  const [a] = pending();
  engine.decideApproval(a.id, 'reject', '今は不要');
  await engine.idle();
  assert.equal(tasks()[0].status, 'rejected');
  assert.equal(tasks()[0].runs.length, 0);
});

test('提案書は成果物の確定前に承認を取る', async () => {
  engine.createTask({ department: 'sales', kind: 'proposal', title: 'A社向け提案書のドラフト', description: '作成' }, 'user');
  await engine.idle();
  const [t] = tasks();
  assert.equal(t.status, 'awaiting_release');
  engine.decideApproval(pending()[0].id, 'approve');
  assert.equal(t.status, 'done');
});

test('一時停止中は新しいタスクを実行しない', async () => {
  engine.setPaused(true);
  engine.createTask({ department: 'research', kind: 'research', title: '調査', description: '' }, 'user');
  await engine.idle();
  assert.equal(tasks()[0].status, 'queued');
});

test('1日の上限に達したら予算承認を求め、承認で再開する', async () => {
  engine.org.limits.maxRunsPerDay = 1;
  engine.createTask({ department: 'research', kind: 'research', title: '調査1', description: '' }, 'user');
  engine.createTask({ department: 'marketing', kind: 'writing', title: '記事1', description: '' }, 'user');
  await engine.idle();
  assert.equal(tasks().filter((t) => t.status === 'done').length, 1);
  const budget = pending().find((a) => a.kind === 'budget');
  assert.ok(budget);
  engine.decideApproval(budget.id, 'approve');
  await engine.idle();
  assert.equal(tasks().filter((t) => t.status === 'done').length, 2);
});

test('定期巡回でディレクターが自発的にタスクを作る', async () => {
  engine.triggerHeartbeat();
  await engine.idle();
  assert.ok(tasks().length >= 1);
  assert.ok(tasks().every((t) => t.origin === 'proactive'));
});

test('再起動時に実行中だったタスクは再実行待ちに戻る', async () => {
  engine.setPaused(true);
  const t = engine.createTask({ department: 'research', kind: 'research', title: '調査', description: '' }, 'user');
  t.status = 'running';
  await engine.stop();
  const engine2 = new Engine({ store, org: structuredClone(org), policy, rootDir: dir, adapterMode: 'mock', tickMs: 10 });
  engine2.start();
  assert.equal(store.state.tasks[t.id].status, 'queued');
  await engine2.stop();
});

test('Codex が使えない場合は代替エンジン(Claude Opus)に切り替える', async () => {
  const { pickAssignment } = await import('../src/router.js');
  const t = engine.createTask({ department: 'engineering', kind: 'code', title: '関数を実装', description: '' }, 'user');
  engine.setPaused(true);
  const pick = pickAssignment(engine.org, t, new Set());
  assert.equal(pick.engineName, 'codex');
  engine.adapterMode = 'real';
  process.env.CODEX_BIN = '/nonexistent/codex';
  await engine.runTask(t, pick);
  delete process.env.CODEX_BIN;
  assert.equal(t.status, 'queued');
  assert.equal(t.engine, 'claude-opus');
  assert.equal(pickAssignment(engine.org, t, new Set()).engineName, 'claude-opus');
});
