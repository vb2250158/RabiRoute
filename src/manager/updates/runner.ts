import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Catalog } from "./contract.js";
import { download } from "./download.js";
import { launchWorker, stageHost, trimHostDownloads } from "./host.js";
import type { Inventory, Plan } from "./planner.js";
import { InstalledRuntime, findRelease } from "./runtime.js";
import { finished, message, presentation, type Phase, type Receipt, type UpdateStore } from "./store.js";

export function expected(env: Inventory): NonNullable<Receipt["expected"]> {
  return env.instances.map(p => ({ id: p.instanceId, version: p.manifest.version, enabled: p.enabled, revision: p.revision,
    gateways: env.gateways?.get(p.instanceId) }));
}
function checkFeed(catalog: Catalog) {
  if (Date.parse(catalog.expiresAt) <= Date.now()) throw new Error("更新目录已过期，请重新检查");
}
export function isRunning(job: Receipt) {
  if (finished(job.phase)) return false;
  if (job.worker) {
    try { process.kill(job.worker.pid, 0); return true; } catch { return false; }
  }
  return false;
}

export class UpdateRunner {
  private current?: { task: Promise<void>; controller: AbortController; job: Receipt };
  private closing = false;
  constructor(readonly store: UpdateStore, readonly runtime: InstalledRuntime, readonly launch = launchWorker) {}
  private record(job: Receipt, phase: Phase, text: string) {
    job.phase = phase;
    job.message = text;
    this.store.record(job);
  }
  async stop() {
    this.closing = true;
    this.current?.controller.abort();
    await this.current?.task;
  }
  async idle() { await this.current?.task; }
  owns(id: string) { return this.current?.job.id === id; }
  cancel(id: string) {
    if (this.current?.job.id !== id || !["downloading", "waiting"].includes(this.current.job.phase)) throw new Error("已经开始切换，请等待安装或恢复完成");
    this.current.controller.abort();
  }
  async start(env: Inventory, catalog: Catalog, plan: Plan, automatic: boolean, assertCurrent: () => void, prior?: Receipt) {
    const active = await this.store.current();
    if (active?.plan.id === plan.id && !finished(active.phase)) return presentation(active);
    if (this.closing || this.current || (active && !finished(active.phase))) throw new Error("已有更新在进行，请查看当前进度");
    const before = await this.runtime.ctx.profile.selections();
    const state = await this.runtime.ctx.profile.snapshot();
    if (state.revision !== env.revision) throw new Error("插件状态已变化，请重新检查");
    const job: Receipt = {
      id: randomUUID(), plan, automatic, created: Date.now(), updated: Date.now(), received: 0, sequence: catalog.sequence,
      phase: "downloading", message: "正在准备更新和恢复点", generation: env.generation,
      previousRelease: env.releaseId, previousHost: env.host.version, previousComponents: Object.keys(env.host.components),
      before, beforeRevision: env.revision, channel: catalog.channel, applied: [], reverted: [], failures: [],
      original: expected(env), rollbackOf: prior?.id
    };
    if (plan.releaseId || !prior) checkFeed(catalog);
    assertCurrent();
    this.store.record(job, true);
    const controller = new AbortController();
    const task = this.execute(job, env, catalog, controller.signal, prior).catch(async error => {
      // A launch receipt may have been lost after the independent worker took
      // ownership. Never overwrite its progress or dispatch the same job twice.
      const durable = await this.store.job(job.id);
      if (durable?.worker || (durable && finished(durable.phase))) return;
      if (controller.signal.aborted && ["waiting", "downloading"].includes(job.phase)) {
        this.record(job, "cancelled", "已取消，原版继续运行");
      } else if (!this.closing) {
        job.failures.push(message(error));
        this.record(job, job.applied.length ? "partial" : "failed", message(error));
      }
    }).finally(() => { this.current = undefined; });
    this.current = { task, job, controller };
    void task.catch(() => { /* Keep the last durable receipt for recovery. */ });
    return presentation(job);
  }

  private async waitForIdle(job: Receipt, signal: AbortSignal) {
    let since = 0;
    while (true) {
      signal.throwIfAborted();
      const busy = this.runtime.busy(job.plan);
      if (busy) since = 0;
      else since ||= Date.now();
      if (since && Date.now() - since >= (job.plan.releaseId ? 3000 : 600)) return;
      const next = busy ? `正在等待${busy}，完成后会自动继续` : "正在确认可以安全切换";
      if (job.phase !== "waiting" || job.message !== next) this.record(job, "waiting", next);
      await delay(busy ? 2500 : 650, undefined, { signal });
    }
  }

  private async execute(job: Receipt, env: Inventory, catalog: Catalog, signal: AbortSignal, prior?: Receipt) {
    const runtime = this.runtime, plan = job.plan;
    const check = () => signal.throwIfAborted();
    const ids = new Set(plan.changes.map(c => c.instanceId));
    const originals = env.instances.filter(p => plan.releaseId || ids.has(p.instanceId));
    const wanted = new Map(job.original!.filter(p => plan.releaseId || ids.has(p.id)).map(p => [p.id, { ...p }]));
    const bundled = new Map(plan.bundled?.map(b => [b.pluginId + "@" + b.version, b.revision]));
    let last = 0, transferred = 0;
    const report = (bytes: number) => {
      job.received = transferred + bytes;
      if (Date.now() - last >= 750) { last = Date.now(); this.store.record(job); }
    };
    // Reserve room for the unpacked release and a verified recovery copy.
    // Recheck just before switching, since the machine may have been busy for hours.
    const expansion = plan.releaseId ? catalog.hosts.filter(h => h.releaseId === plan.releaseId || h.releaseId === env.releaseId)
      .reduce((size, h) => size + (h.installedBytes ?? h.asset.bytes * 3), 0) : 0;
    if (plan.releaseId) await trimHostDownloads(this.store, catalog, job);
    await runtime.space(plan.bytes, expansion);
    if (!prior) {
      const staged = new Set<string>();
      for (const item of originals) {
        check();
        const key = item.manifest.id + "@" + item.manifest.version;
        const included = bundled.get(key);
        if (included) {
          wanted.get(item.instanceId)!.revision = included;
          continue;
        }
        if (staged.has(key)) continue;
        if (!plan.releaseId && job.before?.bundled?.includes(key)) continue;
        // A hot selection must survive a future release without that package.
        // For a host switch only retain versions missing from the new bundle.
        const carried = catalog.hosts.find(h => h.releaseId === plan.releaseId)?.bundled.some(b =>
          b.pluginId === item.manifest.id && b.version === item.manifest.version && catalog.plugins.some(p =>
            p.manifest.id === b.pluginId && p.manifest.version === b.version && p.revision === item.revision));
        if (!carried && !(plan.releaseId && ids.has(item.instanceId))) await runtime.retain(item, check);
        staged.add(key);
      }
      for (const change of plan.changes) {
        check();
        const p = findRelease(catalog, change);
        const included = bundled.get(change.pluginId + "@" + change.to);
        wanted.set(change.instanceId, { ...wanted.get(change.instanceId), id: change.instanceId,
          version: change.to, enabled: true, revision: included ?? p.revision });
        if (included) continue;
        if (staged.has(p.asset.sha256)) continue;
        job.message = `正在下载并校验 ${change.name}`;
        const file = await download(p.asset, this.store.cache, { signal, request: this.store.request, progress: report });
        await runtime.import(file, p, check);
        transferred += p.asset.bytes;
        staged.add(p.asset.sha256);
      }
    }
    job.expected = prior ? prior.original : [...wanted.values()];
    if (plan.releaseId) {
      job.message = "正在准备宿主安装包和恢复包";
      this.store.record(job);
      await stageHost(this.store, catalog, job, signal, report);
    }
    job.received = plan.bytes;
    await this.waitForIdle(job, signal);
    const live = await runtime.inventory(catalog);
    if (env.revision !== live.revision || env.generation !== live.generation || env.releaseId !== live.releaseId ||
        JSON.stringify(expected(live)) !== JSON.stringify(job.original)) throw new Error("插件或宿主状态已改变，请重新检查更新");
    if (plan.releaseId || !prior) checkFeed(catalog);
    check();
    if (plan.releaseId) {
      const release = catalog.hosts.find(h => h.releaseId === plan.releaseId)!;
      await runtime.space(0, expansion);
      if (!prior) await runtime.commit(env.revision, plan.changes, check, release, plan.bundled);
      check();
      this.record(job, "applying", "准备切换宿主，正在启动独立更新程序");
      try { await this.launch(this.store.root, runtime.ctx.packageRoot, job); }
      catch {
        // Inspect the original receipt even when the launcher times out.
        if (!(await this.store.job(job.id))?.worker) throw new Error("独立更新程序未能启动，已保留原版");
      }
      for (let i = 0; i < 60; i++) {
        const record = await this.store.job(job.id);
        if (record?.worker || signal.aborted) return;
        await delay(500);
      }
      throw new Error("未收到独立更新程序的启动回执");
    }
    if (prior) {
      if (!prior.before) throw new Error("缺少原版本恢复点");
      this.record(job, "restoring", "正在恢复上次更新前的插件版本");
      const restored = await runtime.restore(prior.before, env.revision, check);
      job.afterRevision = restored.revision;
      try {
        await runtime.ctx.reconcile();
        await runtime.verify(prior.original!.filter(p => ids.has(p.id)), signal, prior.plan.changes.filter(c => c.install).map(c => c.instanceId));
      } catch (error) {
        await runtime.restore(job.before!, restored.revision, check);
        await runtime.ctx.reconcile();
        await runtime.verify(job.original!.filter(p => ids.has(p.id)), signal);
        throw error;
      }
      job.reverted = [...ids];
      this.record(job, "done", "已恢复上次更新前的版本");
      return;
    }
    let revision = env.revision;
    for (const group of new Set(plan.changes.map(c => c.group))) {
      if (runtime.busy(plan)) await this.waitForIdle(job, signal);
      checkFeed(catalog);
      const changes = plan.changes.filter(c => c.group === group);
      const members = changes.map(c => c.instanceId);
      job.activeGroup = group;
      job.groupBefore = await runtime.ctx.profile.selections();
      job.groupRevision = revision;
      check();
      this.record(job, "applying", `正在安装 ${changes.map(c => c.name).join("、")}`);
      const selected = await runtime.commit(revision, changes, check);
      job.afterRevision = revision = selected.revision;
      this.record(job, "checking", "正在确认运行版本、初始化和页面资源");
      try {
        await runtime.ctx.reconcile();
        await runtime.verify(job.expected!.filter(p => members.includes(p.id)), signal);
        job.applied.push(...members);
      } catch (error) {
        check();
        job.failures.push(message(error));
        this.record(job, "restoring", "正在恢复受影响的插件，其他插件保持现状");
        const restored = await runtime.restore(job.groupBefore, revision, check);
        job.afterRevision = revision = restored.revision;
        await runtime.ctx.reconcile();
        await runtime.verify(job.original!.filter(p => members.includes(p.id)), signal, changes.filter(c => c.install).map(c => c.instanceId));
        job.reverted.push(...members);
      }
      delete job.activeGroup;
      delete job.groupBefore;
      this.store.record(job);
    }
    if (job.reverted.length) this.record(job, job.applied.length ? "partial" : "restored",
      `${job.applied.length} 项已生效，${job.reverted.length} 项已恢复`);
    else this.record(job, "done", `${job.applied.length} 个插件已更新并生效`);
  }
}
