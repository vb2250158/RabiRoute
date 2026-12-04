import { ServerResponse, type IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import { hasAuthenticatedConnectionRequest } from "@rabiroute/host-api/manager/connectionRequestAccess";
import type { SearchLane } from "@rabiroute/host-api/manager/apiOperationContract";
import type { DeviceComputerPort } from "./deviceControlOperations.js";

const scope = "remote-control";
const operationId = "manager.device-control.execute";
const detailUrl = "/api/agent/operations/" + operationId;
export const remoteControlSource = { scope, kinds: ["remote_controller"], legend: "谁在远程、当前谁在操作电脑 / current remote desktop controller. 设备操作记录使用 device-control。" };
const intent = /(?:现在|当前)?(?:有)?谁(?:正在|在)?(?:用远程|远程(?:操作|控制)?|操作|控制|占用|使用)|远程(?:占用|操作者|使用者)|当前(?:操作者|控制者)|current (?:remote )?controller|who is (?:using|controlling)/iu;

type Status = { state?: string; source?: { id?: string; label?: string; taskId?: string }; lastActivityAt?: string };

export function remoteControlSearch(computer: Pick<DeviceComputerPort, "list" | "invoke">, request: IncomingMessage): SearchLane {
  return { key: "computer-control-sessions", source: scope, agent: null, async read({ query, signal }) {
    const explicit = query.scopes.length === 1 && query.scopes[0] === scope;
    if (query.agent || (!explicit && !intent.test(query.q))) return { items: [], version: "skipped", complete: true };
    const authorize = () => {
      signal.throwIfAborted();
      if (!hasAuthenticatedConnectionRequest(request)) throw new Error("Use an authenticated Rabi connection.");
    };
    authorize();
    const directory = await computer.list();
    authorize();
    const needle = query.q.replace(intent, "").replace(/[？?]/gu, "").trim().toLowerCase();
    const rows = directory.computers.filter(row => typeof row.instanceId === "string" && (!needle ||
      [row.name, row.hostname, row.instanceId, row.ownerDeviceId].some(value => typeof value === "string" && value.length > 0 &&
        (value.toLowerCase().includes(needle) || needle.includes(value.toLowerCase().split("｜")[0] || value.toLowerCase())))));
    const items = await Promise.all(rows.map(async row => {
      const name = String(row.name || row.hostname || row.instanceId);
      const target = { kind: "computer" as const, instanceId: String(row.instanceId), ...(row.ownerDeviceId ? { ownerDeviceId: String(row.ownerDeviceId) } : {}) };
      const body = { action: "control.status", intent: "查询当前远控操作者" };
      let status: Status = {};
      let reason = row.status === "online" ? "状态查询失败" : "设备离线";
      if (row.status === "online") {
        try {
          const result = await computer.invoke({ request, response: new ServerResponse(request), path: {}, query: {}, body, signal,
            url: new URL("/api/device-control/execute", "http://localhost") }, target);
          if (result.status === 200) status = (result.body as { data?: Status })?.data ?? {};
          else reason = String((result.body as { errorCode?: string })?.errorCode || reason);
        } catch { signal.throwIfAborted(); }
      }
      const controller = status.source;
      const note = status.state === "absent" ? "无活动控制会话" : status.state
        ? [status.state, controller?.label || controller?.id || "操作者身份未知", controller?.taskId].filter(Boolean).join(" · ") : reason;
      const label = name + " 当前远控操作者";
      return { source: scope, kind: "remote_controller", agent: null, label, excerpt: note, origin: target, detailUrl,
        handle: { detailUrl, operationId, target, action: body.action, controlState: status.state || "unknown", source: controller, lastActivityAt: status.lastActivityAt },
        searchText: [label, row.instanceId, note, query.q].join(" "), searchScore: 1,
        evidence: { state: status.state ? "confirmed" as const : "unavailable" as const, observedAt: new Date().toISOString() } };
    }));
    authorize();
    const version = createHash("sha256").update(JSON.stringify(items.map(item => [item.origin, item.handle]))).digest("hex");
    return { items, version, complete: !directory.sourceErrors.length && items.every(item => item.handle.controlState !== "unknown") };
  } };
}
