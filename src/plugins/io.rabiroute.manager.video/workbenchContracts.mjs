import definition from "./workbench-definition.json" with { type: "json" };

// Stable response fields only. Graph, material, provider and receipt extensions
// stay owned by their existing validators; discovery does not strip them.
const object = properties => ({ type: "object", properties, additionalProperties: true });
const array = items => ({ type: "array", items });
const string = { type: "string" }, integer = { type: "integer" };
const opaque = { description: "Original owner field; retained unchanged and validated by that owner." };
const nodeCapability = object({
  label: string,
  description: string,
  executable: { type: "boolean" },
  ports: object({ in: array(string), out: array(string) }),
  executionModes: { type: "object", additionalProperties: object({ label: string, description: string, configExample: object({}) }) },
});
const cursor = { type: ["string", "null"] };
const graph = object({ nodes: array(object({ id: string, kind: { enum: Object.keys(definition.capabilities) }, title: string, config: object({}), inputs: array(opaque), requirements: array(opaque), layout: object({}) })), edges: array(object({ id: string, from: string, to: string, condition: { enum: definition.edgeConditions } })), groups: array(opaque) });
const project = object({ version: { const: 2 }, id: string, title: string, revision: integer, updatedAt: string, defaultCanvasId: string, migration: object({ phase: { enum: ["prepared", "committed"] }, sourceRevision: integer, sourceHash: string, machineId: string }) });
const output = { ...object({ key: string, label: string, nodeId: string, artifactKey: string }), required: ["key", "nodeId", "artifactKey"] };
const canvasView = object({ scale: { type: "number" }, x: { type: "number" }, y: { type: "number" } });
const canvas = object({ version: { const: 2 }, id: string, name: string, revision: integer, updatedAt: string, workspaceBindingKey: string, variables: array(object({ name: string, type: { enum: definition.variableTypes }, value: opaque, utcOffset: { type: "string", description: "Optional default UTC offset for an empty datetime picker, e.g. +08:00. A nonempty datetime carries its own offset." } })), graph, outputs: array(output), externalDependencies: array(opaque), mediaEditor: object({ path: string, version: integer }), importReport: object({ gaps: array(opaque) }), view: canvasView });
const summary = object({ id: string, name: string, revision: integer, updatedAt: string, nodeCount: integer,
  editorPath: { type: "string", description: "Direct canvas editor path. Resolve against the same Manager origin used for this request." } });
const attempt = object({ id: string, nodeId: string, instanceKey: string, index: integer, title: string, state: { enum: Object.keys(definition.nodeStates) },
  startedAt: string, finishedAt: string, artifacts: array(opaque), receipt: opaque, error: string, approval: opaque, confirmation: opaque,
  textResultFile: object({sha256: string, bytes: integer}),
  lastActivityAt: string, lastOutput: object({ at: string, stream: string, text: string }),
  progress: object({ current: { type: "number" }, total: { type: "number" }, unit: string, label: string, at: string }) });
const independentDate = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Hong Kong date of the private runtime copy. canvasId still identifies its source canvas." };
const run = object({ id: string, projectId: string, canvasId: string, projectRevision: integer, canvasRevision: integer, machineId: string, generation: string, state: { enum: Object.keys(definition.runStates) }, createdAt: string, updatedAt: string, snapshot: canvas, attempts: { type: "object", additionalProperties: attempt }, instances: array(attempt), sequence: integer, concurrency: integer, resumedFromRunId: string, independentDate,
  hasUnsettled: { type: "boolean", readOnly: true, description: "Run detail only. A pending original execution blocks resume even if the run state is terminal." } });
const issues = array(object({ id: string, scope: string, code: string }));
const revision = object({ revision: integer });
const artifactText = object({ text: string, revision: { type: "string", pattern: "^[a-f0-9]{64}$" } });
const artifactStatus = ["available", "missing", "changed", "unavailable"];
const publishedArtifact = {
  ...object({ artifactId: string, fileName: string, bytes: { ...integer, minimum: 0 }, sha256: { ...string, pattern: "^[a-f0-9]{64}$" },
    status: { enum: artifactStatus },
    downloadPath: { ...string, description: "Manager-relative binary download path. Only available files have a download path." },
    localPath: { ...string, description: "Absolute execution-host path. Only available to callers verified on that same host." } }),
  required: ["artifactId", "fileName", "bytes", "sha256", "status"],
};
const runOutputs = { ...object({ runId: string, outputs: array({
  ...object({ ...output.properties, status: { enum: [...artifactStatus, "pending", "not-produced", "partial"] }, files: array(publishedArtifact) }),
  required: [...output.required, "status", "files"],
}) }), required: ["runId", "outputs"] };
const textVersion = object({ id: string, key: string, file: string, revision: string, at: string,
  source: { enum: ["generated", "edited"] }, available: { type: "boolean" }, preview: { type: "boolean" } });

export const workbenchResponses = Object.freeze({
  "workbench.search-services": object({ services: array(object({ id: string, name: string, provider: string, model: string })) }),
  "workbench.definition": object({ version: integer, capabilities: { type: "object", additionalProperties: nodeCapability }, edgeConditions: array(string), variableTypes: array(string), freshness: array(string), templates: array(opaque), runStates: object({}), nodeStates: object({}) }),
  "workbench.cli-list": object({ providers: array(object({ id: string, label: string, installUrl: string,
    defaultModel: string,
    installed: { type: "boolean" }, ready: { type: "boolean" }, models: array(object({ id: string, label: string, desktopAuthorized:{type:"boolean"}, workspaceAvailable:{type:"boolean"} })),
    imageModels: array(object({ id: string, label: string })), workbenchTextModel: { type: "integer", const: 1 },
    catalogState: { enum: ["refreshing", "refresh-failed"] }, refreshError: string })) }),
  "workbench.cli-text": object({ text: string }),
  "workbench.projects-create": project,
  "workbench.project-read": project,
  "workbench.project-resources": { anyOf: [
    object({ entries: array(object({ name: string, path: string, directory: { type: "boolean" } })) }),
    object({ empty: { type: "boolean" } }),
  ] },
  "workbench.project-save": project,
  "workbench.project-migrate": project,
  "workbench.canvases-list": object({ canvases: array(summary), nextCursor: cursor }),
  "workbench.canvas-create": canvas,
  "workbench.canvas-copy": canvas,
  "workbench.canvas-import": canvas,
  "workbench.canvas-read": canvas,
  "workbench.canvas-thumbnail": object({ revision: integer, thumbnail: { anyOf: [{ type: "null" }, object({ viewBox: string, nodes: array(opaque), wires: array(string) })] } }),
  "workbench.canvas-export": { description: "Current Workbench canvas or the losslessly reconstructed original linear definition.", anyOf: [canvas, object({ nodes: array(opaque) })] },
  "workbench.canvas-save": canvas,
  "workbench.canvas-edit": canvas,
  "workbench.media-read": object({ revision: integer, title: string, value: { anyOf: [{ type: "null" }, object({ version: integer, items: array(opaque), drafts: array(opaque) })] } }),
  "workbench.media-save": revision,
  "workbench.index-rebuild": object({ count: integer }),
  "workbench.trigger-read": object({trigger:object({id:string,canvasId:string,runId:string,phase:string}),run}),
  "workbench.trigger": object({trigger:object({id:string,canvasId:string,runId:string,phase:string}),run}),
  "workbench.run-create": run,
  "workbench.runs-list": object({ runs: array(object({ id: string, projectId: string, canvasId: string, state: { enum: Object.keys(definition.runStates) }, createdAt: string, updatedAt: string, independentDate })), nextCursor: cursor, recordIssues: issues }),
  "workbench.run-read": run,
  "workbench.run-progress": object({
    runId: string, projectId: string, canvasId: string, canvasRevision: integer, state: { enum: Object.keys(definition.runStates) },
    terminal: { type: "boolean" }, updatedAt: string, totalNodes: integer, finishedNodes: integer, remainingNodes: integer,
    totalInstances: integer, finishedInstances: integer, remainingInstances: integer, instances: array(attempt),
    nodeStateCounts: { type: "object", additionalProperties: integer },
    runningNodes: array(object({ nodeId: string, title: string, startedAt: string })),
    runningGroups: array(object({ groupId: string, name: string, runningNodeIds: array(string) })),
    waitingNodes: array(object({ nodeId: string, title: string, state: { enum: Object.keys(definition.nodeStates) } })),
  }),
  "workbench.artifacts-list": runOutputs,
  "workbench.canvas-activity": object({
    queuedRuns: integer,
    activity: { anyOf: [{ type: "null" }, object({ runId: string, attemptStates: { type: "object", additionalProperties: string },
      attemptTimes: { type: "object", additionalProperties: object({ startedAt: string, finishedAt: string }) },
    })] },
    artifacts: { type: "object", additionalProperties: array(object({ runId: string, artifactId: string, existingNodeId: string, key: string, path: string })) },
    cliResults: { type: "object", additionalProperties: object({ runId: string, attemptId: string }) },
    textResults: { type: "object", additionalProperties: object({ runId: string, attemptId: string }) },
  }),
  "workbench.artifact-text-read": artifactText,
  "workbench.artifact-text-save": artifactText,
  "workbench.text-versions": { anyOf: [object({ versions: array(textVersion), nextCursor: cursor }), object({ text: string, version: textVersion })] },
  "workbench.text-previews": object({ texts: { type: "object", additionalProperties: string } }),
  "workbench.run-refresh": run,
  "workbench.run-logs": object({ entries: array(object({ sequence: integer, nodeId: string, stream: string, text: string })), nextCursor: integer }),
  "workbench.cli-results": object({
    results: { type: "object", additionalProperties: object({
      attemptId: string, state: string, startedAt: string, finishedAt: string, exitCode: integer, output: string, error: string,
      logAvailable: { type: "boolean" }, truncated: { type: "boolean" }, fileAvailable: { type: "boolean" },
      lines: array(object({ stream: { enum: ["stdout", "stderr"] }, text: string })),
    }) },
  }),
  "workbench.run-cancel": run,
  "workbench.run-human": run
});
