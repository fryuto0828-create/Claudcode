import { runProcess } from './spawn.js';
import { extractJson } from '../util.js';

/**
 * Claude Code を非対話モード（claude -p）で実行する。
 * 認証は Claude Code のログイン（サブスクリプション）または ANTHROPIC_API_KEY を利用。
 */
export async function runClaude(opts) {
  const args = ['-p', '--output-format', 'json', '--no-session-persistence'];
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort) args.push('--effort', opts.effort);
  if (opts.systemPrompt) args.push('--append-system-prompt', opts.systemPrompt);
  if (opts.schema) args.push('--json-schema', JSON.stringify(opts.schema));
  if (opts.budgetUsd) args.push('--max-budget-usd', String(opts.budgetUsd));
  if (opts.noTools) {
    args.push('--tools', '');
  } else {
    if (opts.tools?.length) args.push('--allowedTools', opts.tools.join(','));
    if (opts.disallowedTools?.length) args.push('--disallowedTools', opts.disallowedTools.join(','));
  }
  args.push('--permission-mode', opts.permissionMode || 'acceptEdits');

  const bin = process.env.CLAUDE_BIN || 'claude';
  const { code, stdout, stderr } = await runProcess(bin, args, {
    cwd: opts.cwd, input: opts.prompt, timeoutMs: opts.timeoutMs, signal: opts.signal, logFile: opts.logFile,
  });

  const envelope = extractJson(stdout);
  if (!envelope) throw new Error(`Claude の出力を解釈できません (exit ${code}): ${(stderr || stdout).slice(-500)}`);
  if (envelope.is_error) throw new Error(`Claude エラー: ${envelope.result || envelope.subtype || 'unknown'}`);
  const text = typeof envelope.result === 'string' ? envelope.result : JSON.stringify(envelope.result ?? '');
  const structured = envelope.structured_output ?? extractJson(text);
  return { text, structured, costUsd: Number(envelope.total_cost_usd) || 0 };
}
