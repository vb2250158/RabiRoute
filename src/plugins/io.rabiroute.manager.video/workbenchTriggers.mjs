import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { VideoError } from "./service.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function stableId(value) {
  const hex = hash(value).slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

function boundaryId(canvas, sourceId) {
  if (sourceId === undefined) return undefined;
  if (typeof sourceId !== "string" || !sourceId.trim()) throw new VideoError("触发边界节点需要有效的来源节点标识。", 400);
  const matches = canvas.graph.nodes.filter(node => node.config?.importedNodeId === sourceId);
  if (!matches.length) throw new VideoError("触发边界节点不存在。", 400);
  if (matches.length > 1) throw new VideoError("触发边界节点不唯一。", 400);
  const [node] = matches;
  if (node.config.legacyCardId && node.kind !== "generate") throw new VideoError("触发边界节点不可执行。", 400);
  return node.id;
}

function runRequest(id, revision, until, body) {
  return { id, revision, ...(until ? { untilNodeId: until } : {}),
    ...(body.resumeRunId ? { resumeRunId: body.resumeRunId } : {}),
    ...(body.concurrency ? { concurrency: body.concurrency } : {}),
    ...(body.variables !== undefined ? { variables: body.variables } : {}) };
}

function validateTriggerVariables(overrides) {
  if (overrides === undefined) return;
  if (overrides === null || typeof overrides !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(overrides))) {
    throw new VideoError("触发 variables 必须是以变量名为键的对象。", 400);
  }
  if (Object.hasOwn(overrides, "date")) {
    throw new VideoError("触发期次只由请求顶层 date 指定；variables 不能包含 date。", 400);
  }
  // Let start validate names and coerce declared types; never stringify composite inputs.
  for (const [name, value] of Object.entries(overrides)) {
    if (typeof value !== "string" && typeof value !== "boolean" && !Number.isFinite(value)) {
      throw new VideoError(`触发变量 ${name} 只接受字符串、有限数字或布尔值。`, 400);
    }
  }
}

function absentRecord(error) {
  if (error.status === 404) return undefined;
  throw error;
}

function editionVariables(canvas, date) {
  return canvas.variables.some(row => row.name === "date" && row.value === date)
    ? canvas.variables
    : [...canvas.variables.filter(row => row.name !== "date"), { name: "date", type: "date", value: date }];
}

/** Scheduled and event callers use this same durable, idempotent entry; scheduling stays with the existing automation owner. */
export async function triggerWorkbench(runs, projectId, templateId, body, access, admit) {
  access?.beforeMutation();
  const projects = runs.projects;
  projects.id(body?.id);
  projects.id(projectId);
  projects.id(templateId);
  const { date, untilSourceNodeId, expectedSourceRevision } = body;
  const pinned = expectedSourceRevision !== undefined;
  if (pinned && (!Number.isSafeInteger(expectedSourceRevision) || expectedSourceRevision < 0)) {
    throw new VideoError("expectedSourceRevision 必须是非负安全整数。", 400);
  }
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw new VideoError("触发需要有效期次日期。");
  const intent = hash({ projectId, templateId, body });
  const file = path.join(runs.root, "triggers", `${body.id}.json`);
  const canvasId = stableId({ projectId, templateId, date });
  const runId = stableId({ triggerId: body.id });
  return projects.locked(`trigger:${body.id}`, access, async () => {
    let record;
    try { record = JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (record && record.intent !== intent) throw new VideoError("触发身份已用于不同参数。", 409);
    if (record?.phase === "accepted" && !pinned) return { trigger: record, run: await runs.read(record.runId) };
    validateTriggerVariables(body.variables);
    const mismatch = () => new VideoError("原触发与运行身份不一致；已保留原记录，请核对。", 409);
    if (record && ((record.phase !== "prepared" && record.phase !== "accepted") || record.id !== body.id ||
        record.projectId !== projectId || record.templateId !== templateId || record.canvasId !== canvasId || record.date !== date)) {
      throw mismatch();
    }
    if (record && pinned) {
      const hasStartIntent = Object.hasOwn(record, "startIntent");
      if (record.sourceRevision !== expectedSourceRevision ||
          (hasStartIntent && (typeof record.startIntent !== "string" || !/^[a-f0-9]{64}$/.test(record.startIntent))) ||
          (record.phase === "accepted" && (!hasStartIntent || record.runId !== runId))) throw mismatch();
    }
    const markPrepared = async sourceRevision => {
      if (record) return;
      const prepared = { id: body.id, intent, projectId, templateId, canvasId, date, phase: "prepared",
        ...(pinned ? { sourceRevision } : {}) };
      access?.beforeMutation();
      await runs.atomic(file, prepared);
      record = prepared;
    };
    const accept = async run => {
      const receipt = { ...record, phase: "accepted", runId, acceptedAt: new Date().toISOString() };
      await runs.atomic(file, receipt);
      return { trigger: receipt, run };
    };

    // Recover only the committed run and the original intent; never consult the edited source.
    const original = await runs.readRecord(runId).catch(absentRecord);
    if (original) {
      if (!record) throw new VideoError("运行标识已存在，但缺少原触发记录；请核对原运行。", 409);
      let until;
      try { until = boundaryId(original.snapshot, untilSourceNodeId); }
      catch (error) { if (error.status !== 400) throw error; throw mismatch(); }
      const expectedIntent = pinned ? record.startIntent :
        hash({ projectId, canvasId, ...runRequest(runId, original.canvasRevision, until, body) });
      if (original.projectId !== projectId || original.canvasId !== canvasId ||
          original.snapshot.variables?.find(variable => variable.name === "date")?.value !== date ||
          (until && !original.selected?.includes(until)) || !expectedIntent || original.intent !== expectedIntent) {
        throw mismatch();
      }
      const run = await runs.read(runId);
      return record.phase === "accepted" ? { trigger: record, run } : accept(run);
    }
    if (record && pinned) {
      // No durable run means we cannot distinguish a never-started copy from unfinished staging.
      throw new VideoError("原触发已准备但未找到可核验的运行；已保留记录，请核对原执行，不要重发。", 409);
    }

    // Distinct event IDs for one edition share canvas creation/date initialization.
    // Run admission and the lifetime execution locks remain owned by WorkbenchRuns.
    return projects.locked(`trigger-edition:${projectId}:${canvasId}`, access, async () => {
      return admit(async ({ preflight, start }) => {
        const check = (canvas, until) => preflight(canvasId, runRequest(runId, canvas.revision, until, body),
          { ...canvas, variables: editionVariables(canvas, date) });
        let canvas = await projects.readCanvas(projectId, canvasId, access).catch(absentRecord);
        let until;
        if (canvas) {
          // The public copyRequest cannot attest which source revision produced an old edition.
          if (pinned) throw new VideoError("期次画布已存在，不能证明它来自指定来源版本；请核对原触发和运行记录。", 409);
          if (canvas.copyRequest !== canvasId) throw new VideoError("副本身份已存在。", 409);
          until = boundaryId(canvas, untilSourceNodeId);
          await check(canvas, until);
          await markPrepared();
        } else {
          // Hold the source's normal write lock until its preflighted revision is cloned.
          const copy = await projects.locked(`canvas:${projectId}:${templateId}`, access, async () => {
            const template = await projects.readCanvas(projectId, templateId, access);
            if (pinned && template.revision !== expectedSourceRevision) {
              throw new VideoError("来源画布已更新；请重读后确认 expectedSourceRevision。", 409);
            }
            await check(template, boundaryId(template, untilSourceNodeId));
            await markPrepared(template.revision);
            // A per-call request ID prevents a concurrent ordinary copy from being
            // returned as this copy. It does not prove a clone after a restart.
            return projects.copyCanvas(projectId, { id: canvasId, requestId: pinned ? randomUUID() : canvasId,
              sourceCanvasId: templateId, name: `${date} ${body.label || "工作流"}` }, access);
          });
          canvas = await projects.readCanvas(projectId, canvasId, access);
          if (pinned && (canvas.revision !== copy.revision || canvas.copyRequest !== copy.copyRequest)) {
            throw new VideoError("新一期画布复制后已改动；请核对本次触发，未接受新运行。", 409);
          }
          until = boundaryId(canvas, untilSourceNodeId); // A copy has different node IDs.
        }
        const variables = editionVariables(canvas, date);
        if (variables !== canvas.variables) canvas = await projects.saveCanvas(projectId, canvasId, { ...canvas, variables }, access);
        const request = runRequest(runId, canvas.revision, until, body);
        if (pinned) {
          // Keep only the digest in the trigger ledger. An unrelated direct start
          // with a matching run ID, graph and variables cannot satisfy recovery.
          request.triggerStartNonce = randomUUID();
          const prepared = { ...record, startIntent: hash({ projectId, canvasId, ...request }) };
          access?.beforeMutation();
          await runs.atomic(file, prepared);
          record = prepared;
        }
        return accept(await start(canvasId, request));
      });
    });
  });
}
