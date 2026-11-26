// 動作環境チェック: npm run doctor
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const org = JSON.parse(fs.readFileSync(new URL('../config/org.json', import.meta.url)));
const used = new Set(Object.values(org.engines).map((e) => e.adapter));
const check = (label, bin, args) => {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  const ok = r.status === 0;
  console.log(`${ok ? '✔' : '✘'} ${label}: ${ok ? (r.stdout || r.stderr).trim().split('\n')[0] : r.error?.message || r.stderr.trim()}`);
  return ok;
};
console.log(`Node.js ${process.version}${Number(process.versions.node.split('.')[0]) >= 22 ? '' : '  ← 22以上が必要です'}`);
if (used.has('claude-cli')) check('Claude Code CLI', process.env.CLAUDE_BIN || 'claude', ['--version']);
if (used.has('codex-cli')) {
  check('Codex CLI', process.env.CODEX_BIN || 'codex', ['--version']);
  check('Codex ログイン状態', process.env.CODEX_BIN || 'codex', ['login', 'status']);
}
console.log('\nClaude のログイン: `claude` を一度起動して /login するか、ANTHROPIC_API_KEY を設定してください。');
console.log('Codex のログイン: `codex login`（ChatGPTプラン）か OPENAI_API_KEY を設定してください。');
