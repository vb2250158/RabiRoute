import { createVideoContracts } from "./contracts.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { VideoService, VideoError } from "./service.mjs";
import { VideoModels } from "./models.mjs";
import { VideoAssets } from "./assets.mjs";
import { VideoProjects } from "./projects.mjs";
import { WorkbenchRuns } from "./workbenchRuns.mjs";
import { createWorkbenchAutomation } from "./workbenchAutomation.mjs";
import { RemoteVideoCompute } from "./remoteCompute.mjs";
import { createVideoApiEvents, createVideoOperationsOwner } from "./apiOwner.mjs";
import { createExternalModelOperations } from "./externalModelOperations.mjs";

async function waitForPreviousOwner(retirement, signal) {
  let onAbort;
  try {
    await Promise.race([retirement, new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    })]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Candidate state is read-only; shared recovery and component preparation belong to the published activation. */
export function createVideoPluginLifecycle({ identity, signal, http, host, api, runtime, catalog, modelServices, videoModels, inference }) {
  const events = createVideoApiEvents(catalog), registrations = [];
  let service, models, assets, computeAssets, runs, prepared = false, published = false, ready = false;
  let retiring = false, closeFlight, startup;
  const assertReady = () => { if (!ready || retiring) throw new VideoError("视频服务正在准备或停止。", 503); };
  const automation = createWorkbenchAutomation({ owner: () => runs, assertReady });
  const preparations = new Set();
  const assertPreparing = () => {
    signal.throwIfAborted();
    if (retiring) throw new Error("Video preparation is retiring.");
  };
  const prepare = async operation => {
    assertPreparing();
    const completion = Promise.resolve().then(() => { assertPreparing(); return operation(); });
    preparations.add(completion);
    try { const value = await completion; assertPreparing(); return value; }
    finally { preparations.delete(completion); }
  };
  const publish = (name, data) => {
    if (!published || retiring) return;
    http.publishManagerEvent("plugin_event", { instanceId: identity.instanceId, name, data });
    if(data?.jobId)runs?.onMediaChanged(data.jobId);
    events.publish(name, data);
  };
  const remote = () => new RemoteVideoCompute(runtime, catalog,
    (name, data) => { if (published && !retiring) http.publishManagerEvent("plugin_event", { instanceId: identity.instanceId, name, data }); }, service.jobs.values());
  const close = () => closeFlight ??= (async () => {
    retiring = true; ready = false;
    if (assets) assets.closed = true;
    if (computeAssets) computeAssets.closed = true;
    const pending = new Set();
    const started = performance.now();
    const report = setTimeout(() => console.warn("[RabiRoute Video retirement pending]", JSON.stringify({
      instanceId: identity.instanceId, activationId: identity.activationId,
      elapsedMs: Math.round(performance.now() - started), pending: [...pending],
    })), 2500);
    report.unref();
    const closeStage = (stage, operation) => {
      pending.add(stage);
      return Promise.resolve().then(operation).finally(() => pending.delete(stage));
    };
    try {
      await closeStage("candidate-preparation", () => Promise.allSettled([...preparations]));
      // A post-publication preparation may still own native I/O. Join it before
      // shutdown can save jobs or release this runtime's process leases.
      if (startup) await closeStage("post-publication-startup", () => startup.catch(() => {}));
      const settled = await Promise.allSettled([
        ...registrations.map((registration, index) => closeStage(`operation-registration-${index + 1}`, () => registration.dispose())),
        closeStage("video-events", () => events.close()),
        closeStage("media-probe", () => runtime.stopMediaProbe()),
        ...(models ? [closeStage("model-installer", () => models.close())] : []),
        ...(runs ? [closeStage("workbench-runs", () => runs.close(closeStage))] : []),
        closeStage("video-runtime", async () => {
          if (!service) return runtime.stop();
          await service.close();
          for (const job of service.jobs.values()) runs?.onMediaChanged(job.id);
        }),
      ]);
      runtime.modelCallHistory?.close();
      const failure = settled.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    } finally { clearTimeout(report); }
  })();
  return Object.freeze({
    automation,
    async prepare() {
      let stage = "native service snapshot";
      try {
        assertPreparing();
        service = new VideoService(runtime, catalog, publish);
        service.videoModels = videoModels;
        await prepare(() => service.initialize({ recover: false, signal }));
        assets = new VideoAssets(runtime); service.assets = assets;
        computeAssets = new VideoAssets({ ...runtime, stateRoot: path.join(runtime.stateRoot, "compute"), inspectAsset: (id, kind, access) => runtime.inspectAsset(id, kind, access, true) });
        service.computeAssets = computeAssets; service.remote = remote();
        const projects = new VideoProjects({ ...runtime, workbenchProjectsRoot: await runtime.workbenchProjectRoot?.(),
          onCanvasSaved: data => publish("workbench.canvas-saved", data) });
        runs = new WorkbenchRuns(runtime, projects, service, publish, modelServices);
        service.cli = runs.cli;
        stage = "model snapshot";
        models = new VideoModels(runtime, catalog, () => publish("video.models", {})); await prepare(() => models.initialize({ signal }));
        stage = "executable contracts";
        const nativeContext = { contracts: createVideoContracts(catalog), runtime, catalog, service, models, assets, computeAssets, projects, runs, events, readJsonBody: http.readJsonBody, assertReady };
        const owner = createVideoOperationsOwner(nativeContext);
        const definitions = host.createOperations({ ...nativeContext, owner });
        const external = runtime.externalModelApi && createExternalModelOperations({
          ...nativeContext, owner, videoModels, inference, ...runtime.externalModelApi
        });
        await prepare(async () => {
          registrations.push(await api.registerOperationsAsync([...definitions.operations, ...(external?.operations ?? [])], signal));
        });
        registrations.push(api.registerHttpProxies([...definitions.proxies, ...(external?.proxies ?? [])]));
        prepared = true;
        return close;
      } catch (cause) {
        await close().catch(() => {});
        throw new Error(`Video activation failed during ${stage}.`, { cause });
      }
    },
    publication: Object.freeze({
      publish() {
        if (!prepared || retiring) throw new Error("Video activation must be prepared before publication.");
        published = true;
      },
      rollback() { published = false; ready = false; },
      afterPublish({ previousRetirement, signal }) {
        return startup ??= (async () => {
          const assertCurrent = () => { signal.throwIfAborted(); if (!published || retiring) throw new Error("Video activation is retiring."); };
          let stage = "previous-owner-retirement", started = performance.now();
          const runStage = async (name, operation) => {
            assertCurrent();
            stage = name;
            started = performance.now();
            await operation();
            assertCurrent();
          };
          const reportAbort = () => console.warn("[RabiRoute Video startup interrupted]", JSON.stringify({
            instanceId: identity.instanceId, activationId: identity.activationId,
            stage, elapsedMs: Math.round(performance.now() - started),
          }));
          signal.addEventListener("abort", reportAbort, { once: true });
          try {
            await runStage("previous-owner-retirement", () => waitForPreviousOwner(previousRetirement, signal));
            // Recover from the previous owner's final receipts after it drains.
            await runStage("recover-video-jobs", () => service.initialize({ signal }));
            await runStage("read-model-settings", () => models.initialize({ signal }));
            service.remote = remote();
            await runStage("recover-workbench-runs", () => runs.initialize({ signal }));
            if (!runtime.readOnly) {
              await runStage("prepare-component-directory", () => fs.mkdir(runtime.componentRoot, { recursive: true }));
              await runStage("install-component-probe", () => fs.copyFile(new URL("./inspect-media.py", import.meta.url), path.join(runtime.componentRoot, "inspect-media.py")));
            }
            ready = true;
            if (!runtime.readOnly) service.pump();
            if (!runtime.readOnly) runs.cli.start?.();
          } catch (cause) {
            if (signal.aborted) throw signal.reason;
            throw new Error(`Video startup failed during ${stage}.`, { cause });
          } finally {
            signal.removeEventListener("abort", reportAbort);
          }
        })();
      },
      retire: close
    })
  });
}
