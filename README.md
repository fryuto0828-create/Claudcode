# AI Company — 統括ディレクター＋事業部のAIエージェント組織

オーナー（あなた）は **統括ディレクターとだけ会話** すれば、ディレクターが仕事を分解して各事業部のAI社員に割り振り、成果物を確認し、報告してくれます。
エージェントは常時稼働し、手が空けば各事業部の常設ミッションに沿って自分から仕事を進めます。
**重要な仕事・外部への操作・お金が動くことは、必ずあなたの承認を経由します。**
**AIの利用は Claude と ChatGPT のサブスクリプションの範囲内だけで動き、それ以外のお金は一切かかりません**（下記「お金について」）。
動きはすべて自分専用のダッシュボードでリアルタイムに見られます。

```mermaid
flowchart TB
  Owner["オーナー（あなた）"] <-->|チャット・承認| Dash["専用ダッシュボード"]
  Dash <--> Director["統括ディレクター<br/>Claude Opus"]
  Director -->|タスク割り振り / 差し戻し| ENG["開発事業部<br/>実装: Codex / レビュー: Claude Opus"]
  Director --> RES["リサーチ事業部<br/>Claude Opus / Haiku"]
  Director --> MKT["マーケティング事業部<br/>Claude Sonnet / Opus"]
  Director --> SAL["営業・CS事業部<br/>Claude Sonnet"]
  Director --> CORP["経営企画・管理部<br/>Claude Opus / Haiku"]
  ENG & RES & MKT & SAL & CORP -->|成果物・承認申請| Director
  Policy{{"承認ポリシー<br/>config/policy.json"}} -.必ず通過.-> Dash
```

## できること

| 要件 | 仕組み |
|---|---|
| ディレクターとだけ話せば仕事が進む | ダッシュボードのチャット → ディレクターがタスク分解・割り振り・品質確認・差し戻し・報告まで行う |
| 複数事業部・担当 | `config/org.json` で事業部・メンバー・得意分野・使うAIを定義（初期値は5事業部・9名） |
| 常時稼働 | 常駐プロセスがタスクキューを回し続け、ディレクターが定期巡回（既定60分ごと）で次の一手を自発的に起票 |
| 仕事に応じて最適なAI | 実装は **Codex**、設計・レビュー・調査は **Claude Opus**、文章は **Claude Sonnet**、要約は **Claude Haiku**。種別→エンジンの対応表で自動選択。Codexが使えない時はClaude Opusに自動切替 |
| 重要な仕事は必ず確認 | 3段階の承認ゲート（着手前・外部操作の実行前・成果物の確定前）＋1日の予算上限。AIは承認条件を外せない |
| 今の動きを常時見る | 組織図（誰が何をしているか）、会話、承認待ち、タスクボード、アクティビティ、成果物・実行ログをリアルタイム表示（スマホ対応） |

## はじめかた

必要なもの: Node.js 22 以上（無料）、Claude のサブスク（Pro / Max）でログインした [Claude Code](https://code.claude.com/)、任意で ChatGPT プランでログインした [Codex CLI](https://github.com/openai/codex)。追加で必要な有料サービスはありません。

```bash
git clone <このリポジトリ> ai-company && cd ai-company

# 1) まずはAIを呼ばないデモで画面と流れを確認（課金なし）
npm run demo
#   → http://127.0.0.1:8787 を開き、ターミナルに出たトークンでログイン

# 2) 本番AIで動かす
npm i -g @anthropic-ai/claude-code @openai/codex   # 未導入なら
claude          # 一度起動して /login → サブスク（Pro/Max）のアカウントを選ぶ
codex login     # 「Sign in with ChatGPT」でログイン（APIキーでのログインは不可）
npm run doctor  # 環境チェック（サブスクでログインしているかも確認）
cp .env.example .env   # 必要に応じて編集
npm start
```

テスト: `npm test`（モックで承認フロー・予算上限・再起動復旧などを検証）

## 使い方

1. **チャットで依頼する** — 例:「自社LPを改善したい。競合を調べて改善案とコピー案を出して。最終的には本番に反映したい」
2. ディレクターがタスクに分解し、リサーチ事業部・マーケティング事業部などに割り振ります。足りない情報があればチャットで質問してきます。
3. 組織図で各メンバーが何をしているか、タスクボードで進捗が見えます。カードを開くと指示内容・結果・成果物ファイル・実行ログを確認できます。
4. **承認待ち** に来たものを確認し、コメント（追加指示）を添えて承認／却下します。
5. 完了するとディレクターが要点を報告します。

上部の「一時停止」で全社の新規実行を止められます（緊急停止）。「巡回」でディレクターに今すぐ次の一手を考えさせられます。

## 承認フロー（重要な仕事は必ず確認）

| ゲート | タイミング | 既定の対象 |
|---|---|---|
| **着手承認** | タスク開始前 | 種別が deploy / external_send / publish / payment / contract / delete / credentials、優先度 critical、自発提案の high 以上、本番・デプロイ・送信・公開・契約・支払・削除・個人情報などのキーワードを含むもの、ディレクターが重要と判断したもの |
| **実行承認** | 担当者が外部操作をしようとした時 | 担当者は送信・公開・push・購入などを自分では実行できず、直前まで準備して申請 → 承認されると「承認された操作だけ」許可して再実行 |
| **成果物の確定** | ディレクターが受理した後 | 提案書・営業メール・公開物・デプロイなど外に出るもの |
| **予算** | 1日の上限到達時 | 実行回数・APIコストの上限（`org.json` の `limits`） |
| **判断依頼** | 随時 | ディレクターがオーナー判断を仰ぎたい事項 |

安全のための設計:
- 承認条件はコード側（`src/policy.js`）で判定します。ディレクターが「承認不要」と出力しても、ポリシーに該当すれば必ず承認待ちになります（AIは条件を**追加はできるが外せない**）。
- 各メンバーは事業部ごとのワークスペース（`workspace/<事業部>/`）内でのみ作業します。Claude は使えるツールを限定し `git push`・`curl`・`ssh`・`rm -rf`・`sudo` などを禁止、Codex は `workspace-write` サンドボックス（ネットワーク不可）で動きます。承認後の再実行時だけ、設定した追加権限（例: `git push`）とネットワークを許可します。
- 1回の実行のタイムアウトと、1日の実行回数・利用量の上限があります。

ポリシーは `config/policy.json` で自由に調整できます。

## AIの使い分け（ルーティング）

`config/org.json` の `engines`（使えるAI）と `routing`（タスク種別→AI）で決まります。優先順位は
**タスクで明示されたエンジン ＞ 担当メンバーの既定エンジン ＞ routing[種別] ＞ routing.default** です。

| 種別 | 既定エンジン | 理由 |
|---|---|---|
| code / bugfix / test | Codex | 実装・テスト実行が得意、サンドボックス内で自走 |
| code_review / architecture / research / analysis / planning | Claude Opus 5.5 | 深い推論・設計判断・Web調査 |
| writing / proposal / email_draft | Claude Sonnet 5.5 | 品質と速度・コストのバランス |
| summarize / triage | Claude Haiku 5.5 | 軽作業を安く速く |

ディレクター自身は Claude Opus 5.5（ツールなし、判断専用）で動きます。モデル名や effort（思考の深さ）は自由に変更できます。Codex の `model` を `null` にすると Codex CLI の既定モデルを使います。

## 組織のカスタマイズ

`config/org.json` を編集して再起動するだけです。

- 事業部を追加: `departments` に `{ id, name, mission, standingGoals, members: [...] }` を追加
- メンバー: `{ id, name, engine, kinds, tools?, elevatedTools? }`
  - `kinds` … 得意なタスク種別（割り振りに使用）
  - `tools` … Claude に許可するツール（省略時は `workerDefaults.tools`）
  - `elevatedTools` … 実行承認後にだけ追加で許可するツール
- `director.heartbeatMinutes` … 定期巡回の間隔（0で無効）。`heartbeatMaxActiveTasks` 件以上タスクが動いている間は巡回しない
- `limits` … 同時実行数、1日の実行回数・コスト上限、タイムアウト、差し戻し上限など

## 常時稼働させる

追加費用をかけないため、**手元のPC（または家にある常時つけっぱなしのPC）** で動かします。レンタルサーバー（VPS）は月額料金がかかるので使いません。PCがスリープすると止まるので、スリープしない設定にしておくと24時間動き続けます（止まっても再起動時に続きから再開します）。

- **pm2**（無料・Mac / Windows / Linux）: `npm i -g pm2 && pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup`
- **systemd**（Linux）: `deploy/ai-company.service` を参照

状態は `data/state.json` に保存され、再起動しても続きから再開します（実行中だったタスクは再実行待ちに戻ります）。

### 外出先から自分だけが見る

ダッシュボードは既定で `127.0.0.1`（そのマシンだけ）で待ち受け、トークン認証付きです。スマホ等から見るときは、ポートをインターネットに直接公開せず **Tailscale**（個人利用は無料プランで足ります）で自分の端末同士だけをつないでください。

### 通知

`.env` の `NOTIFY_WEBHOOK_URL` を設定すると、承認依頼やディレクターの報告を Slack / Discord / ntfy（スマホのプッシュ通知）に送れます。いずれも無料プランで使えます。

## ディレクトリ構成

```
config/org.json      組織・AIエンジン・ルーティング・上限
config/policy.json   承認ポリシー
src/engine.js        タスクキュー、ディレクターの思考ループ、実行、承認フロー、定期巡回
src/prompts.js       ディレクター／メンバーの指示文と出力スキーマ
src/policy.js        承認判定（AIの判断より優先）
src/router.js        担当者・AIエンジンの割り当て
src/adapters/        claude-cli（claude -p）/ codex-cli（codex exec）/ mock
src/server.js        ダッシュボードAPI（認証・SSE配信）
public/              ダッシュボード画面
data/                状態・実行ログ（git管理外）
workspace/           各事業部の作業場所・成果物（git管理外）
```

## お金について（サブスク以外は払わない）

この仕組みは **Claude と ChatGPT のサブスクリプションの利用枠だけ** で動きます。次の仕組みで、それ以外の支払いが発生しないようにしています。

| 支払いが起きうる経路 | 対策 |
|---|---|
| APIキーによる従量課金（`ANTHROPIC_API_KEY`・`OPENAI_API_KEY` など） | AI社員を起動するとき、これらの環境変数を**必ず取り除いて**渡す |
| CLIがAPIキーやクラウド（Bedrock 等）でログインしている | 実行前にログイン方式を確認し、サブスク以外なら**実行せず全社を停止**して画面と通知で知らせる |
| サブスクの利用上限に達した | 追加購入はせず、**30分ずつ休止して自動で再開**（`org.json` の `billing.usageLimitCooldownMinutes`） |
| Codex が使えない | 従量課金に切り替えず、Claude（サブスク）が代わりに担当 |
| サーバー代・通知サービス代 | 手元のPCで動かす前提。Tailscale・pm2・ntfy などは無料のものだけを案内 |

ダッシュボードの「利用量」は、サブスクの利用量をAPI料金に換算した**目安**です（実際の請求ではありません）。サブスクの上限を一気に使い切らないよう、1日の利用量の上限（`limits`）でペース配分しています。

**アカウント側でも、次の2つを確認してください**（システムからは操作できない設定です）:
- claude.ai の「設定 → 使用量」で **追加使用量（Extra usage）をオフ** にする（オンだと上限を超えた分が別途請求されます）
- ChatGPT / Codex で **追加クレジットを購入しない・自動チャージをオフ** にする

## 注意

- AIの成果物は誤りを含むことがあります。外に出るものは承認ゲートで必ず中身を確認してください。
- 認証情報（APIキー等）をタスクの指示文に書かないでください。
