import { VideoError } from "./service.mjs";

/** Dependencies within this execution. Canvas media cards use display IDs at their ports. */
export function scopedDependencies(snapshot, selectedIds, incoming, links = snapshot.mediaLinks ?? [], addDependencies) {
  const parents = new Map([...selectedIds].map(id => [id, new Set()]));
  const byCard = new Map();
  for (const node of snapshot.graph.nodes) {
    byCard.set(node.config.legacyCardId || node.id, node.id);
    const deps = parents.get(node.id);
    if (!deps) continue;
    for (const edge of incoming.get(node.id)) if (parents.has(edge.from)) deps.add(edge.from);
    for (const input of node.inputs ?? []) if (parents.has(input.producerNodeId)) deps.add(input.producerNodeId);
    const listSource = node.config.itemList?.source.producerNodeId;
    if (parents.has(listSource)) deps.add(listSource);
  }
  for (const link of links ?? []) {
    const from = byCard.get(link.from), to = byCard.get(link.to);
    if (parents.has(from) && parents.has(to)) parents.get(to).add(from);
  }
  addDependencies?.(parents);
  const children = new Map([...parents.keys()].map(id => [id, []]));
  const counts = new Map();
  const ready = [];
  for (const [id, deps] of parents) {
    counts.set(id, deps.size);
    if (!deps.size) ready.push(id);
    for (const parent of deps) children.get(parent).push(id);
  }
  for (const id of ready) for (const child of children.get(id)) {
    const remaining = counts.get(child) - 1;
    counts.set(child, remaining);
    if (!remaining) ready.push(child);
  }
  if (ready.length !== parents.size) throw new VideoError("所选节点的流程、产物和内容连线形成了循环。", 409);
  return parents;
}

/** A parked human/agent is revisited on an external event. A slow sibling never holds a wave open. */
export async function advanceReadyNodes({ parents, nodes, attempts, isTerminal, earlyReady, stopping, execute, subscribe, exclusive }) {
  const active = new Set();
  const visited = new Map();
  let epoch = 0, failure, signal = Promise.withResolvers();
  let exclusiveActive = false;
  const wake = () => signal.resolve();
  const unsubscribe = subscribe(() => { epoch++; wake(); });
  try {
    do {
      signal = Promise.withResolvers();
      const resources = new Map();
      for (const id of parents.keys()) {
        const key = nodes.get(id).resourceKey, attempt = attempts[id];
        if (key && (active.has(id) || (attempt.dispatchStarted && !isTerminal(attempt)))) resources.set(key, id);
      }
      for (const [id, deps] of parents) {
        if (failure || stopping() || exclusiveActive) break;
        if (active.has(id) || isTerminal(attempts[id]) || visited.get(id) === epoch) continue;
        if ([...deps].some(parent => !earlyReady?.(id, parent) && (active.has(parent) || !isTerminal(attempts[parent])))) continue;
        const key = nodes.get(id).resourceKey;
        if (key && resources.has(key) && resources.get(key) !== id) continue;
        const requiresExclusive = exclusive?.(nodes.get(id)) === true;
        if (requiresExclusive && active.size) break;
        if (key) resources.set(key, id);
        exclusiveActive = requiresExclusive;
        visited.set(id, epoch);
        active.add(id);
        Promise.resolve().then(() => execute(id)).catch(error => { failure ??= error; })
          .finally(() => { active.delete(id); if (requiresExclusive) exclusiveActive = false; wake(); });
      }
      if (!active.size) break;
      await signal.promise;
    } while (true);
    if (failure) throw failure;
  } finally {
    unsubscribe();
  }
}
