export type SkillStatus = "ready" | "missing" | "stale" | "failed" | "unsupported";

export async function inspectSkills(request: typeof fetch, provider: string, headers: Record<string, string>, signal: AbortSignal): Promise<SkillStatus> {
  try {
    const response = await request("/api/agent-adapters/skills?adapter=" + encodeURIComponent(provider), {
      headers, cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
    });
    const report = await response.json();
    if (!response.ok || report.ok !== true) return report.message?.includes("does not implement skills.inspect") ? "unsupported" : "failed";
    if (![report.present, report.missing, report.stale].every(Array.isArray)) return "failed";
    if (report.missing.length) return "missing";
    if (report.stale.length) return "stale";
    return report.present.length ? "ready" : "unsupported";
  } catch { return "failed"; }
}

/** Send each explicit action once. Never write on a directory refresh or retry a lost reply. */
export async function installIntegration(request: typeof fetch, provider: string, action: "hooks" | "skills", headers: Record<string, string>) {
  const route = action === "hooks" ? "hooks/update" : "skills/sync";
  const response = await request("/api/agent-adapters/" + route + "?adapter=" + encodeURIComponent(provider), {
    method: "POST", headers, cache: "no-store", signal: AbortSignal.timeout(90_000)
  });
  return response.ok && (await response.json()).ok === true;
}
