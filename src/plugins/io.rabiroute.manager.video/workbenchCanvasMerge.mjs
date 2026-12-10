const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function equal(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  }
  if (!record(left) || !record(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

const collections = new Map([
  ["graph.nodes", row => row.id], ["graph.edges", row => row.id], ["graph.groups", row => row.id],
  ["variables", row => row.name], ["outputs", row => row.key], ["mediaLinks", row => JSON.stringify([row.from, row.to, row.parameter ?? ""])],
]);

class CanvasEditConflict extends Error {
  status = 409;
  constructor(path) { super(`画布中的 ${path} 已在别处修改。请核对最新版本与当前草稿。`); }
}

function mergeValue(base, edited, current, path) {
  if (equal(base, edited)) return current;
  if (equal(base, current) || equal(edited, current)) return edited;
  if (record(base) && record(edited) && record(current)) return mergeRecord(base, edited, current, path);
  const keyOf = collections.get(path);
  if (keyOf && [base, edited, current].every(Array.isArray)) {
    const [before, local, remote] = [base, edited, current].map(rows => new Map(rows.map(row => [keyOf(row), row])));
    const shared = new Set([...before.keys()].filter(key => local.has(key) && remote.has(key)));
    const [baseOrder, localOrder, remoteOrder] = [before, local, remote].map(rows => [...rows.keys()].filter(key => shared.has(key)));
    const localReordered = !equal(baseOrder, localOrder);
    if (localReordered && !equal(baseOrder, remoteOrder) && !equal(localOrder, remoteOrder)) throw new CanvasEditConflict(path);
    const keys = new Set(localReordered ? [...local.keys(), ...remote.keys()] : [...remote.keys(), ...local.keys()]);
    return [...keys].map(key => mergeValue(before.get(key), local.get(key), remote.get(key), `${path}.${key}`))
      .filter(item => item !== undefined);
  }
  throw new CanvasEditConflict(path);
}

function mergeRecord(base, edited, current, path = "") {
  const keys = new Set([...Object.keys(current), ...Object.keys(base), ...Object.keys(edited)]);
  return Object.fromEntries([...keys].map(key => [key, mergeValue(
    Object.hasOwn(base, key) ? base[key] : undefined,
    Object.hasOwn(edited, key) ? edited[key] : undefined,
    Object.hasOwn(current, key) ? current[key] : undefined,
    path ? `${path}.${key}` : key,
  )]).filter(([, value]) => value !== undefined));
}

/** Three-way merge of the editable canvas definition. Storage and run metadata belong to the current record. */
export function mergeCanvasEdits(base, edited, current) {
  const fields = ({ name, workspaceBindingKey, variables, graph, mediaLinks, outputs, view }) => ({
    name, workspaceBindingKey, variables, graph, mediaLinks: mediaLinks ?? [], outputs: outputs ?? [], view,
  });
  const changes = Object.hasOwn(edited, "outputs") ? edited : { ...edited, outputs: base.outputs };
  const merged = { ...current, ...mergeRecord(fields(base), fields(changes), fields(current)) };
  if (!Object.hasOwn(current, "mediaLinks") && !merged.mediaLinks.length) delete merged.mediaLinks;
  if (!Object.hasOwn(current, "outputs") && !merged.outputs.length) delete merged.outputs;
  return merged;
}

export { equal as sameCanvasValue };
