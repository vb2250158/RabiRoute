import type { RouteAgentTarget } from "@shared/routeAgentTargets";

function threadError(message: string, status: number) {
  return Object.assign(new Error(message), { status });
}

// A proxy may return a non-JSON authentication error. Preserve its HTTP status
// so the caller can discard history snapshots that it no longer may read.
async function readThreadResponse(response: Response) {
  return response.ok ? response.json() : response.json().catch(() => ({}));
}

/** The caller freezes the concrete target for a whole multi-step operation. Never retry remotely failed work locally. */
export async function postRouteAgentThreadAction(
  payload: Record<string, unknown>,
  target: RouteAgentTarget | undefined,
  options: { fetch?: typeof fetch; accessToken: () => string; signal?: AbortSignal }
): Promise<Record<string, any>> {
  const request = options.fetch || globalThis.fetch;
  if (target?.binding?.ownerDeviceId) {
    const response = await request("/api/agent/threads", { method: "POST", signal: options.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, agentAdapter: target.provider, instanceBinding: target.binding }) });
    const body = await readThreadResponse(response);
    if (!response.ok || body?.code === -1) throw threadError(body?.message || "远端主机任务操作失败，请核对原投递回执。", response.status);
    return body;
  }
  if (target?.binding) {
    const accessResponse = await request("/api/webgui-access", { signal: options.signal });
    const access = await readThreadResponse(accessResponse);
    if (!accessResponse.ok) throw threadError(access?.message || "无法读取远端访问凭据", accessResponse.status);
    const response = await request(`/api/lan-agent/instances/${encodeURIComponent(target.binding.instanceId)}/agents/${encodeURIComponent(target.binding.agentId)}/threads`, {
      method: "POST", signal: options.signal, headers: { "content-type": "application/json", "x-rabiroute-webgui-token": access?.data?.token || options.accessToken() },
      body: JSON.stringify({ ...payload, agentAdapter: target.provider })
    });
    const body = await readThreadResponse(response);
    if (!response.ok || body?.code !== 0 || body?.result?.statusCode >= 400) throw threadError(body?.result?.data?.message || body?.message || "远端会话操作失败", response.ok ? body?.result?.statusCode ?? response.status : response.status);
    if (!body?.result?.data) throw new Error("远端会话操作未返回结果，请核对任务状态后再操作");
    return { code: 0, ...body.result.data };
  }
  const provider = target?.provider || payload.agentAdapter;
  if (typeof provider !== "string" || !provider) throw new Error("本机会话操作需要明确 Agent 类型。");
  const response = await request("/api/agent/threads", {
    method: "POST", signal: options.signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, agentAdapter: provider, agentTargetId: `local:${provider}` })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.code === -1) throw threadError(body?.message || "Agent 会话操作失败。", response.status);
  return body;
}
