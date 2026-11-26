import fs from 'node:fs';
import path from 'node:path';
import { newId, nowIso, truncate } from './util.js';
import { evaluateTaskStart, evaluateRelease } from './policy.js';
import { pickAssignment } from './router.js';
import { getAdapter } from './adapters/index.js';
import * as P from './prompts.js';
import { clearBillingCache, isUsageLimitError } from './billing.js';

const PRIORITY = { critical: 0, high: 1, normal: 2, low: 3 };
const TERMINAL = new Set(['done', 'cancelled', 'rejected', 'failed']);

/**
 * 会社の心臓部。タスクキュー、ディレクターの思考ループ、事業部メンバーの実行、承認フロー、定期巡回を回す。
 *
 * タスクの状態遷移:
 *   awaiting_approval(開始承認) → queued → running → review(ディレクター確認)
 *     → done / awaiting_release(確定承認) → done
 *     → queued(差し戻し) / blocked / failed
 *   running 中に担当が外部操作を求めた場合 → awaiting_approval(操作承認) → queued(承認済み操作つきで再実行)
 */
export class Engine {
  constructor({ store, org, policy, rootDir, notifier = null, adapterMode = process.env.AGENT_MODE, tickMs = 1500 }) {
    this.store = store;
    this.org = org;
    this.policy = policy;
    this.notifier = notifier;
    this.adapterMode = adapterMode;
    this.tickMs = tickMs;
    this.workspaceDir = path.join(rootDir, 'workspace');
    this.running = new Map(); // taskId -> { memberId, controller }
    this.directorQueue = [];
    this.directorBusy = false;
    this.directorPromise = null;
    this.timer = null;
  }

  get state() { return this.store.state; }
  get limits() { return this.org.limits; }

  // ------------------------------------------------------------------ lifecycle

  start() {
    for (const t of Object.values(this.state.tasks)) {
      if (t.status === 'running') { t.status = 'queued'; t.note = '再起動により再実行待ち'; }
    }
    this.state.director.status = 'idle';
    this.syncAgents();
    this.store.log('system', `${this.org.company.name} 始業（モード: ${this.adapterMode === 'mock' ? 'モック' : '本番AI'}）`);
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.tick();
  }

  async stop() {
    clearInterval(this.timer);
    for (const r of this.running.values()) r.controller.abort(new Error('shutdown'));
    this.store.flush();
    this.store.close();
  }

  tick() {
    try {
      this.store.rollDay(this.org.company.timezone);
      this.maybeHeartbeat();
      this.pumpDirector();
      this.dispatch();
    } catch (e) {
      this.store.log('error', `内部エラー: ${e.message}`);
    }
  }

  // ------------------------------------------------------------------ public API (dashboard)

  userMessage(text) {
    this.store.addMessage('user', text);
    this.enqueueDirector({ type: 'user_message', text });
  }

  triggerHeartbeat() {
    this.state.director.lastHeartbeatAt = nowIso();
    this.enqueueDirector({ type: 'heartbeat' });
    this.store.log('heartbeat', 'ディレクターが定期巡回を開始');
  }

  setPaused(paused) {
    this.state.settings.paused = paused;
    if (!paused) {
      // 再開時にログイン状態を確認し直す（サブスクでログインし直した後など）
      this.state.settings.billingIssue = null;
      this.state.settings.cooldownUntil = null;
      clearBillingCache();
    }
    this.store.log('system', paused ? '全社の稼働を一時停止しました（実行中のタスクは完了まで継続）' : '稼働を再開しました');
  }

  cancelTask(id, by = 'owner') {
    const t = this.state.tasks[id];
    if (!t || TERMINAL.has(t.status)) return false;
    t.status = 'cancelled';
    t.updatedAt = nowIso();
    this.running.get(id)?.controller.abort(new Error('cancelled'));
    for (const a of Object.values(this.state.approvals)) {
      if (a.taskId === id && a.status === 'pending') { a.status = 'withdrawn'; a.decidedAt = nowIso(); }
    }
    this.store.log('task_cancelled', `「${t.title}」を中止しました（${by === 'owner' ? 'オーナー' : 'ディレクター'}）`, { taskId: id });
    return true;
  }

  decideApproval(id, decision, comment = '') {
    const a = this.state.approvals[id];
    if (!a) throw new Error('承認依頼が見つかりません');
    if (a.status !== 'pending') throw new Error('この承認依頼はすでに処理済みです');
    if (!['approve', 'reject'].includes(decision)) throw new Error('decision は approve / reject');
    const ok = decision === 'approve';
    a.status = ok ? 'approved' : 'rejected';
    a.comment = comment;
    a.decidedAt = nowIso();
    const t = a.taskId ? this.state.tasks[a.taskId] : null;

    switch (a.kind) {
      case 'task_start':
        if (t && t.status === 'awaiting_approval') t.status = ok ? 'queued' : 'rejected';
        if (t && ok && comment) t.feedback.push(`オーナーからの指示: ${comment}`);
        break;
      case 'worker_action':
        if (t && t.status === 'awaiting_approval') {
          if (ok) {
            t.approvedAction = { title: a.title, detail: a.detail, comment };
            t.elevated = true;
            t.status = 'queued';
          } else {
            t.status = 'blocked';
            t.note = 'オーナーが外部操作を却下';
          }
        }
        break;
      case 'release':
        if (t && t.status === 'awaiting_release') {
          if (ok) { t.status = 'done'; t.completedAt = nowIso(); }
          else { t.status = 'blocked'; t.note = 'オーナーが成果物の確定を却下'; }
        }
        break;
      case 'budget':
        if (ok) {
          this.state.stats.extraRuns += this.policy.budget?.extraRunsPerApproval ?? 20;
          this.state.stats.extraCostUsd += this.policy.budget?.extraCostUsdPerApproval ?? 10;
        }
        break;
      default:
        break;
    }
    if (t) t.updatedAt = nowIso();
    this.store.log('approval_decided', `「${a.title}」を${ok ? '承認' : '却下'}${comment ? `（${truncate(comment, 60)}）` : ''}`, { approvalId: id, taskId: a.taskId });
    if (a.kind !== 'budget') {
      this.enqueueDirector({ type: 'approval_decided', approvalId: id, title: a.title, decision: a.status, comment, taskId: a.taskId });
    }
    return a;
  }

  // ------------------------------------------------------------------ tasks & approvals

  createTask(input, origin = 'director') {
    const dept = this.org.departments.find((d) => d.id === input.department);
    if (!dept) throw new Error(`事業部 ${input.department} は存在しません`);
    if (!input.title) throw new Error('タスクに title がありません');
    const task = {
      id: newId('task'),
      title: String(input.title).slice(0, 200),
      description: String(input.description || input.title),
      department: dept.id,
      kind: input.kind || 'default',
      priority: PRIORITY[input.priority] !== undefined ? input.priority : 'normal',
      engine: input.engine && this.org.engines[input.engine] ? input.engine : null,
      origin,
      status: 'queued',
      requiresApproval: Boolean(input.requires_approval ?? input.requiresApproval),
      approvalReason: input.approval_reason ?? input.approvalReason ?? null,
      revisions: 0,
      retries: 0,
      feedback: [],
      answers: [],
      runs: [],
      result: null,
      approvedAction: null,
      elevated: false,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.state.tasks[task.id] = task;
    const gate = evaluateTaskStart(task, this.policy);
    this.store.log('task_created', `${dept.name}に「${task.title}」を指示${origin === 'proactive' ? '（自発提案）' : ''}`, { taskId: task.id });
    if (gate.required) {
      task.status = 'awaiting_approval';
      this.createApproval({ kind: 'task_start', taskId: task.id, title: `着手承認: ${task.title}`, detail: `${dept.name}が次のタスクに着手します。\n\n${task.description}`, reasons: gate.reasons, requestedBy: this.org.director.name });
    }
    return task;
  }

  createApproval(fields) {
    const a = { id: newId('apv'), status: 'pending', createdAt: nowIso(), reasons: [], ...fields };
    this.state.approvals[a.id] = a;
    this.store.log('approval_requested', `承認依頼: ${a.title}`, { approvalId: a.id, taskId: a.taskId });
    this.notifier?.notify(`【承認依頼】${a.title}`, `${(a.reasons || []).join(' / ')}\n${truncate(a.detail, 400)}`);
    return a;
  }

  acceptResult(t, by = 'director') {
    const gate = evaluateRelease(t, this.policy);
    t.updatedAt = nowIso();
    if (gate.required) {
      t.status = 'awaiting_release';
      const files = (t.result?.deliverables || []).map((d) => `- ${d.path}: ${d.description}`).join('\n');
      this.createApproval({ kind: 'release', taskId: t.id, title: `成果物の確定: ${t.title}`, detail: `${t.result?.summary || ''}\n\n成果物:\n${files || 'なし'}`, reasons: gate.reasons, requestedBy: this.org.director.name });
    } else {
      t.status = 'done';
      t.completedAt = nowIso();
      this.store.log('task_done', `「${t.title}」完了${by === 'auto' ? '（自動受理）' : ''}`, { taskId: t.id });
    }
  }

  // ------------------------------------------------------------------ subscription guard

  /** サブスクの利用上限に達した: 従量課金には切り替えず、一定時間すべてのAI実行を止めて待つ */
  enterCooldown(message) {
    const minutes = this.org.billing?.usageLimitCooldownMinutes ?? 30;
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    const already = this.inCooldown();
    this.state.settings.cooldownUntil = until;
    if (!already) {
      this.store.log('system', `サブスクの利用上限に達したため ${minutes} 分休止します（追加料金は発生させません）: ${truncate(message, 100)}`);
      this.store.addMessage('system', `サブスクの利用上限に達しました。追加料金は払わず、${new Date(until).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} 頃に自動で再開します。`);
    }
  }

  inCooldown() {
    const u = this.state.settings.cooldownUntil;
    return Boolean(u && Date.parse(u) > Date.now());
  }

  /** サブスク以外（APIキー等）でしか動かせない状態: 全社を止めてオーナーに知らせる */
  billingBlocked(detail) {
    if (this.state.settings.billingIssue) return;
    this.state.settings.billingIssue = detail;
    this.state.settings.paused = true;
    this.store.log('error', `課金ガードにより停止: ${detail}`);
    this.store.addMessage('system', `サブスク以外の課金を避けるため全社を停止しました。\n${detail}\n対応後に「再開」を押してください。`);
    this.notifier?.notify('【停止】サブスク以外の課金を検知', detail);
  }

  get onHold() {
    return Boolean(this.state.settings.billingIssue) || this.inCooldown();
  }

  // ------------------------------------------------------------------ director

  enqueueDirector(ev) {
    this.directorQueue.push({ ...ev, at: nowIso() });
    this.pumpDirector();
  }

  pumpDirector() {
    if (this.directorBusy || !this.directorQueue.length || this.onHold) return;
    this.directorBusy = true;
    const events = this.directorQueue.splice(0);
    this.directorPromise = this.runDirector(events).finally(() => {
      this.directorBusy = false;
      this.directorPromise = null;
      setImmediate(() => this.pumpDirector());
    });
  }

  async runDirector(events) {
    const d = this.state.director;
    const label = { user_message: 'オーナーと会話', task_completed: '成果物を確認', heartbeat: '定期巡回', approval_decided: '承認結果を確認', task_blocked: '停止タスクに対応', task_failed: '失敗タスクに対応' };
    Object.assign(d, { status: 'thinking', since: nowIso(), note: [...new Set(events.map((e) => label[e.type] || e.type))].join('・') });
    this.syncAgents();
    this.store.changed();
    const hasUserMsg = events.some((e) => e.type === 'user_message');

    try {
      const engine = this.org.engines[this.org.director.engine];
      const adapter = getAdapter(engine, this.adapterMode);
      fs.mkdirSync(this.workspaceDir, { recursive: true });
      const res = await adapter({
        prompt: P.directorTurnPrompt({ state: this.state, org: this.org, events }),
        systemPrompt: P.directorSystemPrompt(this.org),
        schema: P.DIRECTOR_SCHEMA,
        cwd: this.workspaceDir,
        model: engine.model,
        effort: engine.effort,
        noTools: true,
        sandbox: 'read-only',
        timeoutMs: 15 * 60_000,
        logFile: path.join(this.store.runsDir, `director-${Date.now()}.log`),
        meta: { role: 'director', events, org: this.org, state: this.state },
      });
      this.recordCost(res.costUsd);
      this.state.stats.directorTurns = (this.state.stats.directorTurns || 0) + 1;
      const out = res.structured;
      if (!out || !Array.isArray(out.actions)) throw new Error(`ディレクターの出力形式が不正です: ${truncate(res.text, 200)}`);
      this.applyDirectorActions(out.actions, events);
      if (out.reply) {
        this.store.addMessage('director', out.reply);
        if (!hasUserMsg) this.notifier?.notify('【ディレクターから報告】', out.reply);
      }
    } catch (e) {
      if (e.code === 'NOT_SUBSCRIPTION' || isUsageLimitError(e.message)) {
        // 失敗ではなく保留: 状態が戻ったら同じイベントを処理し直す
        this.directorQueue.unshift(...events);
        events = [];
        if (e.code === 'NOT_SUBSCRIPTION') this.billingBlocked(e.message);
        else this.enterCooldown(e.message);
      } else {
        this.store.log('error', `ディレクターの処理に失敗: ${e.message}`);
        if (hasUserMsg) this.store.addMessage('system', `ディレクターの応答に失敗しました: ${e.message}`);
      }
    } finally {
      // 安全網: ディレクターが判断しなかった完了タスクは自動受理（確定承認が必要なものはポリシーで承認待ちになる）
      for (const ev of events) {
        if (ev.type !== 'task_completed') continue;
        const t = this.state.tasks[ev.taskId];
        if (t?.status === 'review') this.acceptResult(t, 'auto');
      }
      Object.assign(d, { status: 'idle', since: nowIso(), note: null });
      this.syncAgents();
      this.store.changed();
    }
  }

  applyDirectorActions(actions, events) {
    const origin = events.some((e) => e.type === 'user_message') ? 'user' : events.some((e) => e.type === 'heartbeat') ? 'proactive' : 'director';
    let proactiveCount = 0;
    for (const a of actions) {
      try {
        const t = a.task_id ? this.state.tasks[a.task_id] : null;
        switch (a.type) {
          case 'create_task':
            if (origin === 'proactive' && ++proactiveCount > (this.org.director.maxProactiveTasksPerHeartbeat ?? 2)) break;
            this.createTask(a, origin);
            break;
          case 'accept_result':
            if (t && ['review', 'blocked'].includes(t.status)) this.acceptResult(t);
            break;
          case 'revise_task':
            if (!t || !['review', 'blocked', 'awaiting_release'].includes(t.status)) break;
            if (t.revisions >= this.limits.maxRevisions) {
              t.status = 'blocked';
              t.note = '差し戻し上限に到達';
              this.store.addMessage('system', `「${t.title}」は差し戻し上限（${this.limits.maxRevisions}回）に達したため停止しました。指示をください。`);
              break;
            }
            for (const ap of Object.values(this.state.approvals)) {
              if (ap.taskId === t.id && ap.status === 'pending') { ap.status = 'withdrawn'; ap.decidedAt = nowIso(); }
            }
            t.revisions += 1;
            t.feedback.push(a.feedback || a.description || '品質を上げて再提出してください');
            t.status = 'queued';
            t.updatedAt = nowIso();
            this.store.log('task_revised', `「${t.title}」を差し戻し: ${truncate(a.feedback, 80)}`, { taskId: t.id });
            break;
          case 'cancel_task':
            if (t) this.cancelTask(t.id, 'director');
            break;
          case 'request_approval':
            this.createApproval({ kind: 'director_request', taskId: t?.id ?? null, title: a.title || 'ディレクターからの確認', detail: a.description || '', reasons: [a.approval_reason || 'オーナー判断が必要'], requestedBy: this.org.director.name });
            break;
          default:
            break;
        }
      } catch (e) {
        this.store.log('error', `ディレクターの指示を実行できません (${a.type}): ${e.message}`);
      }
    }
  }

  maybeHeartbeat() {
    const minutes = this.org.director.heartbeatMinutes;
    if (!minutes || this.state.settings.paused || this.onHold || this.overBudget()) return;
    const last = this.state.director.lastHeartbeatAt ? Date.parse(this.state.director.lastHeartbeatAt) : 0;
    if (Date.now() - last < minutes * 60_000) return;
    const active = Object.values(this.state.tasks).filter((t) => ['queued', 'running'].includes(t.status)).length;
    if (active >= (this.org.director.heartbeatMaxActiveTasks ?? 3)) return;
    this.triggerHeartbeat();
  }

  // ------------------------------------------------------------------ workers

  overBudget() {
    const s = this.state.stats;
    return s.runs >= this.limits.maxRunsPerDay + s.extraRuns || s.costUsd >= this.limits.maxCostUsdPerDay + s.extraCostUsd;
  }

  dispatch() {
    if (this.state.settings.paused || this.onHold) return;
    const queued = Object.values(this.state.tasks)
      .filter((t) => t.status === 'queued')
      .sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority] || a.createdAt.localeCompare(b.createdAt));
    if (!queued.length) return;
    if (this.overBudget()) {
      this.requestBudget(queued.length);
      return;
    }
    const busy = new Set([...this.running.values()].map((r) => r.memberId));
    for (const t of queued) {
      if (this.running.size >= this.limits.maxConcurrentTasks) break;
      if (this.overBudget()) { this.requestBudget(queued.length); break; }
      const pick = pickAssignment(this.org, t, busy);
      if (pick.error) { t.status = 'failed'; t.error = pick.error; this.store.log('error', pick.error, { taskId: t.id }); continue; }
      if (pick.waiting) continue;
      busy.add(pick.member.id);
      this.runTask(t, pick);
    }
  }

  requestBudget(waiting) {
    const pending = Object.values(this.state.approvals).some((a) => a.kind === 'budget' && a.status === 'pending');
    if (pending) return;
    const s = this.state.stats;
    this.createApproval({ kind: 'budget', title: '本日の実行上限に到達しました。追加実行を許可しますか？', detail: `本日の実行: ${s.runs}回 / 利用量: API換算 $${s.costUsd.toFixed(2)}（サブスク内・実際の請求なし）\n承認すると +${this.policy.budget?.extraRunsPerApproval ?? 20}回・API換算 +$${this.policy.budget?.extraCostUsdPerApproval ?? 10} の枠を追加します（サブスクの利用枠を多く使うだけで、追加料金は発生しません）。待機中タスク: ${waiting}件`, reasons: ['1日の上限'], requestedBy: 'システム' });
  }

  runTask(t, { dept, member, engineName, engine }) {
    const controller = new AbortController();
    this.running.set(t.id, { memberId: member.id, controller });
    const s = this.state.stats;
    s.runs += 1;
    s.totalRuns = (s.totalRuns || 0) + 1;

    const cwd = path.join(this.workspaceDir, dept.id);
    fs.mkdirSync(path.join(cwd, 'tasks', t.id), { recursive: true });
    const n = t.runs.length + 1;
    const logFile = path.join(this.store.runsDir, `${t.id}-${n}.log`);
    const run = { n, at: nowIso(), memberId: member.id, memberName: member.name, engineName, engineLabel: engine.label, model: engine.model, status: 'running', costUsd: 0, logFile: path.basename(logFile) };
    t.runs.push(run);
    Object.assign(t, { status: 'running', currentMember: member.id, updatedAt: nowIso() });
    this.setAgent(member.id, { status: 'working', taskId: t.id, since: nowIso(), engine: engineName });
    this.store.log('task_started', `${dept.name}／${member.name}が「${t.title}」に着手（${engine.label}）`, { taskId: t.id });

    const wd = this.org.workerDefaults || {};
    const elevatedTools = t.elevated ? member.elevatedTools || [] : [];
    const tools = [...(member.tools || wd.tools || []), ...elevatedTools];
    const disallowedTools = (wd.disallowedTools || []).filter((x) => !elevatedTools.includes(x));

    const exec = async () => {
      try {
        const adapter = getAdapter(engine, this.adapterMode);
        const res = await adapter({
          prompt: P.workerTaskPrompt({ task: t }),
          systemPrompt: P.workerSystemPrompt({ org: this.org, dept, member, task: t }),
          schema: P.WORKER_SCHEMA,
          cwd,
          model: engine.model,
          effort: engine.effort,
          tools,
          disallowedTools,
          sandbox: wd.codexSandbox || 'workspace-write',
          network: Boolean(t.elevated),
          timeoutMs: this.limits.taskTimeoutMinutes * 60_000,
          signal: controller.signal,
          logFile,
          meta: { role: 'worker', task: t, member, dept, org: this.org },
        });
        run.costUsd = res.costUsd;
        this.recordCost(res.costUsd);
        const out = res.structured?.status ? res.structured : { status: 'done', summary: truncate(res.text, 3000), deliverables: [], approval_request: null, questions: [] };
        run.status = out.status;
        if (t.status === 'cancelled') return;
        this.handleWorkerResult(t, out);
      } catch (e) {
        run.status = 'error';
        run.error = e.message;
        if (t.status === 'cancelled') return;
        if (engine.fallback && this.org.engines[engine.fallback] && (e.code === 'NOT_SUBSCRIPTION' || /見つかりません/.test(e.message))) {
          // Codex 未導入・サブスク未ログインなどエンジン自体が使えない場合は代替エンジンに切り替える
          t.engine = engine.fallback;
          t.status = 'queued';
          this.store.log('task_retry', `${engine.label} が使えないため ${this.org.engines[engine.fallback].label} に切り替えます: ${truncate(e.message, 100)}`, { taskId: t.id });
        } else if (e.code === 'NOT_SUBSCRIPTION') {
          t.status = 'queued';
          this.billingBlocked(e.message);
        } else if (isUsageLimitError(e.message)) {
          t.status = 'queued';
          this.enterCooldown(e.message);
        } else if (t.retries < this.limits.maxRetries) {
          t.retries += 1;
          t.status = 'queued';
          this.store.log('task_retry', `「${t.title}」でエラー、再試行します: ${truncate(e.message, 120)}`, { taskId: t.id });
        } else {
          t.status = 'failed';
          t.error = e.message;
          this.store.log('task_failed', `「${t.title}」が失敗: ${truncate(e.message, 160)}`, { taskId: t.id });
          this.enqueueDirector({ type: 'task_failed', taskId: t.id, error: e.message });
        }
      } finally {
        t.updatedAt = nowIso();
        this.running.delete(t.id);
        this.setAgent(member.id, { status: 'idle', taskId: null, since: nowIso(), lastTaskId: t.id });
        this.store.changed();
      }
    };
    return exec();
  }

  handleWorkerResult(t, out) {
    t.result = { summary: out.summary, deliverables: out.deliverables || [], questions: out.questions || [], at: nowIso() };
    const wasElevated = t.elevated;
    t.elevated = false;
    switch (out.status) {
      case 'needs_approval': {
        if (wasElevated) {
          // 承認済みの操作のあと、さらに別の外部操作を求めてきた場合も新たに承認を取る
          t.approvedAction = null;
        }
        t.status = 'awaiting_approval';
        const req = out.approval_request || { title: `${t.title} の外部操作`, detail: out.summary };
        this.createApproval({ kind: 'worker_action', taskId: t.id, title: `実行承認: ${req.title}`, detail: req.detail, reasons: ['担当者が承認の必要な操作を申請'], requestedBy: this.memberName(t.currentMember) });
        break;
      }
      case 'blocked':
        t.status = 'blocked';
        this.store.log('task_blocked', `「${t.title}」が停止: ${truncate(out.summary, 100)}`, { taskId: t.id });
        this.enqueueDirector({ type: 'task_blocked', taskId: t.id, reason: out.summary });
        break;
      default:
        t.status = 'review';
        t.approvedAction = null;
        this.store.log('task_submitted', `「${t.title}」の成果物が提出されました`, { taskId: t.id });
        this.enqueueDirector({ type: 'task_completed', taskId: t.id });
    }
  }

  // ------------------------------------------------------------------ helpers

  recordCost(c) {
    const v = Number(c) || 0;
    this.state.stats.costUsd += v;
    this.state.stats.totalCostUsd = (this.state.stats.totalCostUsd || 0) + v;
  }

  memberName(id) {
    for (const d of this.org.departments) for (const m of d.members) if (m.id === id) return m.name;
    return id;
  }

  setAgent(id, patch) {
    this.state.agents[id] = { ...(this.state.agents[id] || {}), ...patch };
    this.store.changed();
  }

  syncAgents() {
    const d = this.state.director;
    this.state.agents[this.org.director.id] = { ...(this.state.agents[this.org.director.id] || {}), status: d.status === 'thinking' ? 'working' : 'idle', note: d.note, since: d.since, engine: this.org.director.engine };
    for (const dept of this.org.departments) {
      for (const m of dept.members) {
        const prev = this.state.agents[m.id] || {};
        const runningTask = [...this.running.entries()].find(([, r]) => r.memberId === m.id)?.[0] || null;
        this.state.agents[m.id] = { ...prev, status: runningTask ? 'working' : 'idle', taskId: runningTask, engine: m.engine };
      }
    }
  }

  /** テスト用: ディレクターと実行中タスクがすべて落ち着くまで待つ */
  async idle(timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      this.tick();
      if (!this.directorBusy && this.running.size === 0) {
        if (this.onHold) return; // 休止中・課金ガード停止中は何も動かないので落ち着いている
        const queued = Object.values(this.state.tasks).some((t) => t.status === 'queued');
        if (!this.directorQueue.length && (!queued || this.state.settings.paused || this.overBudget())) return;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('idle timeout');
  }
}
