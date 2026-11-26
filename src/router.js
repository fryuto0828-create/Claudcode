/**
 * タスク → 担当メンバー・使用エンジン（Claude / Codex / モデル）の割り当て。
 * 優先順位: タスクで明示された engine > メンバーの engine > routing[kind] > routing.default
 */
export function candidateMembers(org, task) {
  const dept = org.departments.find((d) => d.id === task.department);
  if (!dept) return { dept: null, members: [] };
  if (task.assignee) {
    const m = dept.members.find((x) => x.id === task.assignee);
    if (m) return { dept, members: [m] };
  }
  const matching = dept.members.filter((m) => (m.kinds || []).includes(task.kind));
  return { dept, members: matching.length ? matching : dept.members };
}

export function resolveEngine(org, task, member) {
  const engines = org.engines;
  if (task.engine && engines[task.engine]) return task.engine;
  if (member && member.engine && member.engine !== 'auto' && engines[member.engine]) return member.engine;
  const byKind = org.routing?.[task.kind];
  if (byKind && engines[byKind]) return byKind;
  return org.routing?.default && engines[org.routing.default] ? org.routing.default : Object.keys(engines)[0];
}

/** 空いているメンバーを選ぶ。busy は実行中のメンバーIDの Set */
export function pickAssignment(org, task, busy) {
  const { dept, members } = candidateMembers(org, task);
  if (!dept) return { error: `事業部 ${task.department} が存在しません` };
  const member = members.find((m) => !busy.has(m.id));
  if (!member) return { waiting: true };
  const engineName = resolveEngine(org, task, member);
  return { dept, member, engineName, engine: org.engines[engineName] };
}
