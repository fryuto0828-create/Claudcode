#!/usr/bin/env node
// テスト用の偽 codex CLI
if (process.argv[2] === 'login') {
  console.log(process.env.FAKE_CODEX_AUTH === 'apikey' ? 'Logged in using an API key - sk-***' : 'Logged in using ChatGPT');
  process.exit(0);
}
process.exit(1);
