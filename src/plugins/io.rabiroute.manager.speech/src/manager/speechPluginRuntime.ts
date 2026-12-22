import path from "node:path";
import { SpeechIngressStore } from "@rabiroute/host-api/speechIngressStore";
import { ManagerSpeechControl, SpeechControlError, type ManagerSpeechControlDependencies } from "./speechControl.js";
import { SpeechRuntimeControl } from "./speechRuntimeControl.js";
import { SpeechModelManager } from "./speechModelManager.js";
import { SelectionSpeechSettingsStore, selectionSpeechSettingsPath } from "./selectionSpeechSettings.js";
import { SpeechApiOwner, createSpeechApiOperations } from "./speechApiOperations.js";
import type { SpeechApiContext } from "@rabiroute/host-api/manager/speechApiContext";
import type { SpeechModelManagementSnapshot } from "@rabiroute/host-api/shared/speechModelManagement";
import { createPluginServicePort } from "@rabiroute/host-api/runtime/pluginServicePort";
import { createPeerSpeechAdapter } from "../peerTunnel/speechAdapter.js";
import type { PeerTunnelRuntime } from "@rabiroute/host-api/peerTunnel/runtime";
import type { SpeechServerDirectory } from "@rabiroute/host-api/shared/peerTunnelContract";

export type SpeechPluginPorts = Readonly<{
  rootDir: string;
  packageRoot: string;
  managedEndpoint?: () => boolean;
  control: Omit<ManagerSpeechControlDependencies, "speechIngressStore" | "localSpeech">;
  api: Omit<SpeechApiContext, "speechControl" | "speechRuntimeControl" | "speechModelManager" | "selectionSpeechSettings" | "speechIngressStore">;
  currentService(capability: string): unknown;
  modelChanged(snapshot: SpeechModelManagementSnapshot): void;
  reportError(reason: string, error: unknown): void;
  peerRuntime(): Pick<PeerTunnelRuntime, "selected" | "fetch"> | undefined;
  computeTarget(): string | undefined;
  runCompute?<T>(deviceId: string, operation: () => Promise<T>): Promise<T>;
  computeServers?(): Promise<SpeechServerDirectory>;
  requestNeedsEngine?(method: string, pathname: string): boolean;
}>;

/** The service package owns every speech business instance; the host supplies only ports. */
function createSpeechResources(ports: SpeechPluginPorts) {
  const speechIngressStore = new SpeechIngressStore(path.join(ports.rootDir, "data", "speech", "messages"), path.join(ports.rootDir, "data", "speech", "deliveries"));
  const selectionSpeechSettings = new SelectionSpeechSettingsStore(selectionSpeechSettingsPath(ports.rootDir));
  const speechModelManager = new SpeechModelManager({ rootDir: ports.rootDir, packageRoot: ports.packageRoot, onChange: ports.modelChanged });
  const speechRuntimeControl = new SpeechRuntimeControl({ rootDir: ports.rootDir, packageRoot: ports.packageRoot,
    serviceUrl: ports.control.serviceUrl, managedEndpoint: ports.managedEndpoint, ensureDependencies: allowFirstInstall => speechModelManager.ensureRuntime(allowFirstInstall) });
  const subscribed = (route: ReturnType<ManagerSpeechControlDependencies["route"]>) => route && ({
    ...route, speechEnabled: route.speechEnabled && Boolean(ports.currentService("endpoint.speech@1")),
    rabiLinkEnabled: route.rabiLinkEnabled === true && Boolean(ports.currentService("endpoint.rabilink@1"))
  });
  const speechControl = new ManagerSpeechControl({ ...ports.control, speechIngressStore, localServiceUrl: () => speechRuntimeControl.serviceUrl(),
    localSpeech: createPeerSpeechAdapter(ports.peerRuntime, ports.computeTarget, () => speechRuntimeControl.serviceUrl(),
      (method, pathname, guard) => {
        if (ports.api.readOnly() || !ports.requestNeedsEngine?.(method, pathname)) return;
        const owner = ports.currentService("manager.speech@1") as { assertCurrent(): void } | undefined;
        if (!owner) throw new SpeechControlError("语音服务暂不可用。", 503);
        const assertCurrent = () => { owner.assertCurrent(); guard?.(); };
        return speechRuntimeControl.ensureReady(assertCurrent);
      }, () => speechRuntimeControl.inspectStatus()),
    route: id => subscribed(ports.control.route(id)), routes: () => ports.control.routes().map(route => subscribed(route)!) });
  return { speechControl, speechRuntimeControl, speechModelManager, speechIngressStore, selectionSpeechSettings,
    reconfiguration: undefined as Promise<void> | undefined,
    drains: new Set<Promise<void>>(), operations: new Set<Promise<unknown>>(), shutdown: undefined as Promise<void> | undefined };
}

export type SpeechPluginResources = ReturnType<typeof createSpeechResources>;
export function createSpeechPluginRuntime(ports: SpeechPluginPorts, previous?: { resources: SpeechPluginResources }, instanceId = "") {
  const resources = previous?.resources ?? createSpeechResources(ports);
  let ready = false;
  let publishReady!: () => void;
  const readiness = new Promise<void>(resolve => { publishReady = resolve; });
  const available = <T extends object>(owner: T) => createPluginServicePort(() => {
    if (!ready || !service.isCurrent()) throw new SpeechControlError("Speech service is unavailable or waiting for its previous activation to retire.", 409);
    return owner;
  });
  const speechControl = available(resources.speechControl), speechRuntimeControl = available(resources.speechRuntimeControl);
  const speechModelManager = available(resources.speechModelManager), speechIngressStore = available(resources.speechIngressStore);
  const selectionSpeechSettings = available(resources.selectionSpeechSettings);
  const speechApiContext: SpeechApiContext = Object.freeze({ ...ports.api,
    speechControl, speechRuntimeControl, speechModelManager, speechIngressStore, selectionSpeechSettings });
  const service = Object.freeze({ instanceId, resources, speechControl, speechRuntimeControl, speechModelManager, speechIngressStore, selectionSpeechSettings,
    SpeechApiOwner, createSpeechApiOperations, speechApiContext,
    invokeOnComputeTarget<T>(deviceId: string, operation: () => Promise<T>): Promise<T> {
      if (typeof deviceId !== "string" || deviceId.length > 200) throw new SpeechControlError("模型服务电脑编号无效。", 400);
      if (deviceId && !ports.runCompute) throw new SpeechControlError("远端模型服务不可用。", 503);
      return service.runAcceptedWork(async () => {
        const result = ports.runCompute ? await ports.runCompute(deviceId, operation) : await operation();
        service.assertCurrent();
        return result;
      });
    },
    computeServers(): Promise<SpeechServerDirectory> {
      return service.runAcceptedWork(() => ports.computeServers?.() ?? Promise.resolve({ selectedDeviceId: "", peers: [] }));
    },
    isCurrent: () => ports.currentService("manager.speech@1") === service,
    replacementOwnsResources: () => {
      const current = ports.currentService("manager.speech@1") as { resources?: unknown } | undefined;
      return current !== service && current?.resources === resources;
    },
    markReady: () => { ready = true; publishReady(); },
    whenReady: () => readiness,
    runAcceptedWork<T>(operation: () => Promise<T>): Promise<T> {
      service.assertCurrent();
      const configuration = resources.reconfiguration;
      const pending = Promise.resolve(configuration).then(() => { service.assertCurrent(); return operation(); });
      resources.operations.add(pending);
      void pending.then(() => resources.operations.delete(pending), () => resources.operations.delete(pending));
      return pending;
    },
    reconcileConfiguration() {
      if (!service.isCurrent() || !ready) return;
      const previous = resources.reconfiguration;
      const accepted = [...resources.operations];
      const pending = Promise.resolve(previous).catch(() => undefined).then(async () => {
        await Promise.allSettled(accepted);
        if (!service.isCurrent() || !ready) return;
        await resources.speechRuntimeControl.reconfigure(service.assertCurrent);
        const localHost = new URL(resources.speechRuntimeControl.serviceUrl()).hostname.toLowerCase();
        if (service.isCurrent() && ready && ["127.0.0.1", "localhost", "[::1]"].includes(localHost))
          await resources.speechControl.reconcileMicrophone(service.assertCurrent);
      }).catch(error => {
        // Retirement joins this handoff; original resource owners still confirm their own shutdown below.
        if (!service.isCurrent() || !ready) return;
        throw error;
      });
      resources.reconfiguration = pending;
      resources.drains.add(pending);
      const finish = () => {
        resources.drains.delete(pending);
        if (resources.reconfiguration === pending) resources.reconfiguration = undefined;
      };
      void pending.then(finish, error => {
        finish();
        if (service.isCurrent() && ready) ports.reportError("speech configuration", error);
      });
    },
    reconcile(reason = "manager startup") {
      if (!service.isCurrent() || !ready) return;
      void resources.speechRuntimeControl.start(undefined, false)
        .then(() => service.isCurrent() && ready ? resources.speechControl.reconcileMicrophone(service.assertCurrent) : undefined)
        .catch(error => { if (service.isCurrent() && ready) ports.reportError(reason, error); });
    },
    assertCurrent() { if (!ready || !service.isCurrent()) throw new SpeechControlError("Speech activation is no longer current.", 409); },
    stopResources() {
      ready = false;
      return resources.shutdown ??= (async () => {
        const results: PromiseSettledResult<unknown>[] = await Promise.allSettled([...resources.drains]);
        // Business failures belong to their original callers. Joining completed
        // ASR/TTS work does not turn its failure into an unconfirmed shutdown.
        await Promise.allSettled([...resources.operations]);
        results.push(...await Promise.allSettled([
          Promise.resolve().then(() => resources.speechRuntimeControl.releaseOwnedRuntime()),
          Promise.resolve().then(() => resources.speechModelManager.stop())
        ]));
        const failure = results.find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      })();
    }
  });
  return service;
}
