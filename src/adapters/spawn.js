import { spawn } from 'node:child_process';
import fs from 'node:fs';

/** 子プロセスを起動し、標準入力にプロンプトを渡して出力を回収する。ログはファイルにも逐次書き出す */
export function runProcess(bin, args, { cwd, input, timeoutMs, signal, logFile, env }) {
  return new Promise((resolve, reject) => {
    const signals = [AbortSignal.timeout(timeoutMs || 30 * 60_000)];
    if (signal) signals.push(signal);
    const combined = AbortSignal.any(signals);
    const log = logFile ? fs.createWriteStream(logFile, { flags: 'a' }) : null;
    log?.write(`$ ${bin} ${args.map((a) => (a.length > 120 ? a.slice(0, 120) + '…' : a)).join(' ')}\n(cwd: ${cwd})\n\n`);

    let child;
    try {
      child = spawn(bin, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { log?.end(); return reject(e); }

    let stdout = '', stderr = '';
    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 5000).unref();
    };
    combined.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => { stdout += d; log?.write(d); });
    child.stderr.on('data', (d) => { stderr += d; log?.write(d); });
    let finished = false;
    const finish = (note) => {
      if (finished) return false;
      finished = true;
      combined.removeEventListener('abort', onAbort);
      log?.end(note);
      return true;
    };
    child.on('error', (e) => {
      if (!finish(`\n[error] ${e.message}\n`)) return;
      reject(e.code === 'ENOENT' ? new Error(`${bin} が見つかりません。CLIをインストールするか CLAUDE_BIN / CODEX_BIN を設定してください`) : e);
    });
    child.on('close', (code) => {
      if (!finish(`\n[exit ${code}]\n`)) return;
      if (combined.aborted) {
        const why = signal?.aborted ? 'キャンセルされました' : 'タイムアウトしました';
        return reject(new Error(why));
      }
      resolve({ code, stdout, stderr });
    });
    if (input != null) child.stdin.end(input); else child.stdin.end();
  });
}
