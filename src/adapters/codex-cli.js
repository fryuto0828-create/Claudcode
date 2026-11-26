import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from './spawn.js';
import { extractJson } from '../util.js';
import { BillingError, checkCodex, subscriptionEnv, subscriptionOnly } from '../billing.js';

/**
 * OpenAI Codex CLI を非対話モード（codex exec）で実行する。
 * 認証は `codex login` の ChatGPT プランのみ。APIキー等の従量課金の環境変数は子プロセスに渡さない。
 */
export async function runCodex(opts) {
  const bin = process.env.CODEX_BIN || 'codex';
  if (subscriptionOnly()) {
    const auth = checkCodex(bin);
    if (!auth.ok) throw new BillingError(auth.detail);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'));
  const lastMsg = path.join(tmp, 'last.txt');
  const args = ['exec', '--skip-git-repo-check', '--ephemeral', '-C', opts.cwd, '-s', opts.sandbox || 'workspace-write', '-o', lastMsg];
  if (opts.model) args.push('-m', opts.model);
  if (opts.effort) args.push('-c', `model_reasoning_effort="${opts.effort}"`);
  if (opts.network) args.push('-c', 'sandbox_workspace_write.network_access=true');
  if (opts.schema) {
    const schemaFile = path.join(tmp, 'schema.json');
    fs.writeFileSync(schemaFile, JSON.stringify(opts.schema));
    args.push('--output-schema', schemaFile);
  }
  args.push('-');

  const input = opts.systemPrompt ? `${opts.systemPrompt}\n\n---\n\n${opts.prompt}` : opts.prompt;
  try {
    const { code, stdout, stderr } = await runProcess(bin, args, {
      cwd: opts.cwd, env: subscriptionOnly() ? subscriptionEnv() : process.env, input, timeoutMs: opts.timeoutMs, signal: opts.signal, logFile: opts.logFile,
    });
    const text = fs.existsSync(lastMsg) ? fs.readFileSync(lastMsg, 'utf8') : stdout;
    if (code !== 0 && !text.trim()) throw new Error(`Codex が失敗しました (exit ${code}): ${(stderr || stdout).slice(-500)}`);
    return { text, structured: extractJson(text), costUsd: 0 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
