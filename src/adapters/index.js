import { runClaude } from './claude-cli.js';
import { runCodex } from './codex-cli.js';
import { runMock } from './mock.js';

const adapters = { 'claude-cli': runClaude, 'codex-cli': runCodex, mock: runMock };

/** engine 設定に応じてアダプタを選ぶ。AGENT_MODE=mock なら全てモック（課金なしのデモ） */
export function getAdapter(engine, mode = process.env.AGENT_MODE) {
  if (mode === 'mock') return runMock;
  const fn = adapters[engine.adapter];
  if (!fn) throw new Error(`未知のアダプタ: ${engine.adapter}`);
  return fn;
}
