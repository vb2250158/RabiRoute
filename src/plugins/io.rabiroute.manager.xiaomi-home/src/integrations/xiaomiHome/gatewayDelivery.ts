import { spawn, type ChildProcess } from "node:child_process";
import { gatewayAdapterTypes, type GatewayDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { routeRuntimeParts, sanitizeRoleId } from "@rabiroute/host-api/shared/routeIdentity";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { buildXiaomiHomeEventRecord, xiaomiHomeEventTemplateValues, type XiaomiHomeEvent, type XiaomiHomeEventDeliveryContext } from "../../xiaomiHomeEventDelivery.js";
import { SYSTEM_EVENT_STDIN_FLAG, SYSTEM_EVENT_RESULT_PREFIX, type SystemEventIngress } from "@rabiroute/host-api/shared/systemEventIngress";
import { XiaomiHomeEventLedger } from "./eventLedger.js";
import { XiaomiHomeManagerApiError } from "./managerApi.js";
import type { XiaomiHomeRequestAuthority } from "./requestAuthority.js";

export type XiaomiHomeGatewayDeliveryResult = {
  gatewayId?: string;
  status: "delivered" | "routed" | "missed" | "failed" | "skipped";
  matchedRuleCount: number;
  sentPacketCount: number;
  reason?: string;
  adapterOutcomes?: Array<{ adapter?: string; status?: string; error?: string }>;
};

export type XiaomiHomeGatewayExecution = Readonly<{
  rootDir: string;
  routeSnapshots: () => readonly Readonly<{ definition: GatewayDefinition }>[];
  childCommand: (args: string[]) => Readonly<{ command: string; args: string[]; shell: boolean }>;
  environmentForGateway: (definition: GatewayDefinition) => NodeJS.ProcessEnv;
  appendLog: (gatewayId: string, message: string) => void;
}>;

function isEnabledXiaomiHomeRoute(definition: GatewayDefinition): boolean {
  return definition.enabled !== false && gatewayAdapterTypes(definition).includes("xiaomiHome");
}

export function parseXiaomiHomeEventCliDelivery(stdout: string): XiaomiHomeGatewayDeliveryResult | null {
  const line = stdout.split(/\r?\n/).reverse().find(item => item.startsWith(SYSTEM_EVENT_RESULT_PREFIX));
  if (!line) return null;
  try {
    const parsed = JSON.parse(line.slice(SYSTEM_EVENT_RESULT_PREFIX.length)) as Partial<XiaomiHomeGatewayDeliveryResult>;
    if (!parsed.status || !Number.isFinite(parsed.matchedRuleCount) || !Number.isFinite(parsed.sentPacketCount)) return null;
    return {
      status: parsed.status,
      matchedRuleCount: Number(parsed.matchedRuleCount),
      sentPacketCount: Number(parsed.sentPacketCount),
      reason: parsed.reason,
      adapterOutcomes: Array.isArray(parsed.adapterOutcomes) ? parsed.adapterOutcomes : []
    };
  } catch { return null; }
}

/** The platform owns its ledger, event routing and delivery workers; the host supplies existing Route execution resources. */
export function createXiaomiHomeGatewayDelivery(execution: XiaomiHomeGatewayExecution, roleDirectory: (roleId: string) => string,
  limits: { maxConcurrent?: number; maxQueued?: number } = {}) {
  const ledger = new XiaomiHomeEventLedger(roleDirectory);
  const children = new Map<ChildProcess, Promise<void>>();
  const pending = new Set<Promise<XiaomiHomeGatewayDeliveryResult[]>>();
  const maxConcurrent = Math.max(1, Math.min(32, Math.trunc(limits.maxConcurrent ?? 4) || 4));
  const maxQueued = Math.max(0, Math.min(1024, Math.trunc(limits.maxQueued ?? 128)));
  const queue: Array<{ definition: GatewayDefinition; event: XiaomiHomeEvent; resolve: (result: XiaomiHomeGatewayDeliveryResult) => void }> = [];
  let active = 0;
  let closed = false;
  let retirement: Promise<void> | undefined;
  const assertActive = () => {
    if (closed) throw new XiaomiHomeManagerApiError(503, "xiaomi_home_runtime_stopped", "Xiaomi Home event delivery has retired.");
  };

  function deliverViaGateway(definition: GatewayDefinition, event: XiaomiHomeEvent): Promise<XiaomiHomeGatewayDeliveryResult> {
    assertActive();
    let ingress: SystemEventIngress;
    try {
      ingress = { routeKind: "xiaomi_home_event", record: buildXiaomiHomeEventRecord(event), templateValues: xiaomiHomeEventTemplateValues(event) };
    } catch {
      // Preserve the original per-Route failure result when platform normalization rejects the event.
      execution.appendLog(definition.id, "xiaomi home event delivery status=failed matched=0 sent=0");
      return Promise.resolve({ gatewayId: definition.id, status: "failed", matchedRuleCount: 0, sentPacketCount: 0, reason: "delivery_process_no_result" });
    }
    return new Promise(resolve => {
      const command = execution.childCommand([SYSTEM_EVENT_STDIN_FLAG]);
      const env = execution.environmentForGateway(definition);
      const child = spawn(command.command, command.args, {
        cwd: execution.rootDir, env, shell: command.shell, windowsHide: true
      });
      const childClosed = new Promise<void>(resolve => child.once("close", () => { children.delete(child); resolve(); }));
      children.set(child, childClosed);
      let stdout = "";
      let settled = false;
      const finish = (result: XiaomiHomeGatewayDeliveryResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        execution.appendLog(definition.id, `xiaomi home event delivery status=${result.status} matched=${result.matchedRuleCount} sent=${result.sentPacketCount}`);
        resolve(result);
      };
      let timedOut = false;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, getTimeoutMs("deadline.manager.controlPlaneRoutes.deliverXiaomiHomeEventViaGateway", 10 * 60 * 1000));
      child.stdout!.on("data", data => { if (stdout.length < 256 * 1024) stdout += data.toString(); });
      child.stderr!.resume();
      child.on("error", () => finish({ gatewayId: definition.id, status: "failed", matchedRuleCount: 0, sentPacketCount: 0, reason: "delivery_process_spawn_failed" }));
      child.on("close", () => {
        if (timedOut) return finish({ gatewayId: definition.id, status: "failed", matchedRuleCount: 0, sentPacketCount: 0, reason: "delivery_process_timeout" });
        const delivery = parseXiaomiHomeEventCliDelivery(stdout);
        finish(delivery ? { gatewayId: definition.id, ...delivery } : {
          gatewayId: definition.id, status: "failed", matchedRuleCount: 0, sentPacketCount: 0,
          reason: closed ? "delivery_plugin_retired" : "delivery_process_no_result"
        });
      });
      child.stdin!.on("error", () => { /* Process termination owns the original delivery result. */ });
      child.stdin!.end(JSON.stringify(ingress));
    });
  }

  function pump(): void {
    while (!closed && active < maxConcurrent && queue.length) {
      const item = queue.shift()!;
      active++;
      void deliverViaGateway(item.definition, item.event).catch(() => {
        execution.appendLog(item.definition.id, "xiaomi home event delivery status=failed reason=delivery_process_setup_failed");
        return { gatewayId: item.definition.id, status: "failed" as const, matchedRuleCount: 0, sentPacketCount: 0, reason: "delivery_process_setup_failed" };
      }).then(item.resolve).finally(() => { active--; pump(); });
    }
  }

  function schedule(definition: GatewayDefinition, event: XiaomiHomeEvent): Promise<XiaomiHomeGatewayDeliveryResult> {
    if (active >= maxConcurrent && queue.length >= maxQueued) {
      execution.appendLog(definition.id, "xiaomi home event delivery status=failed reason=delivery_queue_full");
      return Promise.resolve({ gatewayId: definition.id, status: "failed", matchedRuleCount: 0, sentPacketCount: 0, reason: "delivery_queue_full" });
    }
    return new Promise(resolve => { queue.push({ definition, event, resolve }); pump(); });
  }

  async function deliver(event: XiaomiHomeEvent, context: XiaomiHomeEventDeliveryContext, access?: XiaomiHomeRequestAuthority): Promise<XiaomiHomeGatewayDeliveryResult[]> {
    assertActive();
    access?.assert();
    try {
      access?.dispatch();
      await ledger.append(sanitizeRoleId(context.agentRoleId), event);
    } catch {
      access?.assert();
      // The ledger audits its failure; routing retains its existing availability.
    }
    assertActive();
    access?.assert();
    const roleId = sanitizeRoleId(context.agentRoleId);
    const candidates = roleId ? execution.routeSnapshots().filter(({ definition }) => isEnabledXiaomiHomeRoute(definition)
      && (sanitizeRoleId(definition.agentRoleId) || routeRuntimeParts(definition.id).roleId) === roleId) : [];
    if (!candidates.length) return [{ status: "missed", matchedRuleCount: 0, sentPacketCount: 0, reason: "no_matching_xiaomi_home_gateway" }];
    const deliveries = candidates.map(({ definition }) => {
      access?.dispatch();
      return schedule(definition, event);
    });
    try {
      const results = await Promise.all(deliveries);
      access?.assert();
      return results;
    } catch (error) { access?.assert(); throw error; }
  }

  return Object.freeze({
    hasEnabledEndpoint: () => execution.routeSnapshots().some(({ definition }) => isEnabledXiaomiHomeRoute(definition)),
    deliverEvent(event: XiaomiHomeEvent, context: XiaomiHomeEventDeliveryContext, access?: XiaomiHomeRequestAuthority) {
      const work = deliver(event, context, access);
      pending.add(work);
      return work.finally(() => pending.delete(work));
    },
    stop(): Promise<void> {
      closed = true;
      return retirement ??= (async () => {
        for (const item of queue.splice(0)) item.resolve({ gatewayId: item.definition.id, status: "failed", matchedRuleCount: 0, sentPacketCount: 0, reason: "delivery_plugin_retired" });
        for (const child of children.keys()) child.kill();
        await Promise.allSettled([...pending, ...children.values()]);
        await ledger.drain();
      })();
    }
  });
}
