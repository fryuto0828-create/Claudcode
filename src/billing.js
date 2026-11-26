import { spawnSync } from 'node:child_process';
import { extractJson } from './util.js';

/**
 * 「サブスクリプション以外のお金を払わない」ための防御。
 *
 * - Claude Code / Codex は APIキーなどの環境変数があると従量課金のAPIを使ってしまうため、
 *   子プロセスに渡す環境変数からそれらを必ず取り除く。
 * - 実行前にログイン方式を確認し、サブスク（Claude.ai ログイン / ChatGPT ログイン）以外なら実行を拒否する。
 */
export const PAID_ENV_VARS = [
  // Anthropic API（従量課金）
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
  // クラウド経由のClaude（各クラウドの従量課金）
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'AWS_BEARER_TOKEN_BEDROCK',
  // OpenAI API（従量課金）
  'OPENAI_API_KEY', 'CODEX_API_KEY', 'AZURE_OPENAI_API_KEY',
];

/** サブスクとして認める Claude Code のログイン方式（claude.ai ログイン、`claude setup-token` のトークン） */
const CLAUDE_SUBSCRIPTION_METHODS = new Set(['claude.ai', 'oauth_token']);

export class BillingError extends Error {
  constructor(message) { super(message); this.code = 'NOT_SUBSCRIPTION'; }
}

export function subscriptionEnv(base = process.env) {
  const env = { ...base };
  for (const k of PAID_ENV_VARS) delete env[k];
  return env;
}

export function subscriptionOnly() {
  return process.env.SUBSCRIPTION_ONLY !== 'false';
}

const cache = new Map();
const TTL = 10 * 60_000;

function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function clearBillingCache() { cache.clear(); }

/** Claude Code がサブスクでログインしているか確認する。{ ok, detail } */
export function checkClaude(bin = process.env.CLAUDE_BIN || 'claude') {
  return cached(`claude:${bin}`, () => {
    const r = spawnSync(bin, ['auth', 'status', '--json'], { env: subscriptionEnv(), encoding: 'utf8', timeout: 30_000 });
    if (r.error) return { ok: false, detail: `${bin} を実行できません: ${r.error.message}` };
    const s = extractJson(r.stdout);
    if (!s) return { ok: false, detail: `ログイン状態を確認できません: ${(r.stderr || r.stdout).trim().slice(0, 200)}` };
    if (!s.loggedIn) return { ok: false, detail: 'Claude Code にログインしていません。`claude` を起動して /login でサブスク（Pro/Max）アカウントにログインしてください' };
    if (s.apiProvider && s.apiProvider !== 'firstParty') return { ok: false, detail: `Claude Code がクラウド経由（${s.apiProvider}）で動いており従量課金になるため使用しません` };
    if (!CLAUDE_SUBSCRIPTION_METHODS.has(s.authMethod)) return { ok: false, detail: `Claude Code のログイン方式が「${s.authMethod}」（APIの従量課金）のため使用しません。サブスクのアカウントでログインし直してください` };
    return { ok: true, detail: `Claude: ${s.authMethod}` };
  });
}

/** Codex が ChatGPT プランでログインしているか確認する。{ ok, detail } */
export function checkCodex(bin = process.env.CODEX_BIN || 'codex') {
  return cached(`codex:${bin}`, () => {
    const r = spawnSync(bin, ['login', 'status'], { env: subscriptionEnv(), encoding: 'utf8', timeout: 30_000 });
    if (r.error) return { ok: false, detail: `${bin} を実行できません: ${r.error.message}` };
    const out = `${r.stdout}\n${r.stderr}`;
    if (/api key/i.test(out)) return { ok: false, detail: 'Codex が APIキー（従量課金）でログインしているため使用しません。`codex logout` のあと `codex login` で ChatGPT プランにログインしてください' };
    if (r.status === 0 && /chatgpt/i.test(out)) return { ok: true, detail: 'Codex: ChatGPT' };
    return { ok: false, detail: `Codex が ChatGPT プランでログインしていません（${out.trim().slice(0, 120)}）。\`codex login\` を実行してください` };
  });
}

/** サブスクの利用上限に達したことを示すエラーか（従量課金に切り替えず、時間をおいて再開する） */
export function isUsageLimitError(message = '') {
  return /usage limit|hit your limit|limit reached|rate.?limit|too many requests|quota|429|上限に達/i.test(message);
}
