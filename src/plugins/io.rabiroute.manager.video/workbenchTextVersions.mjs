import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { checkedFs } from "./requestAccess.mjs";
import { ownedFile } from "./workbenchArtifacts.mjs";
import { isCliNode, supportsAgentReplyArtifact, TEXT_LIMIT_CHARS } from "./workbenchGraph.mjs";
import { VideoError } from "./service.mjs";

const uuid = /^[a-f0-9-]{36}$/;
const digest = /^[a-f0-9]{64}$/;
const recordName = /^(\d{17})-([a-f0-9]{64})\.json$/;
const legacyCursor = /^legacy-(start|[a-f0-9-]{36})(?:\.(\d+))?$/;
const runIdAlphabet = "0123456789abcdef-";
const runIdHexLength = 37;
const maxTextBytes = TEXT_LIMIT_CHARS * 4 + 3;
export const editableArtifactExtensions = new Set([".txt", ".md", ".json", ".jsonl", ".ndjson", ".csv", ".tsv", ".log", ".srt", ".vtt"]);
export const versionDigest = bytes => createHash("sha256").update(bytes).digest("hex");
export function generatedVersionId(run, attempt, artifact) {
  // Keep the run locatable without a history scan, including old IDs accepted by the UUID validator.
  const runPart = [...run.id].reduce((value, character) => value * 17n + BigInt(runIdAlphabet.indexOf(character)), 0n);
  const receipt = versionDigest(JSON.stringify([attempt.id, artifact?.artifactId ?? artifact?.key ?? null, artifact?.path ?? null]));
  return runPart.toString(16).padStart(runIdHexLength, "0") + receipt.slice(runIdHexLength);
}
function runIdFromVersion(id) {
  let value = BigInt(`0x${id.slice(0, runIdHexLength)}`);
  let runId = "";
  for (let index = 0; index < 36; index++) {
    runId = runIdAlphabet[Number(value % 17n)] + runId;
    value /= 17n;
  }
  return value === 0n ? runId : undefined;
}
const absent = error => { if (error.code !== "ENOENT") throw error; };

export function decodeVersionText(bytes) {
  if (!bytes || bytes.length > maxTextBytes) return undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") || text.length > TEXT_LIMIT_CHARS ? undefined : text;
  } catch { return undefined; }
}

export async function readVersionBytes(root, relative, expected, access) {
  if (!Number.isSafeInteger(expected?.bytes) || expected.bytes < 0 || expected.bytes > maxTextBytes || !digest.test(expected.sha256)) return undefined;
  access?.assert();
  const file = await ownedFile(root, relative).catch(absent);
  if (!file) return undefined;
  const handle = await checkedFs(access).open(file, "r").catch(absent);
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== expected.bytes) return undefined;
    const bytes = Buffer.alloc(expected.bytes + 1);
    let length = 0;
    while (length < bytes.length) {
      access?.assert();
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const result = bytes.subarray(0, length);
    access?.assert();
    return length === expected.bytes && versionDigest(result) === expected.sha256 ? result : undefined;
  } finally { await handle.close(); }
}

export function recoverVersionText(text, artifact) {
  if (typeof text !== "string" || text.length > TEXT_LIMIT_CHARS) return undefined;
  const lf = text.replace(/\r\n/g, "\n");
  const candidates = new Set([text, lf, lf.endsWith("\n") ? lf : lf + "\n"]);
  for (const candidate of [...candidates]) candidates.add(candidate.replace(/\n/g, "\r\n"));
  for (const candidate of candidates) for (const prefix of ["", "\ufeff"]) {
    const bytes = Buffer.from(prefix + candidate);
    if (bytes.length === artifact.bytes && versionDigest(bytes) === artifact.sha256) return bytes;
  }
  return undefined;
}

export const compactVersionTime = at => at.replace(/\D/g, "");
const directoryPart = scope => {
  if (!uuid.test(scope.projectId) || !uuid.test(scope.canvasId) || typeof scope.nodeId !== "string" || !scope.nodeId || scope.nodeId.length > 200) {
    throw new Error("文字历史范围无效。");
  }
  return ["text-versions", scope.projectId, scope.canvasId, versionDigest(scope.nodeId)].join("/");
};
const manifestName = version => `${compactVersionTime(version.at)}-${version.id}.json`;
export function publicTextVersion(row) {
  const { id, file, revision, at, source, available, key, preview } = row;
  return { id, file, revision, at, source, available, ...(typeof key === "string" ? { key } : {}),
    ...(preview === true ? { preview: true } : {}) };
}

export const isPlainTextNode = node => node?.kind === "agent" && node.config.textOutput === true && !node.requirements?.length;

function generatedVersion(run, attempt, artifact) {
  return {
    projectId: run.projectId, canvasId: run.canvasId, nodeId: attempt.nodeId,
    id: generatedVersionId(run, attempt, artifact), source: "generated",
    file: artifact ? path.basename(artifact.path) : "正文.txt", key: artifact?.key,
    at: attempt.finishedAt ?? attempt.startedAt ?? run.createdAt,
  };
}

export function legacyEditVersionId(run, artifact, revision) {
  return generatedVersionId(run, { id: `edit:${artifact.artifactId}` }, { artifactId: revision, path: artifact.path });
}

function textArtifacts(attempt) {
  return (attempt.artifacts ?? []).filter(artifact =>
    editableArtifactExtensions.has(path.extname(artifact.path).toLowerCase()) &&
    !attempt.validation?.some(row => row.key === artifact.key && row.passed === false));
}

const completedProduct = attempt => attempt?.state === "succeeded" && !attempt.reusedFromAttemptId;
const cliVersion = (run, attempt) => ({
  ...generatedVersion(run, attempt), key: "cli-result", file: "执行结果.txt",
});
const cliVersionBytes = (owner, run, attempt, access) => {
  const { root, relative } = owner.nodeResultLocation(run.id, attempt.id);
  return readVersionBytes(root, relative, attempt.cliResultFile, access);
};
const legacyVersionBytes = async (owner, run, attempt, artifact, access) =>
  recoverVersionText(attempt.outputText, artifact) ??
  await readArtifactVersionBytes(owner, run, artifact, access);

async function readArtifactVersionBytes(owner, run, artifact, access) {
  const root = artifact.root === "workbenchRunEvidence" ? owner.root : run.binding.roots[artifact.root];
  if (!root) return undefined;
  return readVersionBytes(root, artifact.path, artifact, access).catch(error => {
    access?.assert();
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR" && error.code !== "EACCES" &&
        error.code !== "EPERM" && error.message !== "文件越出绑定根。") throw error;
  });
}

async function readLegacyEdits(owner, scope, run, attempt, artifact, access, signal, selectedId) {
  if (!owner.root || !uuid.test(artifact.artifactId)) return [];
  const relative = `artifact-edits/${artifact.artifactId}`;
  const dir = await ownedFile(owner.root, relative).catch(absent);
  if (!dir) return [];
  const authorized = checkedFs(access);
  const rows = [];
  for (const name of await authorized.readdir(dir)) {
    signal?.throwIfAborted();
    const revision = name.slice(0, -5);
    if (!name.endsWith(".json") || !digest.test(revision)) continue;
    const id = legacyEditVersionId(run, artifact, revision);
    if (selectedId && selectedId !== id) continue;
    const file = await ownedFile(owner.root, `${relative}/${name}`).catch(absent);
    if (!file) continue;
    const info = await authorized.stat(file).catch(absent);
    if (!info?.isFile() || info.size > 16384) continue;
    const raw = await authorized.readFile(file, "utf8").catch(absent);
    if (!raw) continue;
    let receipt;
    try { receipt = JSON.parse(raw); } catch { continue; }
    const edit = receipt?.legacyEdit ?? (receipt?.textVersion ? undefined : receipt);
    const date = typeof edit?.editedAt === "string" ? new Date(edit.editedAt) : undefined;
    if (!date || !Number.isFinite(date.getTime()) || !Number.isSafeInteger(edit.bytes) ||
        edit.bytes < 0 || edit.bytes > maxTextBytes || !digest.test(edit.previous)) continue;
    const evidence = { ...artifact, sha256: revision, bytes: edit.bytes };
    const version = { ...scope, id, source: "edited", revision, at: date.toISOString(),
      key: artifact.key, file: path.basename(artifact.path) };
    rows.push({ version, bytes: async () => await owner.textVersions.readBody(scope, revision, edit.bytes, access) ??
      await legacyVersionBytes(owner, run, attempt, evidence, access) });
  }
  return rows;
}

export async function archiveGeneratedTextVersions(owner, run, node, attempt) {
  if (!owner.textVersions || node.config.manualContent) return;
  if (completedProduct(attempt)) {
    for (const artifact of textArtifacts(attempt)) {
      const bytes = await legacyVersionBytes(owner, run, attempt, artifact);
      if (decodeVersionText(bytes) !== undefined) await owner.textVersions.record(generatedVersion(run, attempt, artifact), bytes);
    }
    if (attempt.textResultFile && typeof attempt.outputText === "string") {
      const bytes = recoverVersionText(attempt.outputText, attempt.textResultFile);
      if (bytes) await owner.textVersions.record(generatedVersion(run, attempt), bytes);
    }
  }
  if (isCliNode(node) && attempt.cliResultFile && !attempt.reusedFromAttemptId) {
    const bytes = await cliVersionBytes(owner, run, attempt);
    if (decodeVersionText(bytes) !== undefined) await owner.textVersions.record(cliVersion(run, attempt), bytes);
  }
}

async function readLegacyRunVersions(owner, scope, runId, access, signal, selectedId) {
  signal?.throwIfAborted();
  access?.assert();
  const run = await owner.readRecord(runId).catch(error => {
    if (error.status !== 404 && error.status !== 409) throw error;
  });
  if (run?.projectId !== scope.projectId || run.canvasId !== scope.canvasId) return [];
  const attempt = run.attempts[scope.nodeId];
  const node = run.snapshot.graph.nodes.find(node => node.id === scope.nodeId);
  if (!node || !attempt || node.config.manualContent) return [];
  const completed = completedProduct(attempt);
  const artifacts = completed ? textArtifacts(attempt) : [];
  const versions = artifacts.map(artifact => ({
    version: { ...generatedVersion(run, attempt, artifact), revision: artifact.sha256 },
    bytes: async () => await owner.textVersions.readBody(scope, artifact.sha256, artifact.bytes, access) ??
      await legacyVersionBytes(owner, run, attempt, artifact, access),
  }));
  for (const artifact of artifacts) {
    for (const row of await readLegacyEdits(owner, scope, run, attempt, artifact, access, signal, selectedId)) versions.push(row);
  }
  if (completed && isPlainTextNode(node) && typeof attempt.outputText === "string" && !artifacts.length) {
    const bytes = Buffer.from(attempt.outputText);
    const version = { ...generatedVersion(run, attempt), revision: versionDigest(bytes) };
    versions.push({ version, bytes: () => bytes });
  }
  if (isCliNode(node) && attempt.cliResultFile && !attempt.reusedFromAttemptId) {
    versions.push({
      version: { ...cliVersion(run, attempt), revision: attempt.cliResultFile.sha256 },
      bytes: () => cliVersionBytes(owner, run, attempt, access),
    });
  }
  return versions;
}

async function listLegacyVersions(owner, scope, before, access, signal, includeReadOnly) {
  const limit = 25;
  const start = before[1], offset = Number(before[2] ?? 0);
  if (!Number.isSafeInteger(offset)) throw new VideoError("文字版本分页无效。", 400);
  const page = await owner.listTextVersionRuns(scope.projectId, scope.canvasId, start === "start" ? undefined : start, includeReadOnly);
  const seen = await owner.textVersions.ids(scope, access);
  const entries = [];
  for (const summary of page.runs) entries.push(...await readLegacyRunVersions(owner, scope, summary.id, access, signal));
  const recent = entries.sort((left, right) => manifestName(right.version).localeCompare(manifestName(left.version)));
  const versions = [];
  for (const { version, bytes } of recent.slice(offset, offset + limit)) {
    signal?.throwIfAborted();
    if (seen.has(version.id)) continue;
    versions.push(publicTextVersion({ ...version, available: decodeVersionText(await bytes()) !== undefined }));
  }
  access?.assert();
  const nextCursor = offset + limit < recent.length ? `legacy-${start}.${offset + limit}` :
    page.nextCursor ? `legacy-${page.nextCursor}` : undefined;
  return { versions, ...(nextCursor ? { nextCursor } : {}) };
}

export async function readNodeTextVersion(owner, scope, id, access, signal, { allowPreview = false } = {}) {
  if (!digest.test(id)) throw new VideoError("文字版本无效。", 400);
  const stored = await owner.textVersions.read(scope, id, access);
  const runId = !stored || (allowPreview && stored.version.source === "generated" && stored.text === undefined)
    ? runIdFromVersion(id) : undefined;
  const legacy = runId ? (await readLegacyRunVersions(owner, scope, runId, access, signal, id)).find(row => row.version.id === id) : undefined;
  if (!stored && !legacy) throw new VideoError("节点文字版本不存在。", 404);
  let bytes = stored ? stored.bytes : await legacy.bytes();
  let preview = false;
  if (stored && legacy && stored.text === undefined && legacy.version.revision === stored.version.revision &&
      legacy.version.key === stored.version.key && legacy.version.file === stored.version.file) {
    const candidate = await legacy.bytes();
    if (candidate?.length === stored.version.bytes && versionDigest(candidate) === stored.version.revision) {
      bytes = candidate;
      preview = true;
    }
  }
  const text = decodeVersionText(bytes);
  if (text === undefined) throw new VideoError("此版本的原内容已不可取回。", 410);
  signal?.throwIfAborted();
  access?.assert();
  return { bytes, text, version: publicTextVersion({ ...(stored?.version ?? legacy.version), available: !preview, preview }) };
}

export async function queryNodeTextVersions(owner, projectId, canvasId, query, access, signal) {
  const nodeId = query?.node;
  if (typeof nodeId !== "string" || !nodeId || nodeId.length > 200) throw new VideoError("节点无效。", 400);
  const scope = { projectId, canvasId, nodeId };
  const canvas = await owner.projects.readCanvas(projectId, canvasId, access);
  const node = canvas.graph.nodes.find(node => node.id === nodeId);
  if (!node) throw new VideoError("节点不属于此画布。", 404);
  const includeReadOnly = node.kind === "resource" || isCliNode(node) || supportsAgentReplyArtifact(node);
  signal?.throwIfAborted();
  if (query.version !== undefined) {
    // Older Web clients and the write-side restore path keep the original archive-only behavior.
    const { text, version } = await readNodeTextVersion(owner, scope, query.version, access, signal,
      { allowPreview: query.preview === "1" });
    return { text, version };
  }
  const cursor = query.cursor;
  const legacy = legacyCursor.exec(cursor);
  if (legacy) return listLegacyVersions(owner, scope, legacy, access, signal, includeReadOnly);
  if (cursor !== undefined && !recordName.test(cursor)) throw new VideoError("文字版本分页无效。", 400);
  const limit = 25;
  const rows = await owner.textVersions.list(scope, { before: cursor, limit: limit + 1 }, access);
  if (!rows.length) return listLegacyVersions(owner, scope, legacyCursor.exec("legacy-start"), access, signal, includeReadOnly);
  const versions = rows.slice(0, limit).map(publicTextVersion);
  const nextCursor = rows.length > limit ? manifestName(versions.at(-1)) :
    (await owner.listTextVersionRuns(scope.projectId, scope.canvasId, undefined, includeReadOnly)).runs.length ? "legacy-start" : undefined;
  access?.assert();
  return { versions, ...(nextCursor ? { nextCursor } : {}) };
}

export async function prepareManualTextVersions(store, projectId, previous, canvas, access) {
  const oldNodes = new Map(previous.graph.nodes.map(node => [node.id, node]));
  const prepared = [];
  for (const node of canvas.graph.nodes) {
    const old = oldNodes.get(node.id);
    if (!isPlainTextNode(node) || typeof node.config.text !== "string") continue;
    const activatedStoredText = node.textPreview?.manual === true && node.textPreview.text === node.config.text &&
      node.textPreview.attemptId !== old?.textPreview?.attemptId;
    if (node.config.text === old?.config.text && !activatedStoredText) continue;
    const syncedGeneration = node.textPreview?.attemptId && !node.textPreview.manual &&
      node.textPreview.attemptId !== old?.textPreview?.attemptId && node.textPreview.text === node.config.text;
    if (syncedGeneration) continue;
    const spec = { projectId, canvasId: canvas.id, nodeId: node.id, source: "edited", file: "正文.txt" };
    const previousText = old?.config.text;
    if (isPlainTextNode(old) && typeof previousText === "string" &&
        decodeVersionText(Buffer.from(previousText)) !== undefined && (!old.textPreview?.attemptId || old.textPreview.manual)) {
      const id = old.textPreview?.attemptId;
      const prior = id && digest.test(id) ? { id } : { event: ["legacy-canvas", previous.revision] };
      await store.record({ ...spec, ...prior, at: old.textPreview?.at ?? previous.updatedAt }, Buffer.from(previousText), access);
    }
    const event = ["canvas", canvas.revision];
    const row = await store.prepare({ ...spec, at: canvas.updatedAt, event }, Buffer.from(node.config.text), access);
    node.textPreview = { attemptId: row.id, text: node.config.text, manual: true, at: row.at };
    prepared.push(row);
  }
  return prepared;
}

/** Immutable bodies are content-addressed. Listing touches only a bounded page of metadata. */
export class WorkbenchTextVersions {
  constructor(root) { this.root = path.resolve(root); }
  async prepare(spec, body, access) {
    const relative = directoryPart(spec);
    if (!["generated", "edited"].includes(spec.source) || typeof spec.file !== "string" ||
        !spec.file || spec.file.length > 512 || decodeVersionText(body) === undefined) throw new Error("文字历史记录无效。");
    const at = new Date(spec.at).toISOString();
    const id = spec.id ?? versionDigest(JSON.stringify([spec.source, spec.event]));
    if (!digest.test(id)) throw new Error("文字历史版本无效。");
    const revision = versionDigest(body);
    const row = { projectId: spec.projectId, canvasId: spec.canvasId, nodeId: spec.nodeId, id, at, source: spec.source,
      file: spec.file, ...(typeof spec.key === "string" ? { key: spec.key } : {}), revision, bytes: body.length, available: true };
    const bodyPath = `${relative}/bodies/${revision}.txt`;
    // A repeated digest keeps its original immutable bytes and avoids rewriting the shared blob.
    if (!(await readVersionBytes(this.root, bodyPath, { sha256: revision, bytes: body.length }, access))) {
      await this.atomic(bodyPath, body, access);
    }
    return row;
  }
  async record(spec, body, access) {
    const row = await this.prepare(spec, body, access);
    return this.commit(row, access);
  }
  async commit(row, access) {
    const relative = directoryPart(row);
    if (!recordName.test(manifestName(row)) || !digest.test(row.revision)) throw new Error("文字历史记录无效。");
    const existing = (await this.names(row, access)).find(name => name.endsWith(`-${row.id}.json`));
    if (existing) return this.readManifest(row, existing, access);
    await this.atomic(`${relative}/records/${manifestName(row)}`, JSON.stringify(row), access);
    return row;
  }
  async names(scope, access) {
    const relative = `${directoryPart(scope)}/records`;
    const dir = await ownedFile(this.root, relative).catch(absent);
    if (!dir) return [];
    return (await checkedFs(access).readdir(dir)).filter(name => recordName.test(name));
  }
  async ids(scope, access) {
    return new Set((await this.names(scope, access)).map(name => recordName.exec(name)[2]));
  }
  async readManifest(scope, name, access) {
    const relative = `${directoryPart(scope)}/records/${name}`;
    const file = await ownedFile(this.root, relative).catch(absent);
    if (!file) return undefined;
    const authorized = checkedFs(access);
    if ((await authorized.stat(file)).size > 16384) throw new Error("文字历史索引记录超出上限。");
    const row = JSON.parse(await authorized.readFile(file, "utf8"));
    if (row.projectId !== scope.projectId || row.canvasId !== scope.canvasId || row.nodeId !== scope.nodeId ||
        manifestName(row) !== name || !digest.test(row.revision)) throw new Error("文字历史索引与所属节点不符。");
    return row;
  }
  async list(scope, { before, limit = 25 } = {}, access) {
    const names = (await this.names(scope, access)).sort().reverse();
    const selected = names.filter(name => !before || name < before).slice(0, limit);
    return (await Promise.all(selected.map(name => this.readManifest(scope, name, access)))).filter(Boolean);
  }
  async read(scope, id, access) {
    if (!digest.test(id)) return undefined;
    const name = (await this.names(scope, access)).find(name => name.endsWith(`-${id}.json`));
    if (!name) return undefined;
    const version = await this.readManifest(scope, name, access);
    if (!version) return undefined;
    const bytes = await this.readBody(scope, version.revision, version.bytes, access);
    return { version, text: decodeVersionText(bytes), bytes };
  }
  async readBody(scope, revision, bytes, access) {
    if (!digest.test(revision)) return undefined;
    return readVersionBytes(this.root, this.bodyPath(scope, revision), { sha256: revision, bytes }, access);
  }
  bodyPath(scope, revision) {
    if (!digest.test(revision)) throw new Error("文字历史版本无效。");
    return `${directoryPart(scope)}/bodies/${revision}.txt`;
  }
  async atomic(relative, data, access) {
    const authorized = checkedFs(access);
    const file = path.join(this.root, relative);
    const parent = path.dirname(file);
    const base = await authorized.realpath(this.root).catch(absent) ?? await this.initializeRoot(authorized);
    for (let ancestor = parent; ancestor !== this.root; ancestor = path.dirname(ancestor)) {
      const existing = await authorized.realpath(ancestor).catch(absent);
      if (!existing) continue;
      const relation = path.relative(base, existing);
      if (relation === ".." || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) throw new Error("文字历史目录越出绑定根。");
      break;
    }
    await authorized.mkdir(parent, { recursive: true });
    const target = await ownedFile(this.root, relative.split("/").slice(0, -1).join("/"));
    const destination = path.join(target, path.basename(file));
    const temp = `${destination}.${randomUUID()}.tmp`;
    try {
      await authorized.writeFile(temp, data, { flag: "wx" });
      for (let attempt = 0; ; attempt++) {
        try { await authorized.rename(temp, destination); break; }
        catch (error) {
          if (attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
          await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
        }
      }
    } finally { await fs.unlink(temp).catch(absent); }
  }
  async initializeRoot(authorized) {
    // The runtime root is host-owned configuration. All row paths start below it.
    await authorized.mkdir(this.root, { recursive: true });
    return authorized.realpath(this.root);
  }
}
