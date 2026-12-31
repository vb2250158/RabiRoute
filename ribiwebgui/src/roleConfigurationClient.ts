import { getTimeoutMs } from "./timeoutSettingsClient";
import { remotePersonaServicePath } from "./roleClient/remotePersonaReference";
import { browserUuid } from "./browserUuid";

export type RoleRequestFailure = {
  status?: number;
  uncertain?: boolean;
  mutationOutcome?: "not_started" | "unknown";
};

export async function roleRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.any([...(init.signal ? [init.signal] : []), AbortSignal.timeout(getTimeoutMs("webgui.role.configuration", 30000))]) });
  const body = await response.json().catch(error => {
    // A proxy can return an HTML access denial. Retain the HTTP status for
    // readers, but leave an unconfirmed write pending for reconciliation.
    throw Object.assign(error, { status: response.status, uncertain: true });
  });
  if (!response.ok || body.code !== 0) throw Object.assign(new Error(body.message || `角色请求失败 (${response.status})`), {
    status: response.status,
    uncertain: body.uncertain === true,
    mutationOutcome: body.mutationOutcome === "unknown" || body.mutationOutcome === "not_started" ? body.mutationOutcome : undefined
  } satisfies RoleRequestFailure);
  return body.data as T;
}

export async function readRoleConfiguration<T>(url: string, stillCurrent: () => boolean): Promise<T> {
  try {
    return await roleRequest<T>(url);
  } catch (failure) {
    if (!(failure instanceof Error) || failure.name !== "TimeoutError" || !stillCurrent()) throw failure;
    // Retry only this read. Keep the retry short and leave mutation reconciliation to mutateRole.
    try {
      return await roleRequest<T>(url, { signal: AbortSignal.timeout(5000) });
    } catch (retryFailure) {
      if (!(retryFailure instanceof Error) || retryFailure.name !== "TimeoutError") throw retryFailure;
      throw new Error("角色配置读取超时，请重试。");
    }
  }
}

// An editor can be unmounted and reopened while its write is still awaiting a receipt.
// Share the request in this tab. Keep its original ID and payload across timeouts and reloads.
const roleWrites = new Map<string, { body: string | undefined; result: Promise<unknown> }>();

async function sendRoleMutation(url: string, action: string, key: string, record: string, id: string, body: string | undefined) {
  const release = () => {
    if (sessionStorage.getItem(key) === record) sessionStorage.removeItem(key);
  };
  try {
    const result = await roleRequest(url, {
      method: action === "configuration" ? "PUT" : "POST",
      headers: { "content-type": "application/json", "idempotency-key": id }, body
    });
    release();
    return result;
  } catch (error) {
    const { status, uncertain, mutationOutcome } = error as RoleRequestFailure;
    if (status && status >= 400 && status < 500 && uncertain !== true && mutationOutcome !== "unknown") release();
    throw error;
  }
}

export async function mutateRole<T>(roleId: string, action: string, body: unknown, source = ""): Promise<T> {
  const key = `rabi:role-operation:${source}:${roleId}:${action}`;
  const submitted = JSON.stringify(body);
  let active = roleWrites.get(key);
  if (!active) {
    const url = `/api/roles/${encodeURIComponent(roleId)}/${action}`;
    const previous = sessionStorage.getItem(key);
    const pending: { id: string; body: unknown } = previous ? JSON.parse(previous) : { id: browserUuid(), body };
    const record = previous || JSON.stringify(pending);
    if (!previous) sessionStorage.setItem(key, record);
    const payload = previous ? JSON.stringify(pending.body) : submitted;
    const target = source ? remotePersonaServicePath(source, url) : url;
    const result = sendRoleMutation(target, action, key, record, pending.id, payload)
      .finally(() => { roleWrites.delete(key); });
    active = { body: payload, result };
    roleWrites.set(key, active);
  }
  const result = await active.result;
  if (active.body !== submitted) {
    throw Object.assign(new Error("上一次角色操作已确认。当前草稿已保留，请再次保存。"), { confirmedRole: result });
  }
  return result as T;
}
