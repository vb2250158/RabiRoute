import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const common = ["manager:core", "manager:diagnostics", "manager:persona", "manager:gateway-runtime", "manager:desktop"];

// Use the versions and instance configuration in the built profile. Do not
// invent providers for a missing capability or enable disabled instances.
export const scenarios = {
  nodes: {
    instances: [...common, "manager:rabilink-relay"],
    route: () => "/device-link?tab=agents",
    endpoint: () => "/api/lan-agent/instances"
  },
  skills: {
    instances: common,
    route: role => "/roles/" + encodeURIComponent(role) + "/config?tab=skills",
    endpoint: role => "/api/roles/" + encodeURIComponent(role) + "/skills"
  },
  draft: {
    instances: [...common, "manager:speech", "manager:voice-assistant"],
    route: role => "/roles/" + encodeURIComponent(role) + "/config?tab=expression",
    endpoint: role => "/api/roles/" + encodeURIComponent(role) + "/configuration"
  }
};

export function selectProfile(desktop, ids) {
  const wanted = new Set(ids);
  const instances = desktop.instances.filter(row => row.enabled && wanted.has(row.id));
  assert.deepEqual(instances.map(x => x.id).sort(), [...wanted].sort(), "Missing, duplicate or disabled QA plugin");
  return { ...desktop, instances };
}

export async function loadDesktop(repoRoot) {
  const profile = path.join(repoRoot, "dist/plugins/profiles/desktop.json");
  const desktop = JSON.parse(await readFile(profile, "utf8"));
  assert.equal(desktop.schemaVersion, 2);
  return desktop;
}

async function get(manager, pathname, signal) {
  let res;
  try {
    res = await fetch(manager.baseUrl + pathname, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      redirect: "error", headers: { accept: "application/json", connection: "close" }
    });
  } catch (error) {
    throw new Error("GET " + pathname + " failed (" + (error.cause?.code ?? error.name) + ")", { cause: error });
  }
  assert.equal(res.status, 200, "GET " + pathname + " returned HTTP " + res.status);
  return res.json();
}

// Only requests forwarded to the isolated instance count. A 503 deliberately
// supplied by a fixture can have the same path and status as a real failure.
export function unexpectedApiFailure(forwarded, response) {
  if (response.status() < 500 || !forwarded.has(response.request())) return;
  const { pathname } = new URL(response.url());
  if (!pathname.startsWith("/api/")) return;
  // Never put query values, role names or plugin-controlled paths in a report.
  const label = ["/api/speech/status", "/api/agent/operations/manager.roles.list",
    "/api/agent/providers/codex/activity"].includes(pathname) ? pathname : "/api/…";
  return "HTTP " + response.status() + " " + label;
}

export async function verifyIdentity(manager, signal) {
  const meta = await get(manager, "/meta", signal);
  assert.equal(meta.managerInstanceId, manager.identity.managerInstanceId);
  assert.equal(meta.applicationGenerationId, manager.identity.applicationGenerationId);
  assert.equal(meta.health.pid, manager.pid);
  assert.equal(meta.health.live, true);
  assert.ok(["healthy", "degraded"].includes(meta.health.state));
  return meta;
}

function draftData(result, roleId) {
  assert.equal(result.code, 0);
  assert.equal(result.data.roleId, roleId);
  assert.equal(typeof result.data.revision, "string");
  assert.deepEqual(result.data.config.speechTriggerKeywords ?? [], []);
  return result.data;
}

export async function readDraft(manager, roleId, signal) {
  return draftData(await get(manager, scenarios.draft.endpoint(roleId), signal), roleId);
}

// Keep startup evidence when a round times out. Never copy configuration,
// plugin output or Manager credentials into the report.
export function recordReadiness(trace, wanted, instances, requiredReady, elapsedMs, catalogState) {
  const pending = wanted.filter(row => instances.get(row.id)?.status !== "active");
  const waiting = pending.slice(0, 8).map(row => [row.id, instances.get(row.id)?.status ?? "missing"]);
  const active = wanted.length - pending.length;
  const last = trace.at(-1);
  if (last && last.active === active && last.requiredReady === requiredReady && last.catalogState === catalogState
    && JSON.stringify(last.waiting) === JSON.stringify(waiting)) return;
  trace.push({ elapsedMs, active, total: wanted.length, requiredReady, catalogState, waiting });
}

// Keep plugin-provided diagnostics private. Turn a known host timeout into a
// reproducible stage and duration without copying raw errors or configuration.
function activationLabel(id, instance) {
  const error = instance?.error;
  if (error?.code === "activation_failed" && typeof error.message === "string") {
    const match = /^Plugin synchronous work exceeded (\d{1,10})ms: API operation contract compilation\.$/.exec(error.message);
    if (match) return id + " (api.contractCompile " + match[1] + "ms)";
    const stage = /^Plugin (preparation|activation|post-publication startup) timed out after (\d{1,10})ms\.$/.exec(error.message);
    if (stage) return id + " (" + stage[1] + " timeout " + stage[2] + "ms)";
  }
  return id;
}

export async function checkScenario(manager, roleId, scenario, profile, signal, trace = []) {
  const started = performance.now();
  const wanted = profile.instances.filter(row => row.enabled);
  const ready = (instances, { health: { requiredReady }, routeLifecycle }) => {
    // Plugin activation and the first complete role catalog are independent.
    // Partial snapshots can already serve a 200 response with no personas.
    const state = routeLifecycle?.catalog?.state;
    assert.ok(["idle", "running", "degraded", "ready"].includes(state), "Route catalog startup unavailable");
    recordReadiness(trace, wanted, instances, requiredReady, Math.round(performance.now() - started), state);
    const failed = wanted.filter(row => instances.get(row.id)?.status === "failed");
    assert.ok(!failed.length, "Plugin activation failed for " + failed.map(x => activationLabel(x.id, instances.get(x.id))).join(", "));
    return state === "ready" && requiredReady && wanted.every(row => instances.get(row.id)?.status === "active");
  };
  for (;;) {
    const meta = await verifyIdentity(manager, signal);
    // Inactive instance listings read package manifests. During cold start, poll
    // the published runtime state and only read the full catalog to verify versions.
    const { data: progress } = await get(manager, "/api/plugins/reconciliation", signal);
    const states = new Map(wanted.map(row => [row.id, { status: "pending" }]));
    for (const id of progress.active) states.set(id, { status: "active" });
    for (const id of progress.waiting) states.set(id, { status: "waiting_dependency" });
    for (const id of progress.failed) {
      const diagnostic = progress.diagnostics?.find(item => item.identity?.instanceId === id && item.status === "failed");
      states.set(id, { status: "failed", error: diagnostic?.error });
    }
    if (!ready(states, meta)) {
      await delay(500, undefined, { signal });
      continue;
    }
    const { data } = await get(manager, "/api/plugins/instances", signal);
    assert.equal(data.managerInstanceId, manager.identity.managerInstanceId);
    const instances = new Map(data.instances.map(item => [item.instanceId, item]));
    if (ready(instances, meta)) {
      for (const row of wanted) assert.equal(instances.get(row.id).runningVersion, row.version, row.id);
      break;
    }
    await delay(500, undefined, { signal });
  }
  const [roles, result] = await Promise.all([
    get(manager, "/api/personas", signal), get(manager, scenario.endpoint(roleId), signal)
  ]);
  // A shared user root, stale port or leaked fixture must fail before any browser starts.
  assert.deepEqual(roles.personas.map(p => p.personaId), [roleId], "Unexpected QA persona catalog");
  if (scenario === scenarios.nodes) assert.ok(Array.isArray(result.instances));
  if (scenario === scenarios.skills) assert.ok(result.code === 0 && Array.isArray(result.data));
  if (scenario === scenarios.draft) draftData(result, roleId);
  const summary = { plugins: wanted.length, persona: roleId, endpoint: scenario.endpoint(roleId) };
  if (wanted.some(row => row.id === "manager:speech")) {
    const status = await get(manager, "/api/speech/status", signal);
    assert.ok(status.code === 0 && status.data?.state === "offline" && !status.data.configuredUrl,
      "An isolated managed speech service should report offline before startup");
    summary.speech = "offline";
  }
  return summary;
}
