import fs from 'node:fs';
import path from 'node:path';
import { sleep } from '../util.js';

/**
 * AIを呼ばずに会社の動きを再現するモック。ダッシュボードや承認フローの動作確認用。
 * opts.meta に director / worker の文脈が入る。
 */
const DEPT_HINTS = [
  { dept: 'engineering', kind: 'code', words: ['コード', '開発', '実装', 'バグ', 'アプリ', 'ツール', 'api', 'テスト', 'サイト'] },
  { dept: 'research', kind: 'research', words: ['調査', 'リサーチ', '市場', '競合', '動向', '分析', 'トレンド'] },
  { dept: 'marketing', kind: 'writing', words: ['記事', 'sns', 'マーケ', '広告', 'ブログ', '投稿', 'lp', '発信'] },
  { dept: 'sales', kind: 'proposal', words: ['営業', '提案', '顧客', 'メール', '見積'] },
  { dept: 'corporate', kind: 'planning', words: ['予算', '財務', '計画', 'kpi', 'コスト', '経営'] },
];

const delay = () => Number(process.env.MOCK_DELAY_MS ?? 4000) * (0.5 + Math.random());

function director(meta) {
  const actions = [];
  const replies = [];
  const blank = { task_id: null, department: null, title: null, description: null, kind: null, priority: null, engine: null, requires_approval: null, approval_reason: null, feedback: null };
  for (const ev of meta.events) {
    if (ev.type === 'user_message') {
      const text = ev.text.toLowerCase();
      const hits = DEPT_HINTS.filter((h) => h.words.some((w) => text.includes(w)));
      const targets = hits.length ? hits : [DEPT_HINTS[1]];
      for (const h of targets) {
        actions.push({ ...blank, type: 'create_task', department: h.dept, kind: h.kind, priority: 'normal', title: `${ev.text.slice(0, 30)}（${h.dept}）`, description: `オーナー依頼: ${ev.text}\n完了条件: 成果物をMarkdownで提出` });
      }
      replies.push(`承知しました。${targets.map((h) => meta.org.departments.find((d) => d.id === h.dept)?.name).join('・')}に指示を出しました。進捗はダッシュボードで確認できます。`);
    } else if (ev.type === 'task_completed') {
      const t = meta.state.tasks[ev.taskId];
      actions.push({ ...blank, type: 'accept_result', task_id: ev.taskId });
      replies.push(`「${t?.title}」が完了しました。要約: ${t?.result?.summary}`);
    } else if (ev.type === 'heartbeat') {
      const d = meta.org.departments[Math.floor(Math.random() * meta.org.departments.length)];
      const goal = d.standingGoals?.[0] || d.mission;
      actions.push({ ...blank, type: 'create_task', department: d.id, kind: d.members[0].kinds?.[0] || 'analysis', priority: 'low', title: `定期: ${goal.slice(0, 28)}`, description: `常設ミッションに基づく定期タスク: ${goal}` });
    } else if (ev.type === 'approval_decided') {
      replies.push(`「${ev.title}」の${ev.decision === 'approved' ? '承認' : '却下'}を受け取りました。`);
    } else if (ev.type === 'task_blocked' || ev.type === 'task_failed') {
      replies.push(`タスク ${ev.taskId} が止まっています。内容を確認します。`);
    }
  }
  return { reply: replies.join('\n') || null, actions };
}

function worker(meta, cwd) {
  const { task, member } = meta;
  const needsAction = /送信|デプロイ|公開|投稿|push/i.test(`${task.title}${task.description}`);
  const dir = path.join(cwd, 'tasks', task.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'report.md');
  fs.writeFileSync(file, `# ${task.title}\n\n担当: ${member.name}（モック）\n\n## 内容\n${task.description}\n\n## 結果\nこれはモックモードで生成されたダミーの成果物です。\n${task.feedback?.length ? `\n## 反映した差し戻し\n${task.feedback.join('\n')}\n` : ''}`);
  if (needsAction && !task.approvedAction) {
    return { status: 'needs_approval', summary: '実行直前まで準備しました。外部への操作にはオーナー承認が必要です。', deliverables: [{ path: `tasks/${task.id}/report.md`, description: '準備内容' }], approval_request: { title: `${task.title} の実行`, detail: '準備済みの内容で外部操作を実行します（モック）' }, questions: [] };
  }
  return { status: 'done', summary: `${member.name}が「${task.title}」を完了しました（モック）。`, deliverables: [{ path: `tasks/${task.id}/report.md`, description: 'レポート' }], approval_request: null, questions: [] };
}

export async function runMock(opts) {
  await sleep(opts.meta?.role === 'director' ? delay() / 3 : delay(), opts.signal);
  if (opts.logFile) fs.appendFileSync(opts.logFile, `[mock] ${opts.meta?.role}\n${opts.prompt}\n`);
  const structured = opts.meta?.role === 'director' ? director(opts.meta) : worker(opts.meta, opts.cwd);
  return { text: JSON.stringify(structured), structured, costUsd: 0 };
}
