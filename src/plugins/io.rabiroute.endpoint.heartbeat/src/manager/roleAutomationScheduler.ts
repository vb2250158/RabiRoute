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
    code: typeof value.code === "string" && /^[A-Z0-9_]{1,100}$/.test(value.code) ? value.code : "ROLE_AUTOMATION_DELIVERY_ERROR",
    message: safeMessages.includes(String(value.message)) ? value.message : "Scheduled DSBot delivery was not confirmed; inspect its original delivery receipt.",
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
  const pending = new Map<string, RecoverableRoleAutomationRun>();
  const running = new Set<string>();
  let recoveryTimer: NodeJS.Timeout | undefined;
  let recoveryFlight: Promise<void> | undefined;
  let recoveryAgain = false;
  let initialized = false;
  const assertCurrent = () => { if (!accepting) throw new Error("Role automation scheduler is retiring."); };

  function originalTask(run: RecoverableRoleAutomationRun) {
    const task = tasksByKey.get(taskKey(run.sourceRoleId, run.automationRuleId));
    return task && runFingerprint(task, new Date(run.scheduledAt)) === run.deliveryFingerprint ? task : undefined;
  }

  async function attempt(task: RoleScheduledTask, run: RecoverableRoleAutomationRun, first = false) {
    if (running.has(run.runId)) return;
    running.add(run.runId);
    const scheduledAt = new Date(run.scheduledAt);
    const { sourceRoleId, automationRuleId, deliveryFingerprint } = run;
    const metadata = { sourceRoleId, automationRuleId, deliveryFingerprint, scheduledAt: run.scheduledAt, triggerType: "schedule" };
    const finish = (status: string, statusCode: number, data: Record<string, unknown>) => {
      const workflow = task.rule.action.type === "run_workflow"
        ? { actionType: "run_workflow", workflowRunId: data.workflowRunId, workflowMessage: data.workflowMessage } : {};
      (ports.finish ?? finishAutomationRun)(run.runId, status, { ...metadata, statusCode, ...workflow });
      pending.delete(run.runId);
      if (status !== "accepted") ports.diagnostic("role_automation_delivery_unconfirmed", { sourceRoleId, automationRuleId, status, statusCode });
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
          if (pending.has(run.runId) || !(ports.claim ?? claimAutomationRun)(run.runId, metadata)) return;
          pending.set(run.runId, run);
          ports.recordScheduled?.(task, run.runId, scheduledAt);
        }
        const original = await ports.reconcile(task, run.runId, guard, scheduledAt);
        guard();
        const originalStatus = deliveryStatus(original);
        if (originalStatus === "accepted" || originalStatus === "conflict" || originalStatus === "rejected") {
          finish(originalStatus, original.statusCode, original.data);
          return;
        }
        if (run.phase === "dispatching" || originalStatus !== "not_found") {
          if (first) ports.diagnostic("role_automation_delivery_unconfirmed", { sourceRoleId, automationRuleId, status: originalStatus, statusCode: original.statusCode });
          return;
        }
        (ports.finish ?? finishAutomationRun)(run.runId, "dispatching", metadata);
        run.phase = "dispatching";
        const result = await ports.deliver(task, run.runId, guard, scheduledAt);
        const status = deliveryStatus(result);
        if (status === "accepted" || status === "conflict" || status === "not_found" || status === "rejected") finish(status, result.statusCode, result.data);
        else ports.diagnostic("role_automation_delivery_unconfirmed", { sourceRoleId, automationRuleId, status, statusCode: result.statusCode });
      } finally { await lease.release(); }
    } catch (error) {
      ports.diagnostic("role_automation_delivery_failed", { sourceRoleId, automationRuleId, scheduledAt: run.scheduledAt, ...failureDetail(error) });
    } finally {
      running.delete(run.runId);
      scheduleRecovery();
    }
  }

  function scheduleRecovery() {
    if (!accepting || !initialized || recoveryTimer || recoveryFlight || !pending.size) return;
    // Local DSH and peer routes can recover independently of the LAN registry.
    recoveryTimer = setTimeout(() => { recoveryTimer = undefined; requestRecovery(); }, 30_000);
    recoveryTimer.unref?.();
  }

  function requestRecovery(instanceId?: string) {
    if (!accepting || !initialized || !pending.size) return;
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
    if (recoveryFlight) { recoveryAgain = true; return; }
    recoveryFlight = Promise.resolve().then(async () => {
      for (const run of [...pending.values()]) {
        if (!accepting) return;
        const task = originalTask(run);
        if (!task || (instanceId && (task.rule.action.type !== "deliver_agent" ||
            task.rule.action.target?.kind !== "ds_bot" || task.rule.action.target.instanceBinding?.instanceId !== instanceId ||
            task.rule.action.target.instanceBinding.ownerDeviceId))) continue;
        await attempt(task, run);
      }
    }).catch(error => ports.diagnostic("role_automation_recovery_failed", failureDetail(error))).finally(() => {
      recoveryFlight = undefined;
      if (recoveryAgain) { recoveryAgain = false; requestRecovery(); }
      else scheduleRecovery();
    });
  }

  const timer: ScheduleTimerContext<RoleScheduledTask> = {
    get active() { return accepting; }, now: ports.now ?? (() => new Date()), nextScheduleTime: nextHeartbeatScheduleTime,
    setTimer: ports.setTimer ?? ((callback, delay) => setTimeout(callback, delay)), clearTimer: ports.clearTimer ?? (handle => clearTimeout(handle)), changed() {},
    runTask(task, scheduledAt) {
      if (!accepting) return;
      const sourceId = `role-automation:${Buffer.from(task.sourceRoleId).toString("base64url")}`;
      const runId = automationRunId(sourceId, task.rawRuleId, { scheduledAt });
      const run: RecoverableRoleAutomationRun = { runId, sourceRoleId: task.sourceRoleId, automationRuleId: task.rawRuleId,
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
      for (const run of restored) if (!pending.has(run.runId)) pending.set(run.runId, run);
      unsubscribe = ports.source.subscribeChanged(() => { void refreshTasks().catch(() => ports.diagnostic("role_automation_source_unavailable", {})); });
      unsubscribeDeliveryReady = ports.subscribeDeliveryReady?.(requestRecovery) ?? (() => {});
      await refreshTasks();
      initialized = true;
      requestRecovery();
    },
    stop() {
      accepting = false;
      unsubscribe(); unsubscribeDeliveryReady(); clearTimeout(recoveryTimer); clearScheduleTasks(tasks, timer);
      return retiring ??= (async () => { await Promise.allSettled([refresh, recoveryFlight, ...flights]); })();
    }
  };
}
