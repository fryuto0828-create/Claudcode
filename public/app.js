// オーナー専用ダッシュボード（依存ライブラリなし）。サーバーから SSE で状態のスナップショットを受け取り再描画する。
let ORG = null;
let STATE = null;

const $ = (id) => document.getElementById(id);
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

const STATUS = {
  awaiting_approval: '承認待ち', queued: '待機', running: '実行中', review: '確認中',
  awaiting_release: '確定承認待ち', blocked: '停止', failed: '失敗', done: '完了', cancelled: '中止', rejected: '却下',
};
const KIND_LABEL = { task_start: '着手承認', worker_action: '実行承認', release: '成果物の確定', budget: '予算', director_request: '判断依頼' };
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '');
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

async function api(path, body) {
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json', 'x-aic': '1' } : {}, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) { location.href = '/login'; return null; }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || data || res.statusText);
  return data;
}

function engineBadge(engineName) {
  const e = ORG.engines[engineName];
  if (!e) return h('span', { class: 'engine' }, engineName || '-');
  return h('span', { class: `engine ${e.adapter.startsWith('codex') ? 'codex' : 'claude'}`, title: e.model || 'CLI既定モデル' }, e.label);
}

// ------------------------------------------------------------------ render

function renderHeader() {
  const s = STATE.stats, l = ORG.limits;
  const paused = STATE.settings.paused;
  $('company').textContent = ORG.company.name;
  document.title = `${pendingApprovals().length ? `(${pendingApprovals().length}) ` : ''}${ORG.company.name}`;
  const rs = $('runstate');
  rs.textContent = paused ? '一時停止中' : '稼働中';
  rs.className = `pill ${paused ? 'off' : 'on'}`;
  $('btn-pause').textContent = paused ? '再開' : '一時停止';
  const cool = STATE.settings.cooldownUntil && Date.parse(STATE.settings.cooldownUntil) > Date.now();
  const banner = $('banner');
  if (STATE.settings.billingIssue) {
    banner.hidden = false; banner.className = 'banner bad';
    banner.textContent = `サブスク以外の課金を避けるため停止中: ${STATE.settings.billingIssue}（対応後に「再開」）`;
  } else if (cool) {
    banner.hidden = false; banner.className = 'banner warn';
    banner.textContent = `サブスクの利用上限のため休止中（追加料金なし）。${new Date(STATE.settings.cooldownUntil).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} 頃に自動再開します`;
  } else banner.hidden = true;
  if (cool) { rs.textContent = '休止中'; rs.className = 'pill off'; }
  const active = Object.values(STATE.tasks).filter((t) => t.status === 'running').length;
  $('stats').replaceChildren(
    h('span', {}, '実行中 ', h('b', {}, active)),
    h('span', {}, '本日の実行 ', h('b', {}, s.runs), ` / ${l.maxRunsPerDay + (s.extraRuns || 0)}`),
    h('span', { title: 'サブスクの利用量をAPI料金に換算した目安です。サブスク以外の請求は発生しません' }, '本日の利用量 ', h('b', {}, `$${(s.costUsd || 0).toFixed(2)}`), ` / $${l.maxCostUsdPerDay + (s.extraCostUsd || 0)}（API換算・請求なし）`),
    h('span', {}, '累計 ', h('b', {}, s.totalRuns || 0), ' 回'),
  );
}

function memberRow(m, extra) {
  const a = STATE.agents[m.id] || {};
  const working = a.status === 'working';
  const t = a.taskId && STATE.tasks[a.taskId];
  const doing = extra || (t ? h('span', {}, '作業中: ', h('a', { onclick: () => openTask(t.id) }, t.title)) : a.lastTaskId && STATE.tasks[a.lastTaskId] ? `待機中（前回: ${STATE.tasks[a.lastTaskId].title}）` : '待機中');
  return h('div', { class: 'member' },
    h('span', { class: `dot ${working ? 'working' : ''}` }),
    h('div', {}, h('div', { class: 'name' }, m.name), h('div', { class: 'doing' }, doing)),
    engineBadge(a.engine && ORG.engines[a.engine] ? a.engine : m.engine));
}

function renderOrg() {
  const d = STATE.director;
  const dir = h('div', { class: 'dept director' },
    h('div', { class: 'dept-head' }, '統括', h('span', {}, `巡回: ${ORG.director.heartbeatMinutes ? `${ORG.director.heartbeatMinutes}分ごと` : 'オフ'}`)),
    memberRow({ id: ORG.director.id, name: ORG.director.name, engine: ORG.director.engine }, d.status === 'thinking' ? `思考中: ${d.note || ''}` : `待機中${d.lastHeartbeatAt ? `（最終巡回 ${fmtTime(d.lastHeartbeatAt)}）` : ''}`));
  const depts = ORG.departments.map((dept) => {
    const open = Object.values(STATE.tasks).filter((t) => t.department === dept.id && !['done', 'cancelled', 'rejected', 'failed'].includes(t.status)).length;
    return h('div', { class: 'dept', title: dept.mission },
      h('div', { class: 'dept-head' }, dept.name, h('span', {}, `未完了 ${open}`)),
      dept.members.map((m) => memberRow(m)));
  });
  $('org').replaceChildren(dir, ...depts);
}

let lastMsgCount = 0;
function renderMessages() {
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  const msgs = STATE.messages;
  box.replaceChildren(...(msgs.length ? msgs.map((m) => h('div', { class: `msg ${m.role}` }, m.text, h('time', {}, fmtDate(m.at))))
    : [h('div', { class: 'empty' }, 'ディレクターに最初の指示を送ってみましょう。例:「競合3社の料金プランを調べて比較表にして」')]));
  if (atBottom || msgs.length !== lastMsgCount) box.scrollTop = box.scrollHeight;
  lastMsgCount = msgs.length;
  $('thinking').hidden = STATE.director.status !== 'thinking';
}

const pendingApprovals = () => Object.values(STATE.approvals).filter((a) => a.status === 'pending').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const drafts = {};

function renderApprovals() {
  const list = pendingApprovals();
  const badge = $('apv-count');
  badge.textContent = list.length;
  badge.className = `badge ${list.length ? 'hot' : ''}`;
  const focused = document.activeElement?.dataset?.apv;
  $('approvals').replaceChildren(...(list.length ? list.map((a) => {
    const input = h('input', { placeholder: 'コメント・追加指示（任意）', 'data-apv': a.id, value: drafts[a.id] || '', oninput: (e) => { drafts[a.id] = e.target.value; } });
    const decide = async (decision, btn) => {
      if (decision === 'reject' && !confirm('却下しますか？')) return;
      btn.disabled = true;
      try { await api(`/api/approvals/${a.id}`, { decision, comment: drafts[a.id] || '' }); delete drafts[a.id]; } catch (e) { alert(e.message); btn.disabled = false; }
    };
    const card = h('div', { class: 'apv' },
      h('div', { class: 'kind' }, KIND_LABEL[a.kind] || a.kind, ` ・ ${a.requestedBy || ''} ・ ${fmtTime(a.createdAt)}`),
      h('div', { class: 'title' }, a.title),
      h('div', { class: 'reasons' }, (a.reasons || []).map((r) => h('span', {}, r))),
      a.detail ? h('pre', {}, a.detail) : null,
      a.taskId && STATE.tasks[a.taskId] ? h('div', { class: 'doing' }, h('a', { class: 'link', style: 'color:var(--accent);cursor:pointer', onclick: () => openTask(a.taskId) }, 'タスク詳細・成果物を見る')) : null,
      input,
      h('div', { class: 'row' },
        h('button', { class: 'bad', onclick: (e) => decide('reject', e.currentTarget) }, '却下'),
        h('button', { class: 'ok', onclick: (e) => decide('approve', e.currentTarget) }, '承認')));
    return card;
  }) : [h('div', { class: 'empty' }, '承認待ちはありません')]));
  if (focused) { const el = document.querySelector(`[data-apv="${focused}"]`); el?.focus(); }

  const done = Object.values(STATE.approvals).filter((a) => a.status !== 'pending').sort((a, b) => (b.decidedAt || '').localeCompare(a.decidedAt || '')).slice(0, 30);
  $('approval-history').replaceChildren(...done.map((a) => h('div', { class: 'hist' },
    h('b', { class: a.status }, { approved: '承認', rejected: '却下', withdrawn: '取下げ' }[a.status] || a.status), ` ${fmtDate(a.decidedAt)}  ${a.title}${a.comment ? ` — ${a.comment}` : ''}`)));
}

const COLUMNS = [
  { title: '承認待ち', statuses: ['awaiting_approval', 'awaiting_release'] },
  { title: '待機', statuses: ['queued'] },
  { title: '実行中', statuses: ['running'] },
  { title: 'ディレクター確認', statuses: ['review'] },
  { title: '停止・失敗', statuses: ['blocked', 'failed'] },
  { title: '完了', statuses: ['done', 'cancelled', 'rejected'], limit: 25 },
];

function deptName(id) { return ORG.departments.find((d) => d.id === id)?.name || id; }

function renderBoard() {
  const tasks = Object.values(STATE.tasks);
  $('tab-board').replaceChildren(...COLUMNS.map((col) => {
    let items = tasks.filter((t) => col.statuses.includes(t.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const total = items.length;
    if (col.limit) items = items.slice(0, col.limit);
    return h('div', { class: 'col' },
      h('h3', {}, col.title, h('span', {}, total)),
      items.map((t) => h('div', { class: 'card', onclick: () => openTask(t.id) },
        h('div', { class: 't' }, t.title),
        h('div', { class: 'm' },
          h('span', {}, deptName(t.department)),
          h('span', { class: `prio-${t.priority}` }, t.priority),
          t.origin === 'proactive' ? h('span', {}, '自発') : null,
          t.revisions ? h('span', {}, `差戻${t.revisions}`) : null,
          ['done', 'cancelled', 'rejected'].includes(t.status) && t.status !== 'done' ? h('span', {}, STATUS[t.status]) : null))));
  }));
}

function renderActivity() {
  const items = STATE.activity.slice(-200).reverse();
  $('tab-activity').replaceChildren(...items.map((e) => h('div', { class: `act ${e.type}` }, h('time', {}, fmtTime(e.at)),
    h('span', {}, e.taskId ? h('a', { style: 'color:inherit;cursor:pointer', onclick: () => openTask(e.taskId) }, e.message) : e.message))));
}

function render() {
  if (!ORG || !STATE) return;
  renderHeader(); renderOrg(); renderMessages(); renderApprovals(); renderBoard(); renderActivity();
  if ($('modal').open && openTaskId) openTask(openTaskId, true);
}

// ------------------------------------------------------------------ modal

let openTaskId = null;
function showModal(title, body) {
  $('modal-title').textContent = title;
  $('modal-body').replaceChildren(body);
  if (!$('modal').open) $('modal').showModal();
}
$('modal-close').onclick = () => { openTaskId = null; $('modal').close(); };
$('modal').addEventListener('close', () => { openTaskId = null; });

function openTask(id, refresh = false) {
  const t = STATE.tasks[id];
  if (!t) return;
  if (refresh && openTaskId !== id) return;
  openTaskId = id;
  const canCancel = !['done', 'cancelled', 'rejected', 'failed'].includes(t.status);
  const body = h('div', {},
    h('dl', { class: 'kv' },
      h('dt', {}, '状態'), h('dd', {}, STATUS[t.status] || t.status, t.note ? `（${t.note}）` : ''),
      h('dt', {}, '事業部'), h('dd', {}, deptName(t.department)),
      h('dt', {}, '種別 / 優先度'), h('dd', {}, `${t.kind} / ${t.priority}`),
      h('dt', {}, '発生元'), h('dd', {}, { user: 'オーナーの依頼', proactive: 'ディレクターの自発提案', director: 'ディレクター' }[t.origin] || t.origin),
      h('dt', {}, '作成'), h('dd', {}, fmtDate(t.createdAt)),
      t.error ? [h('dt', {}, 'エラー'), h('dd', { style: 'color:var(--bad)' }, t.error)] : null),
    h('h2', {}, '指示内容'), h('pre', { class: 'modal-pre' }, t.description),
    t.feedback?.length ? [h('h2', {}, '差し戻し・追加指示'), h('pre', { class: 'modal-pre' }, t.feedback.map((f, i) => `${i + 1}. ${f}`).join('\n'))] : null,
    t.result ? [
      h('h2', {}, '結果'), h('pre', { class: 'modal-pre' }, t.result.summary || ''),
      t.result.questions?.length ? h('pre', { class: 'modal-pre' }, `確認事項:\n${t.result.questions.join('\n')}`) : null,
      h('h2', {}, '成果物'),
      h('div', { class: 'files' }, t.result.deliverables?.length ? t.result.deliverables.map((d) => h('div', {}, h('a', { onclick: () => openFile(t.department, d.path) }, d.path), ` — ${d.description}`)) : 'なし'),
    ] : null,
    h('h2', { style: 'margin-top:14px' }, '実行履歴'),
    h('div', { class: 'runs' }, t.runs.length ? t.runs.map((r) => h('div', {}, `#${r.n} ${fmtDate(r.at)} ${r.memberName} `, engineBadge(r.engineName), ` ${r.status}${r.costUsd ? ` API換算$${r.costUsd.toFixed(3)}` : ''} `, h('a', { onclick: () => openLog(r.logFile) }, 'ログ'), r.error ? h('div', { style: 'color:var(--bad);font-size:12px' }, r.error) : null)) : 'まだありません'),
    canCancel ? h('div', { style: 'margin-top:14px;text-align:right' }, h('button', { class: 'bad', onclick: async () => { if (confirm('このタスクを中止しますか？')) await api(`/api/tasks/${t.id}/cancel`, {}); } }, 'タスクを中止')) : null);
  showModal(t.title, body);
}

async function openFile(dept, path) {
  openTaskId = null;
  try { showModal(path, h('pre', { class: 'modal-pre', style: 'max-height:70vh' }, await api(`/api/file?dept=${encodeURIComponent(dept)}&path=${encodeURIComponent(path)}`))); }
  catch (e) { alert(`開けません: ${e.message}`); }
}
async function openLog(name) {
  openTaskId = null;
  try { showModal(`実行ログ ${name}`, h('pre', { class: 'modal-pre', style: 'max-height:70vh' }, await api(`/api/log?name=${encodeURIComponent(name)}`))); }
  catch (e) { alert(e.message); }
}

// ------------------------------------------------------------------ events

$('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  try { await api('/api/chat', { text }); } catch (err) { alert(err.message); input.value = text; }
});
$('chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('chat-form').requestSubmit(); });
$('btn-pause').onclick = () => api('/api/control', { action: STATE.settings.paused ? 'resume' : 'pause' });
$('btn-heartbeat').onclick = () => api('/api/control', { action: 'heartbeat' });
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $('tab-board').hidden = b.dataset.tab !== 'board';
  $('tab-activity').hidden = b.dataset.tab !== 'activity';
}));

async function boot() {
  const data = await api('/api/state');
  if (!data) return;
  ORG = data.org; STATE = data.state;
  render();
  const es = new EventSource('/api/stream');
  es.addEventListener('snapshot', (e) => { STATE = JSON.parse(e.data); render(); });
  es.onerror = () => { $('runstate').textContent = '再接続中…'; $('runstate').className = 'pill'; };
}
boot();
