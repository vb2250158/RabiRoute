import type { FlowNode } from "./workbenchEditor";

export type CanvasOutput = { key: string; label?: string; nodeId: string; artifactKey: string };

export function canvasOutputSources(nodes: readonly FlowNode[]) {
  return nodes.flatMap(node => (node.requirements ?? [])
    .filter(row => (row?.type === undefined || row.type === "file") && typeof row?.key === "string" && !!row.key)
    .map(row => ({
      nodeId: node.id,
      artifactKey: row.key as string,
      title: `${node.title || node.id} · ${row.key}`,
      path: `${row.root}/${row.path}`,
      value: JSON.stringify([node.id, row.key]),
    })));
}

export function validatedCanvasOutputs(outputs: readonly CanvasOutput[], nodes: readonly FlowNode[]): CanvasOutput[] {
  const sources = new Set(canvasOutputSources(nodes).map(source => source.value));
  const keys = new Set<string>();
  return outputs.map(output => {
    const key = output.key.trim();
    const label = output.label?.trim();
    if (!key || key.length > 100) throw new Error("每项产物需要填写 1 至 100 字的标识。");
    if (keys.has(key)) throw new Error(`产物标识「${key}」重复。`);
    if (label && label.length > 200) throw new Error(`产物「${key}」的名称最多 200 字。`);
    if (!sources.has(JSON.stringify([output.nodeId, output.artifactKey]))) {
      throw new Error(`请选择画布产物「${key}」对应的节点文件，或移除这项配置。`);
    }
    keys.add(key);
    return { key, ...(label ? { label } : {}), nodeId: output.nodeId, artifactKey: output.artifactKey };
  });
}
