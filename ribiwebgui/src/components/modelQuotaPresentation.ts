type QuotaWindow = { remainingPercent: number; durationMinutes: number | null; resetsAt: string | null };
export type QuotaBucket = { id: string; name: string | null; windows: QuotaWindow[] };
export function quotaWindowName(minutes: number | null, label: (zh: string, en: string) => string) {
  if (!minutes) return label("额度周期", "Quota window");
  if (minutes % 1440 === 0) return label(`${minutes / 1440} 天`, `${minutes / 1440}d`);
  if (minutes % 60 === 0) return label(`${minutes / 60} 小时`, `${minutes / 60}h`);
  return label(`${minutes} 分钟`, `${minutes}m`);
}

export function quotaCountdown(resetsAt: string, now: number, label: (zh: string, en: string) => string, expires = false) {
  const reset = Date.parse(resetsAt);
  if (!Number.isFinite(reset)) return expires ? label("到期时间未知", "Expiry time unknown") : label("重置时间未知", "Reset time unknown");
  const remaining = reset - now;
  if (remaining <= 0) return expires ? label("已到期", "Expired") : label("重置时间已到", "Reset time reached");
  const totalMinutes = Math.ceil(remaining / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [
    days ? label(`${days} 天`, `${days}d`) : "",
    days || hours ? label(`${hours} 小时`, `${hours}h`) : "",
    label(`${minutes} 分钟`, `${minutes}m`),
  ];
  return parts.filter(Boolean).join(" ") + (expires ? label(" 后到期", " until expiry") : label(" 后重置", " until reset"));
}

export function quotaTone(remainingPercent: number) {
  if (remainingPercent <= 0) return "empty";
  if (remainingPercent <= 15) return "low";
  return "normal";
}

export function codexQuotaWindows(account?: QuotaAccount) {
  if (!account || account.authorizationRequired || account.unavailable) return [];
  // Additional feature limits are independent of the main Codex allowance.
  return account.buckets.find(bucket => bucket.id === "codex")?.windows.filter(
    window => Number.isFinite(window.remainingPercent) && window.remainingPercent >= 0 && window.remainingPercent <= 100
  ) ?? [];
}

type QuotaCredit = { remaining: number; resetsAt: string | null; expiresAt?: string; unit?: "cny" | "characters" };
export type QuotaAccount = {
  number: number;
  id?: string;
  username?: string | null;
  plan?: string;
  confirmedModels?: string[];
  planFromLogin?: boolean;
  buckets: QuotaBucket[];
  credits?: QuotaCredit[];
  unavailable?: boolean;
  balanceUnavailable?: boolean;
  speechUnavailable?: boolean;
  stale?: boolean;
  authorizationRequired?: boolean;
  desktopLoginRequired?: boolean;
  quotaIssue?: "missing_refresh" | "refresh_expired" | "refresh_revoked" | "refresh_reused" | "refresh_invalid" |
    "region_restricted" | "access_denied" | "refresh_unavailable" | "rate_limited" | "desktop_refresh" | "session_rejected" |
    "proxy_required" | "proxy_unavailable";
};

export function codexProxyMessage(code: string | undefined, label: (zh: string, en: string) => string) {
  switch (code) {
    case "MODEL_SERVICE_CODEX_PROXY_REQUIRED":
    case "proxy_required": return label("Codex 需要代理，请检查代理和绕过设置", "Codex requires a proxy. Check the proxy and bypass settings.");
    case "MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE":
    case "proxy_unavailable": return label("代理连接失败，请检查代理服务", "Proxy connection failed. Check the proxy service.");
    default: return "";
  }
}

// Only render local strings. Older services omit the reason and newer ones may add codes.
export function codexQuotaMessage(issue: QuotaAccount["quotaIssue"], label: (zh: string, en: string) => string) {
  switch (issue) {
    case "missing_refresh": return label("此登录缺少续期凭据", "No refresh credentials for this sign-in");
    case "refresh_expired": return label("登录授权已过期", "Sign-in expired");
    case "refresh_revoked": return label("登录授权已撤销", "Sign-in revoked");
    case "refresh_reused": return label("续期凭据已使用", "Refresh token already used");
    case "refresh_invalid": return label("登录授权已失效", "Sign-in is no longer valid");
    case "region_restricted": return label("服务暂不支持当前地区", "Service unavailable in this region");
    case "access_denied": return label("服务拒绝访问，请检查账号权限", "Access denied. Check account permissions.");
    case "refresh_unavailable": return label("暂时无法续期，请稍后重试", "Could not renew the session. Try again later.");
    case "rate_limited": return label("请求过于频繁，请稍后重试", "Too many requests. Try again later.");
    case "desktop_refresh": return label("由 Codex 桌面端续期，请检查桌面端登录", "Check your sign-in in Codex Desktop, which manages renewal.");
    case "session_rejected": return label("服务未接受当前登录，请稍后重试", "The service rejected this session. Try again later.");
    default: return codexProxyMessage(issue, label);
  }
}

// A Codex feature limit is independent of the main allowance. The caller can
// also identify a Codex response in which only feature limits were returned.
export function accountStatus(account: QuotaAccount, codex = account.buckets.some(bucket => bucket.id === "codex")) {
  if (account.authorizationRequired) return "auth";
  if (account.unavailable) return "failed";
  if (codex) {
    const main = codexQuotaWindows(account);
    if (!main.length) return "unknown";
    if (account.stale || main.some(item => item.resetsAt && Date.parse(item.resetsAt) <= Date.now())) return "stale";
    return main.some(item => item.remainingPercent === 0) ? "empty" : "remaining";
  }
  const windows = account.buckets.flatMap(bucket => bucket.windows);
  if (!windows.length && !account.credits?.length) return "unknown";
  if (account.stale) return "stale";
  if (windows.some(window => window.remainingPercent <= 0) ||
      (!windows.length && account.credits?.every(credit => credit.remaining <= 0))) return "empty";
  return "remaining";
}

export type AccountStatus = ReturnType<typeof accountStatus>;

// All main Codex windows must have room. An unknown or expired reading is
// distinct from a verified zero, and feature-specific limits are independent.
export function codexRemainingPercent(account: QuotaAccount, status = accountStatus(account, true)) {
  return status === "empty" || status === "remaining"
    ? Math.min(...codexQuotaWindows(account).map(window => window.remainingPercent)) : null;
}

export function groupQuotaAccounts(accounts: readonly QuotaAccount[], codex?: boolean) {
  const groups: Record<AccountStatus, QuotaAccount[]> = {
    remaining: [], empty: [], stale: [], auth: [], failed: [], unknown: [],
  };
  for (const account of accounts) groups[accountStatus(account, codex)].push(account);
  return groups;
}
