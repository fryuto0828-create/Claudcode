// 動作環境チェック: npm run doctor
// サブスク以外（APIキーの従量課金など）で動く状態になっていないかも確認する
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { checkClaude, checkCodex, PAID_ENV_VARS } from './billing.js';

const org = JSON.parse(fs.readFileSync(new URL('../config/org.json', import.meta.url)));
const used = new Set(Object.values(org.engines).map((e) => e.adapter));
const line = (ok, label, detail) => console.log(`${ok ? '✔' : '✘'} ${label}: ${detail}`);
const version = (bin) => {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? { ok: true, v: (r.stdout || r.stderr).trim().split('\n')[0] } : { ok: false, v: r.error?.message || r.stderr.trim() };
};

console.log(`Node.js ${process.version}${Number(process.versions.node.split('.')[0]) >= 22 ? '' : '  ← 22以上が必要です'}\n`);

if (used.has('claude-cli')) {
  const bin = process.env.CLAUDE_BIN || 'claude';
  const v = version(bin);
  line(v.ok, 'Claude Code CLI', v.v);
  if (v.ok) { const a = checkClaude(bin); line(a.ok, 'Claude サブスクでログイン', a.detail); }
}
if (used.has('codex-cli')) {
  const bin = process.env.CODEX_BIN || 'codex';
  const v = version(bin);
  line(v.ok, 'Codex CLI', v.ok ? v.v : `${v.v}（未導入なら Codex の仕事は Claude Opus が代わりに担当します）`);
  if (v.ok) { const a = checkCodex(bin); line(a.ok, 'Codex ChatGPTプランでログイン', a.detail); }
}

const set = PAID_ENV_VARS.filter((k) => process.env[k]);
console.log(set.length
  ? `\nℹ 従量課金用の環境変数 ${set.join(', ')} が設定されていますが、AI社員には渡さないので使われません。`
  : '\n✔ 従量課金用のAPIキー環境変数は設定されていません。');
console.log(`課金ガード: ${process.env.SUBSCRIPTION_ONLY === 'false' ? '✘ 無効（SUBSCRIPTION_ONLY=false）' : '✔ 有効（サブスク以外では動きません）'}`);
console.log(`
サブスク以外の請求を防ぐため、アカウント側でも次を確認してください:
  - claude.ai の設定 → 使用量: 「追加使用量（Extra usage）」をオフ
  - ChatGPT / Codex: 追加クレジットを購入しない・自動チャージをオフ`);
