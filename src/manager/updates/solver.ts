import { planCapabilityGraph } from "../../plugin-kernel/capabilityGraph.js";
import { satisfies, type Host, type Package } from "./contract.js";
import { binding, connected, edges, provides, type Instance, type RequirementEdge, type Selection } from "./relations.js";

export type Slot = { instanceId: string; current?: Instance; options: Selection[] };
export type Solution = { choices: Selection[]; problem?: string };
const same = (a: Selection, b: Selection) => a.manifest.version === b.manifest.version;
const accepts = (p: Selection, edge: RequirementEdge) =>
  p.enabled && provides(p, edge) && (!edge.range || satisfies(p.manifest.version, edge.range));

/** Solve connected components independently. Fixed instances still constrain
 * all their providers. Additional packages are considered only if necessary. */
export function solve(slots: Slot[], host: Host, target?: string): Solution {
  const result: Selection[] = [];
  for (const group of connected(slots, s => s.options)) {
    const solution = search(group, host, target);
    if (solution.problem) return solution;
    result.push(...solution.choices);
  }
  return { choices: result };
}

function search(group: Slot[], host: Host, target?: string): Solution {
  const order = [...group].sort((a, b) => Number(b.instanceId === target) - Number(a.instanceId === target)
    || Number(!a.current) - Number(!b.current) || a.options.length - b.options.length || a.instanceId.localeCompare(b.instanceId));
  const required = new Map<Package, RequirementEdge[]>();
  const offers = new Map<string, Set<Slot>>();
  for (const slot of order) for (const item of slot.options) {
    required.set(item, edges(item).filter(e => !e.optional && !binding(e, host)));
    if (item.enabled) for (const key of [item.manifest.id, ...item.manifest.provides]) {
      if (!offers.has(key)) offers.set(key, new Set());
      offers.get(key)!.add(slot);
    }
  }
  const chosen = new Map<Slot, Selection | undefined>();
  const caps = new Set(host.capabilities);
  const potential = (e: RequirementEdge) => {
    for (const slot of offers.get(e.id) ?? []) {
      if (chosen.has(slot)) {
        const selected = chosen.get(slot);
        if (selected && accepts(selected, e)) return true;
      } else if (slot.options.some(item => accepts(item, e))) return true;
    }
    return false;
  };
  const remaining = new Array<number>(order.length + 1).fill(0);
  for (let i = order.length - 1; i >= 0; i--) {
    const s = order[i];
    remaining[i] = remaining[i + 1] + Number(!!s.current && s.options.some(p => !same(p, s.current!)));
  }
  let best: Selection[] | undefined, score = -Infinity, attempts = 0, cycle = false;
  function visit(index: number, changed: number, extra: number, targetScore: number): void {
    // Prefer the largest compatible update set, then the fewest additions.
    // Single-package requests prioritize that version and minimize collateral changes.
    const weight = order.length + 1;
    const upper = target ? targetScore * weight - changed - extra : (changed + remaining[index]) * weight - extra;
    if (upper <= score || ++attempts > 80000) return;
    if (index === order.length) {
      const values = [...chosen.values()].filter((v): v is Selection => !!v);
      const enabled = values.filter(v => v.enabled);
      try {
        const graph = planCapabilityGraph(enabled, new Set(host.capabilities));
        if (graph.waiting.size) return;
        const visiting = new Set<Selection>(), done = new Set<Selection>();
        const check = (p: Selection): boolean => {
          if (done.has(p)) return true;
          if (visiting.has(p)) return false;
          visiting.add(p);
          for (const edge of required.get(p)!) {
            const source = enabled.find(provider => accepts(provider, edge));
            if (!source || !check(source)) return false;
          }
          visiting.delete(p);
          done.add(p);
          return true;
        };
        if (!enabled.every(check)) { cycle = true; return; }
      } catch { cycle = true; return; }
      score = upper;
      best = values;
      return;
    }
    const slot = order[index];
    const options = slot.current ? [...slot.options] : [undefined, ...slot.options];
    if (target && slot.current && slot.instanceId !== target) options.sort((a, b) =>
      Number(same(b!, slot.current!)) - Number(same(a!, slot.current!)));
    for (let rank = 0; rank < options.length; rank++) {
      const item = options[rank];
      if (item?.enabled && item.manifest.provides.some(c => caps.has(c))) continue;
      chosen.set(slot, item);
      if (item?.enabled) for (const cap of item.manifest.provides) caps.add(cap);
      let ok = true;
      for (const selected of chosen.values()) {
        if (selected?.enabled && !required.get(selected)!.every(potential)) { ok = false; break; }
      }
      if (ok) visit(index + 1, changed + Number(!!item && !!slot.current && !same(item, slot.current)),
        extra + Number(!!item && !slot.current), target === slot.instanceId ? options.length - rank : targetScore);
      chosen.delete(slot);
      if (item?.enabled) for (const cap of item.manifest.provides) caps.delete(cap);
    }
  }
  visit(0, 0, 0, 0);
  return best && attempts <= 80000 ? { choices: best } : { choices: [], problem: attempts > 80000 ?
    "组合过多，请先单独更新一个插件" : cycle ? "插件存在循环依赖或重复的能力提供方" :
    `${order[0]?.current?.manifest.displayName ?? order[0]?.instanceId} 等插件的必需依赖没有兼容组合` };
}
