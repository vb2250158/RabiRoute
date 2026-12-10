import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { expandVariables } from "./workbenchGraph.mjs";
import { ownedFile } from "./workbenchArtifacts.mjs";

export const isItemVariable = name => ["listItem", "listKey", "listValue"].includes(name);
const jsonValue = value => typeof value === "string" ? value : JSON.stringify(value);
const member = (row, key) => row && typeof row === "object" && Object.hasOwn(row, key) ? row[key] : undefined;

export function instanceRecords(run) {
  const lists = new Set(run.itemAttempts ? run.snapshot.graph.nodes.filter(node => node.config.itemList).map(node => node.id) : []);
  return Object.values(run.attempts).flatMap(attempt =>
    lists.has(attempt.nodeId)
      ? Object.hasOwn(run.itemAttempts, attempt.nodeId) ? run.itemAttempts[attempt.nodeId] : []
      : [...(run.roundHistory?.[attempt.nodeId] ?? []), attempt]);
}

export function liveAttempts(run) {
  return [...Object.values(run.attempts), ...Object.values(run.itemAttempts ?? {}).flat()];
}

export function instanceSummary(attempt) {
  const { id, nodeId, instanceKey, index, state, reason, jobId, mediaPath, artifacts, maxRounds, repairFeedback } = attempt;
  return { id, nodeId, instanceKey: instanceKey ?? "default", index: index ?? 0, state, reason, jobId, mediaPath,
    ...(maxRounds ? { maxRounds, repairFeedback } : {}),
    ...(artifacts?.length ? { artifacts: artifacts.map(({ artifactId, path }) => ({ artifactId, path })) } : {}) };
}

export function itemWaitSatisfied(run, edge) {
  const rows = run.itemAttempts?.[edge.from];
  return !!rows && rows.length >= edge.waitForItems && rows.slice(0, edge.waitForItems).every(row => row.state === "succeeded");
}

export async function readItemList(run, node, locateArtifact) {
  const { source, keyField, valueField } = node.config.itemList;
  const parent = source.producerNodeId && (run.attempts[source.producerNodeId] ?? run.scopedInputs?.[node.id]?.listSource);
  if (source.producerNodeId && parent?.state !== "succeeded") throw new Error("清单来源尚未成功。");
  let content = parent?.outputText;
  let evidence;
  if (source.ref || source.artifactKey) {
    if (source.artifactKey && parent.validation?.some(row => row.key === source.artifactKey && row.passed === false))
      throw new Error("清单产物未通过校验。");
    const files = source.ref ? [source.ref] : parent.artifacts?.filter(row => row.key === source.artifactKey);
    if (files?.length !== 1) throw new Error("清单来源须对应一份 JSON 文件。");
    const ref = files[0];
    const { root, path: relative } = source.artifactKey && locateArtifact
      ? locateArtifact(ref) : { root: run.binding.roots[ref.root], path: ref.path };
    if (!root) throw new Error("清单文件缺少目录绑定。");
    evidence = source.ref ? run.frozenInputs[node.id].find(row => row.ref?.root === ref.root && row.ref?.path === ref.path) : ref;
    const file = await fs.open(await ownedFile(root, relative), "r");
    try {
      const limit = 2 * 1024 * 1024;
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error("清单来源须为不超过 2 MiB 的普通文件。");
      const buffer = Buffer.alloc(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size !== stat.size) throw new Error("读取时清单文件发生变化。");
      const bytes = buffer.subarray(0, size);
      if (!evidence || evidence.sha256 !== createHash("sha256").update(bytes).digest("hex") || evidence.bytes !== bytes.length)
        throw new Error("清单文件在受理或校验后发生变化。");
      content = bytes.toString("utf8");
    } finally {
      await file.close();
    }
  }
  let rows;
  try { rows = JSON.parse(content?.replace(/^\uFEFF/, "")); } catch { throw new Error("清单来源须为有效的 JSON 数组。"); }
  if (!Array.isArray(rows) || rows.length > 10000) throw new Error("清单须为最多 10,000 项的 JSON 数组。");
  const keys = new Set();
  return rows.map((item, index) => {
    const key = member(item, keyField);
    const instanceKey = typeof key === "number" && Number.isFinite(key) ? String(key) : key;
    const value = valueField ? member(item, valueField) : item;
    if (typeof instanceKey !== "string" || !instanceKey.trim() || instanceKey.length > 200 || keys.has(instanceKey))
      throw new Error(`清单第 ${index + 1} 项缺少有效的唯一键。`);
    keys.add(instanceKey);
    return { id: randomUUID(), nodeId: node.id, instanceKey, index, state: "pending", item,
      ...(evidence ? { inputEvidence: [evidence] } : {}),
      ...(value === undefined ? { state: "failed", reason: `清单项缺少字段 ${valueField}。` } : {}) };
  });
}

export function itemExecutionNode(node, attempt) {
  const { itemList, command } = node.config;
  const value = itemList.valueField ? member(attempt.item, itemList.valueField) : attempt.item;
  if (value === undefined) throw new Error(`清单项缺少字段 ${itemList.valueField}。`);
  const variables = [
    { name: "listKey", value: attempt.instanceKey },
    { name: "listItem", value: JSON.stringify(attempt.item) },
    { name: "listValue", value: jsonValue(value) },
  ];
  const { model, ...parameters } = command;
  const expand = data => expandVariables(data, variables, name => !isItemVariable(name));
  return { ...node, requirements: expand(node.requirements), config: { ...node.config, command: { ...expand(parameters), model } } };
}

export function repairBarriers(parents, repairs) {
  const barriers = new Map();
  for (const [validator, { region }] of repairs) {
    const selected = new Set(region.filter(id => parents.has(id)));
    const manualCheck = selected.size === 1 && selected.has(validator);
    if (!selected.size || manualCheck) continue;
    if (selected.size !== region.length) throw new Error("请选择完整返修段，或单独重验校验节点。");
    for (const [id, deps] of parents) {
      if (selected.has(id) || ![...deps].some(parent => selected.has(parent))) continue;
      deps.add(validator);
      const gates = barriers.get(id) ?? [];
      gates.push(validator);
      barriers.set(id, gates);
    }
  }
  return barriers;
}
