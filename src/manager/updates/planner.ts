import { createHash } from "node:crypto";
import { compare, satisfies, versionPattern, type Catalog, type Host, type HostRelease, type Package, type PublishedPackage, type Scope } from "./contract.js";
import { binding, connected, describe, edges, provides, relations, type Instance, type Selection } from "./relations.js";
import { solve, type Slot } from "./solver.js";
import { componentSet, hostBytes } from "./host.js";
import type { Plan, Change } from "../../shared/updateCenterContract.js";
export type { Plan, Change } from "../../shared/updateCenterContract.js";

export type Inventory = {
  host: Host; generation: string; revision: string; instances: Instance[]; removed: string[];
  gateways?: ReadonlyMap<string, string[]>;
  releaseId?: string; hostRestriction?: string; pluginRestriction?: string;
};
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function bundledBuild(host: Host, id: string, version: string) {
  return (host as Partial<HostRelease>).bundled?.find(b => b.pluginId === id && b.version === version && b.revision);
}
const newerFirst = (a: PublishedPackage, b: PublishedPackage) => compare(b.manifest.version, a.manifest.version);
const asSelection = ({ instanceId, manifest, rules, enabled }: Instance): Selection => ({ instanceId, manifest, rules, enabled });

/** An implicit legacy rule only covers builds actually tested with those bytes.
 * A publisher's explicit maximum can never be relaxed by the client. */
export function forHost(p: PublishedPackage, host: Host): PublishedPackage {
  return p.testedHosts && (p.testedHosts.includes(host.version) || bundledBuild(host, p.manifest.id, p.manifest.version)) &&
    !satisfies(host.version, p.rules.host)
    ? { ...p, rules: { ...p.rules, host: host.version } } : p;
}

function incompatible(p: Package, host: Host) {
  for (const edge of edges(p)) {
    if (edge.optional) continue;
    const version = binding(edge, host);
    if (version && edge.range && !satisfies(version, edge.range)) return describe({ ...edge, state: "incompatible", version });
    if (!version && edge.kind === "component") return describe({ ...edge, state: "missing" });
  }
}
function reasonToHold(p: Instance, env: Inventory): string | undefined {
  return p.pinned ? "已固定版本" : !p.enabled ? "已停用，保留原版" : p.reason ?? env.pluginRestriction ??
    (!versionPattern.test(p.manifest.version) ? "本地版本需要手动管理" : undefined);
}

function choose(env: Inventory, packages: PublishedPackage[], host: Host, scope: Scope, target?: string) {
  const changingHost = host.version !== env.host.version;
  const reasons: Record<string, string> = Object.create(null);
  const slots: Slot[] = [];
  const known = new Map<string, PublishedPackage[]>();
  for (const p of packages) {
    if (!known.has(p.manifest.id)) known.set(p.manifest.id, []);
    known.get(p.manifest.id)!.push(forHost(p, host));
  }
  const installed = new Set(env.instances.map(p => p.manifest.id));
  const missing = new Set<string>();
  for (const item of env.instances) {
    const { instanceId, manifest, enabled } = item;
    const candidates = known.get(manifest.id) ?? [];
    const hold = reasonToHold(item, env);
    const options: Selection[] = [];
    if (hold) reasons[instanceId] = hold;
    else if (item.localBuild) reasons[instanceId] = "本地包与 GitHub 的同版本内容不同";
    if (scope !== "host" && !hold) for (const p of candidates) {
      if (compare(p.manifest.version, manifest.version) <= 0) continue;
      const issue = incompatible(p, host) ?? ((p.manifest.stateSchemaVersion ?? 0) !== (manifest.stateSchemaVersion ?? 0)
        ? "数据格式有变化，需要带恢复方案的迁移" : undefined);
      if (issue) { reasons[instanceId] ??= `${p.manifest.version} ${issue}`; continue; }
      options.push({ ...p, instanceId, enabled });
    }
    const current = asSelection(item);
    // The host can carry a new build of the same public version. Unknown
    // local bytes require explicit consent and can never bypass a pin.
    const matchingBundle = changingHost && bundledBuild(host, manifest.id, manifest.version);
    const published = candidates.find(p => p.manifest.version === manifest.version && (p.revision === item.revision ||
      (matchingBundle && (item.signedBuild || (item.localBuild && !hold &&
        JSON.stringify(p.manifest) === JSON.stringify(manifest))))));
    if (published) current.rules = published.rules;
    const issue = enabled && changingHost ? incompatible(current, host) : undefined;
    if (!issue) options.push(current);
    if (!options.length) return { problem: `${manifest.displayName ?? manifest.id} ${issue}${item.pinned ? "，已固定版本" : ""}`, reasons };
    slots.push({ current: item, instanceId, options });
  }
  // Missing providers are opt-in at execution time. Only an unambiguous
  // publisher-supplied instance may be installed. Never revive a removed one.
  if (scope !== "host" && !env.pluginRestriction) for (const slot of slots) for (const item of slot.options) {
    if (!item.enabled) continue;
    for (const edge of edges(item)) {
      if (edge.optional || binding(edge, host) || edge.kind === "component") continue;
      if (env.instances.some(p => provides(p, edge))) continue;
      const ids = new Set(packages.filter(p => provides(p, edge) && (!edge.range || satisfies(p.manifest.version, edge.range))).map(p => p.manifest.id));
      const id = [...ids][0];
      if (ids.size !== 1 || installed.has(id) || missing.has(id) || env.removed.includes(id)) continue;
      const candidates = known.get(id)!.filter(p => p.instanceId && !incompatible(p, host));
      const instanceId = candidates[0]?.instanceId;
      if (!instanceId || slots.some(s => s.instanceId === instanceId)) continue;
      missing.add(id);
      slots.push({ instanceId, options: candidates.filter(p => p.instanceId === instanceId).map(p => ({ ...p, instanceId, enabled: true })) });
    }
  }
  const choices: Selection[] = [];
  for (const group of connected(slots, s => s.options)) {
    const originals = group.flatMap(s => s.current ? [asSelection(s.current)] : []);
    if (!changingHost && ((target && !group.some(s => s.instanceId === target)) ||
      group.every(s => s.current && s.options.length === 1))) {
      choices.push(...originals);
      continue;
    }
    const solution = solve(group, host, target);
    if (solution.problem) {
      if (changingHost) return { problem: solution.problem, reasons };
      for (const s of group) reasons[s.instanceId] ??= solution.problem;
      choices.push(...originals);
    } else choices.push(...solution.choices);
  }
  for (const slot of slots) {
    if (!slot.current) continue;
    const preferred = slot.options[0];
    const selected = choices.find(p => p.instanceId === slot.instanceId)!;
    if (selected.manifest.version === preferred.manifest.version) continue;
    const proposed = choices.map(p => p.instanceId === slot.instanceId ? preferred : p);
    const issue = relations(preferred, host, proposed).find(e => !e.optional && e.state !== "ready");
    const consumer = proposed.find(p => p.enabled && relations(p, host, proposed).some(e => !e.optional && e.state !== "ready" &&
      (e.provider === preferred.manifest.id || selected.manifest.provides.includes(e.id))));
    reasons[slot.instanceId] ??= issue ? describe(issue) : consumer ?
      `${consumer.manifest.displayName ?? consumer.manifest.id} 仍需要当前版本` : "保留可共同运行的版本";
  }
  return { choices, reasons };
}

export function planUpdates(env: Inventory, catalog: Catalog, scope: Scope, target?: string): Plan {
  const packages = [...catalog.plugins].sort(newerFirst);
  let host: HostRelease | undefined;
  let chosen: ReturnType<typeof choose> | undefined;
  let blocked = env.hostRestriction;
  const newerHosts = catalog.hosts.filter(r => compare(r.version, env.host.version) > 0).sort((a, b) => compare(b.version, a.version));
  if (scope !== "plugins" && !blocked) for (const release of newerHosts) {
    const retained = componentSet(release, Object.keys(env.host.components));
    const available = scope === "all" ? release : { ...release, components: Object.fromEntries(
      Object.entries(release.components).filter(([id]) => ["node", "rabiroute"].includes(id) || retained.some(a => a.id === id))) };
    const outcome = choose(env, packages, available, scope, target);
    if (!outcome.choices) { blocked ??= outcome.problem; continue; }
    host = release;
    chosen = outcome;
    break;
  }
  if (!chosen) chosen = choose(env, packages, env.host, scope, target);
  const before = new Map(env.instances.map(p => [p.instanceId, p]));
  const modified = (chosen.choices ?? []).filter(p => before.get(p.instanceId)?.manifest.version !== p.manifest.version);
  const changes: Change[] = [];
  const attention: string[] = [];
  const bundles = new Map<string, NonNullable<Plan["bundled"]>[number]>();
  const localBuilds: string[] = [];
  const extraComponents = new Set<string>();
  for (const p of chosen.choices ?? []) {
    if (!p.enabled) continue;
    const m = p.manifest, old = before.get(p.instanceId);
    const bundle = host && bundledBuild(host, m.id, m.version);
    if (bundle?.revision) {
      bundles.set(m.id + "@" + m.version, { pluginId: m.id, version: m.version, revision: bundle.revision });
      if (bundle.component) extraComponents.add(bundle.component);
    }
    if (old?.localBuild && (bundle || m.version !== old.manifest.version)) localBuilds.push(p.instanceId);
  }
  if (localBuilds.length) attention.push("部分本地包与正式版内容不同。本次将使用正式包，原文件会保留。");
  const groups = host ? [modified] : connected(modified, p => before.has(p.instanceId) ? [p, before.get(p.instanceId)!] : [p]);
  const downloads = new Set<string>();
  let bytes = host?.asset.bytes ?? 0;
  for (const [group, items] of groups.entries()) for (const p of items) {
    const old = before.get(p.instanceId);
    const permissions = p.manifest.permissions.filter(v => !old?.manifest.permissions.includes(v));
    const name = p.manifest.displayName ?? p.manifest.id;
    if (!old) attention.push(`补装必需插件「${name}」`);
    if (permissions.length) attention.push(`「${name}」新增权限 ${permissions.join("、")}`);
    if (!p.asset) throw new Error("缺少发布包");
    const size = bundles.has(p.manifest.id + "@" + p.manifest.version) ? 0 : p.asset.bytes;
    if (!downloads.has(p.asset.sha256)) bytes += size;
    downloads.add(p.asset.sha256);
    changes.push({ instanceId: p.instanceId, pluginId: p.manifest.id, name, from: old?.manifest.version,
      to: p.manifest.version, bytes: size, permissions, group, install: !old });
  }
  if (scope !== "plugins" && blocked && newerHosts.length) chosen.reasons.host = blocked;
  let components: string[] | undefined;
  if (host) {
    const ids = Object.keys(env.host.components);
    const needs = (chosen.choices ?? []).flatMap(p => p.enabled ? p.rules.components?.filter(c => !c.optional).map(c => c.id) ?? [] : []);
    components = componentSet(host, [...ids, ...needs, ...extraComponents]).map(c => c.id);
    for (const id of components) if (!ids.includes(id)) attention.push(`补装宿主组件「${id}」`);
  }
  const plan = { scope, target, host: host?.version ?? env.host.version, releaseId: host?.releaseId, components, bytes, changes,
    ...(bundles.size && { bundled: [...bundles.values()] }), ...(localBuilds.length && { localBuilds }),
    reasons: chosen.reasons, attention, blocked: chosen.problem ?? (scope === "host" && newerHosts.length && !host ? blocked : undefined) };
  if (host && env.releaseId) plan.bytes += hostBytes(env, catalog, { ...plan, id: "" });
  return { ...plan, id: digest([env.generation, env.revision, catalog.channel, catalog.sequence, plan]) };
}
