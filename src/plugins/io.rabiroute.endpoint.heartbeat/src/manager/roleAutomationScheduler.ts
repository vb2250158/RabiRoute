import { nextHeartbeatScheduleTime } from "@rabiroute/host-api/scheduling/heartbeatSchedules";
import { createHash } from "node:crypto";
import { automationRunId, claimAutomationRun, finishAutomationRun, readRecoverableRoleAutomationRuns, type RecoverableRoleAutomationRun } from "@rabiroute/host-api/automation/personaAutomationRuntime";
import type { PersonaAutomationRuleDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { armScheduleTask, clearScheduleTasks, type ScheduleTimerContext } from "../adapters/scheduleTaskTimer.js";
import { renderTemplate } from "@rabiroute/host-api/routing/agentPacket";

export type RoleScheduledTask = { sourceRoleId: string; rawRuleId: string; storageOwner: string; recoveryScope?: string; rule: PersonaAutomationRuleDefinition & { trigger: { type: "schedule" } }; timer?: NodeJS.Timeout; nextAt?: Date };
export type RoleAutomationSource = {
  readScheduleSnapshot(): Promise<{ revision: string; tasks: RoleScheduledTask[]; warnings: readonly unknown[] }>;
  subscribeChanged(listener: () => void): () => void;
  acquireTaskLease(sourceRoleId: string, expectedStorageOwner: string): Promise<{ assertCurrent(): void; release(): Promise<void> }>;
};
export type RoleAutomationSchedulerPorts = {
  source: RoleAutomationSource;
  deliver(task: RoleScheduledTask, runId: string, assertCurrent: () => void, scheduledAt: Date): Promise<{ statusCode: number; data: Record<string, unknown> }>;
  reconcile: RoleAutomationSchedulerPorts["deliver"];
  subscribeDeliveryReady?: (listener: (instanceId: string) => void) => () => void;
  recordScheduled?(task: RoleScheduledTask, runId: string, scheduledAt: Date): void;
  diagnostic(event: string, detail: Record<string, unknown>): void;
  now?: () => Date;
  setTimer?: ScheduleTimerContext<RoleScheduledTask>["setTimer"];
  clearTimer?: ScheduleTimerContext<RoleScheduledTask>["clearTimer"];
  claim?: typeof claimAutomationRun;
  finish?: typeof finishAutomationRun;
  readPending?: typeof readRecoverableRoleAutomationRuns;
};

function runFingerprint(task: RoleScheduledTask, scheduledAt: Date): string {
  if (task.rule.action.type === "run_workflow") {
    const { projectId, canvasId } = task.rule.action;
    return createHash("sha256").update(JSON.stringify([task.recoveryScope ?? task.storageOwner, "run_workflow", projectId, canvasId])).digest("hex");
  }
  const target = task.rule.action.type === "deliver_agent" ? task.rule.action.target : undefined;
  return createHash("sha256").update(JSON.stringify([
    task.recoveryScope ?? task.storageOwner,
    target?.kind === "ds_bot" ? [target.botScopeId, target.botId, target.instanceBinding ?? target.agentTargetId, target.dshBaseUrl] : target,
    roleAutomationMessage(task, scheduledAt)
  ])).digest("hex");
}

const taskKey = (roleId: string, ruleId: string) => JSON.stringify([roleId, ruleId]);

// Retry timing is ephemeral. The execution ledger remains the sole record of admission and dispatch.
type Retry = { nextAt: number; delayMs: number };
type PendingRun = RecoverableRoleAutomationRun & Retry & {
  task?: RoleScheduledTask;
  transport?: string;
  lastProblem?: string;
  reconnected?: boolean;
};
const recoveryBatchSize = 8;
const retryMinMs = 30_000;
const retryMaxMs = 300_000;
function defer(retry: Retry, now: number) {
  retry.delayMs = Math.min(retryMaxMs, retry.delayMs * 2 || retryMinMs);
  retry.nextAt = now + retry.delayMs;
}

function transportKey(task: RoleScheduledTask) {
  const target = task.rule.action.type === "deliver_agent" ? task.rule.action.target : undefined;
  if (target?.kind !== "ds_bot") return undefined;
  const binding = target.instanceBinding;
  return JSON.stringify([binding?.ownerDeviceId, binding?.instanceId, binding?.agentId ?? target.agentTargetId, target.dshBaseUrl]);
}

// A rejected prompt, missing bot or mismatched receipt says nothing about other runs on this transport.
function connectionFailureCode(error: unknown) {
  if (!(error instanceof Error)) return undefined;
  if (error.message === "The target instance is offline or disabled.") return "INSTANCE_UNAVAILABLE";
  if (error.message === "Peer Manager task transport is unavailable.") return "PEER_MANAGER_UNAVAILABLE";
  // Do not group an arbitrary code in a bot response with a transport failure.
  const system = error as NodeJS.ErrnoException;
  const code = (error.cause as NodeJS.ErrnoException | undefined)?.code ?? (system.syscall === "connect" ? system.code : undefined);
  if (code === "DSH_LOGIN_UNAVAILABLE" || code === "ECONNREFUSED" || code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "UND_ERR_CONNECT_TIMEOUT") return code;
}

function deliveryStatus(result: Awaited<ReturnType<RoleAutomationSchedulerPorts["deliver"]>>) {
  if (typeof result.data.workflowRunId === "string") return "accepted";
  if (result.data.workflowStatus === "not_found" || result.data.workflowStatus === "rejected") return result.data.workflowStatus;
  const state = (result.data.dsBot as { state?: unknown } | undefined)?.state;
  if (result.data.uncertain === true || state === "uncertain") return "uncertain";
  if (state === "conflict") return "conflict";
  if (result.statusCode < 200 || result.statusCode >= 300) return "failed";
  return state === "accepted" || state === "not_found" ? state : "uncertain";
}

function failureDetail(error: unknown): Record<string, unknown> {
  const value = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; uncertain?: unknown } : {};
  const safeMessages = ["The target instance is offline or disabled.", "Peer Manager task transport is unavailable.", "Original role automation storage owner changed.", "Role automation scheduler is retiring."];
  return {
    code: typeof value.code === "string" && /^[A-Z0-9_]{1,100}$/.test(value.code) ? value.code : connectionFailureCode(error) ?? "ROLE_AUTOMATION_DELIVERY_ERROR",
    message: safeMessages.includes(String(value.message)) ? value.message : "Scheduled operation could not be confirmed. Check the original execution ID and stage.",
    uncertain: value.uncertain === true
  };
}

/** Preserves business text and existing placeholder rendering without persona envelopes. */
export function roleAutomationMessage(task: RoleScheduledTask, scheduledAt: Date): string {
  if (task.rule.action.type !== "deliver_agent") throw new Error("Role schedule requires Agent delivery.");
  const message = task.rule.action.message?.trim() || `定时任务触发：${task.rule.name?.trim() || task.rawRuleId}`;
  const schedule = task.rule.trigger.schedule;
  const template = renderTemplate(task.rule.action.template || "", {
    message, rawMessage: message, roleId: task.sourceRoleId, sourceRoleId: task.sourceRoleId,
    automationRuleId: task.rawRuleId, automationRuleName: task.rule.name || task.rawRuleId,
    scheduleId: schedule.id, scheduleName: schedule.name || schedule.id, scheduledAt: scheduledAt.toISOString()
  }).trim();
  return [message, template && template !== message ? `[用户模板补充]\n${template}` : ""].filter(Boolean).join("\n\n");
}

/** Independent role execution uses the gateway's timer core and original execution ledger. */
export function createRoleAutomationScheduler(ports: RoleAutomationSchedulerPorts) {
  let accepting = false;
  let retiring: Promise<void> | undefined;
  let tasks: RoleScheduledTask[] = [];
  let tasksByKey = new Map<string, RoleScheduledTask>();
  let unsubscribe = () => {};
  let unsubscribeDeliveryReady = () => {};
  let revision = "";
  let refresh: Promise<void> | undefined;
  let refreshAgain = false;
  const flights = new Set<Promise<void>>();
  const pending = new Map<string, PendingRun>();
  const offline = new Map<string, Retry>();
  const running = new Set<string>();
  let recoveryTimer: NodeJS.Timeout | undefined;
  let recoveryFlight: Promise<void> | undefined;
  let initialized = false;
  const assertCurrent = () => { if (!accepting) throw new Error("Role automation scheduler is retiring."); };

  function originalTask(run: RecoverableRoleAutomationRun) {
    const task = tasksByKey.get(taskKey(run.sourceRoleId, run.automationRuleId));
    return task && runFingerprint(task, new Date(run.scheduledAt)) === run.deliveryFingerprint ? task : undefined;
  }

  async function attempt(task: RoleScheduledTask, run: PendingRun, first = false) {
    if (running.has(run.runId)) return;
    running.add(run.runId);
    const scheduledAt = new Date(run.scheduledAt);
    const { sourceRoleId, automationRuleId, deliveryFingerprint } = run;
    const metadata = { sourceRoleId, automationRuleId, deliveryFingerprint, scheduledAt: run.scheduledAt, triggerType: "schedule" };
    const target = run.transport;
    let stage = "acquire";
    const report = (event: string, detail: Record<string, unknown>) => {
      const problem = JSON.stringify([event, stage, detail.code, detail.status, detail.statusCode, detail.uncertain]);
      if (run.lastProblem === problem) return;
      run.lastProblem = problem;
      ports.diagnostic(event, { sourceRoleId, automationRuleId, runId: run.runId, scheduledAt: run.scheduledAt, stage, ...detail });
    };
    const finish = (status: string, statusCode: number, data: Record<string, unknown>) => {
      const workflow = task.rule.action.type === "run_workflow"
        ? { actionType: "run_workflow", workflowRunId: data.workflowRunId, workflowMessage: data.workflowMessage } : {};
      stage = "finish";
      (ports.finish ?? finishAutomationRun)(run.runId, status, { ...metadata, statusCode, ...workflow });
      pending.delete(run.runId);
      if (status !== "accepted") report("role_automation_delivery_unconfirmed", { status, statusCode });
    };
    try {
      assertCurrent();
      const lease = await ports.source.acquireTaskLease(sourceRoleId, task.storageOwner);
      try {
        const guard = () => {
          assertCurrent(); lease.assertCurrent();
          if (tasksByKey.get(taskKey(sourceRoleId, automationRuleId)) !== task && !originalTask(run)) {
            throw new Error("Original role automation configuration changed.");
          }
        };
        guard();
        if (first) {
          stage = "claim";
          if (pending.has(run.runId) || !(ports.claim ?? claimAutomationRun)(run.runId, metadata)) return;
          run.task = tasksByKey.get(taskKey(sourceRoleId, automationRuleId));
          pending.set(run.runId, run);
          ports.recordScheduled?.(task, run.runId, scheduledAt);
        }
        stage = "reconcile";
        const original = await ports.reconcile(task, run.runId, guard, scheduledAt);
        if (target) offline.delete(target);
        guard();
        const originalStatus = deliveryStatus(original);
        if (originalStatus === "accepted" || originalStatus === "conflict" || originalStatus === "rejected") {
          finish(originalStatus, original.statusCode, original.data);
          return;
        }
        if (run.phase === "dispatching" || originalStatus !== "not_found") {
          report("role_automation_delivery_unconfirmed", { status: originalStatus, statusCode: original.statusCode });
          return;
        }
        stage = "dispatching";
        (ports.finish ?? finishAutomationRun)(run.runId, "dispatching", metadata);
        run.phase = "dispatching";
        stage = "deliver";
        const result = await ports.deliver(task, run.runId, guard, scheduledAt);
        const status = deliveryStatus(result);
        if (status === "accepted" || status === "conflict" || status === "not_found" || status === "rejected") finish(status, result.statusCode, result.data);
        else report("role_automation_delivery_unconfirmed", { status, statusCode: result.statusCode });
      } finally { await lease.release(); }
    } catch (error) {
      if (stage === "reconcile" && target && !run.reconnected && connectionFailureCode(error)) {
        const retry = offline.get(target) ?? { nextAt: 0, delayMs: 0 };
        const now = timer.now().getTime();
        if (retry.nextAt <= now) defer(retry, now);
        offline.set(target, retry);
      }
      report(stage === "reconcile" ? "role_automation_reconcile_failed" : "role_automation_delivery_failed", failureDetail(error));
    } finally {
      running.delete(run.runId);
      if (pending.get(run.runId) === run && !run.reconnected && !(target && offline.has(target))) defer(run, timer.now().getTime());
      run.reconnected = false;
      scheduleRecovery();
    }
  }

  function dueAt(run: PendingRun) {
    if (!run.task || running.has(run.runId)) return Infinity;
    return Math.max(run.nextAt, run.transport ? offline.get(run.transport)?.nextAt ?? 0 : 0);
  }

  function scheduleRecovery() {
    if (!accepting || !initialized || recoveryFlight) return;
    if (recoveryTimer) timer.clearTimer(recoveryTimer);
    recoveryTimer = undefined;
    let next = Infinity;
    for (const run of pending.values()) next = Math.min(next, dueAt(run));
    if (next === Infinity) return;
    // Yield between batches even when every pending slot is already due.
    recoveryTimer = timer.setTimer(() => { recoveryTimer = undefined; requestRecovery(); }, Math.max(50, next - timer.now().getTime()));
    recoveryTimer.unref?.();
  }

  function instanceReady(instanceId: string) {
    let matched = false;
    for (const run of pending.values()) {
      const action = run.task?.rule.action;
      if (!run.task || action?.type !== "deliver_agent" || action.target?.kind !== "ds_bot" ||
          action.target.instanceBinding?.instanceId !== instanceId || action.target.instanceBinding.ownerDeviceId) continue;
      if (run.transport) offline.delete(run.transport);
      run.nextAt = run.delayMs = 0;
      run.reconnected = running.has(run.runId);
      matched = true;
    }
    if (matched) requestRecovery();
  }

  function requestRecovery() {
    if (!accepting || !initialized || recoveryFlight) return;
    if (recoveryTimer) timer.clearTimer(recoveryTimer);
    recoveryTimer = undefined;
    recoveryFlight = Promise.resolve().then(async () => {
      let count = 0;
      for (const run of pending.values()) {
        if (!accepting || count >= recoveryBatchSize) return;
        if (!run.task || dueAt(run) > timer.now().getTime()) continue;
        count++;
        await attempt(run.task, run);
      }
    }).catch(error => ports.diagnostic("role_automation_recovery_failed", failureDetail(error))).finally(() => {
      recoveryFlight = undefined;
      scheduleRecovery();
    });
  }

  const timer: ScheduleTimerContext<RoleScheduledTask> = {
    get active() { return accepting; }, now: ports.now ?? (() => new Date()), nextScheduleTime: nextHeartbeatScheduleTime,
    setTimer: ports.setTimer ?? ((callback, delay) => setTimeout(callback, delay)), clearTimer: ports.clearTimer ?? (handle => clearTimeout(handle)), changed() {},
    runTask(task, scheduledAt) {
      if (!accepting) return;
      const sourceId = `role-automation:${Buffer.from(task.sourceRoleId).toString("base64url")}`;
      const runId = automationRunId(sourceId, task.rawRuleId, { scheduledAt });
      const run: PendingRun = { runId, sourceRoleId: task.sourceRoleId, automationRuleId: task.rawRuleId, transport: transportKey(task), nextAt: 0, delayMs: 0,
        scheduledAt: scheduledAt.toISOString(), deliveryFingerprint: runFingerprint(task, scheduledAt), phase: "waiting_channel" };
      const flight = attempt(task, run, true);
      flights.add(flight); void flight.finally(() => flights.delete(flight));
    }
  };
  const refreshTasks = () => {
    if (!accepting) return Promise.resolve();
    refreshAgain = true;
    if (refresh) return refresh;
    refresh = (async () => {
      while (accepting && refreshAgain) {
        refreshAgain = false;
        const snapshot = await ports.source.readScheduleSnapshot();
        if (!accepting) return;
        if (snapshot.revision === revision) continue;
        clearScheduleTasks(tasks, timer);
        tasks = snapshot.tasks.map(task => ({ ...task }));
        tasksByKey = new Map(tasks.map(task => [taskKey(task.sourceRoleId, task.rawRuleId), task]));
        const targets = new Set(tasks.map(transportKey));
        for (const key of offline.keys()) if (!targets.has(key)) offline.delete(key);
        for (const run of pending.values()) {
          run.task = originalTask(run);
          run.transport = run.task && transportKey(run.task);
        }
        revision = snapshot.revision;
        if (snapshot.warnings.length) ports.diagnostic("role_automation_source_warnings", { warnings: snapshot.warnings });
        for (const task of tasks) {
          try { armScheduleTask(task, timer); }
          catch (error) { ports.diagnostic("role_automation_schedule_invalid", { sourceRoleId: task.sourceRoleId, automationRuleId: task.rawRuleId, ...failureDetail(error) }); }
        }
        requestRecovery();
      }
    })().finally(() => { refresh = undefined; });
    return refresh;
  };
  return {
    async start() {
      if (retiring) throw new Error("Role automation scheduler is retired.");
      if (accepting) return;
      accepting = true;
      const restored = await (ports.readPending ?? readRecoverableRoleAutomationRuns)();
      if (!accepting) return;
      for (const run of restored) if (!pending.has(run.runId)) pending.set(run.runId, { ...run, nextAt: 0, delayMs: 0 });
      unsubscribe = ports.source.subscribeChanged(() => { void refreshTasks().catch(() => ports.diagnostic("role_automation_source_unavailable", {})); });
      unsubscribeDeliveryReady = ports.subscribeDeliveryReady?.(instanceReady) ?? (() => {});
      await refreshTasks();
      initialized = true;
      requestRecovery();
    },
    stop() {
      accepting = false;
      unsubscribe(); unsubscribeDeliveryReady();
      if (recoveryTimer) timer.clearTimer(recoveryTimer);
      clearScheduleTasks(tasks, timer);
      return retiring ??= (async () => { await Promise.allSettled([refresh, recoveryFlight, ...flights]); })();
    }
  };
}
