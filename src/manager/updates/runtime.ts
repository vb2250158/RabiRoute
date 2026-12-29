import path from "node:path";
import { readFile, statfs } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginCatalogApiContext } from "../pluginCatalogRoutes.js";
import type { PluginProfileSettings, ReleaseSelections, PluginSelection } from "../../plugin-runtime-host/profileSettings.js";
import type { PluginPackageStore } from "../pluginPackageStore.js";
import type { PluginManifest } from "../../plugin-kernel/types.js";
import type { WebPluginModule } from "../webPluginModules.js";
import type { GatewayEndpointPluginInstance } from "../../runtime/gatewayListenerRuntime.js";
import { compare, testedOn, versionPattern, type Catalog, type PublishedPackage } from "./contract.js";
import type { Instance } from "./relations.js";
import { bundledBuild, forHost, type Change, type Inventory, type Plan } from "./planner.js";
import { readJson, type Receipt } from "./store.js";

type Management = NonNullable<PluginCatalogApiContext["management"]>;
type Actual = { instanceId: string; pluginId: string; installed: boolean; version: string; runningVersion?: string; runningPackageHash?: string;
  status: string; manifest?: PluginManifest; initialization?: { state?: string }; retiringActivations?: unknown[]; missingCapabilities: string[] };
type Observation = { instances: Actual[]; revision: string; applicationGenerationId: string };
type Context = {
  root: string; packageRoot: string; profile: PluginProfileSettings; management: Management; store: PluginPackageStore;
  source: (id: string, version: string) => Promise<string>; capabilities: string[];
  reconcile: () => Promise<void>; modules: () => readonly WebPluginModule[];
  readModule: (id: string, rev: string, entry: string) => Promise<{ source: Buffer }>;
  busy: (instances: string[] | undefined) => string | undefined;
  starting?: () => boolean;
  gateways?: () => ReadonlyMap<string, readonly GatewayEndpointPluginInstance[]>;
  hosted: boolean; configuredProfile: boolean; trustManaged: boolean; trustBundled?: boolean;
  unobservedGateway?: () => boolean;
};
export function findRelease(catalog: Catalog, c: Change) {
  const p = catalog.plugins.find(item => item.manifest.id === c.pluginId && item.manifest.version === c.to);
  if (!p) throw new Error("更新计划已过期，请重新检查");
  return p;
}
type Pointer = { appId: string; releaseId: string; versionPath: string; payloadSha256: string; componentsInstalled?: string };
export const compatibleRuntime = () => process.platform === "win32" && process.arch === "x64";

export class InstalledRuntime {
  private version?: string;
  constructor(readonly ctx: Context) {}
  private async packageVersion() {
    if (this.version) return this.version;
    const value = JSON.parse((await readFile(path.join(this.ctx.packageRoot, "package.json"), "utf8")).replace(/^\uFEFF/, ""));
    if (!versionPattern.test(value.version)) throw new Error("本机宿主版本无效");
    return this.version = String(value.version);
  }
  async actual() {
    return await this.ctx.management.list({ assertCurrent() {} }) as Observation;
  }
  async inventory(catalog: Catalog, observed?: Observation): Promise<Inventory> {
    const { root, packageRoot, profile } = this.ctx;
    const [version, state, settings, pointer, privateChannel] = await Promise.all([
      this.packageVersion(), observed ?? this.actual(), profile.snapshot(), readJson<Pointer | undefined>(path.join(root, "current.json"), undefined),
      readJson<{ enabled?: boolean }>(path.join(root, "data", "rabilink", "host-upgrade.json"), {})
    ]);
    if (state.revision !== settings.revision) throw new Error("插件配置已改变，请重新检查更新");
    const host = { version, capabilities: this.ctx.capabilities, components: { node: process.versions.node, rabiroute: version } };
    const instances: Instance[] = [];
    const installed = new Map(state.instances.map(s => [s.instanceId, s]));
    const rollback = catalog.hosts.find(h => h.releaseId === pointer?.releaseId && h.payloadSha256 === pointer?.payloadSha256);
    let issue: string | undefined;
    const lookup = new Map(catalog.plugins.map(p => [p.manifest.id + "@" + p.manifest.version, p]));
    for (const configured of settings.profile.instances) {
      const row = installed.get(configured.id);
      if (!row?.manifest) { issue = "有插件缺少运行清单，请先在已安装页修复"; continue; }
      const manifest = row.manifest;
      const entry = lookup.get(manifest.id + "@" + manifest.version);
      const included = rollback && bundledBuild(rollback, manifest.id, manifest.version);
      const signedBuild = !!included && included.revision === row.runningPackageHash;
      const same = entry && (signedBuild || row.runningPackageHash === entry.revision);
      const localBuild = !!entry && row.runningVersion === row.version && !!row.runningPackageHash && !same;
      const rules = same ? forHost(entry, signedBuild && rollback ? rollback : host).rules : testedOn(manifest, version);
      const reason = row.retiringActivations?.length || (row.runningVersion && row.runningVersion !== row.version) ? "上次切换尚未完成" : undefined;
      if (configured.enabled && reason) issue ??= `${manifest.displayName ?? manifest.id} ${reason}`;
      instances.push({ instanceId: configured.id, manifest, rules, enabled: configured.enabled, pinned: settings.pinnedInstances?.includes(configured.id),
        status: row.status, runningVersion: row.runningVersion, revision: row.runningPackageHash, signedBuild, localBuild, reason });
    }
    const valid = compatibleRuntime() && this.ctx.hosted && !this.ctx.configuredProfile && pointer?.appId === "io.rabiroute.windows" &&
      versionPattern.test(version) && pointer.releaseId === version + "-" + pointer.payloadSha256?.slice(0, 12) &&
      pointer.versionPath === "versions/" + pointer.releaseId && !path.relative(path.join(root, pointer.versionPath), packageRoot);
    const selected = pointer?.componentsInstalled?.split(",").map(x => x.trim());
    if (rollback) for (const a of rollback.archives) {
      if (a.required || !selected || selected.includes(a.id)) Object.assign(host.components, { [a.id]: rollback.version });
    }
    const pluginRestriction = !compatibleRuntime() ? "当前仅支持 Windows x64" :
      !this.ctx.trustManaged ? "当前进程内插件加载范围不含本地包库，请检查 RABIROUTE_PLUGIN_IN_PROCESS_ROOTS" : undefined;
    const hostRestriction = !valid ? "当前为源码环境或自定义安装，无法自动切换宿主" :
      privateChannel.enabled ? "正在使用内网签名升级渠道，请在原渠道更新宿主" :
      !rollback ? "当前宿主缺少可验证的恢复包，请先安装签名正式版" :
      rollback.capabilities.length !== host.capabilities.length || rollback.capabilities.some(cap => !host.capabilities.includes(cap)) ?
        "本机宿主能力与发布记录不一致，请核对安装版本" :
      settings.diagnostics.length ? "请先修复插件设置" : issue ?? pluginRestriction;
    const gateways = new Map<string, string[]>();
    for (const [id, rows] of this.ctx.gateways?.() ?? []) for (const row of rows) {
      const owners = gateways.get(row.instanceId) ?? [];
      owners.push(id);
      gateways.set(row.instanceId, owners);
    }
    for (const ids of gateways.values()) ids.sort();
    return { host, gateways, generation: state.applicationGenerationId, revision: settings.revision, releaseId: valid ? pointer!.releaseId : undefined,
      instances, removed: settings.removedInstances.map(p => p.package), hostRestriction, pluginRestriction };
  }

  async pin(id: string, fixed: boolean, revision: string, assertCurrent: () => void) {
    const current = await this.ctx.profile.snapshot();
    const instance = current.profile.instances.find(i => i.id === id);
    if (!instance || current.revision !== revision) throw new Error("插件配置已改变，请重新检查更新");
    if (fixed === !!current.pinnedInstances?.includes(id)) return;
    if (!fixed) {
      const old = await this.ctx.profile.selections();
      const keep = { id, package: instance.package, version: instance.version, grants: instance.grants, enabled: instance.enabled };
      const newState = await this.ctx.profile.selectVersions({ ...old, instances: [...old.instances.filter(p => p.id !== id), keep] }, revision, assertCurrent);
      revision = newState.revision;
    }
    await this.ctx.management.update(id, { expectedRevision: revision, ...(fixed ? { version: instance.version } : { followPackageMigrations: true }) }, { assertCurrent });
  }

  async space(bytes: number, expansion = 0) {
    const folder = await statfs(this.ctx.root);
    if (folder.bavail * folder.bsize < bytes + expansion + 128 * 1024 * 1024) throw new Error("磁盘空间不足，请释放空间后再试");
  }
  busy(plan: Plan) { return this.ctx.busy(plan.releaseId ? undefined : plan.changes.map(c => c.instanceId)); }
  async retain(p: Instance, check: () => void) {
    const { id, version } = p.manifest;
    const source = await this.ctx.source(id, version);
    return this.ctx.store.importDirectory(source, check, { id, version, revision: p.revision, useManagedSelection: true });
  }
  async import(file: string, p: PublishedPackage, check: () => void) {
    return this.ctx.store.importVerifiedRelease(file, { ...p.manifest, manifest: p.manifest, revision: p.revision }, check);
  }
  async commit(revision: string, changes: Change[], check: () => void, release?: Catalog["hosts"][number], bundled?: Plan["bundled"]) {
    const { profile } = this.ctx;
    const current = await profile.snapshot();
    if (current.revision !== revision) throw new Error("插件配置已改变，请重新检查更新");
    const installed = new Map(current.profile.instances.map(p => [p.id, p]));
    const saved = await profile.selections();
    const selections = new Map<string, PluginSelection>(saved.instances.map(s => [s.id, s]));
    const excluded = new Set(saved.excluded);
    if (release) {
      for (const { id, package: pluginId, version, enabled, grants } of installed.values()) {
        selections.set(id, { id, package: pluginId, version, enabled, grants });
      }
      // Only explicit additions may join a host upgrade. A newly bundled plugin
      // must not silently change the operator's installed set.
      for (const p of release.bundled) if (!installed.has(p.instanceId)) excluded.add(p.instanceId);
    }
    for (const change of changes) {
      const old = installed.get(change.instanceId);
      if (old?.version !== change.from || (old && old.package !== change.pluginId) ||
        current.pinnedInstances?.includes(change.instanceId) || (old && compare(change.to, old.version) <= 0)) {
        throw new Error("插件已固定或发生变化，请重新检查更新");
      }
      excluded.delete(change.instanceId);
      selections.set(change.instanceId, { id: change.instanceId, package: change.pluginId, version: change.to,
        enabled: old?.enabled ?? true, grants: [...new Set([...(old?.grants ?? []), ...change.permissions])] });
    }
    const prefer = release ? bundled?.map(b => b.pluginId + "@" + b.version) : saved.bundled;
    return profile.selectVersions({ schemaVersion: 1, instances: [...selections.values()], excluded: [...excluded],
      ...(!release && saved.managedRecovery && { managedRecovery: saved.managedRecovery }),
      ...(prefer?.length && { bundled: prefer }) }, revision, check, release?.releaseId);
  }
  async restore(before: ReleaseSelections, revision: string, check: () => void) {
    return this.ctx.profile.selectVersions(before, revision, check);
  }
  /** The worker polls externally. Check one coherent generation per request and
   * avoid re-reading dozens of Web entries while any activation is pending. */
  async readiness(expected: NonNullable<Receipt["expected"]>, state: Observation, signal: AbortSignal, gone: string[] = []) {
    signal.throwIfAborted();
    const rows = new Map(state.instances.map(p => [p.instanceId, p]));
    if (gone.some(id => rows.has(id))) return "正在确认新增插件已移除";
    const web: Actual[] = [];
    const gateways = this.ctx.gateways?.();
    for (const item of expected) {
      const row = rows.get(item.id);
      if (!row || !row.installed || row.version !== item.version || row.retiringActivations?.length ||
          (item.enabled ? row.status !== "active" || row.runningVersion !== item.version || row.missingCapabilities?.length ||
          (item.revision && row.runningPackageHash !== item.revision) || row.initialization?.state
          : row.runningVersion || row.status !== "disabled")) {
        const reason = `${row?.manifest?.displayName ?? item.id} 未能完成初始化或旧版本尚未退出`;
        if (row?.status === "failed" || row?.initialization?.state === "failed") throw new Error(reason);
        return reason;
      }
      // Wait for every previously active Gateway to publish the same bytes as Manager.
      if (item.enabled) for (const id of item.gateways ?? []) {
        const published = gateways?.get(id)?.find(p => p.instanceId === item.id);
        if (published?.state !== "active" || published.packageId !== row.pluginId ||
            published.version !== item.version || published.packageHash !== row.runningPackageHash) {
          return `正在等待消息网关加载 ${row.manifest?.displayName ?? item.id}`;
        }
      }
      if (item.enabled && row.manifest?.entries.web) web.push(row);
    }
    if (!web.length) return;
    const modules = this.ctx.modules();
    for (const row of web) {
      signal.throwIfAborted();
      const module = modules.find(m => m.pluginId === row.pluginId && m.version === row.version &&
        m.instances.some(i => i.instanceId === row.instanceId));
      if (!module || module.resourceIssue || !(await this.ctx.readModule(module.id, module.rev, module.entryPath).catch(() => undefined))?.source.length) {
        return `${row.manifest?.displayName ?? row.instanceId} 的页面资源尚未切换`;
      }
    }
    signal.throwIfAborted();
  }
  async verify(expected: NonNullable<Receipt["expected"]>, signal: AbortSignal, gone: string[] = []) {
    const deadline = Date.now() + 120000;
    let failure = "正在确认插件已生效";
    do {
      signal.throwIfAborted();
      const pending = await this.readiness(expected, await this.actual(), signal, gone);
      if (!pending) return;
      failure = pending;
      await delay(750, undefined, { signal });
    } while (Date.now() < deadline);
    throw new Error(failure);
  }
}
