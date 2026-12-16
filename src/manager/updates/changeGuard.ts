import type { PluginManifest } from "../../plugin-kernel/types.js";
import { testedOn, type Catalog } from "./contract.js";
import { bundledBuild, forHost, type Inventory } from "./planner.js";
import { describe, relations, type Selection } from "./relations.js";

export type ManualChange = {
  instanceId: string; expectedRevision: string; enabled?: boolean; manifest?: PluginManifest; remove?: boolean;
};

/** Enforce the same required edges when using the existing install, version and
 * disable controls. An unrelated pre-existing error must not prevent a repair. */
export function requiredConflict(env: Inventory, catalog: Catalog, change: ManualChange, revision?: string): string | undefined {
  if (change.expectedRevision !== env.revision) return "插件配置已改变，请重新检查";
  const before: Selection[] = env.instances.map(({ instanceId, manifest, rules, enabled }) => ({ instanceId, manifest, rules, enabled }));
  const original = before.find(p => p.instanceId === change.instanceId);
  const next = before.filter(p => p !== original);
  if (!change.remove) {
    const manifest = change.manifest ?? original?.manifest;
    if (!manifest) return change.enabled ? "请先修复插件的运行清单" : undefined;
    const release = catalog.hosts.find(h => h.releaseId === env.releaseId);
    const included = revision && release && bundledBuild(release, manifest.id, manifest.version)?.revision === revision;
    const entry = catalog.plugins.find(p => p.manifest.id === manifest.id && p.manifest.version === manifest.version && (included || p.revision === revision));
    const rules = entry ? forHost(entry, included && release ? release : env.host).rules : original?.manifest.version === manifest.version &&
      original.manifest.id === manifest.id ? original.rules : testedOn(manifest, env.host.version);
    next.push({ instanceId: change.instanceId, enabled: change.enabled ?? original?.enabled ?? true, manifest, rules });
  }
  for (const item of next) {
    if (!item.enabled) continue;
    const prior = before.find(p => p.instanceId === item.instanceId);
    const priorProblems = prior?.enabled && prior.manifest.version === item.manifest.version
      ? relations(prior, env.host, before).filter(r => !r.optional && r.state !== "ready") : [];
    const blocker = relations(item, env.host, next).find(r => !r.optional && r.state !== "ready" &&
      !priorProblems.some(old => old.kind === r.kind && old.id === r.id && old.state === r.state && old.provider === r.provider));
    if (blocker) return `「${item.manifest.displayName ?? item.manifest.id}」${describe(blocker)}。请先处理依赖。`;
  }
}
