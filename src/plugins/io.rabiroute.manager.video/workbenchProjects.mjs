import path from "node:path";
import rawFs from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { checkedFs } from "./requestAccess.mjs";
import { VideoError } from "./service.mjs";
import { validateCanvas, cloneGraph, remapCanvasOutputs, relativeMaterialPath, externalDependencies, workbenchPreviewMime, isSpeechStep, producesWorkbenchText } from "./workbenchGraph.mjs";
import { openMedia } from "./media.mjs";
import { importWorkbench,exportLinear } from "./workbenchImport.mjs";
import {projectRules} from "./contracts.mjs";
import { WorkbenchCanvasIndex } from "./workbenchCanvasIndex.mjs";
import { canvasGraphThumbnail } from "./workbenchThumbnail.mjs";
import { mergeCanvasEdits, sameCanvasValue } from "./workbenchCanvasMerge.mjs";
import { prepareManualTextVersions, WorkbenchTextVersions } from "./workbenchTextVersions.mjs";

const uuid = /^[a-f0-9-]{36}$/;
const digest = value => createHash("sha256").update(value).digest("hex");
const now = () => new Date().toISOString();
const absent = error => { if (error.code === "ENOENT") return undefined; throw error; };
const isVisibleResource = row => (row.isFile() || row.isDirectory()) &&
  !row.name.startsWith(".") && !["project.json", "canvas.json"].includes(row.name);
const isSummary = row => row && uuid.test(row.id) && typeof row.updatedAt === "string" && typeof row.name === "string";
const pools = new Map();
function pool(root) { if (!pools.has(root)) pools.set(root, { queues: new Map(), indexBuilds: new Map() }); return pools.get(root); }

/** v1 and v2 share this owner, authority checks and publication primitives. */
// Keep only media IDs in the summary index, never draft text, URLs, or media bytes.
export function previewFromItems(items) {
  if (!Array.isArray(items)) return undefined;
  for (const item of items) {
    if (['image', 'video'].includes(item?.asset?.kind) && uuid.test(item.asset.id || '')) {
      return { kind: item.asset.kind, assetId: item.asset.id, cardId: item.id };
    }
    if (typeof item?.jobId === 'string' && uuid.test(item.jobId)) return { jobId: item.jobId, cardId: item.id };
  }
}

export class WorkbenchProjects {
  constructor(runtime, definition) {
    this.runtime = runtime; this.definition = definition; this.legacyRoot=path.join(runtime.stateRoot,"projects");this.root = runtime.workbenchProjectsRoot || this.legacyRoot;
    this.pool = pool(this.root);
    this.canvasIndex = new WorkbenchCanvasIndex(runtime.stateRoot, this.root);
    this.canonicalRoots=new Map();
    this.textVersions = runtime.workbenchRuntimeRoot ? new WorkbenchTextVersions(runtime.workbenchRuntimeRoot) : undefined;
  }
  id(id) { if (typeof id !== "string" || !uuid.test(id)) throw new VideoError("项目或画布不存在。", 404); return id; }
  projectDirectory(id) { return path.join(this.root, this.id(id)); }
  canvasDirectory(projectId, canvasId) { return path.join(this.projectDirectory(projectId), "canvases", this.id(canvasId)); }
  async projectResourceDirectory(id, access) {
    const fs = checkedFs(access);
    const directory = this.projectDirectory(id);
    if (!(await fs.lstat(directory)).isDirectory()) throw new VideoError("项目目录不可用。", 403);
    return directory;
  }
  async listProjectResources(id, relative, access, checkEmpty = false) {
    await this.readProject(id, access);
    const fs = checkedFs(access);
    const root = await fs.realpath(await this.projectResourceDirectory(id, access));
    let directory = root;
    if (relative) {
      try { relativeMaterialPath(relative); }
      catch (error) { throw new VideoError(error.message, 400); }
      directory = await fs.realpath(path.join(root, relative)).catch(absent);
      if (!directory) throw new VideoError("资源目录不存在。", 404);
      if (!this.within(root, directory)) throw new VideoError("资源目录越出项目。", 403);
    }
    const missingDirectory = error => {
      if (error.code === "ENOTDIR" || error.code === "ENOENT") throw new VideoError("资源目录不存在。", 404);
      throw error;
    };
    if (checkEmpty) {
      const entries = await fs.opendir(directory).catch(missingDirectory);
      try {
        for (;;) {
          access?.assert();
          const entry = await entries.read();
          access?.assert();
          if (!entry) return { empty: true };
          if (isVisibleResource(entry)) return { empty: false };
        }
      } finally { await entries.close(); }
    }
    const rows = await fs.readdir(directory, { withFileTypes: true }).catch(missingDirectory);
    return { entries: rows.filter(isVisibleResource)
      .map(row => ({ name: row.name, path: relative ? `${relative}/${row.name}` : row.name, directory: row.isDirectory() }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, "zh-Hans", { numeric: true })) };
  }
  async projectResourceContent(id, relative, request, access, signal) {
    await this.readProject(id, access);
    try { relativeMaterialPath(relative); }
    catch (error) { throw new VideoError(error.message, 400); }
    const fs = checkedFs(access);
    const root = await fs.realpath(await this.projectResourceDirectory(id, access));
    const file = await fs.realpath(path.join(root, relative)).catch(absent);
    if (!file) throw new VideoError("项目资源不存在。", 404);
    if (!this.within(root, file)) throw new VideoError("资源路径越出项目。", 403);
    if (!(await fs.stat(file)).isFile()) throw new VideoError("项目资源必须是文件。", 400);
    const mime = workbenchPreviewMime(relative);
    return openMedia(request, file, mime ?? "application/octet-stream", path.basename(relative), access, { signal, attachment: !mime });
  }
  async uploadProjectResource(id, name, relative, request, access, signal) {
    if (this.runtime.readOnly) throw new VideoError("项目资源当前只读。", 423);
    if (typeof name !== "string" || !name || name.length > 180 || /^[.]|[. ]$|[\\/:*?"<>|\x00-\x1f]/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) throw new VideoError("资源文件名无效。", 400);
    const maxBytes = 64 * 1024 ** 2;
    if (Number(request.headers["content-length"]) > maxBytes) throw new VideoError("单个资源文件最多 64 MB。", 413);
    await this.readProject(id, access);
    const fs = checkedFs(access);
    const root = await fs.realpath(await this.projectResourceDirectory(id, access));
    const directory = relative || "resources";
    try { relativeMaterialPath(directory); }
    catch (error) { throw new VideoError(error.message, 400); }
    const target = path.join(root, directory);
    if (directory === "resources") await fs.mkdir(target, { recursive: true });
    if (!(await fs.lstat(target).catch(absent))?.isDirectory()) throw new VideoError("目标资源目录不可用。", 404);
    const folder = await fs.realpath(target);
    if (!this.within(root, folder)) throw new VideoError("资源目录越出项目。", 403);
    const temporary = path.join(folder, `.upload-${randomUUID()}`);
    try {
      const handle = await fs.open(temporary, "wx");
      let bytes = 0;
      const timer = setTimeout(() => request.destroy(), 120000);
      timer.unref();
      try {
        for await (const chunk of request) {
          signal.throwIfAborted();
          bytes += chunk.length;
          if (bytes > maxBytes) throw new VideoError("单个资源文件最多 64 MB。", 413);
          access?.beforeMutation();
          await handle.writeFile(chunk);
        }
      } finally { clearTimeout(timer); await handle.close(); }
      signal.throwIfAborted();
      return await this.locked(`project:${id}`, access, async () => {
        const extension = path.extname(name), stem = path.basename(name, extension);
        let filename = name;
        for (let index = 2; await fs.lstat(path.join(folder, filename)).catch(absent); index++)
          filename = `${stem} (${index})${extension}`;
        signal.throwIfAborted();
        await fs.rename(temporary, path.join(folder, filename));
        return { name: filename, path: `${directory}/${filename}`, directory: false };
      });
    } finally { await rawFs.unlink(temporary).catch(absent); }
  }
  within(root,file){const relative=path.relative(root,file);return relative===""||relative!==".."&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative);}
  async canonical(root,access){if(!this.canonicalRoots.has(root))this.canonicalRoots.set(root,await checkedFs(access).realpath(root));return this.canonicalRoots.get(root);}
  async json(file, access, previewCache, projectPreview) {
    const fs=checkedFs(access),stat=await fs.lstat(file, { bigint: Boolean(previewCache) });if(stat.isSymbolicLink())throw new VideoError("记录不能通过链接读取。",403);
    const real=await fs.realpath(file);let owned=false;
    for(const root of new Set([this.root,this.legacyRoot])){const canonical=await this.canonical(root,access).catch(absent);if(canonical&&this.within(canonical,real)){owned=true;break;}}
    if(!owned)throw new VideoError("记录路径越出存储根。",403);
    if (!previewCache) return JSON.parse(await fs.readFile(real, "utf8"));
    // Catalog previews share the ordinary path checks and use the file identity
    // and change times to notice edits from another process or a shared root.
    const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const cached = previewCache.get(real);
    if (cached?.stamp === stamp) return structuredClone(cached.value);
    const record = JSON.parse(await fs.readFile(real, "utf8"));
    const value = projectPreview ? projectPreview(record) : record;
    previewCache.delete(real);
    previewCache.set(real, { stamp, value: structuredClone(value) });
    if (previewCache.size > 512) previewCache.delete(previewCache.keys().next().value);
    return value;
  }
  async safeParent(file,access){
    const fs=checkedFs(access),root=[...new Set([this.root,this.legacyRoot])].sort((a,b)=>b.length-a.length).find(root=>this.within(root,file));
    if(!root)throw new VideoError("写入路径越出存储根。",403);
    await fs.mkdir(root,{recursive:true});const canonical=await this.canonical(root,access);
    let ancestor=path.dirname(file);while(!await fs.lstat(ancestor).catch(absent)){const parent=path.dirname(ancestor);if(parent===ancestor)throw new VideoError("存储根不可用。",409);ancestor=parent;}
    if(!this.within(canonical,await fs.realpath(ancestor)))throw new VideoError("写入目录通过链接越出存储根。",403);
  }
  async atomic(file, value, access) {
    const fs = checkedFs(access), temporary = `${file}.${randomUUID()}.tmp`;
    await this.safeParent(file,access);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(temporary, JSON.stringify(value), { flag: "wx" });
    // §9-6: on an SMB share a rename over a file another writer is replacing can
    // come back EPERM/EACCES/EBUSY. Retry a few times, then fail loudly instead of
    // leaving a half-written canvas: the temp file is removed on the way out.
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, file); return; }
      catch (error) {
        const transient = error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY";
        if (!transient || attempt >= 4) {
          await fs.unlink(temporary).catch(() => {});
          throw new Error(`画布目录无法原子替换文件（${error.code || error.message}）。若项目根位于网络盘，请确认该共享支持原子重命名，否则请改到本机目录。`);
        }
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  }
  async locked(key, access, operation) {
    access?.assert();
    if (this.runtime.readOnly) throw new VideoError("当前服务只读，无法保存项目。", 423);
    const previous = this.pool.queues.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(async () => {
      const fs = checkedFs(access), lock = path.join(this.root, ".locks", digest(key));
      await this.safeParent(lock,access);
      await fs.mkdir(path.dirname(lock), { recursive: true });
      try { await fs.mkdir(lock); }
      catch (error) { if (error.code === "EEXIST") throw new VideoError("此记录正由另一存储拥有者修改；请稍后重读。未确认退出的锁不会自动移除。", 409); throw error; }
      try { access?.assert(); return await operation(); }
      finally { await rawFs.rmdir(lock); }
    });
    this.pool.queues.set(key, result);
    try { return await result; } finally { if (this.pool.queues.get(key) === result) this.pool.queues.delete(key); }
  }
  async modern(id, access, previewCache) { return this.json(path.join(this.projectDirectory(id), "project.json"), access, previewCache).catch(absent); }
  async readProject(id, access, allowPrepared=false) {
    return this.validateProject(await this.modern(id, access), id, allowPrepared);
  }
  validateProject(record, id, allowPrepared=false) {
    if (!record) throw new VideoError("项目尚未迁移，请从旧媒体页面显式迁移。", 409);
    if (record.version !== 2 || record.id !== id || !Number.isSafeInteger(record.revision) || record.revision<0 || typeof record.title!=="string" || typeof record.updatedAt!=="string" || !uuid.test(record.defaultCanvasId)) throw new VideoError("项目元数据损坏。", 409);
    if(!allowPrepared&&record.migration?.phase==="prepared")throw new VideoError("原迁移尚未提交，请从项目列表恢复迁移。",409);
    return record;
  }
  async readCanvas(projectId, canvasId, access) {
    await this.readProject(projectId, access);
    const record = await this.json(path.join(this.canvasDirectory(projectId, canvasId), "canvas.json"), access).catch(absent);
    if (!record) throw new VideoError("画布不存在，请返回画布列表。", 404);
    if (record.id !== canvasId || !Number.isSafeInteger(record.revision)) throw new VideoError("画布记录损坏。", 409);
    const notes = record.graph.nodes.filter(node => node.kind === "asset" && node.config?.legacyCardId && node.config.mediaKind === "text");
    if (notes.length && record.mediaEditor?.path) {
      const media = await this.json(await this.material(projectId,canvasId,record.mediaEditor.path,access),access);
      const byId = new Map(media.items.map(item => [item.id,item]));
      const aliases = new Map();
      for (const node of notes) {
        const item = byId.get(node.config.legacyCardId);
        if (item?.kind !== "text") continue;
        const {legacyCardId, ...config} = node.config;
        node.kind = "agent";
        node.config = {...config,textOutput:true,textPrompt:"",text:item.text ?? "",noteSourceId:legacyCardId};
        aliases.set(legacyCardId,node.id);
      }
      if (record.mediaLinks) record.mediaLinks = record.mediaLinks.map(link => ({from:aliases.get(link.from) ?? link.from,to:aliases.get(link.to) ?? link.to}));
    }
    try { validateCanvas(record, this.definition); } catch (error) { throw new VideoError(error.message, 409); }
    return {...record,externalDependencies:externalDependencies(record)};
  }
  summary(record) { return { id: record.id, name: record.name, revision: record.revision, updatedAt: record.updatedAt, nodeCount: record.graph.nodes.length, mediaEditor: Boolean(record.mediaEditor),
      preview: record.graph.nodes.some(node => node.config?.legacyCardId === record.preview?.cardId) ? record.preview : undefined }; }
  summaryDirectory(projectId) {
    return path.join(this.projectDirectory(projectId), ".canvas-index");
  }
  async readCanvasSummary(projectId, canvasId, access, previewCache) {
    const id = this.id(canvasId);
    const summaryPath = path.join(this.summaryDirectory(projectId), `${id}.json`);
    const [pending, summary] = await Promise.allSettled([
      this.json(path.join(this.pendingSummaryDirectory(projectId), `${id}.json`), access).catch(absent),
      this.json(summaryPath, access, previewCache).catch(absent),
    ]);
    if (pending.status === "rejected") throw pending.reason;
    if (pending.value) {
      const canvas = await this.json(path.join(this.canvasDirectory(projectId, id), "canvas.json"), access).catch(absent);
      if (canvas?.id === id) return this.summary(canvas);
    }
    if (summary.status === "rejected") throw summary.reason;
    return summary.value;
  }
  thumbnailFile(projectId, canvasId) {
    return path.join(this.projectDirectory(projectId), ".canvas-thumbnails", `${this.id(canvasId)}.json`);
  }
  thumbnail(canvas) {
    return { revision: canvas.revision, thumbnail: canvasGraphThumbnail(canvas) ?? null };
  }
  async readCanvasThumbnail(projectId, canvasId, requestedRevision, access) {
    const revision = Number(requestedRevision);
    if (!/^\d+$/.test(requestedRevision) || !Number.isSafeInteger(revision)) throw new VideoError("画布预览版本无效。", 400);
    await this.readProject(projectId, access);
    const cached = await this.json(this.thumbnailFile(projectId, canvasId), access).catch(absent);
    if (cached?.revision === revision) return cached;
    return this.thumbnail(await this.readCanvas(projectId, canvasId, access));
  }
  async summaryStamp(projectId, access) {
    const stat = await checkedFs(access).stat(this.summaryDirectory(projectId), { bigint: true }).catch(absent);
    return stat ? `${stat.mtimeNs}:${stat.ctimeNs}` : "missing";
  }
  summaryHistoryFile(projectId) {
    return path.join(this.projectDirectory(projectId), ".canvas-index-history.json");
  }
  async summaryHistory(projectId, access) {
    const history = await this.json(this.summaryHistoryFile(projectId), access).catch(error => {
      if (error instanceof SyntaxError) return undefined;
      return absent(error);
    });
    return history?.version === 1 && Array.isArray(history.changes) ? history.changes : [];
  }
  async recordSummaryChange(projectId, previous, stamp, row, access) {
    const history = await this.summaryHistory(projectId, access);
    const changes = history.at(-1)?.stamp === previous ? history.slice(-63) : [];
    changes.push({ previous, stamp, row });
    await this.atomic(this.summaryHistoryFile(projectId), { version: 1, changes }, access);
  }
  async indexEntry(projectId, canvas, access) {
    const row = this.summary(canvas);
    const previous = await this.summaryStamp(projectId, access);
    await this.atomic(this.thumbnailFile(projectId, canvas.id), this.thumbnail(canvas), access);
    await this.atomic(path.join(this.summaryDirectory(projectId), `${canvas.id}.json`), row, access);
    const stamp = await this.summaryStamp(projectId, access);
    try {
      await this.recordSummaryChange(projectId, previous, stamp, row, access);
      const db = await this.canvasIndex.open();
      try {
        const scope = this.canvasIndex.scope(projectId);
        if (this.canvasIndex.stamp(db, scope) === previous) this.canvasIndex.advance(db, scope, previous, stamp, [row]);
      } finally { db.close(); }
    } catch (error) {
      this.runtime.reportWorkbenchIndexFailure?.({ projectId, canvasId: canvas.id, revision: canvas.revision, error });
    }
  }
  pendingSummaryDirectory(projectId) {
    return path.join(this.projectDirectory(projectId), ".canvas-index-pending");
  }
  async commitCanvas(projectId, canvas, publish, access) {
    const marker = path.join(this.pendingSummaryDirectory(projectId), `${canvas.id}.json`);
    await this.atomic(marker, { revision: canvas.revision }, access);
    await publish();
    this.runtime.onCanvasSaved?.({ projectId, canvasId: canvas.id, revision: canvas.revision });
    try {
      await this.locked(`index:${projectId}`, access, () => this.indexEntry(projectId, canvas, access));
      await checkedFs(access).unlink(marker);
    } catch (error) {
      // The authoritative canvas is already published. The marker lets listings recover its summary.
      this.runtime.reportWorkbenchIndexFailure?.({ projectId, canvasId: canvas.id, revision: canvas.revision, error });
    }
  }
  async pendingSummaries(projectId, access) {
    const names = await checkedFs(access).readdir(this.pendingSummaryDirectory(projectId)).catch(absent);
    const rows = new Map();
    for (const name of names ?? []) {
      const id = name.slice(0, -5);
      if (!name.endsWith(".json") || !uuid.test(id)) continue;
      const canvas = await this.json(path.join(this.canvasDirectory(projectId, id), "canvas.json"), access).catch(absent);
      if (canvas?.id === id) rows.set(id, this.summary(canvas));
    }
    return rows;
  }

  async rebuildLocalIndex(db, scope, projectId, stamp, access) {
    const previous = this.canvasIndex.stamp(db, scope);
    if (previous !== undefined) {
      const history = await this.summaryHistory(projectId, access);
      const first = history.findIndex(change => change?.previous === previous);
      const changes = first >= 0 ? history.slice(first) : [];
      if (changes.at(-1)?.stamp === stamp && changes.every((change, index) => isSummary(change?.row) && (!index || change.previous === changes[index - 1]?.stamp))) {
        if (await this.summaryStamp(projectId, access) !== stamp) return false;
        this.canvasIndex.advance(db, scope, previous, stamp, changes.map(change => change.row));
        return true;
      }
    }
    const directory = this.summaryDirectory(projectId);
    const names = await checkedFs(access).readdir(directory).catch(absent);
    const files = (names ?? []).filter(name => name.endsWith(".json") && uuid.test(name.slice(0, -5)));
    const rows = [];
    for (let offset = 0; offset < files.length; offset += 32) {
      rows.push(...await Promise.all(files.slice(offset, offset + 32).map(name => this.json(path.join(directory, name), access).catch(absent))));
    }
    if (await this.summaryStamp(projectId, access) !== stamp) return false;
    this.canvasIndex.replace(db, scope, stamp, rows.filter(isSummary));
    return true;
  }

  async listCanvases(projectId, query = {}, access, timing = () => {}) {
    const started = performance.now();
    await this.readProject(projectId, access).finally(() => timing("project", performance.now() - started));
    const limit = Number(query.limit ?? 50);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new VideoError("每页数量须为 1–100。", 400);
    const search = String(query.search || "").trim().toLocaleLowerCase();
    if (search.length > 200) throw new VideoError("搜索词过长。", 400);
    let after;
    if (query.cursor) {
      try {
        after = JSON.parse(Buffer.from(query.cursor, "base64url").toString());
        if (after.projectId !== projectId || after.search !== search || !uuid.test(after.id) || typeof after.updatedAt !== "string" || typeof after.version !== "string") throw Error();
      }
      catch { throw new VideoError("分页游标无效。", 400); }
    }
    const indexStarted = performance.now();
    const db = await this.canvasIndex.open();
    const scope = this.canvasIndex.scope(projectId);
    try {
      let stamp = await this.summaryStamp(projectId, access);
      for (let attempt = 0; this.canvasIndex.stamp(db, scope) !== stamp && attempt < 2; attempt++) {
        let build = this.pool.indexBuilds.get(scope);
        if (!build) {
          build = this.rebuildLocalIndex(db, scope, projectId, stamp, access);
          this.pool.indexBuilds.set(scope, build);
          const clear = () => { if (this.pool.indexBuilds.get(scope) === build) this.pool.indexBuilds.delete(scope); };
          void build.then(clear, clear);
        }
        try { await build; }
        catch (error) {
          access?.assert();
          if (attempt > 0) throw error;
        }
        stamp = await this.summaryStamp(projectId, access);
      }
      if (this.canvasIndex.stamp(db, scope) !== stamp) throw new VideoError("画布列表正在更新，请重试。", 409);
      timing("index", performance.now() - indexStarted);
      const queryStarted = performance.now();
      const pending = await this.pendingSummaries(projectId, access);
      if (await this.summaryStamp(projectId, access) !== stamp || this.canvasIndex.stamp(db, scope) !== stamp) {
        throw new VideoError("画布列表正在更新，请重试。", 409);
      }
      const version = digest(JSON.stringify([stamp, [...pending].sort().map(([id, row]) => [id, row.revision])]));
      if (after && after.version !== version) throw new VideoError("画布列表已更新，请重新载入。", 409);
      const rows = this.canvasIndex.page(db, scope, search, after, limit + 1 + pending.size).filter(row => !pending.has(row.id));
      for (const row of pending.values()) {
        if (after && (row.updatedAt > after.updatedAt || (row.updatedAt === after.updatedAt && row.id >= after.id))) continue;
        if (!search || row.name.toLocaleLowerCase().includes(search)) rows.push(row);
      }
      if (pending.size) rows.sort((a, b) => a.updatedAt === b.updatedAt ? (a.id > b.id ? -1 : 1) : a.updatedAt > b.updatedAt ? -1 : 1);
      const items = rows.slice(0, limit), last = items.at(-1);
      const nextCursor = rows.length > limit ? Buffer.from(JSON.stringify({ projectId, search, id: last.id, updatedAt: last.updatedAt, version })).toString("base64url") : null;
      timing("query", performance.now() - queryStarted);
      const canvases = items.map(row => ({
        ...row,
        editorPath: `/gui?${new URLSearchParams({ project: projectId, canvas: row.id })}#/video`,
      }));
      return { canvases, nextCursor };
    } finally { db.close(); }
  }
  async saveProject(id, body, access) {
    return this.locked(`project:${this.id(id)}`, access, async () => {
      const previous = await this.readProject(id, access);
      if (body?.revision !== previous.revision) throw new VideoError("项目已更新，请保留编辑并重读。", 409);
      if (body.defaultCanvasId) await this.readCanvas(id, body.defaultCanvasId, access);
      const record = { ...previous, title: typeof body.title === "string" ? body.title.trim().slice(0, 100) || previous.title : previous.title,
        defaultCanvasId: body.defaultCanvasId || previous.defaultCanvasId, revision: previous.revision + 1, updatedAt: now() };
      await this.atomic(path.join(this.projectDirectory(id), "project.json"), record, access); return record;
    });
  }
  async saveCanvas(projectId, canvasId, body, access, collaborative = false) {
    return this.locked(`canvas:${this.id(projectId)}:${this.id(canvasId)}`, access, async () => {
      const previous = await this.readCanvas(projectId, canvasId, access);
      if (collaborative) {
        const { base, edited } = body ?? {};
        if (base?.id !== canvasId || edited?.id !== canvasId || !Number.isSafeInteger(base.revision) ||
          base.revision < 0 || base.revision > previous.revision || edited.revision !== base.revision) {
          throw new VideoError("请使用同一画布的原始版本和编辑版本。", 400);
        }
        try {
          validateCanvas(base, this.definition);
          validateCanvas(edited, this.definition);
          body = mergeCanvasEdits(base, edited, previous);
        } catch (error) { throw new VideoError(error.message, error.status ?? 400); }
        if (sameCanvasValue(body, previous)) return { ...previous, externalDependencies: externalDependencies(previous) };
      } else if (body?.revision !== previous.revision) {
        throw new VideoError("此画布已更新，请保留编辑并重读。", 409);
      }
      const record = { ...body, id: canvasId, version: 2, revision: previous.revision + 1, updatedAt: now() };
      if (!Object.hasOwn(body, "outputs") && Object.hasOwn(previous, "outputs")) record.outputs = previous.outputs;
      record.preview = previous.preview;
      delete record.externalDependencies;
      try { validateCanvas(record, this.definition); } catch (error) { throw new VideoError(error.message); }
      const versions = this.textVersions ? await prepareManualTextVersions(this.textVersions, projectId, previous, record, access) : [];
      await this.commitCanvas(projectId, record, async () => {
        await this.atomic(path.join(this.canvasDirectory(projectId, canvasId), "canvas.json"), record, access);
        for (const version of versions) await this.textVersions.commit(version, access)
          .catch(() => this.runtime.auditWorkbench?.("workbench_text_version_archive_failed", version.id, "failed"));
      }, access);
      return {...record,externalDependencies:externalDependencies(record)};
    });
  }
  async newCanvas(name = "新画布") { return { version: 2, id: randomUUID(), name, revision: 0, updatedAt: now(), workspaceBindingKey: "", variables: [], graph: { nodes: [], edges: [], groups: [] } }; }
  async stageCanvas(directory, record, access) {
    const fs = checkedFs(access);
    await this.safeParent(path.join(directory,"materials","record"),access);
    await fs.mkdir(path.join(directory, "materials"), { recursive: true });
    const persisted={...record};delete persisted.externalDependencies;
    await this.atomic(path.join(directory, "canvas.json"), persisted, access);
  }
  async createProjectV2(body, access) {
    const id = this.id(body?.id);
    return this.locked(`project:${id}`, access, async () => {
      const existing = await this.modern(id, access); if (existing) return existing;
      if (await checkedFs(access).stat(path.join(this.legacyRoot, `${id}.json`)).catch(absent)) throw new VideoError("旧项目需要显式迁移。", 409);
      const pending=await this.json(path.join(this.root,".pending",id,"intent.json"),access).catch(absent);
      const canvas = {...await this.newCanvas(),...(pending?{id:pending.canvasId}:{})}, record = { version: 2, id, title: String(body.title || "未命名项目").slice(0, 100), revision: 0, updatedAt: now(), defaultCanvasId: canvas.id };
      if(!pending)await this.atomic(path.join(this.root,".pending",id,"intent.json"),{canvasId:canvas.id},access);
      await this.publishProjectDirectory(record, canvas, undefined, access); return record;
    });
  }
  async publishProjectDirectory(project, canvas, legacy, access) {
    const fs = checkedFs(access), stage = path.join(this.root, ".pending", project.id);
    await this.safeParent(path.join(stage,"record"),access);
    // Stable transaction location is reused after an interrupted preparation.
    await fs.mkdir(stage, { recursive: true });
    if (legacy) {
      await fs.mkdir(path.join(stage, "migration"), { recursive: true });
      const original = JSON.stringify(legacy);
      await this.atomic(path.join(stage, "migration", "v1-backup.json"), legacy, access);
      await this.atomic(path.join(stage, "migration", "receipt.json"), { sourceRevision: legacy.revision, sha256: digest(original), canvasId: canvas.id }, access);
    }
    await this.stageCanvas(path.join(stage, "canvases", canvas.id), canvas, access);
    await this.atomic(path.join(stage, ".canvas-thumbnails", `${canvas.id}.json`), this.thumbnail(canvas), access);
    await this.atomic(path.join(stage, ".canvas-index", `${canvas.id}.json`), this.summary(canvas), access);
    await this.atomic(path.join(stage, "project.json"), project, access);
    const check = await this.json(path.join(stage, "canvases", canvas.id, "canvas.json"), access);
    if (JSON.stringify(check) !== JSON.stringify(canvas)) throw new VideoError("画布回读校验失败。", 409);
    await fs.rename(stage, this.projectDirectory(project.id));
  }
  async createCanvas(projectId, body, access) {
    this.id(body?.id);
    return this.locked(`canvas:${this.id(projectId)}:${body.id}`, access, async () => {
      await this.readProject(projectId, access);
      const existing = await this.json(path.join(this.canvasDirectory(projectId, body.id), "canvas.json"), access).catch(absent);
      if (existing) return existing;
      const canvas = { ...await this.newCanvas(), id: body.id, name: String(body.name || "新画布").slice(0, 200) };
      return this.publishCanvas(projectId, canvas, undefined, access);
    });
  }
  async importCanvas(projectId,body,access) {
    this.id(body?.id);
    if(body.materials!==undefined&&!Array.isArray(body.materials))throw new VideoError('导入材料必须是数组。');
    const entries=body.materials||[],keys=new Set();let bytes=0;
    if(entries.length>2000)throw new VideoError('导入材料数量超过上限。');
    const materials=entries.map(entry=>{
      const relative=relativeMaterialPath(entry.path);
      if(!relative.startsWith('materials/')||relative==='materials/import-source.json'||keys.has(relative))throw new VideoError('导入材料路径重复或不属于材料目录。');keys.add(relative);
      if(typeof entry.base64!=='string'||entry.base64.length>48*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(entry.base64))throw new VideoError('导入材料编码无效。');
      const content=Buffer.from(entry.base64,'base64');if(content.toString('base64')!==entry.base64)throw new VideoError('导入材料编码不是规范 Base64。');
      bytes+=content.length;if(content.length>32*1024*1024||bytes>48*1024*1024)throw new VideoError('导入材料超过大小上限。');
      const sha256=digest(content);if(entry.sha256&&entry.sha256!==sha256)throw new VideoError('导入材料摘要不匹配。');
      return {path:relative,content,sha256,bytes:content.length};
    });
    const intent=digest(JSON.stringify({source:body.source,materials:materials.map(({path,sha256,bytes})=>({path,sha256,bytes}))}));
    return this.locked('canvas:'+this.id(projectId)+':'+body.id,access,async()=>{
      await this.readProject(projectId,access);
      const existing=await this.json(path.join(this.canvasDirectory(projectId,body.id),'canvas.json'),access).catch(absent);
      if(existing){if(existing.importRequestHash&&existing.importRequestHash!==intent)throw new VideoError('同一导入身份已用于不同内容。',409);return existing;}
      let converted;try{converted=importWorkbench(body.source,this.definition);}catch(error){throw new VideoError(error.message);}
      const record={...converted.canvas,id:body.id,updatedAt:now(),importRequestHash:intent,importReport:{...converted.report,materials:materials.map(({path,sha256,bytes})=>({path,sha256,bytes}))},importSource:{path:'materials/import-source.json'}};
      const stage=path.join(this.projectDirectory(projectId),'.pending',body.id),fs=checkedFs(access);
      await this.atomic(path.join(stage,'materials','import-source.json'),body.source,access);
      for(const material of materials){const target=path.join(stage,material.path),temp=target+'.'+randomUUID()+'.tmp';await this.safeParent(target,access);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(temp,material.content,{flag:'wx'});await fs.rename(temp,target);if(digest(await fs.readFile(target))!==material.sha256)throw new VideoError('材料写入回读不一致。',409);}
      return this.publishCanvas(projectId,record,undefined,access);
    });
  }
  async exportCanvas(projectId,canvasId,format,access) {
    const record=await this.readCanvas(projectId,canvasId,access);if(format!=="linear")return record;
    if(!record.importSource)throw new VideoError("此画布没有旧线性格式的原始材料。");
    const source=await this.json(await this.material(projectId,canvasId,record.importSource.path,access),access);
    try{return exportLinear(record,source,this.definition);}catch(error){throw new VideoError(error.message);}
  }
  async publishCanvas(projectId, canvas, source, access) {
    const fs = checkedFs(access), stage = path.join(this.projectDirectory(projectId), ".pending", canvas.id);
    await this.stageCanvas(stage, canvas, access);
    if (source) await this.copyMaterials(path.join(source, "materials"), path.join(stage, "materials"), access);
    await this.commitCanvas(projectId, canvas, () => fs.rename(stage, this.canvasDirectory(projectId, canvas.id)), access);
    return canvas;
  }
  async copyMaterials(source, target, access, prepareTarget = file => this.safeParent(file, access)) {
    const fs = checkedFs(access);
    const stat = await fs.lstat(source).catch(absent); if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new VideoError("材料目录不能是符号链接或目录联接。", 400);
    await prepareTarget(path.join(target,"record"));await fs.mkdir(target, { recursive: true });
    for (const entry of await fs.readdir(source, { withFileTypes: true })) {
      const from = path.join(source, entry.name), to = path.join(target, entry.name), info = await fs.lstat(from);
      if (info.isSymbolicLink()) throw new VideoError("材料不能引用目录外的链接。", 400);
      if (info.isDirectory()) await this.copyMaterials(from, to, access, prepareTarget);
      else if (info.isFile()) {
        await prepareTarget(to);const temporary=`${to}.${randomUUID()}.tmp`;
        await fs.copyFile(from,temporary,rawFs.constants.COPYFILE_EXCL);await fs.rename(temporary,to);
      }
      else throw new VideoError("材料包含不支持的文件类型。", 400);
    }
  }
  async copyCanvas(projectId, body, access) {
    this.id(body?.id);
    return this.locked(`canvas:${this.id(projectId)}:${body.id}`, access, async () => {
      await this.readProject(projectId, access);
      const target = path.join(this.canvasDirectory(projectId, body.id), "canvas.json");
      const existing = await this.json(target, access).catch(absent);
      if (existing) { if (existing.copyRequest !== body.requestId) throw new VideoError("副本身份已存在。", 409); return existing; }
      if (typeof body.requestId !== "string" || !uuid.test(body.requestId)) throw new VideoError("复制需要稳定请求身份。", 400);
      let source;
      if (body.sourceCanvasId) source = this.canvasDirectory(body.sourceProjectId || projectId, body.sourceCanvasId);
      else {
        if (typeof body.folderName !== "string" || !/^[a-zA-Z0-9 _().-]{1,160}$/.test(body.folderName) || body.folderName === "." || body.folderName === "..") throw new VideoError("粘贴目录名称无效。", 400);
        source = path.join(this.projectDirectory(projectId), "canvases", body.folderName);
      }
      const fs = checkedFs(access), stat = await fs.lstat(source);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new VideoError("画布来源不能是目录联接。", 400);
      const original = await this.json(path.join(source, "canvas.json"), access);
      try { validateCanvas(original, this.definition); } catch (error) { throw new VideoError(error.message); }
      const cloned = cloneGraph(original.graph, randomUUID);
      const record = { ...original, id: body.id, name: String(body.name || `${original.name} 副本`).slice(0, 200), graph: cloned.graph,
        revision: 0, updatedAt: now(), copyRequest: body.requestId };
      if (original.outputs) record.outputs = remapCanvasOutputs(original.outputs, cloned.ids);
      if(record.importReport?.gaps)record.importReport={...record.importReport,gaps:record.importReport.gaps.map(gap=>({...gap,...(cloned.ids.has(gap.nodeId)?{nodeId:cloned.ids.get(gap.nodeId)}:{})}))};
      if (record.mediaLinks) {
        const cardIds = new Set(original.graph.nodes.map(node => node.config.legacyCardId).filter(Boolean));
        const mapId = id => cardIds.has(id) ? id : cloned.ids.get(id) || id;
        record.mediaLinks = record.mediaLinks.map(link => ({ from: mapId(link.from), to: mapId(link.to) }));
      }
      delete record.runId; delete record.jobId;
      return this.publishCanvas(projectId, record, source, access);
    });
  }
  async migrateProject(projectId, body, access) {
    return this.locked(`project:${this.id(projectId)}`, access, async () => {
      const automatic = body?.automatic === true;
      const existing = await this.modern(projectId, access);
      if (existing) {
        if (existing.migration?.phase !== "prepared") return existing;
        if (!automatic && body?.revision !== existing.migration.sourceRevision) throw new VideoError("恢复迁移需要原来源 revision。", 409);
        return this.finishMigration(existing, access);
      }
      const legacy = await this.json(path.join(this.legacyRoot, `${projectId}.json`), access);
      if (!Number.isSafeInteger(legacy.revision) || legacy.revision < 0 || (!automatic && body?.revision !== legacy.revision)) {
        throw new VideoError("旧项目已更新或存档不可读，请重新打开。", 409);
      }
      const stage = path.join(this.root, ".pending", projectId);
      const receipt = await this.json(path.join(stage, "migration", "receipt.json"), access).catch(absent);
      if (receipt && (receipt.sourceRevision !== legacy.revision || receipt.sha256 !== digest(JSON.stringify(legacy)))) throw new VideoError("迁移准备后旧项目发生变化，请先恢复原迁移。", 409);
      const canvas = { ...await this.newCanvas(legacy.title), ...(receipt ? { id: receipt.canvasId } : {}) };
      if(!receipt)await this.atomic(path.join(stage,"migration","receipt.json"),{sourceRevision:legacy.revision,sha256:digest(JSON.stringify(legacy)),canvasId:canvas.id},access);
      const source = legacy.value;
      if (source && source.version !== 1) throw new VideoError("不支持的旧项目版本。", 400);
      const fs = checkedFs(access), directory = path.join(stage, "canvases", canvas.id, "materials");
      await this.safeParent(path.join(directory,"record"),access);
      await fs.mkdir(directory, { recursive: true });
      if (source) {
        // The complete original is recoverable; media editor projection stays in a material, not graph JSON.
        canvas.mediaEditor = { path: "materials/media-editor.json", version: 1 };
        canvas.preview = previewFromItems(source.items);
        await this.atomic(path.join(directory, "media-editor.json"), source, access);
        canvas.graph.nodes = source.items.map(item => ({ id: item.id, kind: "asset", title: item.title || item.kind,
          config: { mediaKind: item.kind, ...(item.asset ? { assetId: item.asset.id } : {}), legacyCardId: item.id }, layout: source.positions?.[item.id] || { x: 0, y: 0 } }));
      }
      const project = { version: 2, id: projectId, title: legacy.title, revision: legacy.revision + 1, updatedAt: now(), defaultCanvasId: canvas.id,
        migration:{phase:"prepared",sourceRevision:legacy.revision,sourceHash:digest(JSON.stringify(legacy)),machineId:this.runtime.machineId} };
      await this.publishProjectDirectory(project, canvas, legacy, access); return this.finishMigration(project,access);
    });
  }
  async finishMigration(project,access) {
    const receipt=project.migration;
    if(receipt.machineId&&receipt.machineId!==this.runtime.machineId)throw new VideoError("请在原迁移电脑恢复此事务。",423);
    const backup=await this.json(path.join(this.projectDirectory(project.id),"migration","v1-backup.json"),access);
    if(backup.id!==project.id||backup.revision!==receipt.sourceRevision||digest(JSON.stringify(backup))!==receipt.sourceHash)throw new VideoError("原迁移备份摘要不匹配，已保留全部记录。",409);
    const legacyFile=path.join(this.legacyRoot,`${project.id}.json`),source=await this.json(legacyFile,access).catch(absent);
    const fenced=source?.workbenchMigration?.projectId===project.id&&source.workbenchMigration.sourceHash===receipt.sourceHash;
    if(!fenced){
      if(!source||source.revision!==receipt.sourceRevision||digest(JSON.stringify(source))!==receipt.sourceHash)throw new VideoError("原存档在迁移期间发生变化，必须先核对双方记录。",409);
      // A nonnumeric revision makes the original v1 owner reject reads and writes,
      // including a downgraded package that does not know the v2 directory layout.
      await this.atomic(legacyFile,{id:project.id,title:project.title,updatedAt:now(),revision:null,workbenchMigration:{version:2,projectId:project.id,sourceHash:receipt.sourceHash}},access);
    }
    const committed={...project,migration:{...receipt,phase:"committed"}};
    await this.atomic(path.join(this.projectDirectory(project.id),"project.json"),committed,access);return committed;
  }
  async material(projectId, canvasId, relative, access) {
    relativeMaterialPath(relative);
    const fs = checkedFs(access), directory = this.canvasDirectory(projectId, canvasId), root = await fs.realpath(directory), file = await fs.realpath(path.join(directory, relative));
    const rel = path.relative(root, file);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new VideoError("材料引用越出画布目录。", 403);
    return file;
  }
  async rebuildCanvasIndex(projectId, access) {
    await this.readProject(projectId, access);
    const fs = checkedFs(access);
    const names = await fs.readdir(path.join(this.projectDirectory(projectId), "canvases"));
    let count = 0;
    for (const name of names.filter(name => uuid.test(name))) {
      await this.locked(`canvas:${projectId}:${name}`, access, async () => {
        const canvas = await this.readCanvas(projectId, name, access);
        await this.locked(`index:${projectId}`, access, () => this.indexEntry(projectId, canvas, access));
        await fs.unlink(path.join(this.pendingSummaryDirectory(projectId), `${name}.json`)).catch(absent);
      });
      count++;
    }
    return { count };
  }
  async readMediaEditor(projectId, canvasId, access, revision) {
    const canvas = await this.readCanvas(projectId, canvasId, access);
    if (revision !== undefined && revision !== canvas.revision) throw new VideoError("画布已更新，请重读后运行。", 409);
    return this.projectMediaEditor(projectId, canvasId, canvas, access);
  }
  async projectMediaEditor(projectId, canvasId, canvas, access) {
    let value = canvas.mediaEditor ? await this.json(await this.material(projectId, canvasId, canvas.mediaEditor.path, access), access) : null;
    if (value) {
      const cards = new Map(canvas.graph.nodes.filter(node => node.config.legacyCardId).map(node => [node.config.legacyCardId, node]));
      value.items = value.items.filter(item => cards.has(item.id));
      value.selected=Array.isArray(value.selected)?value.selected.filter(id=>cards.has(id)):[];
      value.positions = Object.fromEntries([...cards].map(([id, node]) => [id, node.layout || { x: 0, y: 0 }]));
      if (!value.items.some(item => item.id === value.active && item.kind === "video")) value.active = value.items.find(item => item.kind === "video")?.id;
      if (!value.items.length) value = null;
      else value.active ||= "";
    }
    return { revision: canvas.revision, title: canvas.name, value };
  }
  async saveMediaEditor(projectId, canvasId, body, access) {
    return this.locked(`canvas:${this.id(projectId)}:${this.id(canvasId)}`, access, async () => {
      const canvas = await this.readCanvas(projectId, canvasId, access), value = body?.value;
      if (body?.revision !== canvas.revision) throw new VideoError("此画布已更新，请保留编辑并重读。", 409);
      if (value?.version !== 1 || !Array.isArray(value.items) || !Array.isArray(value.drafts)) throw new VideoError("媒体草稿无效。");
      const videos = value.items.filter(item => item?.kind === "video");
      if (videos.length ? !videos.some(item => item.id === value.active) : value.active !== "") throw new VideoError("媒体草稿无效。");
      if(value.items.length>projectRules.maxItems||value.items.some(item=>!item||typeof item.id!=="string"||!projectRules.kinds.includes(item.kind))||new Set(value.items.map(item=>item.id)).size!==value.items.length)throw new VideoError("媒体卡片无效。");
      const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : canvas.name;
      // An older tab may echo the projection on every canvas-saved event. Compare
      // under the original revision lock, before creating an immutable material.
      if (canvas.mediaEditor && title === canvas.name) {
        const current = await this.projectMediaEditor(projectId, canvasId, canvas, access);
        if (sameCanvasValue(current.value, value)) return { revision: canvas.revision };
      }
      canvas.name = title;
      const previous = new Map(canvas.graph.nodes.filter(node => node.config.legacyCardId).map(node => [node.config.legacyCardId, node]));
      const other = canvas.graph.nodes.filter(node => !node.config.legacyCardId);
      const upgradedNotes = new Map(other.filter(node=>node.config.noteSourceId).map(node=>[node.config.noteSourceId,node]));
      value.items = value.items.filter(item=>{
        const note = upgradedNotes.get(item.id);
        if (!note || item.kind !== "text") return true;
        note.config.text = item.text ?? note.config.text;
        note.title = item.title ?? note.title;
        note.layout = value.positions?.[item.id] ?? note.layout;
        return false;
      });
      const media = value.items.map(item => ({ ...(previous.get(item.id) || {}), id: previous.get(item.id)?.id || item.id, kind: previous.get(item.id)?.kind === "generate" ? "generate" : "asset", title: item.title || item.kind,
        config: { ...(previous.get(item.id)?.config || {}), mediaKind: item.kind, legacyCardId: item.id, assetId: item.asset?.id }, layout: value.positions?.[item.id] || { x: 0, y: 0 } }));
      for (const [index, node] of media.entries()) {
        const item = value.items[index];
        if (isSpeechStep(previous.get(item.id)) && !isSpeechStep(node)) throw new VideoError('请先将音频移出工作流，再切换媒体类型。', 409);
        if (!isSpeechStep(node)) continue;
        const params = item.audioParameters ?? {};
        if (item.audioMode === 'reference' || item.asset || (item.audioComputeDeviceId ?? value.modelComputeDeviceId ?? value.serviceDeviceId)) {
          throw new VideoError('请先将音频移出工作流，再切换为参考或远程生成。', 409);
        }
        const emotion = params.emotion && params.emotion !== '无' ? `整段语音以${params.emotion}为整体情绪基调。` : '';
        node.config.command = {
          ...node.config.command, model: `speech:tts:${item.audioModel}`, prompt: item.text ?? '',
          voice: params.voice?.trim() || item.audioVoice || 'default', speed: params.speed ?? item.audioSpeed ?? 1,
          language: params.language || null, instructions: (emotion + (params.instructions || '')).slice(0, 2000) || null,
        };
      }
      canvas.graph.nodes = [...other, ...media];
      if (canvas.mediaLinks) {
        const ids = new Set(value.items.map(item => item.id));
        for (const node of other) if (producesWorkbenchText(node) || node.kind === 'agent') ids.add(node.id);
        canvas.mediaLinks = canvas.mediaLinks.filter(link => ids.has(link.from) && ids.has(link.to));
      }
      // A media-only edit cannot silently remove workflow data dependencies.
      try { validateCanvas(canvas, this.definition); } catch (error) { throw new VideoError(error.message); }
      // Immutable material versions ensure a failed publication leaves the previous revision readable.
      const material = `materials/media-editor-${randomUUID()}.json`;
      await this.atomic(path.join(this.canvasDirectory(projectId, canvasId), material), value, access);
      canvas.mediaEditor = { path: material, version: 1 }; canvas.preview = previewFromItems(value.items); canvas.revision++; canvas.updatedAt = now();
      delete canvas.externalDependencies;
      await this.commitCanvas(projectId, canvas, () => this.atomic(path.join(this.canvasDirectory(projectId, canvasId), "canvas.json"), canvas, access), access);
      return { revision: canvas.revision };
    });
  }
}
