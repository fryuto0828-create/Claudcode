/**
 * 承認ポリシー。ディレクター（AI）が requiresApproval=false と言っても、
 * ここで該当すれば必ず承認が必要になる（AIは承認条件を「追加」はできるが「外す」ことはできない）。
 */
export function evaluateTaskStart(task, policy) {
  const p = policy.taskStart || {};
  const reasons = [];
  if (task.requiresApproval) reasons.push(task.approvalReason ? `ディレクター判断: ${task.approvalReason}` : 'ディレクターが重要案件と判断');
  if ((p.kinds || []).includes(task.kind)) reasons.push(`種別「${task.kind}」は常に承認が必要`);
  if ((p.priorities || []).includes(task.priority)) reasons.push(`優先度「${task.priority}」は承認が必要`);
  if (task.origin === 'proactive' && (p.proactivePriorities || []).includes(task.priority)) {
    reasons.push(`自発提案の優先度「${task.priority}」タスクは承認が必要`);
  }
  const haystack = `${task.title}\n${task.description}`.toLowerCase();
  const hits = (p.keywords || []).filter((k) => haystack.includes(String(k).toLowerCase()));
  if (hits.length) reasons.push(`重要キーワード: ${hits.join('、')}`);
  return { required: reasons.length > 0, reasons };
}

export function evaluateRelease(task, policy) {
  const kinds = policy.release?.kinds || [];
  return kinds.includes(task.kind)
    ? { required: true, reasons: [`種別「${task.kind}」の成果物は確定前に承認が必要`] }
    : { required: false, reasons: [] };
}
