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

export async function verifyIdentity(manager, signal) {
  const meta = await get(manager, "/meta", signal);
  assert.equal(meta.managerInstanceId, manager.identity.managerInstanceId);
  assert.equal(meta.applicationGenerationId, manager.identity.applicationGenerationId);
  assert.equal(meta.health.pid, manager.pid);
  assert.equal(meta.health.live, true);
  assert.ok(["healthy", "degraded"].includes(meta.health.state));
  return meta;
}

export async function checkScenario(manager, roleId, scenario, profile, signal) {
  const wanted = profile.instances.filter(row => row.enabled);
  for (;;) {
    const meta = await verifyIdentity(manager, signal);
    const { data } = await get(manager, "/api/plugins/instances", signal);
    assert.equal(data.managerInstanceId, manager.identity.managerInstanceId);
    const instances = new Map(data.instances.map(item => [item.instanceId, item]));
    const failed = wanted.filter(row => instances.get(row.id)?.status === "failed");
    assert.ok(!failed.length, "Plugin activation failed for " + failed.map(x => x.id).join(", "));
    if (meta.health.requiredReady && wanted.every(row => instances.get(row.id)?.status === "active")) {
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
  return { plugins: wanted.length, persona: roleId, endpoint: scenario.endpoint(roleId) };
}
