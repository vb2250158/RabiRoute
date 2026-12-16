export type SessionStatus = "running" | "waiting" | "done" | "idle" | "offline" | "stale";
export const sessionLabels: Record<SessionStatus, string> = {
  running: "进行中", waiting: "待回复", done: "已完成", idle: "空闲", offline: "离线", stale: "未同步"
};
export function sessionState(task: { state?: string; active?: boolean; status?: { type?: string }; archived?: boolean },
  live: boolean, online: boolean): SessionStatus {
  if (!online) return "offline";
  if (!live) return "stale";
  if (task.archived || task.state === "done" || task.state === "completed") return "done";
  if (task.state === "waiting") return "waiting";
  if (task.state ? task.state === "running" : task.active ?? task.status?.type === "active") return "running";
  return "idle";
}

export function sessionTime(value: string | undefined, locale: string, now = new Date()) {
  const stamp = new Date(value || "");
  if (!Number.isFinite(stamp.getTime())) return "";
  return stamp.toDateString() === now.toDateString()
    ? stamp.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : stamp.toLocaleDateString(locale, { month: "numeric", day: "numeric", ...(stamp.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
