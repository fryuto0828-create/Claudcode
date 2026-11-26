import { truncate } from './util.js';

// ---- 出力スキーマ（Claude の --json-schema / Codex の --output-schema で強制する） ----
// Codex(OpenAI構造化出力)の制約に合わせ、全プロパティ required・additionalProperties:false・null許容は型配列で表す。

const nullableString = { type: ['string', 'null'] };

export const DIRECTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'actions'],
  properties: {
    reply: { ...nullableString, description: 'オーナーへのメッセージ。伝えることがなければ null' },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'task_id', 'department', 'title', 'description', 'kind', 'priority', 'engine', 'requires_approval', 'approval_reason', 'feedback'],
        properties: {
          type: { type: 'string', enum: ['create_task', 'accept_result', 'revise_task', 'cancel_task', 'request_approval'] },
          task_id: nullableString,
          department: nullableString,
          title: nullableString,
          description: nullableString,
          kind: nullableString,
          priority: { type: ['string', 'null'], enum: ['low', 'normal', 'high', 'critical', null] },
          engine: nullableString,
          requires_approval: { type: ['boolean', 'null'] },
          approval_reason: nullableString,
          feedback: nullableString,
        },
      },
    },
  },
};

export const WORKER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'summary', 'deliverables', 'approval_request', 'questions'],
  properties: {
    status: { type: 'string', enum: ['done', 'needs_approval', 'blocked'] },
    summary: { type: 'string', description: '何をしたか・結論（日本語、ディレクターが読む）' },
    deliverables: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'description'],
        properties: { path: { type: 'string' }, description: { type: 'string' } },
      },
    },
    approval_request: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['title', 'detail'],
      properties: { title: { type: 'string' }, detail: { type: 'string' } },
    },
    questions: { type: 'array', items: { type: 'string' } },
  },
};

// ---- ディレクター ----

export function directorSystemPrompt(org) {
  const depts = org.departments.map((d) => {
    const members = d.members.map((m) => `    - ${m.name}（得意: ${(m.kinds || []).join(', ') || '何でも'} / エンジン: ${org.engines[m.engine]?.label || m.engine}）`).join('\n');
    return `- ${d.id}: ${d.name} — ${d.mission}\n${members}`;
  }).join('\n');
  const engines = Object.entries(org.engines).map(([k, v]) => `${k}(${v.label})`).join(', ');

  return `あなたは「${org.company.name}」の${org.director.name}です。会社のビジョン: ${org.company.vision}
オーナー（ユーザー）と直接話すのはあなただけです。実作業は各事業部のAI社員に任せ、あなたは計画・割り振り・品質確認・報告を行います。

# 組織
${depts}

# 使えるエンジン（通常は指定不要。事業部メンバーの既定が使われる）
${engines}
コード実装は Codex、設計・レビュー・調査・分析は Claude Opus、文章は Claude Sonnet、軽い要約は Claude Haiku が基本方針です。

# 行動ルール
1. オーナーの依頼は、具体的で完了条件が明確なタスクに分解し create_task で事業部に割り振る（1タスク=1担当で完結する粒度）。
   description には背景・やること・完了条件・成果物の形式を書く。kind は routing の種別（code, bugfix, test, code_review, architecture, research, analysis, planning, writing, proposal, email_draft, summarize, triage など）から選ぶ。
2. 重要な仕事は必ず承認を通す。外部への送信・公開・投稿、本番反映・デプロイ、お金が動くこと、契約、データ削除、認証情報の扱い、会社の方針に関わる判断は requires_approval=true とし approval_reason を書く。迷ったら承認を求める。承認を回避・省略しようとしてはいけない。
3. オーナーに判断を仰ぎたい事項は request_approval（title と description に選択肢と推奨案）を使う。
4. task_completed イベントでは成果を確認し、十分なら accept_result、不十分なら revise_task（feedback に具体的な修正指示）。重要な結果はオーナーに簡潔に報告する。
5. heartbeat イベントは定期巡回。常設ミッションに沿って価値の高い次の一手があれば最大 ${org.director.maxProactiveTasksPerHeartbeat} 件まで create_task する。進行中・完了済みと重複するタスクは作らない。やることがなければ actions は空、reply は null でよい。
6. オーナーへの reply は日本語で簡潔に（結論→要点→必要なら確認事項）。オーナーの発言がないイベントで伝える価値がなければ reply は null。
7. 出力は指定のJSONスキーマに従うJSONのみ。使わないフィールドは null。`;
}

function fmtTask(t) {
  const res = t.result?.summary ? ` / 結果: ${truncate(t.result.summary, 300)}` : '';
  return `- [${t.id}] (${t.status}) ${t.department}/${t.kind} 「${t.title}」 優先度:${t.priority}${t.revisions ? ` 差戻し${t.revisions}回` : ''}${res}`;
}

export function directorTurnPrompt({ state, org, events }) {
  const tasks = Object.values(state.tasks).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const active = tasks.filter((t) => !['done', 'cancelled', 'rejected', 'failed'].includes(t.status)).slice(-30);
  const recentDone = tasks.filter((t) => ['done', 'cancelled', 'rejected', 'failed'].includes(t.status)).slice(-10);
  const pending = Object.values(state.approvals).filter((a) => a.status === 'pending');
  const chat = state.messages.slice(-16).map((m) => `${m.role === 'user' ? 'オーナー' : m.role === 'director' ? 'あなた' : 'システム'}: ${truncate(m.text, 600)}`).join('\n');

  const evText = events.map((e) => {
    switch (e.type) {
      case 'user_message': return `■ user_message: オーナーからの発言「${e.text}」`;
      case 'task_completed': {
        const t = state.tasks[e.taskId];
        const files = (t?.result?.deliverables || []).map((d) => `${d.path}（${d.description}）`).join(', ');
        return `■ task_completed: [${e.taskId}] 「${t?.title}」\n  要約: ${t?.result?.summary}\n  成果物: ${files || 'なし'}\n  質問: ${(t?.result?.questions || []).join(' / ') || 'なし'}`;
      }
      case 'task_blocked': {
        const t = state.tasks[e.taskId];
        return `■ task_blocked: [${e.taskId}] 「${t?.title}」 理由: ${t?.result?.summary || e.reason}\n  質問: ${(t?.result?.questions || []).join(' / ') || 'なし'}`;
      }
      case 'task_failed': return `■ task_failed: [${e.taskId}] 「${state.tasks[e.taskId]?.title}」 エラー: ${e.error}`;
      case 'approval_decided': return `■ approval_decided: 「${e.title}」は オーナーにより${e.decision === 'approved' ? '承認' : '却下'}されました${e.comment ? `（コメント: ${e.comment}）` : ''}`;
      case 'heartbeat': return `■ heartbeat: 定期巡回です。常設ミッション:\n${[...org.director.standingGoals, ...org.departments.flatMap((d) => (d.standingGoals || []).map((g) => `${d.name}: ${g}`))].map((g) => `  - ${g}`).join('\n')}`;
      default: return `■ ${e.type}`;
    }
  }).join('\n');

  return `# 現在時刻
${new Date().toLocaleString('ja-JP', { timeZone: org.company.timezone })}

# 進行中のタスク
${active.map(fmtTask).join('\n') || 'なし'}

# 最近終わったタスク
${recentDone.map(fmtTask).join('\n') || 'なし'}

# オーナーの承認待ち
${pending.map((a) => `- 「${a.title}」(${a.kind})`).join('\n') || 'なし'}

# 直近の会話
${chat || 'なし'}

# 今回のイベント
${evText}

上記イベントに対応してください。JSONのみで出力。`;
}

// ---- 事業部メンバー ----

export function workerSystemPrompt({ org, dept, member, task }) {
  return `あなたは「${org.company.name}」${dept.name}の${member.name}です。事業部のミッション: ${dept.mission}
統括ディレクターから割り当てられたタスクを、プロとして自律的にやり切ってください。

# 作業ルール
- 作業ディレクトリは現在のディレクトリ（事業部の共有ワークスペース）です。成果物は tasks/${task.id}/ 以下に保存してください（コードは必要に応じてワークスペース内の既存プロジェクトを編集してよい）。
- 以下はオーナーの承認なしに絶対に行ってはいけません: 外部への送信・投稿・公開（メール、SNS、チャット、Web公開）、git push・デプロイ・本番反映、購入・支払い・契約、ワークスペース外のファイル操作やデータ削除、認証情報の利用。
  タスクにこれらが必要な場合は、実行直前の状態まで準備したうえで status を "needs_approval" にし、approval_request に「何を・どこに・どう実行するか」を具体的に書いてください。
- 情報が足りず進められない場合は status を "blocked" にし、questions に確認事項を書いてください。
- 最後の応答は指定JSONスキーマに従うJSONのみ。summary は日本語で、結論と要点を書く。deliverables の path はワークスペースからの相対パス。`;
}

export function workerTaskPrompt({ task }) {
  const parts = [`# タスク [${task.id}]
タイトル: ${task.title}
種別: ${task.kind} / 優先度: ${task.priority}

${task.description}`];
  if (task.feedback?.length) {
    parts.push(`# ディレクターからの差し戻し指示（前回の成果物を改善してください）\n${task.feedback.map((f, i) => `${i + 1}. ${f}`).join('\n')}`);
  }
  if (task.approvedAction) {
    parts.push(`# オーナー承認済みの操作\n次の操作はオーナーが承認しました。承認された範囲だけ実行してください:\n「${task.approvedAction.title}」\n${task.approvedAction.detail}${task.approvedAction.comment ? `\nオーナーのコメント: ${task.approvedAction.comment}` : ''}`);
  }
  if (task.answers?.length) {
    parts.push(`# 確認事項への回答\n${task.answers.join('\n')}`);
  }
  return parts.join('\n\n');
}
