#!/usr/bin/env node
// テスト用の偽 claude CLI。環境変数で振る舞いを切り替える
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: process.env.FAKE_AUTH || 'claude.ai', apiProvider: 'firstParty' }));
  process.exit(0);
}
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  if (process.env.FAKE_ENV_OUT) fs.writeFileSync(process.env.FAKE_ENV_OUT, JSON.stringify(Object.keys(process.env)));
  if (process.env.FAKE_LIMIT) {
    console.log(JSON.stringify({ type: 'result', is_error: true, result: "You've hit your usage limit · resets 5pm" }));
    return;
  }
  console.log(JSON.stringify({ type: 'result', is_error: false, result: '{}', total_cost_usd: 0.01,
    structured_output: { status: 'done', summary: 'ok', deliverables: [], approval_request: null, questions: [] } }));
});
