import { satisfies, type Host, type Package, type PublishedPackage } from "./contract.js";

export type Instance = Package & {
  instanceId: string; enabled: boolean; pinned?: boolean; runningVersion?: string;
  localBuild?: boolean; signedBuild?: boolean;
  status?: string; revision?: string; reason?: string;
};
export type Selection = Package & { instanceId: string; enabled: boolean; asset?: PublishedPackage["asset"] };
export type Relation = {
  kind: "host" | "component" | "capability" | "plugin"; id: string; optional: boolean;
  range?: string; provider?: string; version?: string; feature?: string;
  state: "ready" | "missing" | "disabled" | "incompatible" | "unavailable" | "ambiguous";
};
export type RequirementEdge = Omit<Relation, "state" | "version">;

export function edges(item: Package): RequirementEdge[] {
  const { manifest, rules } = item;
  const result: RequirementEdge[] = [{ kind: "host", id: "RabiRoute", optional: false, range: rules.host }];
  for (const [caps, optional] of [[manifest.requires, false], [manifest.optional, true]] as const) {
    for (const cap of caps) result.push({ kind: "capability", id: cap, optional,
      provider: rules.providers?.[cap]?.id, range: rules.providers?.[cap]?.range, feature: rules.features?.[cap] });
  }
  for (const [items, kind] of [[rules.plugins, "plugin"], [rules.components, "component"]] as const) {
    for (const { id, range, optional, feature } of items ?? []) {
      result.push({ kind, id, optional: optional ?? false, range, feature, ...(kind === "plugin" && { provider: id }) });
    }
  }
  return result;
}

export function provides(item: Package, edge: RequirementEdge): boolean {
  return (!edge.provider || edge.provider === item.manifest.id) &&
    (edge.kind === "plugin" ? item.manifest.id === edge.id : edge.kind === "capability" && item.manifest.provides.includes(edge.id));
}
export function binding(edge: RequirementEdge, host: Host): string | undefined {
  if (edge.kind === "host") return host.version;
  if (edge.kind === "component") return Object.hasOwn(host.components, edge.id) ? host.components[edge.id] : undefined;
  if (edge.kind === "capability" && !edge.provider && host.capabilities.includes(edge.id)) return host.version;
}
export function relations(item: Package, host: Host, choices: readonly Selection[]): Relation[] {
  return edges(item).map((edge): Relation => {
    const version = binding(edge, host);
    if (version) return { ...edge, version, state: !edge.range || satisfies(version, edge.range) ? "ready" : "incompatible" };
    const possible = choices.filter(p => provides(p, edge));
    const enabled = possible.filter(p => p.enabled);
    const compatible = enabled.filter(p => !edge.range || satisfies(p.manifest.version, edge.range));
    const provider = (compatible[0] ?? enabled[0] ?? possible[0]) as Instance | undefined;
    if (!provider) return { ...edge, state: "missing" };
    return { ...edge, provider: provider.manifest.id, version: provider.manifest.version,
      state: !enabled.length ? "disabled" : !compatible.length ? "incompatible" :
        compatible.length > 1 && edge.kind === "capability" ? "ambiguous" :
        provider.status && (provider.status !== "active" || provider.runningVersion !== provider.manifest.version) ? "unavailable" : "ready" };
  });
}

export function describe(r: Relation): string {
  const name = r.kind === "host" ? "RabiRoute" : r.provider ?? r.id;
  const range = r.range ? " " + r.range : "";
  return r.state === "missing" ? `缺少 ${name}${range}` : r.state === "disabled" ? `${name} 已停用` :
    r.state === "unavailable" ? `${name} 尚未就绪` : r.state === "ambiguous" ? `请先选择 ${r.id} 的提供方` :
      `需要 ${name}${range}，当前为 ${r.version}`;
}

/** Only the required graph defines rollback boundaries. Optional links describe
 * extra features and never pull in packages or grow a transaction. */
export function connected<T extends { instanceId: string }>(items: T[], candidates: (item: T) => Package[]): T[][] {
  const parent = new Map(items.map(p => [p.instanceId, p.instanceId]));
  function root(id: string): string {
    let p = id;
    while (parent.get(p) !== p) p = parent.get(p)!;
    parent.set(id, p);
    return p;
  }
  const owners = new Map<string, Set<string>>();
  function register(name: string, id: string) {
    if (!owners.has(name)) owners.set(name, new Set());
    owners.get(name)!.add(id);
  }
  for (const slot of items) for (const candidate of candidates(slot)) {
    register(candidate.manifest.id, slot.instanceId);
    for (const cap of candidate.manifest.provides) register(cap, slot.instanceId);
  }
  for (const slot of items) for (const candidate of candidates(slot)) {
    for (const edge of edges(candidate)) {
      if (!edge.optional) for (const other of owners.get(edge.id) ?? []) parent.set(root(other), root(slot.instanceId));
    }
    for (const cap of candidate.manifest.provides) {
      for (const other of owners.get(cap) ?? []) parent.set(root(other), root(slot.instanceId));
    }
  }
  const groups = new Map<string, T[]>();
  for (const slot of items) {
    const id = root(slot.instanceId);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(slot);
  }
  return [...groups.values()];
}
