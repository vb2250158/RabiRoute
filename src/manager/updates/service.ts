import { hostname } from "node:os";
import { hashPluginPackage } from "../../plugin-kernel/packageLoader.js";
import { requiredConflict, type ManualChange } from "./changeGuard.js";
import { compare, object, parseCompatibility, type Catalog, type Scope, type Settings } from "./contract.js";
import { hostBytes } from "./host.js";
import { digest, forHost, planUpdates, type Inventory, type Plan } from "./planner.js";
import type { UpdateView } from "../../shared/updateCenterContract.js";
import { relations } from "./relations.js";
import { expected, isRunning, UpdateRunner } from "./runner.js";
import { InstalledRuntime } from "./runtime.js";
import { selectInstalledSource, recoverInstalledSource, type InstalledSourceChoice } from "./installedSource.js";
import { finished, message, presentation, UpdateStore, type Receipt, type Feed } from "./store.js";

const scopes = ["all", "plugins", "host"] as const;
const total = (plan: Plan) => plan.changes.length + Number(!!plan.releaseId);
export type Command = {
  scope?: Scope; planId?: string; jobId?: string; instanceId?: string; confirmed?: boolean; fixed?: boolean; revision?: string;
  strategy?: Settings["strategy"]; channel?: Settings["channel"]; rules?: unknown; retryOf?: string;
};
function requireValue<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("请求缺少必要字段");
  return v;
}

function overview(env: Inventory, feed: Feed, settings: Settings) {
  const catalog = feed.catalog;
  const plans = Object.fromEntries(scopes.map(scope => [scope, planUpdates(env, catalog, scope)])) as Record<Scope, Plan>;
  const latest = [...catalog.hosts].sort((a, b) => compare(b.version, a.version))[0];
  const selected = new Map(plans.plugins.changes.map(c => [c.instanceId, c.to]));
  const rows = env.instances.map(item => {
    const versions = catalog.plugins.filter(p => p.manifest.id === item.manifest.id).map(p => forHost(p, env.host))
      .sort((a, b) => compare(b.manifest.version, a.manifest.version));
    const newest = versions[0];
    const target = versions.find(p => p.manifest.version === selected.get(item.instanceId));
    const manifest = item.manifest;
    return {
      id: item.instanceId, pluginId: manifest.id, name: manifest.displayName ?? manifest.id, icon: manifest.icon,
      description: manifest.description, enabled: item.enabled, pinned: !!item.pinned, current: manifest.version,
      status: item.status, running: item.runningVersion, latest: newest?.manifest.version, notes: newest?.notes,
      reason: plans.plugins.reasons[item.instanceId], rules: item.rules, latestRules: newest?.rules, targetRules: target?.rules,
      requires: manifest.requires, optional: manifest.optional, provides: manifest.provides,
      relations: relations(item, env.host, env.instances),
      latestRelations: newest && newest.manifest.version !== manifest.version ? relations(newest, env.host, env.instances) : undefined
    };
  });
  return { machine: hostname(), settings, revision: env.revision, checked: feed.checked, valid: feed.valid, error: feed.error,
    host: env.host.version, latest: latest?.version, releaseId: env.releaseId, hostRestriction: env.hostRestriction,
    components: env.host.components, availableComponents: [...new Set([...Object.keys(env.host.components), ...Object.keys(latest?.components ?? {})])],
    pluginRestriction: env.pluginRestriction, count: feed.valid ? total(plans.all) : 0, plans, rows };
}

export class UpdateService {
  readonly runner: UpdateRunner;
  private readonly controller = new AbortController();
  private timer?: NodeJS.Timeout;
  private serial: Promise<unknown> = Promise.resolve();
  private summary?: { count: number; checked?: number; error?: string };
  constructor(readonly store: UpdateStore, readonly runtime: InstalledRuntime, readonly readOnly = false,
    private readonly changed: () => void = () => {}) {
    this.runner = new UpdateRunner(store, runtime);
  }
  private exclusive<T>(task: () => Promise<T>) {
    const next = this.serial.then(task, task);
    this.serial = next.catch(() => undefined);
    return next;
  }
  start() {
    if (this.readOnly) return;
    const schedule = (ms: number) => {
      if (this.controller.signal.aborted) return;
      this.timer = setTimeout(() => {
        void this.exclusive(() => this.background()).then(schedule, () => schedule(15 * 60000));
      }, ms);
      this.timer.unref();
    };
    schedule(20000);
  }
  async close() {
    if (this.timer) clearTimeout(this.timer);
    this.controller.abort();
    await this.serial;
    await this.runner.stop();
  }

  /** Restore an interrupted, unconfirmed source before required capabilities
   * start. The existing update worker verifies that same receipt after boot. */
  async prepareSourceRecovery() {
    if (this.readOnly || !this.runtime.ctx.hosted) return;
    await this.exclusive(async () => {
      const job = await this.store.pendingSource();
      if (job) await recoverInstalledSource(this.runtime, this.store, job, this.controller.signal, true);
    });
  }

  async selectSource(id: string, revision: string, selection: InstalledSourceChoice, check: () => void) {
    return this.exclusive(async () => {
      check();
      const job = await this.store.current();
      if (this.readOnly || (job && !finished(job.phase))) throw Object.assign(new Error("当前仅可读取或仍有更新在执行"), { status: 409 });
      const feed = await this.store.feed((await this.store.settings()).channel);
      if (feed.error || (feed.catalog.sequence && !feed.valid)) throw Object.assign(new Error("请先修复更新目录签名或读取错误"), { status: 409 });
      try {
        await selectInstalledSource(this.runtime, this.store, feed.catalog, id, revision, selection, check, this.controller.signal);
      } catch (error) {
        // Keep recovery on the existing scheduler even if it was previously
        // waiting for the next periodic catalog check.
        if (this.timer && (await this.store.pendingSource())?.plan.target === id && !this.controller.signal.aborted) {
          clearTimeout(this.timer); this.start();
        }
        check();
        if ((error as { status?: number }).status === 409) throw error;
        throw Object.assign(new Error("包来源核验或切换未完成，请检查原操作和实际运行包"), { status: 409 });
      } finally { this.summary = undefined; this.changed(); }
    });
  }

  async guard(change: ManualChange): Promise<void> {
    const feed = await this.store.feed((await this.store.settings()).channel);
    const env = await this.runtime.inventory(feed.catalog);
    const manifest = change.manifest ?? (change.enabled ? env.instances.find(p => p.instanceId === change.instanceId)?.manifest : undefined);
    const known = manifest && feed.catalog.plugins.some(p => p.manifest.id === manifest.id && p.manifest.version === manifest.version);
    const revision = known ? await hashPluginPackage(await this.runtime.ctx.source(manifest.id, manifest.version)) : undefined;
    const problem = requiredConflict(env, feed.catalog, change, revision);
    if (problem) throw Object.assign(new Error(problem), { status: 409, code: "PLUGIN_DEPENDENCY_CONFLICT" });
    this.summary = undefined;
  }

  private async background() {
    const current = await this.store.current();
    if (current && !finished(current.phase)) {
      await this.recover(current);
      return 60000;
    }
    const settings = await this.store.settings();
    if (settings.strategy === "manual" || !this.runtime.ctx.hosted) return 15 * 60000;
    // Do not start another scan of the package store while plugins are still
    // starting or the application is retiring the previous generation.
    if (this.runtime.ctx.starting?.()) return 60000;
    const cached = await this.store.feed(settings.channel);
    const due = (cached.checked ?? 0) + 6 * 3600000 - Date.now();
    const result = await this.overview(!cached.valid || due <= 0);
    if (!result.valid) return 15 * 60000;
    if (settings.strategy !== "notify") {
      const plan = result.plans[settings.strategy];
      const latest = await this.store.feed(settings.channel);
      const held = current?.channel === settings.channel && current.sequence === latest.catalog.sequence &&
        (current.rollbackOf || current.phase !== "done");
      if (total(plan) && !plan.attention.length && !plan.blocked && !held && current?.plan.id !== plan.id) {
        await this.apply({ planId: plan.id, scope: settings.strategy }, true, () => this.controller.signal.throwIfAborted());
      }
    }
    return due > 0 ? due : 6 * 3600000;
  }

  private async recover(job: Receipt) {
    if (this.runner.owns(job.id) || isRunning(job)) return;
    if (job.installedSource) {
      await recoverInstalledSource(this.runtime, this.store, job, this.controller.signal);
      this.summary = undefined;
      this.changed();
      return;
    }
    const feed = await this.store.feed(job.channel);
    const env = await this.runtime.inventory(feed.catalog);
    // The host may have closed after committing the overlay but before recording
    // success. Inspect the original group and recover only that group, never
    // submit another installation based on an incomplete progress label.
    if (job.plan.releaseId) {
      if (job.plan.releaseId === env.releaseId && (await this.probe("verify")).ready) {
        job.afterRevision = env.revision;
        job.applied = job.plan.changes.map(c => c.instanceId);
        job.phase = "done"; job.message = "已确认原更新任务生效";
      } else if (env.releaseId === job.previousRelease) {
        job.phase = "restored"; job.message = "中断后已确认原宿主仍在运行";
      } else { job.phase = "failed"; job.message = "宿主已变化，请检查更新记录"; }
    } else if (job.activeGroup !== undefined && job.groupBefore) {
      const changes = job.plan.changes.filter(c => c.group === job.activeGroup);
      const ids = changes.map(c => c.instanceId);
      if (changes.every(c => env.instances.some(p => p.instanceId === c.instanceId && p.manifest.version === c.to))) {
        try {
          await this.runtime.verify(job.expected!.filter(p => ids.includes(p.id)), this.controller.signal);
          job.applied.push(...ids);
          job.afterRevision = env.revision;
        } catch {
          if (job.afterRevision !== env.revision) throw new Error("更新后插件配置已经改变，无法自动覆盖");
          await this.runtime.restore(job.groupBefore, env.revision, () => this.controller.signal.throwIfAborted());
          await this.runtime.ctx.reconcile();
          await this.runtime.verify(job.original!.filter(p => ids.includes(p.id)), this.controller.signal, changes.filter(c => c.install).map(c => c.instanceId));
          job.reverted.push(...ids);
        }
      }
      job.phase = job.applied.length === job.plan.changes.length ? "done" : job.applied.length ? "partial" : "restored";
      job.message = `中断后已核对，${job.applied.length} 项已生效，${job.reverted.length} 项已恢复`;
    } else {
      job.phase = job.applied.length ? "partial" : "cancelled";
      job.message = "上次更新已中断，请重新检查剩余项目";
    }
    this.store.record(job);
  }

  private async overview(refresh = false): Promise<UpdateView> {
    const settings = await this.store.settings();
    const feed = await this.store.feed(settings.channel, refresh, this.controller.signal);
    const env = await this.runtime.inventory(feed.catalog);
    const view = overview(env, feed, settings);
    const changed = this.summary?.count !== view.count || this.summary.checked !== view.checked || this.summary.error !== view.error;
    this.summary = { count: view.count, checked: view.checked, error: view.error };
    if (changed) this.changed();
    const job = await this.store.current();
    return { ...view, readOnly: this.readOnly, job: job ? presentation(job) : undefined,
      rollback: job?.phase === "done" && !job.rollbackOf && job.afterRevision === env.revision &&
        (!job.plan.releaseId || job.plan.releaseId === env.releaseId) ? job.id : undefined };
  }

  private async apply(args: Command, automatic: boolean, check: () => void) {
    const settings = await this.store.settings();
    const feed = await this.store.feed(settings.channel);
    if (!feed.valid) throw new Error(feed.error ?? "请先检查更新");
    const current = await this.store.current();
    if (current && current.plan.id === args.planId &&
      (current.id !== args.retryOf || !finished(current.phase) || current.phase === "done")) return presentation(current);
    const env = await this.runtime.inventory(feed.catalog);
    const plan = planUpdates(env, feed.catalog, requireValue(args.scope), args.instanceId);
    if (args.planId !== plan.id) throw new Error("可用版本或本机状态已改变，请重新检查");
    if (plan.blocked || !total(plan)) throw new Error(plan.blocked ?? "当前没有可以应用的更新");
    if (plan.attention.length && !args.confirmed) throw new Error("请确认补装项目和新增权限");
    return this.observe(await this.runner.start(env, feed.catalog, plan, automatic, check));
  }

  private observe(job: ReturnType<typeof presentation>) {
    this.summary = undefined;
    this.changed();
    // Update the Home badge even when no browser has the update page open.
    // The installer keeps its own receipt when ownership moves to a new Host.
    void this.runner.idle().then(() => this.exclusive(async () => {
      if (this.controller.signal.aborted) return;
      const last = await this.store.current();
      if (last?.id === job.id && finished(last.phase)) await this.overview();
    })).catch(() => { /* The next status request re-reads the durable receipt. */ });
    return job;
  }

  private async rollback(id: string, check: () => void) {
    const prior = await this.store.current();
    if (prior?.rollbackOf === id) return presentation(prior);
    if (prior?.id !== id || prior.phase !== "done" || prior.rollbackOf || !prior.before) throw new Error("只能恢复最近一次成功更新");
    const feed = await this.store.feed(prior.channel);
    const env = await this.runtime.inventory(feed.catalog);
    const host = !!prior.plan.releaseId;
    if (prior.afterRevision !== env.revision || (host && (!feed.valid || prior.plan.releaseId !== env.releaseId || !prior.previousRelease)) ||
      prior.expected?.some(p => !env.instances.some(i => i.instanceId === p.id && i.manifest.version === p.version && i.enabled === p.enabled))) {
      throw new Error("更新后安装状态已改变，无法直接恢复");
    }
    const plan: Plan = { ...prior.plan, id: digest(["restore", id, env.revision]), host: prior.previousHost, bytes: 0,
      releaseId: host ? prior.previousRelease : undefined, components: prior.previousComponents,
      changes: prior.plan.changes.map(c => ({ ...c, from: c.to, to: c.from ?? "未安装" })) };
    if (host) plan.bytes = hostBytes(env, feed.catalog, plan) + feed.catalog.hosts.find(h => h.releaseId === plan.releaseId)!.asset.bytes;
    return this.observe(await this.runner.start(env, feed.catalog, plan, false, check, prior));
  }

  private async probe(action: string) {
    const job = await this.store.current();
    if (!job || !job.worker || finished(job.phase)) return { ready: false };
    const state = await this.runtime.actual();
    const env = await this.runtime.inventory((await this.store.feed(job.channel)).catalog, state);
    const identity = { generation: env.generation, jobId: job.id, revision: env.revision };
    if (action === "preflight") return { ...identity, ready: env.revision === job.beforeRevision &&
      job.generation === env.generation && JSON.stringify(expected(env)) === JSON.stringify(job.original) &&
      !this.runtime.busy(job.plan) };
    const rows = env.releaseId === job.plan.releaseId ? job.expected : env.releaseId === job.previousRelease ? job.original : undefined;
    if (!rows || env.generation === job.generation) return { ...identity, ready: false };
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(30000)]);
    try {
      const pending = await this.runtime.readiness(rows, state, signal);
      return { ...identity, ready: !pending };
    } catch { return { ...identity, ready: false }; }
  }

  async request(action: string, args: Command, check: () => void) {
    check();
    if (action === "preflight" || action === "verify") return this.probe(action);
    if (action === "history") return { jobs: await this.store.history() };
    if (action === "summary") {
      const job = await this.store.current();
      return { ...this.summary, count: this.summary?.count ?? 0, job: job && presentation(job) };
    }
    if (action === "cancel" && !this.readOnly) { this.runner.cancel(requireValue(args.jobId)); return { cancelled: true }; }
    return this.exclusive(async () => {
      check();
      if (action === "status") return this.overview();
      if (action === "preview" || action === "author") {
        const feed = await this.store.feed((await this.store.settings()).channel);
        const env = await this.runtime.inventory(feed.catalog);
        const item = env.instances.find(p => p.instanceId === args.instanceId);
        if (!item) throw new Error("当前插件不存在");
        if (action === "preview") return planUpdates(env, feed.catalog, "plugins", item.instanceId);
        const version = object(args.rules, "update.json").version;
        if (typeof version !== "string") throw new Error("请填写发布版本");
        // Preview a future release without changing either the installed manifest or a published version.
        const manifest = { ...item.manifest, version };
        const rules = parseCompatibility(args.rules, manifest);
        const draft = { manifest, rules };
        const latest = [...feed.catalog.hosts].sort((a, b) => compare(b.version, a.version))[0];
        return { rules, relations: relations(draft, env.host, env.instances),
          ...(latest && compare(latest.version, env.host.version) > 0 && { latest: relations(draft, latest, env.instances) }) };
      }
      if (this.readOnly) throw new Error("当前为只读模式");
      if (action === "apply") return this.apply(args, false, check);
      if (action === "rollback") return this.rollback(requireValue(args.jobId), check);
      const job = await this.store.current();
      if (job && !finished(job.phase)) throw new Error("请先等待当前更新结束");
      if (action === "check") return this.overview(true);
      if (action === "settings") {
        check();
        this.store.saveSettings({ strategy: requireValue(args.strategy), channel: requireValue(args.channel) });
        this.summary = undefined;
        if (this.timer) { clearTimeout(this.timer); this.start(); }
      } else if (action === "pin") {
        await this.runtime.pin(requireValue(args.instanceId), requireValue(args.fixed), requireValue(args.revision), check);
      } else throw new Error("无效的更新操作");
      return this.overview();
    });
  }
}
