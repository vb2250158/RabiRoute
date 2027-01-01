import { DeveloperCandidateProvenance } from "./developerCandidateProvenance.js";
import type { DeveloperCandidateAdmission } from "./developerCandidateAdmission.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { HotPatchCandidateStore } from "../plugin-kernel/hotPatchCandidateStore.js";
import { HotPatchProcess, type HotPatchInvocation, type HotPatchProcessSnapshot, type HotPatchWorkerDiagnostic } from "../plugin-kernel/hotPatchProcess.js";
import type { GenerationRuntime } from "../plugin-kernel/generationRuntime.js";
import { HotPatchProcessBundle } from "../plugin-kernel/hotPatchProcessBundle.js";
import { HotPatchBundleJournal } from "../plugin-kernel/hotPatchBundleJournal.js";
import { sourcePatchDependencyHash } from "./sourcePatchCatalog.js";

export type SourcePatchRequest = Readonly<{
  operationId: string;
  action: "apply" | "rollback";
  moduleId: string;
  candidateSha256?: string;
  expectedRevision: number;
  applicationGenerationId: string;
  managerInstanceId: string;
  pluginGenerationId: string;
  contract?: Readonly<Record<string, unknown>>;
}>;

type ActiveSource = Readonly<{ sha256: string; contract: Readonly<Record<string, unknown>> }>;
type DynamicRegistration = Readonly<{ schemaVersion: 1; id: string; sha256: string; contract: Readonly<Record<string, unknown>>; dependencies?: Readonly<Record<string, unknown>>; state: "preparing" | "active" }>;
type Pointer = Readonly<{ baselineSha256: string; active: ActiveSource; previous?: ActiveSource; operation?: SourcePatchOperation }>;
export type SourcePatchReconcileRequest = Pick<SourcePatchRequest,
  "operationId" | "moduleId" | "applicationGenerationId" | "managerInstanceId" | "pluginGenerationId">;

export type SourcePatchBundleReconcileRequest = Readonly<{
  operationId: string;
  action: "reconcile-bundle";
  applicationGenerationId: string;
  managerInstanceId: string;
  pluginGenerationId: string;
}>;

export type SourcePatchBundleRequest = Readonly<{
  operationId: string;
  action: "apply-bundle";
  entries: readonly Readonly<{ moduleId: string; candidateSha256: string; expectedRevision: number; contract?: Readonly<Record<string, unknown>> }>[];
  applicationGenerationId: string;
  managerInstanceId: string;
  pluginGenerationId: string;
}>;
type ModuleState = {
  readOnly?: ReadOnlyBaseline; recoverable?: true; worker: HotPatchProcess; pointer: Pointer;
  dependencyHash: string; uncertainOperation?: string; needsCatalogPointer?: boolean;
};
export type SourcePatchOperation = Readonly<{
  operationId: string;
  fingerprint: string;
  moduleId: string;
  state: "pending" | "committed" | "failed" | "indeterminate";
  commitState: "unknown" | "committed" | "not_started";
  createdAt: string;
  proof?: Readonly<{
    applicationGenerationId: string;
    managerInstanceId: string;
    before: HotPatchProcessSnapshot;
    baselineSha256: string;
    previous: ActiveSource;
    target: ActiveSource;
    targetSourceHash: string;
    bundleModuleIds?: readonly string[];
    bundleEntries?: readonly Readonly<{ moduleId: string; before: HotPatchProcessSnapshot; targetSourceHash: string; target: ActiveSource }>[];
  }>;
  result?: HotPatchProcessSnapshot;
  error?: "candidate_rejected" | "worker_unavailable" | "persistence_unconfirmed" | "publication_not_applied";
}>;

export class SourcePatchError extends Error {
  constructor(message: string, readonly statusCode: number) { super(message); }
}

export function createSourcePatchHostService(resolve: () => ManagerSourcePatchService) {
  return Object.freeze({ capability: "host.manager.source-patches@1", value: Object.freeze({
    invoke: (moduleId: string, symbol: string, arguments_: readonly unknown[]) => resolve().invoke(moduleId, symbol, arguments_),
    status: () => resolve().status()
  }) });
}

// The release baseline can serve one stateless GET without deciding a previous
// publication. The durable pointer and its unresolved receipt still own writes.
type CatalogCheck = Readonly<{
  baselineRoot: string;
  sha256: string;
  dependencies?: Readonly<Record<string, unknown>>;
} & ({ phase: "preflight" } | { phase: "startup"; symbol: string; shutdown?: AbortSignal; current: () => Pick<SourcePatchRequest, "applicationGenerationId" | "managerInstanceId"> })>;
type ReadOnlyBaseline = Readonly<{ operationId: string; previous: Pointer; evidence: string; owner?: string }>;

function catalogOwner(current: Pick<SourcePatchRequest, "applicationGenerationId" | "managerInstanceId">): string | undefined {
  if (process.env.RABIROUTE_HOSTED !== "1" || process.env.RABIROUTE_APPLICATION_GENERATION_ID !== current.applicationGenerationId) return;
  return current.applicationGenerationId + "/" + current.managerInstanceId;
}

function workerExited(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  return false;
}

async function checkCatalogRead(
  stateRoot: string, moduleId: string, pointer: Pointer, contract: Readonly<Record<string, unknown>>,
  pending: string, check: CatalogCheck,
): Promise<ReadOnlyBaseline> {
  const invalid = () => new Error("Pending source patch lacks proof for read-only catalog recovery.");
  const latch = JSON.parse(pending), operationId = latch.operationId;
  const sha = (value: string) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  const uuid = (value: string) => typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
  const routes = contract?.routes;
  const symbol = "renderPluginCatalog";
  if (moduleId !== "manager.plugin-catalog" || !sha(check.sha256) || check.sha256 === pointer.baselineSha256
    || sourcePatchDependencyHash(check.dependencies) !== sourcePatchDependencyHash()
    || contract.schemaVersion !== 1 || JSON.stringify(contract.resources) !== "{}"
    || !Array.isArray(routes) || routes.length !== 1 || routes[0]?.method !== "GET" || routes[0]?.path !== "/api/plugins/catalog"
    || Object.keys(pointer).length !== 2 || Object.keys(pointer.active).length !== 2
    || typeof operationId !== "string" || !/^auto-[a-f0-9]{32}$/.test(operationId)
    || Object.keys(latch).length !== 1) throw invalid();
  const operation = JSON.parse(await fs.readFile(path.join(stateRoot, "operations", operationId + ".json"), "utf8")) as SourcePatchOperation;
  const proof = operation.proof, before = proof?.before, snapshot = before?.snapshot;
  if (operation.moduleId !== moduleId || operation.operationId !== operationId || !sha(operation.fingerprint)
    || operation.state !== "indeterminate" || operation.commitState !== "unknown" || operation.error !== "worker_unavailable"
    || operation.result !== undefined || !proof || proof.bundleModuleIds !== undefined || proof.bundleEntries !== undefined
    || !/^[a-f0-9]{32}$/.test(proof.applicationGenerationId) || !uuid(proof.managerInstanceId)
    || !before || !uuid(before.executionId) || before.state !== undefined || !snapshot || snapshot.moduleId !== moduleId
    || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 || snapshot.stateVersion !== 0 || snapshot.closed !== false
    || !sha(snapshot.sourceHash) || !Array.isArray(snapshot.symbols) || !snapshot.symbols.includes(symbol)
    || proof.baselineSha256 !== pointer.baselineSha256 || JSON.stringify(proof.previous) !== JSON.stringify(pointer.active)
    || !sha(proof.target?.sha256) || proof.target.sha256 === pointer.active.sha256
    || JSON.stringify(proof.target.contract) !== JSON.stringify(contract) || JSON.stringify(snapshot.contract) !== JSON.stringify(contract)
    || JSON.stringify(snapshot.resourceHashes) !== "{}" || !workerExited(before.pid)) throw invalid();
  const compiled = await new HotPatchCandidateStore(check.baselineRoot).read(check.sha256);
  if (compiled.sourceHash !== proof.targetSourceHash || compiled.dependencies.length
    || Object.keys(compiled.resources ?? {}).length || compiled.exported.length !== 1 || compiled.exported[0] !== symbol || !Object.hasOwn(compiled.implementations, symbol)) throw invalid();
  let owner: string | undefined;
  if (check.phase === "startup") {
    const current = check.current();
    owner = catalogOwner(current);
    if (!owner
      || check.symbol !== symbol || !/^[a-f0-9]{32}$/.test(current.applicationGenerationId) || !uuid(current.managerInstanceId)
      || current.applicationGenerationId === proof.applicationGenerationId || current.managerInstanceId === proof.managerInstanceId) throw invalid();
  }
  return { operationId, previous: pointer, evidence: JSON.stringify(operation), owner };
}

// A held catalog is checked both before and after starting its replacement.
// Only disk reads run off-thread. The Manager still parses and visits every
// receipt in directory order and makes every authorization decision.
async function readCatalogReceipts(
  directory: string, files: string[], mode: "restore" | "upgrade", visit: (operation: SourcePatchOperation) => void,
  beforeBatch: () => void, shutdown: AbortSignal,
): Promise<void> {
  beforeBatch();
  // Static module, no Manager imports, inherited preload hooks or executable
  // input from the operation log. One read at a time, one bounded page in flight.
  const reader = `
    import { parentPort, workerData } from "node:worker_threads";
    import { readFileSync } from "node:fs";
    import path from "node:path";
    const { directory, files, cancelled, skipMissing } = workerData;
    let next = 0;
    function readPage() {
      const texts = [];
      let bytes = 0;
      while (next < files.length && texts.length < 32 && bytes < 256 * 1024) {
        if (Atomics.load(cancelled, 0)) return;
        try {
          const text = readFileSync(path.join(directory, files[next++]), "utf8");
          texts.push(text);
          bytes += Buffer.byteLength(text);
        } catch (error) {
          if (skipMissing && error.code === "ENOENT") {
            texts.push(null);
            continue;
          }
          const { message, code, errno, path, syscall } = error;
          parentPort.postMessage({ texts, error: { message, code, errno, path, syscall } });
          return;
        }
      }
      parentPort.postMessage({ texts });
      if (next < files.length) parentPort.once("message", readPage);
    }
    readPage();
  `;
  const cancelled = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL("data:text/javascript," + encodeURIComponent(reader)), {
    workerData: { directory, files, cancelled, skipMissing: mode === "restore" }, execArgv: [], env: {},
  });
  await new Promise<void>((resolve, reject) => {
    let received = 0;
    let failure: { reason: unknown } | undefined;
    const stop = (reason: unknown) => {
      if (failure) return;
      failure = { reason };
      Atomics.store(cancelled, 0, 1);
      worker.postMessage(null); // Also release a reader waiting for the next page.
    };
    const closing = () => {
      // A reconciliation admitted before shutdown may still require this scan.
      try { beforeBatch(); } catch (error) { stop(error); }
    };
    shutdown.addEventListener("abort", closing, { once: true });
    if (shutdown.aborted) closing();
    worker.on("message", ({ texts, error }: { texts: (string | null)[]; error?: NodeJS.ErrnoException }) => {
      if (failure) return;
      try {
        for (const text of texts) {
          if (received) beforeBatch();
          if (text !== null) visit(JSON.parse(text) as SourcePatchOperation);
          else if (mode !== "restore") throw new Error("Missing catalog receipt during upgrade.");
          received++;
        }
        if (error) throw Object.assign(new Error(error.message), error);
        if (received < files.length) worker.postMessage(null);
      } catch (error) { stop(error); }
    });
    worker.once("messageerror", stop);
    worker.once("error", stop);
    worker.once("exit", code => {
      shutdown.removeEventListener("abort", closing);
      if (failure) reject(failure.reason);
      else if (code !== 0 || received !== files.length) reject(new Error("Incomplete catalog receipt scan."));
      else resolve();
    });
  });
}

async function scanSourcePatchReceipts(
  stateRoot: string,
  mode: "restore" | "upgrade",
  visit: (operation: SourcePatchOperation) => void,
  beforeBatch?: () => void,
  catalogShutdown?: AbortSignal,
): Promise<void> {
  const directory = path.join(stateRoot, "operations");
  const names = await fs.readdir(directory).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  // Reserve filesystem capacity for other startup work. Join the current batch
  // before applying receipts in directory order, even if one read failed.
  const width = Number(process.env.UV_THREADPOOL_SIZE ?? 4) >= 3 ? 2 : 1;
  const files = names.filter(file => file.endsWith(".json"));
  if (catalogShutdown && beforeBatch && files.length >= 128 && path.isAbsolute(directory)
    && !directory.startsWith("\\\\") && !directory.startsWith("//")) {
    return readCatalogReceipts(directory, files, mode, visit, beforeBatch, catalogShutdown);
  }
  for (let offset = 0; offset < files.length; offset += width) {
    beforeBatch?.();
    const reads = await Promise.allSettled(files.slice(offset, offset + width)
      .map(file => fs.readFile(path.join(directory, file), "utf8")));
    for (const read of reads) {
      if (read.status === "rejected") {
        // An upgrade requires positive evidence for every enumerated receipt.
        if (mode === "restore" && (read.reason as NodeJS.ErrnoException)?.code === "ENOENT") continue;
        throw read.reason;
      }
      visit(JSON.parse(read.value) as SourcePatchOperation);
    }
  }
}

function rememberCatalogIntent(operation: SourcePatchOperation, ids: Set<string>): void {
  if (operation.moduleId !== "manager.plugin-catalog" || operation.proof?.bundleModuleIds) return;
  if ((operation.state === "committed" && operation.commitState === "committed")
    || (operation.state === "failed" && operation.commitState === "not_started")) return;
  ids.add(operation.operationId);
}

export class ManagerSourcePatchService {
  private readonly modules = new Map<string, ModuleState>();
  private readonly moduleReady = new Map<string, Promise<ModuleState>>();
  private readonly moduleErrors = new Set<string>();
  private readonly moduleErrorMessages = new Map<string, string>();
  private readonly dynamicBaselines = new Set<string>();
  private readonly bundleFences = new Map<string, string>();
  private readonly catalogIntents = new Set<string>();
  private readonly candidates: HotPatchCandidateStore;
  private readonly developerOrigins: DeveloperCandidateProvenance;
  private readonly admissionAbort = new AbortController();
  private readonly publications = new Set<Promise<unknown>>();
  private readonly baselines: HotPatchCandidateStore;
  private readonly ready: Promise<void>;
  private recovery?: Promise<void>;
  private retryRecoveryAfter = 0;
  private loadError = false;
  private loaded = false;
  private closed = false;
  private queued = 0;
  private readonly bundleJournal?: HotPatchBundleJournal;

  constructor(private readonly options: Readonly<{
    baselineRoot: string;
    developerSourceRoot?: string;
    developerAdmission?: DeveloperCandidateAdmission;
    developerDiagnostic?: (message: string) => void;
    stateRoot: string;
    runtime: GenerationRuntime;
    workerTimeoutMs?: number;
    recoverableRead?: Readonly<{
      moduleId: string;
      symbol: string;
      onAvailable(): void;
      onDiagnostic?(diagnostic: HotPatchWorkerDiagnostic | Readonly<{ event: "recovery_failed" }>): void;
    }>;
    audit?: (event: string, fields: Readonly<{ operationId: string; moduleId: string; state: string }>) => void;
    bundleJournalRoot?: string;
  }>) {
    this.developerOrigins = new DeveloperCandidateProvenance({ stateRoot: options.stateRoot, sourceRoot: options.developerSourceRoot });
    this.baselines = new HotPatchCandidateStore(options.baselineRoot);
    this.candidates = new HotPatchCandidateStore(path.join(options.stateRoot, "candidates"));
    this.bundleJournal = options.bundleJournalRoot ? new HotPatchBundleJournal(options.bundleJournalRoot) : undefined;
    this.ready = this.load().then(() => { this.loaded = true; }).catch(async error => {
      this.loadError = true;
      throw error;
    });
    void this.ready.catch(() => {});
  }

  async recordLocalCandidate(sha256: string, actualSourceRoot: string): Promise<void> {
    await this.candidates.read(sha256);
    await this.developerOrigins.record("source-patch", sha256, actualSourceRoot);
  }

  private async prepareDeveloperCandidate(moduleId: string, sha256: string) {
    if (!this.options.developerAdmission) return { assertCurrent() {} };
    const proof = await this.options.developerAdmission.prepareManagedCandidate({ kind: "source-patch", moduleId, sha256,
      candidateRoot: path.join(this.options.stateRoot, "candidates"), originSourceRoot: await this.developerOrigins.source("source-patch", sha256) }, this.admissionAbort.signal);
    if (proof.diagnostic) this.options.developerDiagnostic?.(proof.diagnostic);
    return proof;
  }

  private trackPublication<T>(pending: Promise<T>): Promise<T> {
    this.publications.add(pending);
    void pending.finally(() => this.publications.delete(pending)).catch(() => {});
    return pending;
  }

  status() {
    const modules = [...this.moduleReady.keys()].map(id => {
      const state = this.modules.get(id);
      const worker = state?.worker.status();
      return state && worker ? { id, dependencyHash: state.dependencyHash, uncertainOperation: state.uncertainOperation, activeCandidateSha256: state.pointer.active.sha256,
          ...(state.readOnly ? { readOnlyBaseline: true, persistedCandidateSha256: state.readOnly.previous.active.sha256 } : {}),
          ...worker, state: this.moduleErrors.has(id) ? "failed" : worker.state, error: this.moduleErrorMessages.get(id) }
        : { id, moduleId: id, state: this.moduleErrors.has(id) ? "failed" : "starting", uncertainOperation: undefined, error: this.moduleErrorMessages.get(id) };
    });
    const degraded = modules.some(module => module.uncertainOperation || module.state === "failed");
    const starting = !this.loaded || modules.some(module => module.state === "starting");
    return { state: this.closed ? "closed" : this.loadError ? "failed" : degraded ? "degraded" : starting ? "starting" : "ready",
      queued: this.queued, modules };
  }

  async invoke<T>(moduleId: string, symbol: string, arguments_: readonly unknown[], requestId?: string): Promise<HotPatchInvocation<T>> {
    await this.ready;
    const state = await this.module(moduleId);
    const recoverable = state.recoverable && this.options.recoverableRead?.symbol === symbol;
    if (state.readOnly && (!recoverable || state.readOnly.owner !== catalogOwner(this.options.runtime.current()))) {
      throw new SourcePatchError("Only the owning Host may serve the declared catalog read during recovery.", 409);
    }
    if (recoverable && (!state.uncertainOperation || state.readOnly) && state.worker.hasExited) this.scheduleRecovery(moduleId, state.worker);
    return state.worker.invoke<T>(symbol, arguments_, recoverable ? { requestId } : undefined);
  }

  async ensureModule(moduleId: string, candidateSha256: string, contract: Readonly<Record<string, unknown>> = {}, dependencies: Readonly<Record<string, unknown>> = {}): Promise<void> {
    await this.ready;
    if (this.closed) throw new SourcePatchError("Source patch service is closed.", 503);
    this.moduleId(moduleId);
    if (!/^[a-f0-9]{64}$/.test(candidateSha256)) throw new SourcePatchError("Invalid source patch candidate identity.", 400);
    const existing = this.moduleReady.get(moduleId);
    if (existing) { await existing; return; }
    if (this.moduleReady.size >= 128) throw new SourcePatchError("Source patch module limit reached.", 409);
    const captured = structuredClone(contract);
    const capturedDependencies = structuredClone(dependencies);
    sourcePatchDependencyHash(capturedDependencies);
    if (!captured || typeof captured !== "object" || Array.isArray(captured) || Buffer.byteLength(JSON.stringify(captured)) > 64 * 1024) throw new SourcePatchError("Invalid source patch module contract.", 400);
    const generationId = this.options.runtime.current().id;
    let registrationStarted = false;
    const pending = this.prepareDeveloperCandidate(moduleId, candidateSha256).then(admission =>
      this.options.runtime.publishSourcePatch(generationId, () => {
        admission.assertCurrent();
        registrationStarted = true;
        return this.registerDynamicModule(moduleId, candidateSha256, captured, capturedDependencies);
      }));
    this.moduleReady.set(moduleId, pending);
    void pending.catch(() => {
      if (!registrationStarted && this.moduleReady.get(moduleId) === pending) this.moduleReady.delete(moduleId);
      else this.moduleErrors.add(moduleId);
    });
    await pending;
  }

  async operation(operationId: string): Promise<SourcePatchOperation | undefined> {
    this.operationId(operationId);
    try {
      return JSON.parse(await fs.readFile(this.operationPath(operationId), "utf8")) as SourcePatchOperation;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  publish(input: SourcePatchRequest): Promise<SourcePatchOperation> {
    this.validate(input);
    if (this.closed) return Promise.reject(new SourcePatchError("Source patch service is closed.", 503));
    if (this.queued >= 16) return Promise.reject(new SourcePatchError("Source patch publication queue is full.", 503));
    const request = structuredClone(input);
    const fingerprint = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    this.queued++;
    return this.trackPublication((async () => {
      await this.ready;
      const admission = request.action === "rollback" || await this.operation(request.operationId) ? undefined
        : await this.prepareDeveloperCandidate(request.moduleId, request.candidateSha256!);
      this.admissionAbort.signal.throwIfAborted();
      return this.options.runtime.publishSourcePatch(request.pluginGenerationId, async () => {
      await this.ready;
      this.validate(request);
      const existing = await this.operation(request.operationId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new SourcePatchError("Source patch operation ID was reused with different contents.", 409);
        return existing;
      }
      const state = await this.module(request.moduleId);
      if (state.uncertainOperation) throw new SourcePatchError("An earlier source patch outcome requires reconciliation; no new publication is allowed.", 409);
      const before = await state.worker.snapshot();
      if (before.snapshot.revision !== request.expectedRevision) throw new SourcePatchError("Source patch base revision is no longer active.", 409);
      const active: ActiveSource = request.action === "rollback"
        ? state.pointer.previous ?? (() => { throw new SourcePatchError("No previous source patch is retained.", 409); })()
        : { sha256: request.candidateSha256!, contract: request.contract ?? {} };
      const compiled = await this.readCandidate(active.sha256, state.pointer.baselineSha256);
      // The first latch can outlive a failed journal write. Preserve the verified
      // baseline before creating it, unless a bundle already committed a pointer.
      if (state.needsCatalogPointer && !state.pointer.operation) {
        await this.writeJson(this.pointerPath(request.moduleId), state.pointer, "create");
        state.needsCatalogPointer = false;
      }
      admission?.assertCurrent();
      const pending: SourcePatchOperation = {
        operationId: request.operationId, fingerprint, moduleId: request.moduleId,
        state: "pending", commitState: "unknown", createdAt: new Date().toISOString(),
        proof: { applicationGenerationId: request.applicationGenerationId, managerInstanceId: request.managerInstanceId,
          before, baselineSha256: state.pointer.baselineSha256, previous: state.pointer.active, target: active,
          targetSourceHash: compiled.sourceHash }
      };
      state.uncertainOperation = request.operationId;
      try {
        await this.writeJson(this.pendingPath(request.moduleId), { operationId: request.operationId });
        await fs.mkdir(path.dirname(this.operationPath(request.operationId)), { recursive: true });
        const journal = await fs.open(this.operationPath(request.operationId), "wx");
        try { await journal.writeFile(JSON.stringify(pending)); await journal.sync(); } finally { await journal.close(); }
        this.audit(pending);
        // The worker may exit while the durable intent is being written. Only this
        // pre-dispatch check can prove no apply was attempted. Keep later failures fenced.
        const status = state.worker.status();
        if (status.state !== "ready" || status.admissionClosed) throw new SourcePatchError("Source patch worker stopped before dispatch.", 503);
      } catch {
        const rejected: SourcePatchOperation = { ...pending, state: "failed", commitState: "not_started", error: "publication_not_applied" };
        await this.writeJson(this.operationPath(request.operationId), rejected);
        await this.clearPending(rejected);
        this.audit(rejected);
        return rejected;
      }
      let operation: SourcePatchOperation;
      let applied = false;
      try {
        const result = await state.worker.apply(compiled, request.expectedRevision, active.contract);
        applied = true;
        operation = { ...pending, state: "committed", commitState: "committed", result };
        const pointer: Pointer = { baselineSha256: state.pointer.baselineSha256, active, previous: state.pointer.active, operation };
        await this.writeJson(this.pointerPath(request.moduleId), pointer);
        state.pointer = pointer;
      } catch (error) {
        const rejected = !applied && (error as { code?: string }).code === "rejected";
        operation = { ...pending, state: rejected ? "failed" : "indeterminate", commitState: rejected ? "not_started" : "unknown",
          error: rejected ? "candidate_rejected" : applied ? "persistence_unconfirmed" : "worker_unavailable" };
      }
      await this.writeJson(this.operationPath(request.operationId), operation);
      if (operation.state === "committed" || operation.state === "failed") {
        await fs.unlink(this.pendingPath(request.moduleId));
        state.uncertainOperation = undefined;
      }
      this.audit(operation);
      return operation;
      });
    })().finally(() => { this.queued--; }));
  }

  publishBundle(input: SourcePatchBundleRequest): Promise<SourcePatchOperation> {
    this.validateBundle(input);
    if (this.closed) return Promise.reject(new SourcePatchError("Source patch service is closed.", 503));
    if (this.queued >= 16) return Promise.reject(new SourcePatchError("Source patch publication queue is full.", 503));
    const request = structuredClone(input);
    const fingerprint = createHash("sha256").update(JSON.stringify(request)).digest("hex");
    this.queued++;
    return this.trackPublication((async () => {
      await this.ready;
      const admissions = new Map<string, { assertCurrent(): void }>();
      if (!await this.operation(request.operationId)) {
        const prepared = await Promise.allSettled(request.entries.map(async entry => {
          admissions.set(entry.moduleId, await this.prepareDeveloperCandidate(entry.moduleId, entry.candidateSha256));
        }));
        const failed = prepared.find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      }
      this.admissionAbort.signal.throwIfAborted();
      return this.options.runtime.publishSourcePatch(request.pluginGenerationId, async () => {
      await this.ready;
      this.validateBundle(request);
      const existing = await this.operation(request.operationId);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new SourcePatchError("Source patch operation ID was reused with different contents.", 409);
        return existing;
      }
      const states = await Promise.all(request.entries.map(async entry => {
        const state = await this.module(entry.moduleId);
        if (state.uncertainOperation) throw new SourcePatchError("An earlier source patch outcome requires reconciliation; no new publication is allowed.", 409);
        const before = await state.worker.snapshot();
        if (before.snapshot.revision !== entry.expectedRevision) throw new SourcePatchError("Source patch bundle base revision is no longer active.", 409);
        const compiled = await this.readCandidate(entry.candidateSha256, state.pointer.baselineSha256);
        const admission = admissions.get(entry.moduleId)!;
        return { entry, state, before, compiled, admission };
      }));
      const pending: SourcePatchOperation = {
        operationId: request.operationId, fingerprint, moduleId: "__bundle__", state: "pending", commitState: "unknown", createdAt: new Date().toISOString(),
        proof: { applicationGenerationId: request.applicationGenerationId, managerInstanceId: request.managerInstanceId,
          before: states[0]!.before, baselineSha256: states[0]!.state.pointer.baselineSha256, previous: states[0]!.state.pointer.active,
          target: { sha256: states[0]!.entry.candidateSha256, contract: states[0]!.entry.contract ?? {} }, targetSourceHash: states[0]!.compiled.sourceHash,
          bundleModuleIds: states.map(item => item.entry.moduleId),
          bundleEntries: states.map(item => ({ moduleId: item.entry.moduleId, before: item.before, targetSourceHash: item.compiled.sourceHash, target: { sha256: item.entry.candidateSha256, contract: item.entry.contract ?? {} } })) }
      };
      for (const item of states) item.admission.assertCurrent();
      await this.bundleJournal?.begin(request.operationId, pending, true);
      for (const item of states) item.state.uncertainOperation = request.operationId;
      await this.writeJson(this.operationPath(request.operationId), pending);
      const bundle = new HotPatchProcessBundle(request.operationId, states.map(({ entry, state, compiled }) => ({
        id: entry.moduleId, process: state.worker, compiled, expectedRevision: entry.expectedRevision, contract: entry.contract
      })), this.bundleJournal ? { journal: this.bundleJournal, claimJournal: false, finalizeJournal: false } : {});
      try {
        const result = await bundle.apply();
        const operation: SourcePatchOperation = { ...pending, state: "committed", commitState: "committed", result: result[0]?.snapshot };
        for (const item of states) {
          const published = result.find(value => value.id === item.entry.moduleId);
          if (!published) throw new Error("Source patch bundle returned an incomplete result.");
          const active: ActiveSource = { sha256: item.entry.candidateSha256, contract: item.entry.contract ?? {} };
          const pointer: Pointer = { baselineSha256: item.state.pointer.baselineSha256, active, previous: item.state.pointer.active, operation };
          await this.writeJson(this.pointerPath(item.entry.moduleId), pointer);
          item.state.pointer = pointer;
        }
        await this.writeJson(this.operationPath(request.operationId), operation);
        await this.bundleJournal?.mark(request.operationId, "committed", result);
        for (const item of states) item.state.uncertainOperation = undefined;
        this.audit(operation);
        return operation;
      } catch (error) {
        const operation: SourcePatchOperation = { ...pending, state: "indeterminate", commitState: "unknown", error: "persistence_unconfirmed" };
        await this.writeJson(this.operationPath(request.operationId), operation).catch(() => undefined);
        await this.bundleJournal?.mark(request.operationId, "indeterminate", undefined, error).catch(() => undefined);
        this.audit(operation);
        throw error;
      }
      });
    })().finally(() => { this.queued--; }));
  }
  reconcileBundle(input: SourcePatchBundleReconcileRequest): Promise<SourcePatchOperation> {
    this.operationId(input.operationId);
    this.validateIdentity(input);
    if (this.closed) return Promise.reject(new SourcePatchError("Source patch service is closed.", 503));
    if (this.queued >= 16) return Promise.reject(new SourcePatchError("Source patch publication queue is full.", 503));
    const request = structuredClone(input);
    this.queued++;
    return this.options.runtime.publishSourcePatch(request.pluginGenerationId, async () => {
      await this.ready;
      this.validateIdentity(request);
      const original = await this.operation(request.operationId);
      if (!original || original.moduleId !== "__bundle__") throw new SourcePatchError("Source patch bundle operation was not found.", 404);
      if (original.state === "committed" || original.state === "failed") return original;
      const entries = original.proof?.bundleEntries;
      if (!entries || entries.length < 2 || original.proof.applicationGenerationId !== request.applicationGenerationId || original.proof.managerInstanceId !== request.managerInstanceId) return original;
      if (entries.some(entry => this.modules.get(entry.moduleId)?.readOnly)) return original;
      const snapshots = await Promise.all(entries.map(async entry => ({ entry, snapshot: await (await this.module(entry.moduleId)).worker.snapshot() })));
      const allCommitted = snapshots.every(({ entry, snapshot }) => snapshot.snapshot.revision === entry.before.snapshot.revision + 1 && snapshot.snapshot.sourceHash === entry.targetSourceHash && JSON.stringify(snapshot.snapshot.contract) === JSON.stringify(entry.target.contract));
      const allUnchanged = snapshots.every(({ entry, snapshot }) => snapshot.snapshot.revision === entry.before.snapshot.revision && snapshot.snapshot.sourceHash === entry.before.snapshot.sourceHash);
      if (!allCommitted && !allUnchanged) return original;
      const recovered: SourcePatchOperation = { ...original, state: allCommitted ? "committed" : "failed", commitState: allCommitted ? "committed" : "not_started", result: allCommitted ? snapshots[0]!.snapshot : undefined, error: allCommitted ? undefined : "publication_not_applied" };
      if (allCommitted) for (const { entry, snapshot } of snapshots) {
        const active = entry.target;
        const state = this.modules.get(entry.moduleId)!;
        const previous = state.pointer.operation?.operationId === original.operationId ? state.pointer.previous : state.pointer.active;
        const pointer: Pointer = { baselineSha256: state.pointer.baselineSha256, active, previous, operation: recovered };
        await this.writeJson(this.pointerPath(entry.moduleId), pointer);
        state.pointer = pointer;
      }
      await this.writeJson(this.operationPath(request.operationId), recovered);
      for (const entry of entries) {
        if (this.bundleFences.get(entry.moduleId) === request.operationId) this.bundleFences.delete(entry.moduleId);
        const state = this.modules.get(entry.moduleId);
        if (state?.uncertainOperation === request.operationId) state.uncertainOperation = undefined;
      }
      this.audit(recovered);
      return recovered;
    }).finally(() => { this.queued--; });
  }

  async stop(): Promise<void> {
    this.closed = true;
    this.admissionAbort.abort();
    await Promise.allSettled(this.publications);
    await this.options.runtime.publishSourcePatch(this.options.runtime.current().id, async () => {}).catch(() => {});
    await this.ready.catch(() => {});
    await Promise.allSettled(this.moduleReady.values());
    await this.recovery;
    await Promise.all([...this.modules.values()].map(state => state.worker.stop()));
  }

  reconcile(input: SourcePatchReconcileRequest): Promise<SourcePatchOperation> {
    this.operationId(input.operationId);
    this.moduleId(input.moduleId);
    this.validateIdentity(input);
    if (this.closed) return Promise.reject(new SourcePatchError("Source patch service is closed.", 503));
    if (this.queued >= 16) return Promise.reject(new SourcePatchError("Source patch publication queue is full.", 503));
    const request = structuredClone(input);
    this.queued++;
    return this.options.runtime.publishSourcePatch(request.pluginGenerationId, async () => {
      await this.ready;
      this.validateIdentity(request);
      await this.moduleReady.get(request.moduleId)?.catch(() => {});
      const original = await this.operation(request.operationId);
      if (!original || original.moduleId !== request.moduleId) throw new SourcePatchError("Source patch operation was not found for this module.", 404);
      if (this.modules.get(request.moduleId)?.readOnly) return original;
      if (original.state === "committed" || original.state === "failed") {
        await this.clearPending(original);
        return original;
      }
      const proof = original.proof;
      if (!proof) return original;
      let pointer: Pointer | undefined;
      try { pointer = JSON.parse(await fs.readFile(this.pointerPath(original.moduleId), "utf8")) as Pointer; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      let recovered: SourcePatchOperation | undefined;
      if (pointer?.operation?.state === "committed" && pointer.operation.operationId === original.operationId
        && pointer.operation.moduleId === original.moduleId && pointer.operation.fingerprint === original.fingerprint
        && pointer.baselineSha256 === proof.baselineSha256 && pointer.active.sha256 === proof.target.sha256
        && pointer.operation.result?.snapshot.sourceHash === proof.targetSourceHash
        && JSON.stringify(pointer.active.contract) === JSON.stringify(proof.target.contract)) {
        recovered = pointer.operation;
      } else {
        let current: HotPatchProcessSnapshot;
        try { current = await (await this.module(original.moduleId)).worker.snapshot(); }
        catch { return original; }
        if (request.applicationGenerationId !== proof.applicationGenerationId || request.managerInstanceId !== proof.managerInstanceId
          || !proof.before.executionId || current.executionId !== proof.before.executionId || current.pid !== proof.before.pid) return original;
        if (current.snapshot.revision === proof.before.snapshot.revision + 1 && current.snapshot.sourceHash === proof.targetSourceHash
          && JSON.stringify(current.snapshot.contract) === JSON.stringify(proof.target.contract)) {
          recovered = { ...original, state: "committed", commitState: "committed", result: current, error: undefined };
          pointer = { baselineSha256: proof.baselineSha256, active: proof.target, previous: proof.previous, operation: recovered };
          await this.writeJson(this.pointerPath(original.moduleId), pointer);
        } else if (current.snapshot.revision === proof.before.snapshot.revision && current.snapshot.sourceHash === proof.before.snapshot.sourceHash
          && JSON.stringify(current.snapshot.contract) === JSON.stringify(proof.before.snapshot.contract)) {
          recovered = { ...original, state: "failed", commitState: "not_started", error: "publication_not_applied" };
        }
      }
      if (!recovered) return original;
      await this.writeJson(this.operationPath(original.operationId), recovered);
      const state = this.modules.get(original.moduleId);
      if (state && pointer && recovered.state === "committed") state.pointer = pointer;
      await this.clearPending(recovered);
      this.audit(recovered);
      return recovered;
    }).finally(() => { this.queued--; });
  }

  private async load(): Promise<void> {
    const catalog = JSON.parse(await fs.readFile(path.join(this.options.baselineRoot, "catalog.json"), "utf8")) as {
      schemaVersion: number; modules: Array<{ id: string; sha256: string; contract: Readonly<Record<string, unknown>> }>;
    };
    if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.modules) || catalog.modules.length > 128) throw new Error("Invalid source patch baseline catalog.");
    const ids = new Set<string>();
    for (const entry of catalog.modules) {
      this.moduleId(entry.id);
      if (ids.has(entry.id)) throw new Error("Duplicate source patch module.");
      ids.add(entry.id);
    }
    this.assertStartupNeeded();
    await this.restoreBundleFences();
    this.assertStartupNeeded();
    for (const entry of catalog.modules) {
      const ready = this.loadModule(entry, entry.id === this.options.recoverableRead?.moduleId).catch(async error => {
        this.moduleErrors.add(entry.id);
        this.moduleErrorMessages.set(entry.id, error instanceof Error ? error.message : String(error));
        await this.modules.get(entry.id)?.worker.stop({ force: true });
        throw error;
      });
      this.moduleReady.set(entry.id, ready);
      void ready.catch(() => {});
    }
    const directory = path.join(this.options.stateRoot, "registrations");
    let files: string[];
    try { files = await fs.readdir(directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (files.filter(file => file.endsWith(".json")).length + ids.size > 128) throw new Error("Source patch module limit reached.");
    for (const file of files.filter(file => file.endsWith(".json"))) {
      const moduleId = file.slice(0, -5);
      this.moduleId(moduleId);
      const packaged = this.moduleReady.get(moduleId);
      const ready = (async () => {
        if (packaged) {
          await packaged.catch(() => {});
          throw new Error("Dynamic source patch module conflicts with a packaged baseline; explicit rebase is required.");
        }
        const target = path.join(directory, file);
        if ((await fs.stat(target)).size > 160 * 1024) throw new Error("Source patch registration exceeds its size limit.");
        const entry = JSON.parse(await fs.readFile(target, "utf8")) as DynamicRegistration;
        if (entry.schemaVersion !== 1 || entry.id !== moduleId || !/^[a-f0-9]{64}$/.test(entry.sha256) || entry.state !== "active") throw new Error("Source patch registration is unconfirmed; initialization will not be replayed.");
        this.dynamicBaselines.add(entry.sha256);
        return this.loadModule(entry);
      })().catch(async error => {
        this.moduleErrors.add(moduleId);
        await this.modules.get(moduleId)?.worker.stop({ force: true });
        throw error;
      });
      this.moduleReady.set(moduleId, ready);
      void ready.catch(() => {});
    }
  }

  private assertStartupNeeded(): void {
    // A reconciliation admitted before stop can still settle a receipt after ready.
    if (this.closed && this.queued === 0) throw new SourcePatchError("Source patch service is closed.", 503);
  }

  private async restoreBundleFences(): Promise<void> {
    await scanSourcePatchReceipts(this.options.stateRoot, "restore", operation => {
      rememberCatalogIntent(operation, this.catalogIntents);
      if ((operation.state === "pending" || operation.state === "indeterminate") && operation.proof?.bundleModuleIds) {
        for (const moduleId of operation.proof.bundleModuleIds) {
          this.moduleId(moduleId);
          const existing = this.bundleFences.get(moduleId);
          if (existing && existing !== operation.operationId) throw new Error("Overlapping unresolved source patch bundles require recovery.");
          this.bundleFences.set(moduleId, operation.operationId);
        }
      }
    }, () => this.assertStartupNeeded(), this.options.recoverableRead?.moduleId === "manager.plugin-catalog" ? this.admissionAbort.signal : undefined);
  }

  private async loadModule(entry: { id: string; sha256: string; contract: Readonly<Record<string, unknown>>; dependencies?: Readonly<Record<string, unknown>> }, recoverable = false): Promise<ModuleState> {
      let pointer: Pointer = { baselineSha256: entry.sha256, active: { sha256: entry.sha256, contract: entry.contract } };
      let retiredPointer: Pointer | undefined;
      let readOnly: ReadOnlyBaseline | undefined;
      const saved = await fs.readFile(this.pointerPath(entry.id), "utf8").catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (saved === undefined) await ManagerSourcePatchService.checkMissingCatalogPointer(this.options.stateRoot, entry.id, entry.sha256, () => this.assertStartupNeeded());
      else {
        pointer = JSON.parse(saved) as Pointer;
        if (pointer.baselineSha256 === entry.sha256) {
          await ManagerSourcePatchService.checkCatalogLatch(this.options.stateRoot, entry.id, this.catalogIntents);
        } else {
          readOnly = await ManagerSourcePatchService.validateBaselineUpgrade(
            this.options.stateRoot, entry.id, pointer, entry.contract, this.bundleFences.has(entry.id),
            () => this.assertStartupNeeded(), recoverable ? this.catalogCheck(entry.sha256, entry.dependencies) : undefined,
          );
          if (!readOnly) retiredPointer = pointer;
          pointer = { baselineSha256: entry.sha256, active: { sha256: entry.sha256, contract: entry.contract } };
        }
      }
      this.assertStartupNeeded();
      const compiled = await this.readCandidate(pointer.active.sha256, entry.sha256);
      this.assertStartupNeeded();
      const dependencyHash = sourcePatchDependencyHash(entry.dependencies);
      const worker = this.startWorker(entry.id, compiled, pointer, entry.dependencies, recoverable);
      const state: ModuleState = { worker, pointer, dependencyHash, ...(recoverable ? { recoverable: true } : {}), readOnly,
        needsCatalogPointer: entry.id === "manager.plugin-catalog" && saved === undefined,
        uncertainOperation: readOnly?.operationId ?? this.bundleFences.get(entry.id) };
      this.modules.set(entry.id, state);
      if (readOnly) {
        await worker.snapshot();
        await this.assertReadOnlyFence(entry.id, state);
        return state;
      }
      try {
        const pending = JSON.parse(await fs.readFile(this.pendingPath(entry.id), "utf8")) as { operationId: string };
        this.operationId(pending.operationId);
        const operation = await this.operation(pending.operationId);
        if (operation?.state === "committed" || operation?.state === "failed") await fs.unlink(this.pendingPath(entry.id));
        else state.uncertainOperation = pending.operationId;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      await worker.snapshot();
      if (retiredPointer) {
        const digest = createHash("sha256").update(JSON.stringify(retiredPointer)).digest("hex");
        const archive = path.join(this.options.stateRoot, "baseline-history", entry.id, `${digest}.json`);
        await this.writeJson(archive, retiredPointer);
        await this.writeJson(this.pointerPath(entry.id), pointer);
      }
      return state;
  }

  private catalogCheck(sha256: string, dependencies?: Readonly<Record<string, unknown>>): CatalogCheck {
    return { phase: "startup", sha256, dependencies, baselineRoot: this.options.baselineRoot, shutdown: this.admissionAbort.signal,
      symbol: this.options.recoverableRead!.symbol, current: () => this.options.runtime.current() };
  }

  private async assertReadOnlyFence(moduleId: string, state: ModuleState): Promise<void> {
    const held = state.readOnly!;
    const saved = JSON.parse(await fs.readFile(this.pointerPath(moduleId), "utf8")) as Pointer;
    const confirmed = await ManagerSourcePatchService.validateBaselineUpgrade(
      this.options.stateRoot, moduleId, saved, state.pointer.active.contract, this.bundleFences.has(moduleId),
      () => this.assertStartupNeeded(), this.catalogCheck(state.pointer.active.sha256),
    );
    if (state.uncertainOperation !== held.operationId || confirmed?.evidence !== held.evidence || confirmed.owner !== held.owner
      || JSON.stringify(saved) !== JSON.stringify(held.previous)) throw new Error("Read-only catalog recovery fence changed.");
  }

  private startWorker(
    moduleId: string,
    compiled: Awaited<ReturnType<ManagerSourcePatchService["readCandidate"]>>,
    pointer: Pointer,
    dependencies: Readonly<Record<string, unknown>> | undefined,
    recoverable: boolean,
    initialRevision?: number
  ): HotPatchProcess {
    const recovery = recoverable ? this.options.recoverableRead : undefined;
    const worker = new HotPatchProcess(moduleId, compiled, {
      contract: pointer.active.contract, dependencies, timeoutMs: this.options.workerTimeoutMs, initialRevision,
      onDiagnostic: recovery?.onDiagnostic,
      onExit: recovery && (() => this.scheduleRecovery(moduleId, worker)),
      onReadResponsive: recovery && (() => {
        if (!this.closed && this.modules.get(moduleId)?.worker === worker) recovery.onAvailable();
      })
    });
    return worker;
  }

  private scheduleRecovery(moduleId: string, exited: HotPatchProcess): void {
    if (this.closed || this.recovery || Date.now() < this.retryRecoveryAfter) return;
    this.recovery = this.recoverWorker(moduleId, exited).catch(() => {
      if (this.closed) return;
      this.retryRecoveryAfter = Date.now() + 30_000;
      this.options.recoverableRead?.onDiagnostic?.({ event: "recovery_failed" });
    }).finally(() => { this.recovery = undefined; });
  }

  private async recoverWorker(moduleId: string, exited: HotPatchProcess): Promise<void> {
    const state = await this.moduleReady.get(moduleId);
    if (!state?.recoverable || state.worker !== exited || !exited.hasExited) return;
    const unavailable = () => this.closed || state.worker !== exited || state.uncertainOperation !== state.readOnly?.operationId
      || (state.readOnly && state.readOnly.owner !== catalogOwner(this.options.runtime.current()));
    if (unavailable()) return;
    if (state.readOnly) await this.assertReadOnlyFence(moduleId, state);
    const last = exited.status().active;
    if (!last) return;
    const pointer = state.pointer;
    const compiled = await this.readCandidate(pointer.active.sha256, pointer.baselineSha256);
    if (compiled.sourceHash !== last.snapshot.sourceHash || state.dependencyHash !== sourcePatchDependencyHash(undefined)) {
      throw new Error("The failed worker cannot be reconstructed from the confirmed stateless candidate.");
    }
    for (const retryDelayMs of [0, 500, 1_000]) {
      if (retryDelayMs) await delay(retryDelayMs, undefined, { signal: this.admissionAbort.signal });
      if (unavailable() || state.pointer !== pointer) return;
      const generation = this.options.runtime.current().id;
      const replacement = this.startWorker(moduleId, compiled, pointer, undefined, true, last.snapshot.revision + 1);
      let adopted = false;
      try {
        await replacement.snapshot();
        if (state.readOnly) await this.assertReadOnlyFence(moduleId, state);
        adopted = await this.options.runtime.publishSourcePatch(generation, async () => {
          if (unavailable() || state.pointer !== pointer
            || replacement.status().state !== "ready") return false;
          state.worker = replacement;
          return true;
        });
      } catch {
        // A failed candidate or a concurrent generation change is retried with backoff.
      } finally {
        if (!adopted) await replacement.stop({ force: true });
      }
      if (adopted) {
        this.retryRecoveryAfter = 0;
        if (!this.closed && replacement.status().state === "ready") this.options.recoverableRead?.onAvailable();
        return;
      }
    }
    throw new Error("Source patch worker recovery budget exhausted.");
  }

  // Reuse the startup receipt scan. Preflight has no owner and scans the same evidence independently.
  static async checkCatalogLatch(stateRoot: string, moduleId: string, restored?: ReadonlySet<string>): Promise<void> {
    if (moduleId !== "manager.plugin-catalog") return;
    let ids = restored;
    if (!ids) {
      const found = new Set<string>();
      await scanSourcePatchReceipts(stateRoot, "upgrade", operation => rememberCatalogIntent(operation, found));
      ids = found;
    }
    if (!ids.size) return;
    const pending = await fs.readFile(path.join(stateRoot, "pending", moduleId + ".json"), "utf8").catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    const id = pending === undefined ? undefined : JSON.parse(pending)?.operationId;
    if (ids.size !== 1 || typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id) || !ids.has(id)) {
      throw new Error("Unresolved catalog receipt does not match its pending record.");
    }
  }

  // A missing pointer is not proof of a fresh installation when an older
  // catalog publication is still held. Keep the original same-baseline case.
  static async checkMissingCatalogPointer(stateRoot: string, moduleId: string, sha256: string, beforeBatch?: () => void): Promise<void> {
    if (moduleId !== "manager.plugin-catalog") return;
    const pending = await fs.readFile(path.join(stateRoot, "pending", moduleId + ".json"), "utf8").catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    if (pending === undefined) {
      // A missing pointer and latch do not prove that the catalog has never been published.
      await scanSourcePatchReceipts(stateRoot, "upgrade", operation => {
        const applies = operation.moduleId === moduleId || operation.proof?.bundleModuleIds?.includes(moduleId)
          || operation.proof?.bundleEntries?.some(entry => entry.moduleId === moduleId);
        if (applies && !((operation.state === "committed" && operation.commitState === "committed")
          || (operation.state === "failed" && operation.commitState === "not_started"))) {
          throw new Error("An unresolved catalog receipt has no confirmed active pointer.");
        }
      }, beforeBatch);
      return;
    }
    const { operationId } = JSON.parse(pending);
    if (typeof operationId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(operationId)) throw new Error("Invalid catalog latch.");
    const operation = JSON.parse(await fs.readFile(path.join(stateRoot, "operations", operationId + ".json"), "utf8")) as SourcePatchOperation;
    if (operation.operationId !== operationId || operation.moduleId !== moduleId || operation.proof?.baselineSha256 !== sha256) {
      throw new Error("Pending catalog upgrade has no confirmed active pointer.");
    }
  }

  static async validateBaselineUpgrade(
    stateRoot: string, moduleId: string, pointer: Pointer, contract: Readonly<Record<string, unknown>>,
    unresolvedBundle = false, beforeBatch?: () => void, check?: CatalogCheck,
  ): Promise<ReadOnlyBaseline | undefined> {
    if (!pointer || !/^[a-f0-9]{64}$/.test(pointer.baselineSha256)
      || pointer.active?.sha256 !== pointer.baselineSha256
      || JSON.stringify(pointer.active.contract) !== JSON.stringify(contract)
      || unresolvedBundle
      || (pointer.operation && (pointer.operation.state !== "committed" || pointer.operation.commitState !== "committed"))) {
      throw new Error("Source patch baseline changed with an active override or unresolved state; explicit rebase is required.");
    }
    const pending = await fs.readFile(path.join(stateRoot, "pending", `${moduleId}.json`), "utf8").catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    });
    if (pending !== undefined && !check) throw new Error("Source patch baseline changed with a pending operation; reconcile it before upgrading.");
    const readOnly = pending !== undefined && check ? await checkCatalogRead(stateRoot, moduleId, pointer, contract, pending, check) : undefined;
    let seen = false;
    // Re-read here. A receipt may have changed after initial bundle recovery.
    await scanSourcePatchReceipts(stateRoot, "upgrade", operation => {
      if (readOnly && operation.operationId === readOnly.operationId) {
        if (seen || JSON.stringify(operation) !== readOnly.evidence) throw new Error("Conflicting pending catalog receipts.");
        seen = true;
        return;
      }
      if ((operation.moduleId === moduleId || operation.proof?.bundleModuleIds?.includes(moduleId)
        || (readOnly && operation.proof?.bundleEntries?.some(entry => entry.moduleId === moduleId))) && !((operation.state === "committed" && operation.commitState === "committed")
        || (operation.state === "failed" && operation.commitState === "not_started"))) {
        throw new Error("Source patch baseline changed with an unresolved receipt; reconcile it before upgrading.");
      }
    }, beforeBatch, readOnly && check?.phase === "startup" ? check.shutdown : undefined);
    if (readOnly && !seen) throw new Error("Pending catalog receipt disappeared.");
    return readOnly;
  }

  private async registerDynamicModule(moduleId: string, candidateSha256: string, contract: Readonly<Record<string, unknown>>, dependencies: Readonly<Record<string, unknown>>): Promise<ModuleState> {
    if (this.closed) throw new SourcePatchError("Source patch service is closed.", 503);
    const compiled = await this.candidates.read(candidateSha256);
    const registrationPath = path.join(this.options.stateRoot, "registrations", `${moduleId}.json`);
    const registration: DynamicRegistration = { schemaVersion: 1, id: moduleId, sha256: candidateSha256, contract, dependencies, state: "preparing" };
    await this.writeJson(registrationPath, registration);
    const worker = new HotPatchProcess(moduleId, compiled, { contract, dependencies, timeoutMs: this.options.workerTimeoutMs });
    const pointer: Pointer = { baselineSha256: candidateSha256, active: { sha256: candidateSha256, contract } };
    const state: ModuleState = { worker, pointer, dependencyHash: sourcePatchDependencyHash(dependencies) };
    try {
      await worker.snapshot();
      if (this.closed) throw new SourcePatchError("Source patch service is closed.", 503);
      await this.writeJson(registrationPath, { ...registration, state: "active" });
      this.dynamicBaselines.add(candidateSha256);
      this.modules.set(moduleId, state);
      return state;
    } catch (error) {
      this.moduleErrors.add(moduleId);
      await worker.stop({ force: true }).catch(() => {});
      throw error;
    }
  }

  private readCandidate(sha256: string, baselineSha256: string) {
    return sha256 === baselineSha256 && !this.dynamicBaselines.has(baselineSha256) ? this.baselines.read(sha256) : this.candidates.read(sha256);
  }

  private async module(id: string): Promise<ModuleState> {
    if (this.closed) throw new SourcePatchError("Source patch service is closed.", 503);
    const pending = this.moduleReady.get(id);
    if (!pending) throw new SourcePatchError("Source patch module was not found.", 404);
    const state = await pending;
    if (this.closed) throw new SourcePatchError("Source patch service is closed.", 503);
    return state;
  }

  private validateBundle(input: SourcePatchBundleRequest): void {
    this.operationId(input.operationId);
    this.validateIdentity(input);
    if (input.action !== "apply-bundle" || !Array.isArray(input.entries) || input.entries.length < 2 || input.entries.length > 128) {
      throw new SourcePatchError("Invalid source patch bundle request.", 400);
    }
    const ids = new Set<string>();
    for (const entry of input.entries) {
      this.moduleId(entry.moduleId);
      if (ids.has(entry.moduleId) || !/^[a-f0-9]{64}$/.test(entry.candidateSha256) || !Number.isSafeInteger(entry.expectedRevision) || entry.expectedRevision < 0) {
        throw new SourcePatchError("Invalid source patch bundle entry.", 400);
      }
      ids.add(entry.moduleId);
    }
  }
  private validate(input: SourcePatchRequest): void {
    this.operationId(input.operationId);
    this.moduleId(input.moduleId);
    if (!["apply", "rollback"].includes(input.action) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
      || (input.action === "apply" && !/^[a-f0-9]{64}$/.test(input.candidateSha256 ?? ""))) {
      throw new SourcePatchError("Invalid source patch publication request.", 400);
    }
    this.validateIdentity(input);
  }

  private validateIdentity(input: Pick<SourcePatchRequest, "applicationGenerationId" | "managerInstanceId" | "pluginGenerationId">): void {
    const current = this.options.runtime.current();
    if (input.applicationGenerationId !== current.applicationGenerationId || input.managerInstanceId !== current.managerInstanceId
      || input.pluginGenerationId !== current.id) throw new SourcePatchError("Source patch application identity is no longer active.", 409);
  }

  private operationId(id: string): void {
    if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) throw new SourcePatchError("Invalid source patch operation ID.", 400);
  }

  private moduleId(id: string): void {
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(id)) throw new SourcePatchError("Invalid source patch module ID.", 400);
  }

  private operationPath(id: string): string { return path.join(this.options.stateRoot, "operations", `${id}.json`); }
  private pointerPath(id: string): string { return path.join(this.options.stateRoot, "active", `${id}.json`); }
  private pendingPath(id: string): string { return path.join(this.options.stateRoot, "pending", `${id}.json`); }

  private async writeJson(target: string, value: unknown, mode: "replace" | "create" = "replace"): Promise<void> {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      const file = await fs.open(temporary, "wx");
      try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
      if (mode === "create") await fs.link(temporary, target);
      else await fs.rename(temporary, target);
    }
    finally { await fs.unlink(temporary).catch(error => { if (error.code !== "ENOENT") throw error; }); }
  }

  private async clearPending(operation: SourcePatchOperation): Promise<void> {
    try {
      const pending = JSON.parse(await fs.readFile(this.pendingPath(operation.moduleId), "utf8")) as { operationId: string };
      if (pending.operationId === operation.operationId) await fs.unlink(this.pendingPath(operation.moduleId));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const state = this.modules.get(operation.moduleId);
    if (state?.uncertainOperation === operation.operationId) {
      state.uncertainOperation = undefined;
      if (state.recoverable && state.worker.hasExited) this.scheduleRecovery(operation.moduleId, state.worker);
    }
  }

  private audit(operation: SourcePatchOperation): void {
    try { this.options.audit?.("source_patch_publication", { operationId: operation.operationId, moduleId: operation.moduleId, state: operation.state }); }
    catch { }
  }
}
