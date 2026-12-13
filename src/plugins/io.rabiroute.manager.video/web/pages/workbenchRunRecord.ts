// Run-record views that the canvas reads back: which sessions a run used, what
// changed between two frozen graphs, and whether an issue directory still
// matches the hashes the run recorded.
import type { CanvasVariable, FlowNode, FlowGraph } from "./workbenchEditor";

export interface RecordedStep {
  nodeId: string; state: string; title?: string; reason?: string; uncertain?: boolean;
  reusedFromAttemptId?: string; artifacts?: readonly { sha256?: string }[];
}

/** Only the recorded selection is authoritative. Graph order and selection order can differ. */
export function summarizeRun<T extends RecordedStep>(run: {
  state: string; selected?: string[]; attempts: Record<string, T>; hasUnsettled?: boolean;
  instances?: readonly { uncertain?: boolean; state: string }[];
  snapshot?: { graph: { nodes: { id: string; title?: string }[] } };
}) {
  const rows = Object.values(run.attempts);
  const names = new Map(run.snapshot?.graph.nodes.map(node => [node.id, node.title || node.id]));
  const ids = new Set(run.selected ?? rows.map(row => row.nodeId));
  const scope = rows.filter(row => ids.has(row.nodeId)).map(row => row.title || names.get(row.nodeId) || row.nodeId);
  for (const id of ids) if (!Object.hasOwn(run.attempts, id)) scope.push(names.get(id) || id);
  const outside = [...names].filter(([id]) => !ids.has(id)).map(([, title]) => title);
  let succeeded = 0, reused = 0, skipped = 0, stopped = 0, files = 0, digests = 0;
  const issues: T[] = [], active: T[] = [];
  for (const row of rows) {
    if (!ids.has(row.nodeId)) continue;
    if (row.state === 'succeeded') {
      succeeded++;
      if (row.reusedFromAttemptId) reused++;
    } else if (row.state === 'skipped') skipped++;
    else if (row.state === 'cancelled') stopped++;
    else if (['failed', 'interrupted', 'blocked'].includes(row.state)) issues.push(row);
    else if (row.state === 'running' || row.state.startsWith('waiting_')) active.push(row);
    for (const file of row.artifacts ?? []) {
      files++;
      if (file.sha256) digests++;
    }
  }
  // A blocked dependent is not the root failure. An unknown outcome is not safe to repeat.
  const problem = issues.find(row => row.uncertain) ?? issues.find(row => row.state !== 'blocked') ?? issues[0];
  const unsettled = !!run.hasUnsettled || rows.some(row => row.uncertain) || !!run.instances?.some(row => row.uncertain);
  const needsCheck = unsettled || run.state === 'interrupted' || run.state === 'cancelling';
  return { total: ids.size, scope, outside, succeeded, reused, skipped, stopped, files, digests, issues, active, problem, needsCheck,
    hasScope: !!run.selected?.length && run.selected.length === ids.size && run.selected.every(id => typeof id === 'string' && !!id) };
}

/** Compare against the live form, not canvas defaults. No values are written back to the editor. */
export function compareRunParameters(current: readonly CanvasVariable[], frozen: readonly CanvasVariable[] | undefined,
  value: (row: CanvasVariable) => CanvasVariable['value']) {
  const before = new Map(frozen?.map(row => [row.name, row]));
  const changed: string[] = [], incompatible: string[] = [];
  const overrides: [string, CanvasVariable['value']][] = [];
  for (const row of current) {
    const prior = before.get(row.name);
    before.delete(row.name);
    if (!prior || prior.type !== row.type || typeof prior.value !== typeof row.value) { incompatible.push(row.name); continue; }
    if (prior.value !== value(row)) changed.push(row.name);
    if (prior.value !== row.value) overrides.push([row.name, prior.value]);
  }
  incompatible.push(...before.keys());
  return { changed, incompatible, overrides: Object.fromEntries(overrides) };
}

const runReasonLabels: Record<string, string> = {
  gate_failed: "前置闸门未通过",
  repair_not_passed: "返修未通过",
  dependency_not_satisfied: "前置依赖未满足",
  approval_required: "等待人工确认",
  item_list_stopped: "清单已停止",
  item_list_empty: "清单为空",
  sub_canvas_waiting_human: "子画布等待人工确认",
  exact_agent_target_and_source_required: "缺少精确的 Agent 目标或来源",
  independent_reviewer_required: "需要独立的核验者",
  agent_brief_reference_required: "缺少任务书",
  delivery_outcome_unknown_query_original_request: "投递结果不明，请查询原请求",
  original_agent_connection_reservation_requires_owner: "原 Agent 连接占用未释放",
  completion_target_mismatch: "完成回执来自其它会话",
  structured_completion_receipt_required: "缺少正式完成回执",
  original_media_job_still_running: "原媒体任务仍在运行",
  original_agent_claim_release_required: "原 Agent 占用未释放",
  original_media_submission_outcome_unknown: "原媒体提交结果不明",
  original_execution_liveness_unknown: "尚未确认原执行是否结束",
  original_dispatch_not_started: "原执行未启动",
  original_local_process_not_dispatched: "原本机进程未启动",
};

/** A reason code is an internal token; the canvas and the run panel show the same plain wording. */
export function describeRunReason(reason: string | undefined) {
  if (!reason) return "";
  return runReasonLabels[reason] ?? reason;
}

export interface ActivitySummary {
  state: string; label: string; live: boolean; total: number; finished: number; succeeded: number;
  failed: number; waiting: number; running: number; queued: number; stalled: number;
}

/** What the canvas header shows without opening the run panel. */
export function summarizeActivity(activity: { state?: string; attemptStates: Record<string, string> },
  nodeStates: Record<string, { label?: string; terminal?: boolean }> | undefined,
  runStates: Record<string, { label?: string; terminal?: boolean }> | undefined, stalled: number): ActivitySummary {
  const states = Object.values(activity.attemptStates);
  const count = (test: (state: string) => boolean) => states.filter(test).length;
  const state = activity.state ?? "";
  return {
    state, label: runStates?.[state]?.label || state, live: !!state && !runStates?.[state]?.terminal,
    total: states.length,
    finished: count(row => !!nodeStates?.[row]?.terminal),
    succeeded: count(row => row === "succeeded"),
    failed: count(row => ["failed", "blocked", "interrupted"].includes(row)),
    waiting: count(row => row.startsWith("waiting_")),
    running: count(row => row === "running" || row === "cancelling"),
    queued: count(row => row === "pending" || row === "ready"),
    stalled,
  };
}

/** A running node with no new output for a long time is only suspected; a waiting node is normal. */
export function stalledAttempts(activity: { attemptStates: Record<string, string>;
  attemptTimes?: Record<string, { startedAt: string; lastActivityAt?: string }> } | undefined,
  kindOf: (nodeId: string) => string | undefined, now: number, limits = { command: 10, agent: 30 }) {
  const result: Record<string, number> = {};
  for (const [nodeId, state] of Object.entries(activity?.attemptStates ?? {})) {
    if (state !== "running") continue;
    const times = activity?.attemptTimes?.[nodeId];
    const since = Date.parse(times?.lastActivityAt ?? times?.startedAt ?? "");
    if (!Number.isFinite(since)) continue;
    const minutes = Math.floor(Math.max(0, now - since) / 60000);
    if (minutes >= (kindOf(nodeId) === "agent" ? limits.agent : limits.command)) result[nodeId] = minutes;
  }
  return result;
}

export type ThreadBinding = { nodeId: string; title: string; agentAdapter: string; threadId: string; instanceBinding?: unknown };

/**
 * §9-3: a run froze exact targets. Read them off the frozen graph, not the live
 * canvas, because the canvas may have been edited since.
 */
export function runThreadBindings(graph: FlowGraph | undefined): ThreadBinding[] {
  if (!graph) return [];
  const rows: ThreadBinding[] = [];
  for (const node of graph.nodes) {
    const target = (node.config ?? {}).target;
    if (!target || typeof target.agentAdapter !== "string" || !target.agentAdapter
      || typeof target.threadId !== "string" || !target.threadId) continue;
    rows.push({ nodeId: node.id, title: node.title || node.id, agentAdapter: target.agentAdapter,
      threadId: target.threadId, ...(target.instanceBinding ? { instanceBinding: target.instanceBinding } : {}) });
  }
  return rows;
}

export type GraphChange = { id: string; title?: string; change: "added" | "removed" | "modified"; fields?: string[] };

/** Fields that describe where and how a node runs; a change here matters for review. */
const comparedFields = ["kind", "title", "enabled", "config", "inputs", "requirements", "layout", "approval"] as const;

function nodeSignature(node: FlowNode) {
  const source: Record<string, unknown> = {};
  for (const field of comparedFields) source[field] = node[field];
  return JSON.stringify(source);
}

/**
 * §9-4: compare the graph a run froze against the previous version so a reviewer
 * can see exactly which nodes appeared, vanished or changed.
 */
export function graphDiff(previous: FlowGraph | undefined, next: FlowGraph | undefined): GraphChange[] {
  const before = new Map((previous?.nodes ?? []).map(node => [node.id, node]));
  const after = new Map((next?.nodes ?? []).map(node => [node.id, node]));
  const changes: GraphChange[] = [];
  for (const [id, node] of after) {
    const old = before.get(id);
    if (!old) { changes.push({ id, title: node.title, change: "added" }); continue; }
    const fields: string[] = [];
    for (const field of comparedFields) {
      if (JSON.stringify(old[field]) !== JSON.stringify(node[field])) fields.push(field);
    }
    if (fields.length) changes.push({ id, title: node.title, change: "modified", fields });
  }
  for (const [id, node] of before) if (!after.has(id)) changes.push({ id, title: node.title, change: "removed" });
  return changes;
}

export type ArtifactClaim = { key?: string; path: string; sha256?: string; bytes?: number };
export type ArtifactCheck = { path: string; expected?: string; actual?: string; state: "ok" | "mismatch" | "missing" | "unrecorded" };

/**
 * §9-5: given what a run recorded and what is on disk now, report which files
 * disagree. A file the run never recorded is reported, not silently accepted:
 * an unexpected writer is exactly what this check exists to catch.
 */
export function verifyArtifactHashes(recorded: readonly ArtifactClaim[],
  observed: readonly { path: string; sha256?: string }[]): { checks: ArtifactCheck[]; ok: boolean } {
  const onDisk = new Map(observed.map(row => [row.path, row.sha256]));
  const checks: ArtifactCheck[] = [];
  for (const claim of recorded) {
    const actual = onDisk.get(claim.path);
    if (actual === undefined) { checks.push({ path: claim.path, expected: claim.sha256, state: "missing" }); continue; }
    if (typeof claim.sha256 !== "string" || !claim.sha256) { checks.push({ path: claim.path, actual, state: "unrecorded" }); continue; }
    checks.push({ path: claim.path, expected: claim.sha256, actual, state: actual === claim.sha256 ? "ok" : "mismatch" });
  }
  const recordedPaths = new Set(recorded.map(row => row.path));
  for (const row of observed) if (!recordedPaths.has(row.path)) checks.push({ path: row.path, actual: row.sha256, state: "unrecorded" });
  return { checks, ok: checks.every(check => check.state === "ok") };
}

export type DraftBanner = { kind: "draft" | "conflict"; text: string; actions: { id: "restore" | "diff" | "discard"; label: string }[] };

/**
 * §8-2: one line instead of three stacked alerts; the destructive action lives
 * behind the same dropdown so the banner itself never invites a mis-click.
 */
export function draftBanner(input: { dirty: boolean; conflict: boolean; failure?: string }): DraftBanner | undefined {
  if (input.conflict) {
    return { kind: "conflict", text: "此画布已被其他端更新，你的编辑仍在本页。",
      actions: [{ id: "restore", label: "恢复我的编辑" }, { id: "diff", label: "查看改动" }, { id: "discard", label: "丢弃我的编辑" }] };
  }
  if (input.failure) return { kind: "conflict", text: input.failure, actions: [{ id: "diff", label: "查看改动" }, { id: "discard", label: "丢弃我的编辑" }] };
  if (input.dirty) return { kind: "draft", text: "有未保存的修改。", actions: [{ id: "restore", label: "恢复" }, { id: "diff", label: "查看改动" }, { id: "discard", label: "丢弃" }] };
  return undefined;
}
