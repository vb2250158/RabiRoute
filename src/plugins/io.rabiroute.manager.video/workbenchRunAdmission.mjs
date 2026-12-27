import fs from "node:fs/promises";
import path from "node:path";
import { VideoError } from "./service.mjs";

const recordId = value => typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const knownResource = key => typeof key === "string" && key.length > 0;

export function runResources(projectId, canvasId, snapshot, selected, independentRunId) {
  return [...new Set([independentRunId ? `runtime-canvas:${independentRunId}` : `canvas:${projectId}:${canvasId}`,
    ...snapshot.graph.nodes.filter(node => selected.has(node.id)).map(node => node.resourceKey).filter(knownResource)])].sort();
}

function unsettled(attempt, node, recovered) {
  if (attempt.uncertain === true) return true;
  if (!recovered) return false;
  // Crash can precede recovery stamping an attempt as uncertain. Do not require the
  // lease write: a command may already have launched after its running state was saved.
  if (attempt.dispatchStarted && !attempt.completionConfirmed && node.kind === "agent") return true;
  return typeof attempt.startedAt === "string" && ["running", "cancelling"].includes(attempt.state) &&
    (["command", "generate", "canvas", "web-search"].includes(node.kind) || node.kind === "agent" && !node.config?.manualContent);
}

/** Admission cache derived only from durable run records. History summaries are not execution evidence. */
export class WorkbenchRunAdmission {
  constructor(root, runtime, issue) {
    this.root = root;
    this.runtime = runtime;
    this.issue = issue;
    this.byRun = new Map();
    this.recovered = new Set();
    this.queued = new Set();
  }

  load(signal, recovery) { return this.loading ??= this.scan(signal, recovery); }

  async scan(signal, recovery) {
    signal?.throwIfAborted();
    const directory = path.join(this.root, "runs");
    let names;
    try { names = await fs.readdir(directory, { withFileTypes: true }); }
    catch (error) {
      signal?.throwIfAborted();
      if (error.code !== "ENOENT") this.issue("runs", "unreadable_admission_directory");
      return;
    }
    const records = names.filter(entry => entry.name.endsWith(".json") && recordId(entry.name.slice(0, -5)));
    // Bound concurrent file buffers and publish in directory order. Always drain an
    // admitted batch before propagating cancellation to the retiring owner.
    const batchSize = 4;
    for (let offset = 0; offset < records.length; offset += batchSize) {
      signal?.throwIfAborted();
      const batch = records.slice(offset, offset + batchSize);
      const reads = await Promise.allSettled(batch.map(async entry => {
        if (!entry.isFile()) throw new Error("Not a regular run record");
        return fs.readFile(path.join(directory, entry.name), { encoding: "utf8", signal });
      }));
      for (const [index, result] of reads.entries()) {
        signal?.throwIfAborted();
        const id = batch[index].name.slice(0, -5);
        try {
          if (result.status === "rejected") throw result.reason;
          const run = JSON.parse(result.value);
          this.track(id, run, true);
          if (this.byRun.has(id) || this.queued.has(id)) recovery?.set(id, run);
        } catch (error) {
          if (error.code !== "ENOENT") this.issue(id, "unreadable_admission_record");
        }
      }
    }
  }

  track(id, run, fromDisk = false) {
    const nodes = run?.snapshot?.graph?.nodes, attempts = run?.attempts;
    if (run?.id !== id || !recordId(run.projectId) || !recordId(run.canvasId) ||
        !Array.isArray(nodes) || !isObject(attempts) || typeof run.generation !== "string" || typeof run.machineId !== "string") {
      this.issue(id, "unattributed_admission_record");
      return;
    }
    const byId = new Map(nodes.filter(node => isObject(node) && typeof node.id === "string").map(node => [node.id, node]));
    const all = Object.entries(attempts);
    const itemAttempts = Object.entries(run.itemAttempts ?? {});
    if (all.some(([key, attempt]) => !isObject(attempt) || attempt.nodeId !== key || !byId.has(key)) ||
        itemAttempts.some(([key, rows]) => !byId.get(key)?.config?.itemList || !Array.isArray(rows) ||
          rows.some(attempt => !isObject(attempt) || attempt.nodeId !== key || typeof attempt.instanceKey !== "string"))) {
      this.issue(id, "unattributed_admission_attempt");
      return;
    }
    if (run.state === "queued") this.queued.add(id);
    else this.queued.delete(id);
    const previouslyRecovered = this.recovered.has(id);
    const execution = [...all.filter(([key]) => !Object.hasOwn(run.itemAttempts ?? {}, key)),
      ...itemAttempts.flatMap(([key, rows]) => rows.map(attempt => [key, attempt]))];
    if (!execution.some(([key, attempt]) => unsettled(attempt, byId.get(key), fromDisk || previouslyRecovered))) {
      this.byRun.delete(id);
      this.recovered.delete(id);
      return;
    }
    if (fromDisk) this.recovered.add(id);
    const selected = Array.isArray(run.selected) ? new Set(run.selected) : new Set(Object.keys(attempts));
    if (selected.size !== all.length || all.some(([key]) => !selected.has(key))) {
      this.issue(id, "unattributed_admission_selection");
      // The exact canvas ownership is still attributable without guessing a resource.
      this.byRun.set(id, runResources(run.projectId, run.canvasId, run.snapshot, new Set(), run.independentDate && id));
      return;
    }
    const resources = runResources(run.projectId, run.canvasId, run.snapshot, selected, run.independentDate && id);
    if (run.resources !== undefined && (!Array.isArray(run.resources) ||
        JSON.stringify(resources) !== JSON.stringify([...new Set(run.resources)].sort()))) {
      this.issue(id, "admission_resource_mismatch");
      const stored = new Set(Array.isArray(run.resources) ? run.resources : []);
      const canvas = runResources(run.projectId, run.canvasId, run.snapshot, new Set(), run.independentDate && id)[0];
      // Attribute only the canvas and resource keys both recorded and supported by the frozen selection.
      this.byRun.set(id, resources.filter(key => key === canvas || stored.has(key)));
      return;
    }
    this.byRun.set(id, resources);
  }

  hasUnsettled(id) { return this.byRun.has(id); }

  pendingRecovery(resources) {
    const selected = resources && new Set(resources);
    return [...this.byRun].filter(([, keys]) => !selected || keys.some(key => selected.has(key))).map(([id]) => id);
  }

  needsReconciliation(run, attempt, node) {
    return this.recovered.has(run.id) && Boolean(node) && unsettled(attempt, node, true);
  }

  async assertAvailable(resources) {
    await this.load();
    const selected = new Set(resources);
    for (const [id, keys] of this.byRun) {
      if (!keys.some(key => selected.has(key))) continue;
      this.runtime.auditWorkbench?.("workbench_run_admission_unknown_owner", id, "blocked");
      throw new VideoError("相同工作资源的原执行尚未确认结束；请在原运行中核对执行证据。", 409);
    }
  }
}
