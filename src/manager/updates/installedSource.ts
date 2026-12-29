import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parsePluginManifest } from "../../plugin-kernel/manifest.js";
import { hashPluginPackage, verifyReleasedPluginPackage } from "../../plugin-kernel/packageLoader.js";
import { PluginSettingsConflict, type ReleaseSelections } from "../../plugin-runtime-host/profileSettings.js";
import { requiredConflict } from "./changeGuard.js";
import { hashPattern, type Catalog } from "./contract.js";
import type { InstalledRuntime } from "./runtime.js";
import { digest } from "./planner.js";
import { readJson, type Receipt, type UpdateStore } from "./store.js";

export type InstalledSourceChoice = {
  target: "bundled" | "restore";
  expectedVersion: string;
  expectedPinned: boolean;
  releaseId: string;
  payloadSha256: string;
  runningPackageHash: string;
  targetPackageHash: string;
};

type Entry = { path: string; size: number; sha256: string };
function conflict(message: string): never {
  throw Object.assign(new Error(message), { status: 409, code: "PLUGIN_INSTALLED_SOURCE_CONFLICT" });
}

/** Use the same payload projection as create-windows-release-manifest.mjs.
 * Only the active installation is eligible. This never admits new archives. */
async function packageFiles(root: string, relative: string, choice: InstalledSourceChoice) {
  const manifest = JSON.parse(await readFile(path.join(root, "release-manifest.json"), "utf8"));
  if (manifest.schemaVersion !== 1 || manifest.appId !== "io.rabiroute.windows" ||
      manifest.releaseId !== choice.releaseId || manifest.payloadSha256 !== choice.payloadSha256 ||
      manifest.packageVersion + "-" + choice.payloadSha256.slice(0, 12) !== choice.releaseId ||
      !Array.isArray(manifest.files)) conflict("正在运行的发行版清单已改变");
  const digest = createHash("sha256"), files = new Map<string, Entry>();
  for (const item of manifest.files as Entry[]) {
    digest.update(item.path + "\0" + item.size + "\0" + item.sha256 + "\n");
    if (item.path.startsWith(relative)) files.set(item.path.slice(relative.length), item);
  }
  if (digest.digest("hex") !== choice.payloadSha256 || !files.size) conflict("随附包与已安装的发行版不一致");
  return files;
}

type Proof = NonNullable<ReleaseSelections["managedRecovery"]>[string];
type Target = NonNullable<Receipt["expected"]>[number];

function chosen(before: ReleaseSelections, key: string, proof: Proof, bundled: boolean): ReleaseSelections {
  const keys = new Set(before.bundled);
  if (bundled) keys.add(key); else keys.delete(key);
  // Preserve an explicit root and digest in BOTH directions. Deleting the
  // approved hash on restore would allow fallback to another package root.
  const next = { ...before, managedRecovery: { ...before.managedRecovery, [key]: proof } };
  if (keys.size) next.bundled = [...keys]; else delete next.bundled;
  return next;
}

async function installation(runtime: InstalledRuntime, choice: InstalledSourceChoice) {
  const { ctx } = runtime, { root, packageRoot, store, profile } = ctx;
  const pointer = await readJson<{ appId: string; releaseId: string; payloadSha256: string; versionPath: string } | undefined>(
    path.join(root, "current.json"), undefined);
  const shipped = path.join(packageRoot, "dist", "plugins", "packages");
  const local = path.join(root, "data", "plugins", "packages");
  const expectedProfile = path.join(packageRoot, "dist", "plugins", "profiles", "desktop.json");
  if (ctx.configuredProfile || !profile.options.bundledComponentRoot ||
      path.relative(profile.options.bundledComponentRoot, packageRoot) || path.relative(profile.options.profilePath, expectedProfile) ||
      path.relative(expectedProfile, await realpath(expectedProfile))) conflict("仅允许当前安装的默认插件配置切换来源");
  if (!ctx.hosted || !ctx.trustManaged || !ctx.trustBundled || !store.options.bundledRoot ||
      pointer?.appId !== "io.rabiroute.windows" || pointer.releaseId !== choice.releaseId ||
      pointer.payloadSha256 !== choice.payloadSha256 || pointer.versionPath !== "versions/" + pointer.releaseId ||
      path.relative(packageRoot, path.join(root, pointer.versionPath)) || path.relative(local, store.options.managedRoot) ||
      path.relative(shipped, store.options.bundledRoot) || path.relative(local, profile.catalogRoots.managedRoot) ||
      path.relative(shipped, profile.catalogRoots.root)) conflict("宿主或包来源已改变");
  return { shipped, local };
}

async function verified(runtime: InstalledRuntime, choice: InstalledSourceChoice, plugin: string, proof: Proof, bundled: boolean) {
  const { local, shipped } = await installation(runtime, choice);
  const version = choice.expectedVersion;
  const source = path.join(bundled ? shipped : local, encodeURIComponent(plugin), version);
  if (path.relative(source, await realpath(source))) conflict("已安装包目录已改变");
  const hash = bundled ? await verifyReleasedPluginPackage(source, await packageFiles(runtime.ctx.packageRoot,
    "dist/plugins/packages/" + encodeURIComponent(plugin) + "/" + version + "/", choice)) : await hashPluginPackage(source);
  if (hash !== (bundled ? proof.bundled : proof.managed)) conflict("已安装包与批准的摘要不一致");
  return source;
}

async function confirm(runtime: InstalledRuntime, plugin: string, target: Target, signal: AbortSignal) {
  await runtime.verify([target], signal);
  const actual = (await runtime.actual()).instances.find(item => item.instanceId === target.id);
  if (!actual || !target.revision || actual.runningPackageHash !== target.revision || actual.status !== "active" ||
      actual.runningVersion !== target.version || actual.retiringActivations?.length || actual.initialization?.state ||
      actual.manifest?.entries.gateway && runtime.ctx.unobservedGateway?.() ||
      actual.manifest?.entries.web && !runtime.ctx.modules().some(m => m.pluginId === plugin &&
        m.version === target.version && m.rev === target.revision && m.instances.some(i => i.instanceId === target.id))) {
    conflict("插件、网关或页面仍未完成切换");
  }
}

function matches(job: Receipt | undefined, id: string, plugin: string, choice: InstalledSourceChoice, proof: Proof) {
  const request = job?.installedSource?.choice;
  return job?.id === proof.owner && job.plan.target === id && job.plan.changes[0]?.pluginId === plugin &&
    request?.releaseId === choice.releaseId && request.payloadSha256 === choice.payloadSha256 &&
    request.expectedVersion === choice.expectedVersion && proof.instanceId === id &&
    proof.managed === (request.target === "bundled" ? request.runningPackageHash : request.targetPackageHash) &&
    proof.bundled === (request.target === "bundled" ? request.targetPackageHash : request.runningPackageHash);
}

function record(store: UpdateStore, job: Receipt, signal: AbortSignal, phase: Receipt["phase"], message: string, start = false) {
  signal.throwIfAborted();
  job.phase = phase; job.message = message;
  store.record(job, start);
}

/** Only this operation's release-local key may be recovered. Never replay the
 * original request or restore an old settings snapshot over a later edit. */
export async function recoverInstalledSource(runtime: InstalledRuntime, store: UpdateStore, receipt: Receipt,
  signal: AbortSignal, boot = false) {
  const job = await store.pendingSource();
  if (!job?.installedSource || job.id !== receipt.id) return;
  const { choice, priorInactive } = job.installedSource;
  const { ctx } = runtime, id = job.plan.target!, plugin = job.plan.changes[0]!.pluginId, version = choice.expectedVersion;
  if (!ctx.hosted || ctx.configuredProfile) return;
  await installation(runtime, choice);
  const key = plugin + "@" + version;
  signal.throwIfAborted();
  const { profile } = ctx;
  const snapshot = await profile.snapshot(), before = await profile.selections(), proof = before.managedRecovery?.[key];
  if (!proof || proof.owner !== job.id) {
    const unchanged = snapshot.revision === job.beforeRevision;
    record(store, job, signal, unchanged ? "cancelled" : "failed",
      unchanged ? "原请求未改变包来源" : "包来源已由其他操作变更，已保留现状");
    return;
  }
  const rows = snapshot.profile.instances.filter(i => i.package === plugin && i.version === version);
  if (!matches(job, id, plugin, choice, proof) || rows.length !== 1 || rows[0]?.id !== id || !rows[0].enabled ||
      !!snapshot.pinnedInstances?.includes(id) !== choice.expectedPinned) {
    record(store, job, signal, "failed", "原实例、版本或固定状态已改变，已保留现状");
    return;
  }
  // An explicit repair of a cold-start failure must never reselect the failed
  // package. Otherwise an unconfirmed change returns to the known-good build.
  const bundled = choice.target === "restore" && !priorInactive;
  const selected = !!before.bundled?.includes(key);
  const target = (priorInactive ? job.expected : job.original)![0]!;
  if (target.id !== id || target.version !== version || target.revision !== (bundled ? proof.bundled : proof.managed)) {
    record(store, job, signal, "failed", "恢复摘要与原操作不符，已保留现状"); return;
  }
  await verified(runtime, choice, plugin, proof, bundled);
  const state = await runtime.actual(), current = state.instances.find(row => row.instanceId === id);
  if (state.revision !== snapshot.revision || current?.retiringActivations?.length || current?.initialization?.state ||
      (boot ? current?.runningVersion : ctx.busy([id]))) return;
  if ((await store.pendingSource())?.id !== job.id) return;
  signal.throwIfAborted();
  if (job.phase !== "restoring") record(store, job, signal, "restoring", "正在确认原操作与可信包来源");
  if (selected !== bundled) {
    const restored = await profile.selectVersions(chosen(before, key, proof, bundled), snapshot.revision, () => {
      signal.throwIfAborted();
      if (!boot && ctx.busy([id])) conflict("该插件仍有进行中的任务");
    });
    job.afterRevision = restored.revision;
  } else job.afterRevision = snapshot.revision;
  // At boot only the settings owner may work. Let normal startup own activation.
  if (boot) return;
  signal.throwIfAborted();
  await ctx.reconcile();
  await confirm(runtime, plugin, target, signal);
  const latest = await profile.selections();
  if (latest.managedRecovery?.[key]?.owner !== job.id || !!latest.bundled?.includes(key) !== bundled ||
      (await store.pendingSource())?.id !== job.id) return;
  if (priorInactive) job.applied = [id]; else job.reverted = [id];
  record(store, job, signal, priorInactive ? "done" : "restored", "已核对原操作并确认恢复包运行");
}

/** Same-version installed builds only. A recovery point is durable before
 * changing the selection, even if the settings owner's read-back fails. */
export async function selectInstalledSource(runtime: InstalledRuntime, store: UpdateStore, catalog: Catalog, id: string,
  revision: string, choice: InstalledSourceChoice, check: () => void, lifetime: AbortSignal) {
  const { ctx } = runtime, { profile } = ctx;
  if (ctx.configuredProfile) conflict("自定义插件配置不支持按发行版切换包来源");
  const env = await runtime.inventory(catalog);
  const snapshot = await profile.snapshot(), before = await profile.selections();
  if (env.revision !== revision || snapshot.revision !== revision) throw new PluginSettingsConflict();
  const entry = env.instances.find(p => p.instanceId === id);
  const adopting = choice.target === "bundled";
  const priorInactive = choice.target === "restore" && !!entry && !entry.runningVersion && !entry.revision &&
    ["failed", "inactive", "waiting_dependency"].includes(entry.status ?? "");
  if (!entry || !entry.enabled || !!entry.pinned !== choice.expectedPinned ||
      entry.manifest.version !== choice.expectedVersion || entry.reason ||
      !priorInactive && (entry.status !== "active" || entry.runningVersion !== entry.manifest.version ||
        entry.revision !== choice.runningPackageHash) ||
      !hashPattern.test(choice.runningPackageHash) || !hashPattern.test(choice.targetPackageHash) ||
      choice.targetPackageHash === choice.runningPackageHash) conflict("请先核对当前实例、运行包和固定版本");
  if (!env.releaseId || env.releaseId !== choice.releaseId || !hashPattern.test(choice.payloadSha256) ||
      env.pluginRestriction || ctx.busy([id]) || entry.manifest.entries.gateway && ctx.unobservedGateway?.()) {
    conflict("当前宿主或网关暂时无法确认本机包来源");
  }
  const { id: plugin, version } = entry.manifest, key = plugin + "@" + version;
  if (snapshot.profile.instances.filter(p => p.package === plugin && p.version === version).length !== 1) {
    conflict("同一版本有多个实例，请分别核对共享包");
  }
  const prior = before.managedRecovery?.[key];
  const proof: Proof = { instanceId: id, owner: randomUUID(),
    managed: adopting ? choice.runningPackageHash : choice.targetPackageHash,
    bundled: adopting ? choice.targetPackageHash : choice.runningPackageHash };
  if ((!adopting && (choice.target !== "restore" || !prior)) || !!before.bundled?.includes(key) === adopting) {
    conflict("仅可从当前已确认的来源切换");
  }
  if (prior) {
    const original = await store.job(prior.owner);
    const confirmed = original?.phase === "done" && original.applied.includes(id) ? original.expected?.[0]
      : original?.phase === "restored" && original.reverted.includes(id) ? original.original?.[0] : undefined;
    if (prior.managed !== proof.managed || prior.bundled !== proof.bundled ||
        !matches(original, id, plugin, choice, prior) || confirmed?.revision !== choice.runningPackageHash ||
        confirmed.id !== id || confirmed.version !== version) conflict("仅可切换本机原操作核准的包");
  }
  const published = catalog.hosts.find(h => h.releaseId === choice.releaseId);
  if (published && (published.payloadSha256 !== choice.payloadSha256 || !published.bundled.some(p =>
      p.pluginId === plugin && p.version === version && p.revision === proof.bundled))) conflict("随附包与已签名目录不一致");
  const currentSource = await verified(runtime, choice, plugin, proof, !adopting);
  if (path.relative(currentSource, await ctx.source(plugin, version))) conflict("当前包来源发生变化");
  const destination = await verified(runtime, choice, plugin, proof, adopting);
  const manifest = parsePluginManifest(JSON.parse(await readFile(path.join(destination, "rabi.plugin.json"), "utf8")));
  if (!isDeepStrictEqual(entry.manifest, manifest)) conflict("插件声明不同，请按版本更新");
  const problem = requiredConflict(env, catalog, { instanceId: id, manifest, expectedRevision: revision }, choice.targetPackageHash);
  if (problem) conflict(problem);
  const state = await runtime.actual(), current = state.instances.find(p => p.instanceId === id);
  await installation(runtime, choice);
  if (state.revision !== revision || state.applicationGenerationId !== env.generation || !current ||
      current.runningPackageHash !== entry.revision || current.status !== entry.status ||
      current.retiringActivations?.length || current.initialization?.state || ctx.busy([id])) {
    conflict("切换前宿主或插件状态已改变，请重新核对");
  }
  const target = { id, version, enabled: true, gateways: env.gateways?.get(id) };
  const job: Receipt = {
    id: proof.owner, installedSource: { choice, priorInactive }, generation: env.generation,
    previousRelease: env.releaseId, previousHost: env.host.version, beforeRevision: revision,
    plan: { id: digest([id, revision, choice]), target: id, scope: "plugins", host: env.host.version, bytes: 0,
      changes: [{ instanceId: id, pluginId: plugin, name: manifest.displayName ?? plugin, from: version, to: version,
        bytes: 0, permissions: [], group: 0, install: false }], reasons: {}, attention: [] },
    phase: "applying", message: "正在切换已安装包来源", channel: catalog.channel, sequence: catalog.sequence,
    automatic: false, created: Date.now(), updated: Date.now(), received: 0, applied: [], reverted: [], failures: [],
    original: [{ ...target, revision: choice.runningPackageHash }], expected: [{ ...target, revision: choice.targetPackageHash }]
  };
  check(); lifetime.throwIfAborted();
  store.record(job, true);
  try {
    const saved = await profile.selectVersions(chosen(before, key, proof, adopting), revision, () => {
      check(); lifetime.throwIfAborted();
      if (ctx.busy([id])) conflict("该实例正在处理任务，请稍后检查");
    });
    job.afterRevision = saved.revision;
    record(store, job, lifetime, "checking", "正在确认运行包和页面来源");
    await ctx.reconcile();
    await confirm(runtime, plugin, job.expected![0]!, lifetime);
    if ((await profile.snapshot()).revision !== saved.revision || (await store.pendingSource())?.id !== job.id) {
      conflict("切换期间状态已改变");
    }
    job.applied = [id];
    record(store, job, lifetime, "done", "已确认目标包生效");
  } catch (error) {
    // Shutdown revokes the current owner. A new owner resumes the same
    // receipt before loading required capabilities, without replaying the PATCH.
    if (!lifetime.aborted) await recoverInstalledSource(runtime, store, job, lifetime);
    throw error;
  }
}
