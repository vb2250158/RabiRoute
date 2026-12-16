// Runs as the current interactive user outside the application's Windows Job.
// All launch arguments are identifiers. Installer paths come from verified metadata.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir, rmdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { applySignedUpgrade, createWindowsUpgradeOwner } from "./rabilink-host-upgrade.mjs";
import { UpdateStore, finished, readJson } from "../dist/manager/updates/store.js";
import { verifyCatalog } from "../dist/manager/updates/catalog.js";
import { matches } from "../dist/manager/updates/download.js";
import { assetsFor, componentSet, hostFile, hostPair } from "../dist/manager/updates/host.js";

async function checkApplication(host, id, operation) {
  const endpoint = new URL(`/api/updates/${operation}`, host.manager);
  if (endpoint.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) throw new Error("UPGRADE_MANAGER_NOT_LOCAL");
  const result = await fetch(endpoint, { redirect: "error", signal: AbortSignal.timeout(45000) });
  if (!result.ok) return false;
  const { data } = await result.json();
  return data?.generation === host.generation && data?.jobId === id && data?.ready === true ? data : false;
}

export async function runUpdateWorker(store, job, owner, check = checkApplication) {
  const cached = await readJson(store.feedPath(job.channel), undefined);
  if (!cached || !["main", "stable"].includes(job.channel)) throw new Error("UPGRADE_CATALOG_REQUIRED");
  const catalog = verifyCatalog(cached.raw, job.channel, { keys: store.keys });
  const plan = hostPair(catalog, job.previousRelease, job.plan.releaseId);
  if (catalog.sequence !== job.sequence || (!job.rollbackOf && plan.target.version === plan.previous.version)) throw new Error("UPGRADE_PLAN_CHANGED");
  const live = await owner.current();
  if (live.generation !== job.generation || live.releaseId !== plan.previous.releaseId) throw new Error("UPGRADE_ORIGINAL_HOST_CHANGED");
  const options = release => release === plan.target ? job.plan.components : job.previousComponents;
  const stage = async release => {
    for (const a of assetsFor(release, options(release) ?? [])) {
      if (!await matches(hostFile(store, release, a), a)) throw new Error("UPGRADE_DIGEST_MISMATCH");
    }
    return release;
  };
  const record = state => {
    switch (state.state) {
      case "installing": job.phase = "applying"; job.message = "正在切换 RabiRoute，稍后将自动连接"; break;
      case "rolling_back": job.phase = "restoring"; job.message = "新版未通过检查，正在恢复原版"; break;
      case "rolled_back":
        job.phase = "restored";
        job.message = "已恢复原来的宿主和插件";
        job.reverted = job.plan.changes.map(change => change.instanceId);
        break;
      case "completed":
        job.phase = "done";
        job.message = job.rollbackOf ? "已恢复上次更新前的版本" : "宿主和插件已生效";
        job.applied = job.plan.changes.map(change => change.instanceId);
        break;
    }
    store.record(job);
  };
  return applySignedUpgrade(plan, {
    current: owner.current, pointer: owner.pointer, record, stage,
    async install(release) {
      const files = componentSet(release, options(release) ?? []);
      if (!files.length || !files.some(c => c.required)) throw new Error("UPGRADE_COMPONENTS_REQUIRED");
      if (release === plan.target && !(await check(live, job.id, "preflight"))) throw new Error("UPGRADE_PLAN_CHANGED");
      await owner.install(hostFile(store, release, release.asset), ["/RABIUPDATE=1", "/COMPONENTS=" + files.map(c => c.wizard).join(",")]);
    },
    async ready(release, oldGeneration) {
      if (release === plan.target) {
        job.phase = "checking";
        job.message = "正在确认宿主、插件和页面资源";
        store.record(job);
      }
      const next = await owner.ready(release, oldGeneration);
      const end = Date.now() + 180000;
      do {
        try {
          const verified = await check(next, job.id, "verify");
          if (verified) {
            if (release === plan.target) job.afterRevision = verified.revision;
            return;
          }
        } catch { /* The new generation may still be registering its public APIs. */ }
        await delay(1500);
      } while (Date.now() < end);
      throw new Error("UPGRADE_PLUGINS_NOT_READY");
    }
  });
}

async function main(root, releaseId, id) {
  if (process.platform !== "win32" || process.arch !== "x64" || !path.isAbsolute(root) ||
      !/^\d+\.\d+\.\d+-[a-f0-9]{12}$/.test(releaseId) || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("UPGRADE_INVALID_TARGET");
  const store = new UpdateStore(root);
  const lock = path.join(root, "data", "rabilink", "host-upgrade", "running");
  await mkdir(path.dirname(lock), { recursive: true });
  await mkdir(lock);
  try {
    const job = await store.current();
    if (!job || job.id !== id || job.previousRelease !== releaseId || job.worker || job.phase !== "applying") return;
    job.worker = { pid: process.pid, started: Date.now() };
    store.record(job);
    try {
      await runUpdateWorker(store, job, createWindowsUpgradeOwner(root));
    } catch (error) {
      if (!finished(job.phase)) {
        job.message = job.phase === "restoring" ? "自动恢复未完成，请检查本机安装状态" :
          error.message === "UPGRADE_PLAN_CHANGED" ? "任务或插件状态已改变，已停止切换" : "宿主安装未完成，请检查更新记录";
        job.phase = "failed";
        job.failures.push(/^[A-Z_]+$/.test(error.message) ? error.message : "UPGRADE_INSTALL_FAILED");
        store.record(job);
      }
      throw error;
    }
  } finally { await rmdir(lock); }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(...process.argv.slice(2)).catch(() => { process.exitCode = 1; });
}
