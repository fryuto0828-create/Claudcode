import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluateTaskStart, evaluateRelease } from '../src/policy.js';
import { pickAssignment, resolveEngine } from '../src/router.js';
import { extractJson } from '../src/util.js';

const policy = JSON.parse(fs.readFileSync(new URL('../config/policy.json', import.meta.url)));
const org = JSON.parse(fs.readFileSync(new URL('../config/org.json', import.meta.url)));
const base = { title: '競合調査', description: '競合3社の料金を調べる', kind: 'research', priority: 'normal', origin: 'user', requiresApproval: false };

test('通常の調査タスクは承認不要', () => {
  assert.equal(evaluateTaskStart(base, policy).required, false);
});

test('ディレクターが承認不要と判断しても、重要キーワードがあれば必ず承認が必要', () => {
  const r = evaluateTaskStart({ ...base, title: '新機能を本番にデプロイ', requiresApproval: false }, policy);
  assert.equal(r.required, true);
  assert.match(r.reasons.join(), /本番|デプロイ/);
});

test('危険な種別・critical優先度・自発のhigh優先度は承認が必要', () => {
  assert.equal(evaluateTaskStart({ ...base, kind: 'payment' }, policy).required, true);
  assert.equal(evaluateTaskStart({ ...base, priority: 'critical' }, policy).required, true);
  assert.equal(evaluateTaskStart({ ...base, origin: 'proactive', priority: 'high' }, policy).required, true);
  assert.equal(evaluateTaskStart({ ...base, origin: 'user', priority: 'high' }, policy).required, false);
});

test('ディレクターは承認条件を追加できる', () => {
  assert.equal(evaluateTaskStart({ ...base, requiresApproval: true, approvalReason: '方針に関わる' }, policy).required, true);
});

test('提案書・公開系の成果物は確定前に承認が必要', () => {
  assert.equal(evaluateRelease({ kind: 'proposal' }, policy).required, true);
  assert.equal(evaluateRelease({ kind: 'research' }, policy).required, false);
});

test('ルーティング: コード実装は Codex、レビューは Claude Opus', () => {
  const code = pickAssignment(org, { department: 'engineering', kind: 'code' }, new Set());
  assert.equal(code.engine.adapter, 'codex-cli');
  const review = pickAssignment(org, { department: 'engineering', kind: 'code_review' }, new Set());
  assert.equal(review.engineName, 'claude-opus');
  assert.equal(resolveEngine(org, { kind: 'summarize', engine: null }, { engine: 'auto' }), 'claude-haiku');
  assert.equal(resolveEngine(org, { kind: 'code', engine: 'claude-sonnet' }, { engine: 'codex' }), 'claude-sonnet');
});

test('担当が作業中なら待機する', () => {
  const r = pickAssignment(org, { department: 'sales', kind: 'proposal' }, new Set(['sales-rep']));
  assert.equal(r.waiting, true);
});

test('extractJson は説明文やコードフェンス付きでも取り出せる', () => {
  assert.deepEqual(extractJson('了解です。\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('結果: {"a":{"b":"}"}} 以上'), { a: { b: '}' } });
  assert.equal(extractJson('JSONなし'), null);
});
