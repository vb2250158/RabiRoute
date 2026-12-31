import { h, ref, type Component } from "vue";
import { webReleaseQuery } from "./webRelease";
import { webPluginRecoverySnapshot } from "./pluginCatalogRecovery";
import { checkWebRuntime } from "./webRuntime";
import { managerResourceUrl } from "./managerApi";
import { getTimeoutMs } from "./timeoutSettingsClient";
import type { WebRuntimeImports } from "../../plugins/contracts/plugin-sdk/web-runtime.mjs";
import {
  beginTrustedWebPageReplacement,
  activeTrustedWebPage,
  mountedTrustedWebPages,
  onActiveTrustedWebPageChanged,
  registerTrustedWebPage,
  type TrustedWebPageRegistration
} from "./pluginPages";
import {
  registerTrustedWebThemeResource,
  type TrustedWebThemeResourceRegistration
} from "./pluginThemes";
import {
  registerTrustedWebSettingsRenderer,
  registerTrustedWebStatusRenderer,
  type TrustedWebSettingsRendererRegistration,
  type TrustedWebStatusRendererRegistration
} from "./pluginRenderers";
import { registerTrustedWebCommand, type TrustedWebCommandRegistration } from "./pluginCommands";
import { registerPluginTranslations, type PluginTranslationCatalogs } from "./i18n/translationRegistry";
import { pluginCatalogClient, readWebPluginJson, WebPluginCatalogRequestError, type WebPluginCatalog, type WebPluginCatalogRevision } from "./pluginCatalogClient";
import { availableWebContributions, matchesWebPluginModuleCatalog } from "./pluginContributions";

type WebPluginModuleInstanceDescriptor = Readonly<{
  instanceId: string;
}>;

type WebPluginModuleDescriptor = Readonly<{
  id: string;
  pluginId: string;
  version: string;
  rev: string;
  entryPath: string;
  resourceMode?: "package";
  instances: readonly WebPluginModuleInstanceDescriptor[];
}>;

type WebModuleCatalogSnapshot = Readonly<{ generation: string; revision: WebPluginCatalogRevision }>;

type WebPluginInstanceRegistrationApi = Readonly<{
  instanceId: string;
  pluginId: string;
  version: string;
  h: typeof h;
  registerPage(input: Omit<TrustedWebPageRegistration, "instanceId" | "pluginId">): () => void;
  registerSettingsRenderer(input: Omit<TrustedWebSettingsRendererRegistration, "instanceId" | "pluginId">): () => void;
  registerStatusRenderer(input: Omit<TrustedWebStatusRendererRegistration, "instanceId" | "pluginId">): () => void;
  registerTheme(input: Omit<TrustedWebThemeResourceRegistration, "instanceId" | "pluginId">): () => void;
  registerCommand(input: Omit<TrustedWebCommandRegistration, "instanceId" | "pluginId">): () => void;
  asComponent(value: Component): Component;
}>;

type WebPluginModuleRegistrationApi = Readonly<{
  id: string;
  pluginId: string;
  version: string;
  instanceIds: readonly string[];
  h: typeof h;
  forInstance(instanceId: string): WebPluginInstanceRegistrationApi;
  registerTranslations(catalogs: PluginTranslationCatalogs): () => void;
}>;

type WebPluginModule = Readonly<{
  activate?: (api: WebPluginModuleRegistrationApi) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
}>;

type ModuleOwner = {
  descriptor: WebPluginModuleDescriptor;
  lifetime: AbortController;
  registrations: Set<() => void>;
  startup: Promise<void>;
  loading?: AbortSignal;
  activating?: AbortSignal;
  evaluating?: Promise<WebPluginModule>;
  ready: boolean;
  cleanup?: () => void | Promise<void>;
  cleanupDone: boolean;
  earlyCleanupErrors?: unknown[];
  closing?: Promise<void>;
};
type ModuleSlot = {
  desired?: WebPluginModuleDescriptor;
  owner?: ModuleOwner;
  confirmed?: WebPluginModuleDescriptor;
  intent: number;
  processed: number;
  work?: Promise<void>;
  preparation?: AbortController;
  initialWindow?: ReturnType<typeof initialManifestWindow>;
  foregroundStarted?: () => void;
  failure?: Readonly<{ error: unknown }>;
  retiringPeers?: readonly { id: string; slot: ModuleSlot; owner?: ModuleOwner }[];
};
const modules = new Map<string, ModuleSlot>();
const moduleActivity = ref(0);
let syncQueue: Promise<void> = Promise.resolve();
let deferredReplacement = false;
let deferredRefreshFlight: Promise<void> | undefined;
let disposing = false;
let metadataEpoch = 0;
let catalogRead: AbortController | undefined;

export function retainActiveWebPluginModule(
  loaded: WebPluginModuleDescriptor,
  target: WebPluginModuleDescriptor | undefined,
  page: TrustedWebPageRegistration | undefined = activeTrustedWebPage()
): boolean {
  // Revocation still removes the capability. Only a compatible continuing owner is retained.
  return [page, ...mountedTrustedWebPages()].some(owner => !!target && !!owner && loaded.pluginId === owner.pluginId
    && loaded.instances.some(instance => instance.instanceId === owner.instanceId)
    && loaded.instances.every(instance => target.instances.some(next => next.instanceId === instance.instanceId))
    && target.pluginId === owner.pluginId
    && target.instances.some(instance => instance.instanceId === owner.instanceId));
}

onActiveTrustedWebPageChanged(() => {
  if (!deferredReplacement || deferredRefreshFlight || disposing) return;
  // Re-read the current catalog; an earlier queued descriptor may already be superseded.
  const epoch = metadataEpoch;
  deferredRefreshFlight = refreshWebPluginModules({ initialization: "background" })
    .catch(error => {
      if (epoch !== metadataEpoch) return;
      if (error instanceof WebPluginCatalogRequestError && error.denied) {
        if (pluginCatalogClient.onDeferredAccessDenied) pluginCatalogClient.onDeferredAccessDenied(error);
        else return disposeWebPluginModules().catch(reason => console.error("Deferred Web plugin retirement failed.", reason));
        return;
      }
      console.warn('Deferred Web plugin refresh failed; unrelated modules remain available.', error);
    })
    .finally(() => { deferredRefreshFlight = undefined; });
});

function validInstance(value: unknown): value is WebPluginModuleInstanceDescriptor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const instanceId = (value as Record<string, unknown>).instanceId;
  return typeof instanceId === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(instanceId);
}

function validDescriptor(value: unknown): value is WebPluginModuleDescriptor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (!(["id", "pluginId", "version", "rev", "entryPath"].every(key => typeof record[key] === "string")
    && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(record.id as string)
    && /^[a-f0-9]{64}$/.test(record.rev as string)
    && /^(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(record.entryPath as string)
    && Array.isArray(record.instances)
    && record.instances.length > 0
    && record.instances.every(validInstance))) return false;
  return new Set(record.instances.map(item => (item as WebPluginModuleInstanceDescriptor).instanceId)).size === record.instances.length;
}

/** Instance membership changes require a full Bundle disposer/activation even when its revision is unchanged. */
export function sameWebPluginModuleInstances(
  left: readonly WebPluginModuleInstanceDescriptor[],
  right: readonly WebPluginModuleInstanceDescriptor[]
): boolean {
  if (left.length !== right.length) return false;
  const leftIds = new Set(left.map(instance => instance.instanceId));
  return leftIds.size === right.length && right.every(instance => leftIds.has(instance.instanceId));
}

async function list(signal: AbortSignal): Promise<{ modules: readonly WebPluginModuleDescriptor[]; invalidIds: ReadonlySet<string>; unidentified: boolean; failures: unknown[]; snapshot?: WebModuleCatalogSnapshot }> {
  const body = await readWebPluginJson(`/api/plugins/modules${webReleaseQuery()}`, { cache: "no-store", signal }) as { code?: unknown; data?: { modules?: unknown; catalogSnapshot?: WebModuleCatalogSnapshot } };
  if (body.code !== 0 || !Array.isArray(body.data?.modules)) {
    throw new Error("Web plugin module catalog is invalid.");
  }
  const modules = new Map<string, WebPluginModuleDescriptor>();
  const invalidIds = new Set<string>();
  const failures: unknown[] = [];
  let unidentified = false;
  for (const candidate of body.data.modules) {
    const id = candidate && typeof candidate === 'object' && typeof candidate.id === 'string' ? candidate.id : undefined;
    if (!validDescriptor(candidate) || !id || modules.has(id) || invalidIds.has(id)) {
      if (id) { invalidIds.add(id); modules.delete(id); } else unidentified = true;
      failures.push(new Error(`Invalid or ambiguous Web plugin module descriptor: ${id ?? 'unknown identity'}.`));
      continue;
    }
    modules.set(id, candidate);
  }
  const candidateSnapshot = body.data.catalogSnapshot;
  const snapshot = typeof candidateSnapshot?.generation === "string" && candidateSnapshot.generation
    && Number.isSafeInteger(candidateSnapshot.revision?.plugins) && Number.isSafeInteger(candidateSnapshot.revision?.contributions)
    && candidateSnapshot.revision.plugins >= 0 && candidateSnapshot.revision.contributions >= 0 ? candidateSnapshot : undefined;
  return { modules: [...modules.values()].sort((left, right) => left.id.localeCompare(right.id)), invalidIds, unidentified, failures, snapshot };
}

export async function prefetchWebPluginModuleCatalog(signal: AbortSignal) {
  const epoch = metadataEpoch;
  return { epoch, catalog: await list(signal) };
}

type PrefetchedModuleCatalog = Awaited<ReturnType<typeof prefetchWebPluginModuleCatalog>>;

function instanceRegistrationApi(
  descriptor: WebPluginModuleDescriptor,
  instanceId: string,
  track: (start: () => () => void) => () => void
): WebPluginInstanceRegistrationApi {
  const owner = { instanceId, pluginId: descriptor.pluginId };
  return Object.freeze({
    ...owner,
    version: descriptor.version,
    h,
    registerPage: input => track(() => registerTrustedWebPage({ ...input, ...owner })),
    registerSettingsRenderer: input => track(() => registerTrustedWebSettingsRenderer({ ...input, ...owner })),
    registerStatusRenderer: input => track(() => registerTrustedWebStatusRenderer({ ...input, ...owner })),
    registerTheme: input => track(() => registerTrustedWebThemeResource({ ...input, ...owner })),
    registerCommand: input => track(() => registerTrustedWebCommand({ ...input, ...owner })),
    asComponent: value => value
  });
}

function registrationApi(descriptor: WebPluginModuleDescriptor, track: (start: () => () => void) => () => void): WebPluginModuleRegistrationApi {
  const instances = new Map(descriptor.instances.map(instance => [
    instance.instanceId,
    instanceRegistrationApi(descriptor, instance.instanceId, track)
  ]));
  const instanceIds = Object.freeze([...instances.keys()]);
  return Object.freeze({
    id: descriptor.id,
    pluginId: descriptor.pluginId,
    version: descriptor.version,
    instanceIds,
    h,
    registerTranslations: (catalogs: PluginTranslationCatalogs) => track(() => registerPluginTranslations(descriptor.pluginId, catalogs)),
    forInstance(instanceId: string): WebPluginInstanceRegistrationApi {
      const api = instances.get(instanceId);
      if (!api) throw new Error(`Web Bundle does not own Manager instance: ${instanceId}.`);
      return api;
    }
  });
}

type PackageWebManifest = Readonly<{ schemaVersion: 1; pluginId: string; version: string; entry: string;
  runtime: WebRuntimeImports; backend: { pluginId: string; version: string }; styles: readonly string[] }>;
function moduleResourceUrl(descriptor: WebPluginModuleDescriptor, filename: string): string {
  const pathname = `/api/plugins/modules/${encodeURIComponent(descriptor.id)}/${descriptor.rev}/${filename.split("/").map(encodeURIComponent).join("/")}`;
  return typeof window === "undefined" ? pathname : managerResourceUrl(pathname);
}
function packageReadSignal(controller: AbortController): AbortSignal {
  // A cold package can take longer than the catalog list. Honor an explicit Web read limit.
  const limit = getTimeoutMs("webgui.plugins.read", getTimeoutMs("plugin.packageLoad", 60_000));
  return AbortSignal.any([controller.signal, AbortSignal.timeout(limit)]);
}
function interruption(signal: AbortSignal) {
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  return { interrupted, detach: () => signal.removeEventListener("abort", abort) };
}
/** Keep resource slots available for page styles and scripts during a cold start.
 * Only background metadata waits here. An import, activation or cleanup never holds a permit. */
function initialManifestWindow(foreground: number) {
  const maxBackground = 3;
  let busy = 0;
  const queue = new Map<ModuleSlot, (priority?: RequestPriority) => void>();
  const release = () => { if (--busy < maxBackground) queue.values().next().value?.(); };
  return {
    finish() { if (--foreground === 0) for (const resume of queue.values()) resume(); },
    promote(slot: ModuleSlot) { queue.get(slot)?.("high"); },
    enter(slot: ModuleSlot, signal: AbortSignal) {
      return new Promise<{ release: () => void; priority: RequestPriority }>((resolve, reject) => {
        const cancel = () => { queue.delete(slot); reject(signal.reason); };
        const resume = (priority: RequestPriority = "low") => {
          queue.delete(slot);
          signal.removeEventListener("abort", cancel);
          busy++;
          resolve({ release, priority });
        };
        if (!foreground || busy < maxBackground) resume();
        else { queue.set(slot, resume); signal.addEventListener("abort", cancel, { once: true }); }
      });
    }
  };
}

async function preparePackageWeb(slot: ModuleSlot, descriptor: WebPluginModuleDescriptor, priority?: RequestPriority): Promise<PackageWebManifest | undefined> {
  if (descriptor.resourceMode !== "package") return undefined;
  const controller = new AbortController();
  slot.preparation = controller;
  const initial = slot.initialWindow;
  let release: (() => void) | undefined;
  let detach: (() => void) | undefined;
  try {
    if (initial) {
      const grant = await initial.enter(slot, controller.signal);
      release = grant.release;
      priority = grant.priority;
    }
    const signal = packageReadSignal(controller);
    signal.throwIfAborted();
    const read = interruption(signal);
    const { interrupted } = read;
    detach = read.detach;
    const request = fetch(moduleResourceUrl(descriptor, "web/module.json"), { cache: "force-cache", priority, signal });
    const response = await Promise.race([request, interrupted]);
    signal.throwIfAborted();
    if (!response.ok) throw new Error(`Web plugin resource manifest is unavailable: ${descriptor.id}.`);
    const manifest = await Promise.race([response.json(), interrupted]) as PackageWebManifest;
    signal.throwIfAborted();
    if (manifest.schemaVersion !== 1 || manifest.pluginId !== descriptor.pluginId || manifest.version !== descriptor.version
      || `web/${manifest.entry}` !== descriptor.entryPath || manifest.backend?.pluginId !== descriptor.pluginId || manifest.backend.version !== descriptor.version
      || !Array.isArray(manifest.styles)) throw new Error(`Web plugin resource manifest does not describe this candidate: ${descriptor.id}.`);
    checkWebRuntime(manifest.runtime);
    return manifest;
  } finally {
    detach?.();
    release?.();
    slot.initialWindow = undefined;
    slot.preparation = undefined;
  }
}
async function installPackageStyles(owner: ModuleOwner, manifest: PackageWebManifest): Promise<void> {
  await Promise.all(manifest.styles.map(filename => new Promise<void>((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet"; link.href = moduleResourceUrl(owner.descriptor, "web/" + filename);
    let settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true; owner.lifetime.signal.removeEventListener("abort", aborted);
      link.onload = null; link.onerror = null;
      if (error) reject(error); else resolve();
    };
    const release = () => { link.remove(); owner.registrations.delete(release); finish(owner.lifetime.signal.reason ?? new Error("Web plugin stylesheet retired.")); };
    const aborted = () => release();
    owner.registrations.add(release);
    owner.lifetime.signal.addEventListener("abort", aborted, { once: true });
    link.onload = () => finish(); link.onerror = () => finish(new Error(`Web plugin stylesheet failed: ${owner.descriptor.id}.`));
    document.head.appendChild(link);
  })));
}

async function importModule(descriptor: WebPluginModuleDescriptor): Promise<WebPluginModule> {
  const url = moduleResourceUrl(descriptor, descriptor.entryPath);
  return await import(/* @vite-ignore */ url) as WebPluginModule;
}

function releaseRegistrations(owner: ModuleOwner): unknown[] {
  const failures: unknown[] = [];
  const endReplacement = beginTrustedWebPageReplacement();
  try {
    for (const release of [...owner.registrations].reverse()) {
      try { release(); } catch (error) { failures.push(error); }
    }
  } finally { endReplacement(); }
  return failures;
}

function cancelOwner(owner: ModuleOwner): void {
  if (owner.lifetime.signal.aborted) return;
  owner.lifetime.abort(new Error(`Web plugin module retired: ${owner.descriptor.id}.`));
  // Revoke host registrations now; the original activation/cleanup still owns
  // every late resource and remains joined below. No timeout implies release.
  owner.earlyCleanupErrors = releaseRegistrations(owner);
  moduleActivity.value++;
}

function acknowledgeForeground(slot: ModuleSlot): void {
  slot.foregroundStarted?.();
  slot.foregroundStarted = undefined;
}

function createOwner(slot: ModuleSlot, descriptor: WebPluginModuleDescriptor, prepared?: PackageWebManifest): ModuleOwner {
  const owner: ModuleOwner = { descriptor, lifetime: new AbortController(), registrations: new Set(),
    startup: Promise.resolve(), ready: false, cleanupDone: false };
  const track = (start: () => () => void) => {
    if (owner.lifetime.signal.aborted) return () => {};
    const cleanup = start();
    if (owner.lifetime.signal.aborted) { cleanup(); return () => {}; }
    let live = true;
    const release = () => {
      if (!live) return;
      cleanup(); live = false; owner.registrations.delete(release);
    };
    owner.registrations.add(release); return release;
  };
  owner.startup = (async () => {
    const manifest = prepared ?? await preparePackageWeb(slot, descriptor);
    owner.lifetime.signal.throwIfAborted();
    const signal = owner.loading = packageReadSignal(owner.lifetime);
    const { interrupted, detach } = interruption(signal);
    let module: WebPluginModule;
    try {
      if (manifest) await Promise.race([installPackageStyles(owner, manifest), interrupted]);
      signal.throwIfAborted();
      owner.evaluating = importModule(descriptor);
      acknowledgeForeground(slot);
      module = await Promise.race([owner.evaluating, interrupted]);
      signal.throwIfAborted();
      owner.evaluating = undefined;
      owner.loading = undefined;
    } finally { detach(); }
    if (typeof module.activate !== "function") throw new Error(`Web plugin module does not export activate(): ${descriptor.id}.`);
    // A slow activation remains owned until its own cleanup. Its read deadline only reveals recovery controls.
    const notify = () => { moduleActivity.value++; };
    owner.activating = signal;
    signal.addEventListener("abort", notify, { once: true });
    try {
      const cleanup = await module.activate(registrationApi(descriptor, track));
      if (typeof cleanup === "function") owner.cleanup = cleanup;
    } finally {
      signal.removeEventListener("abort", notify);
      owner.activating = undefined;
    }
    owner.lifetime.signal.throwIfAborted();
    owner.ready = true; moduleActivity.value++;
  })();
  return owner;
}

function stopOwner(owner: ModuleOwner): Promise<void> {
  if (owner.closing) return owner.closing;
  cancelOwner(owner);
  const early = owner.earlyCleanupErrors ?? [];
  owner.earlyCleanupErrors = undefined;
  const closing = (async () => {
    // Activation failure is an execution result, not failed retirement. It can
    // still return late cleanup after cancellation, which this same owner joins.
    await owner.startup.catch(() => {});
    // A deadline ends readiness, not native import(). Never overlap its evaluation with a successor.
    if (owner.evaluating) await owner.evaluating.catch(() => {});
    const failures = [...early];
    if (owner.cleanup && !owner.cleanupDone) {
      try { await owner.cleanup(); owner.cleanupDone = true; } catch (error) { failures.push(error); }
    }
    if (!early.length) failures.push(...releaseRegistrations(owner));
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Web module retirement failed.');
  })();
  owner.closing = closing;
  void closing.catch(() => { if (owner.closing === closing) owner.closing = undefined; });
  return closing;
}

function sameDescriptor(left: WebPluginModuleDescriptor, right: WebPluginModuleDescriptor): boolean {
  return left.rev === right.rev && sameWebPluginModuleInstances(left.instances, right.instances);
}

function sameModuleTarget(previous: WebPluginModuleDescriptor, target: WebPluginModuleDescriptor): boolean {
  return previous.id === target.id && previous.pluginId === target.pluginId
    && previous.version === target.version && previous.entryPath === target.entryPath
    && previous.resourceMode === target.resourceMode && sameDescriptor(previous, target);
}

function setModuleTarget(slot: ModuleSlot, target?: WebPluginModuleDescriptor): void {
  const previous = slot.desired;
  // Duplicate catalog notices join the same read and its original deadline.
  if (slot.work && previous && target && sameModuleTarget(previous, target)) return;
  slot.desired = target; slot.intent++; slot.failure = undefined;
  slot.preparation?.abort();
  if (slot.owner?.loading) cancelOwner(slot.owner);
}

async function driveModule(slot: ModuleSlot, initialPriority?: RequestPriority): Promise<void> {
  for (;;) {
    const intent = slot.intent, target = slot.desired;
    try {
      let owner = slot.owner;
      // Check only this replacement before retiring its still-working owner.
      let prepared: PackageWebManifest | undefined;
      try {
        if (target && (!owner || !sameDescriptor(owner.descriptor, target))) {
          prepared = await preparePackageWeb(slot, target, initialPriority);
        }
      } catch (error) {
        if (intent !== slot.intent) continue;
        throw error;
      } finally { initialPriority = undefined; }
      if (intent !== slot.intent) continue;
      const held = [owner, ...(slot.retiringPeers ?? []).map(peer => peer.owner)].some(current => current?.ready && !current.lifetime.signal.aborted
        && target && !sameDescriptor(current.descriptor, target) && retainActiveWebPluginModule(current.descriptor, target));
      if (held) { deferredReplacement = true; slot.processed = intent; return; }
      const peers = slot.retiringPeers; slot.retiringPeers = undefined;
      if (peers?.length) {
        const closing: Promise<void>[] = [];
        for (const peer of peers) {
          if (peer.slot.owner !== peer.owner) continue;
          setModuleTarget(peer.slot);
          if (peer.owner) { cancelOwner(peer.owner); closing.push(stopOwner(peer.owner).then(() => { if (peer.slot.owner === peer.owner) peer.slot.owner = undefined; })); }
          void startModuleWork(peer.id, peer.slot);
        }
        const settled = await Promise.allSettled(closing);
        const failed = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (failed.length) throw new AggregateError(failed, 'Previous Web package owners have not retired.');
        if (intent !== slot.intent) continue;
      }
      if (owner && (!target || !sameDescriptor(owner.descriptor, target) || owner.lifetime.signal.aborted)) {
        await stopOwner(owner);
        if (slot.owner === owner) slot.owner = undefined;
        owner = undefined;
      }
      if (intent !== slot.intent) continue;
      if (!target) { slot.processed = intent; return; }
      if (!owner) { owner = createOwner(slot, target, prepared); slot.owner = owner; moduleActivity.value++; }
      try {
        await owner.startup;
        if (intent !== slot.intent || owner.lifetime.signal.aborted) continue;
        slot.confirmed = owner.descriptor; slot.processed = intent; return;
      } catch (error) {
        if (intent !== slot.intent || owner.lifetime.signal.aborted) {
          await stopOwner(owner); if (slot.owner === owner) slot.owner = undefined; continue;
        }
        slot.failure = { error }; moduleActivity.value++;
        try { await stopOwner(owner); } catch (cleanupError) {
          slot.processed = intent;
          throw new AggregateError([error, cleanupError], `Web plugin module activation and retirement failed: ${target.id}.`);
        }
        if (slot.owner === owner) slot.owner = undefined;
        if (intent !== slot.intent) continue;
        const previous = slot.confirmed;
        if (previous) {
          // Rollback never restores an instance revoked by the current catalog.
          const instances = previous.instances.filter(instance => target.instances.some(next => next.instanceId === instance.instanceId));
          if (instances.length) {
            const restored = createOwner(slot, { ...previous, instances }); slot.owner = restored;
            try { await restored.startup; }
            catch (restoreError) {
              try { await stopOwner(restored); if (slot.owner === restored) slot.owner = undefined; }
              catch (cleanupError) { throw new AggregateError([error, restoreError, cleanupError], `Web plugin module update and rollback failed: ${target.id}.`); }
              if (intent !== slot.intent) continue;
              throw new AggregateError([error, restoreError], `Web plugin module update and rollback failed: ${target.id}.`);
            }
          }
        }
        slot.processed = intent; throw error;
      }
    } catch (error) { slot.processed = intent; throw error; }
  }
}

function startModuleWork(id: string, slot: ModuleSlot, priority?: RequestPriority): Promise<void> {
  if (slot.work) return slot.work;
  const work = driveModule(slot, priority); slot.work = work;
  const finished = (failed: boolean, error?: unknown) => {
    acknowledgeForeground(slot);
    if (failed) {
      slot.failure = { error };
      console.warn(`Web plugin module lifecycle failed; unrelated modules remain available: ${id}.`, error);
    }
    if (slot.work === work) slot.work = undefined;
    moduleActivity.value++;
    if (slot.intent !== slot.processed) { slot.failure = undefined; void startModuleWork(id, slot); return; }
    if (!slot.desired && !slot.owner && modules.get(id) === slot) modules.delete(id);
    const nextId = slot.owner?.ready && slot.desired?.id === slot.owner.descriptor.id ? slot.desired.id : undefined;
    const existing = nextId ? modules.get(nextId) : undefined;
    if (nextId && nextId !== id && modules.get(id) === slot && (!existing || !existing.owner && !existing.desired)) {
      modules.delete(id); modules.set(nextId, slot);
    }
  };
  void work.then(() => finished(false), error => finished(true, error));
  return work;
}

/** Prioritize visible contributions only on first load. Hints never change admission or ownership. */
function startupOrder(
  desired: ReadonlyMap<string, WebPluginModuleDescriptor>,
  snapshot?: WebModuleCatalogSnapshot,
  presentation?: WebPluginCatalog | null
) {
  const entries = [...desired.values()];
  const ranks = new Map<string, number>();
  if (!modules.size && snapshot && presentation && presentation.generation === snapshot.generation
    && presentation.revision.plugins === snapshot.revision.plugins
    && presentation.revision.contributions === snapshot.revision.contributions) {
    for (const value of availableWebContributions(presentation)) {
      const { instanceId, kind } = value as { instanceId: string; kind?: string };
      if (kind === "theme") ranks.set(instanceId, 0);
      else if (kind === "page" && !ranks.has(instanceId)) ranks.set(instanceId, 1);
    }
  }
  const ranked = entries.map(descriptor => ({
    descriptor,
    rank: descriptor.instances.reduce((rank, item) => Math.min(rank, ranks.get(item.instanceId) ?? 2), 2)
  }));
  if (ranks.size) ranked.sort((left, right) => left.rank - right.rank);
  return ranked.map(({ descriptor, rank }) => ({
    descriptor, priority: !ranks.size ? undefined : rank < 2 ? "high" as const : "low" as const
  }));
}

async function syncIntent(epoch: number, prefetched?: PrefetchedModuleCatalog, presentation?: WebPluginCatalog | null): Promise<{ work: Promise<void>[]; failures: unknown[] }> {
  if (epoch !== metadataEpoch) throw new Error('Web module catalog intent was revoked.');
  let catalog: Awaited<ReturnType<typeof list>>;
  if (prefetched?.epoch === epoch) {
    catalog = prefetched.catalog;
  } else {
    const reading = new AbortController(); catalogRead = reading;
    try { catalog = await list(reading.signal); }
    finally { if (catalogRead === reading) catalogRead = undefined; }
  }
  if (epoch !== metadataEpoch) throw new Error('Web module catalog intent was revoked.');
  const desired = new Map(catalog.modules.map(item => [item.id, item]));
  const visible = new Set<string>();
  const retained = new Set<string>();
  let pageHint: typeof webPluginRecoverySnapshot.value;
  if (presentation && !presentation.partial && !catalog.unidentified && !catalog.invalidIds.size
    && matchesWebPluginModuleCatalog(catalog, presentation)) {
    const instances = new Set<string>();
    for (const entry of availableWebContributions(presentation)) {
      const value = entry as { instanceId: string; kind?: string };
      if (value.kind === "page") instances.add(value.instanceId);
      if (value.kind === "page" || value.kind === "theme") visible.add(value.instanceId);
    }
    pageHint = { presentation, instances, retained };
  }
  const work: Promise<void>[] = [];
  deferredReplacement = false;
  const groups = new Map<string, { target: WebPluginModuleDescriptor; previous: { id: string; slot: ModuleSlot }[] }>();
  for (const [id, slot] of modules) {
    const loaded = slot.owner?.descriptor ?? slot.confirmed ?? slot.desired;
    const target = desired.get(id) ?? (loaded ? catalog.modules.find(candidate => candidate.pluginId === loaded.pluginId
      && loaded.instances.every(instance => candidate.instances.some(next => next.instanceId === instance.instanceId))) : undefined);
    if (catalog.invalidIds.has(id) || (!target && catalog.unidentified)) continue;
    if (target) {
      const group = groups.get(target.id) ?? { target, previous: [] };
      group.previous.push({ id, slot }); groups.set(target.id, group); continue;
    }
    setModuleTarget(slot); slot.confirmed = undefined;
    if (slot.owner) cancelOwner(slot.owner);
    work.push(startModuleWork(id, slot));
  }
  for (const { target, previous } of groups.values()) {
    desired.delete(target.id);
    if (previous.some(({ slot }) => slot.owner?.ready && !slot.owner.lifetime.signal.aborted
      && !sameDescriptor(slot.owner.descriptor, target) && retainActiveWebPluginModule(slot.owner.descriptor, target))) {
      deferredReplacement = true;
      for (const { slot } of previous) {
        // Revoke an older in-flight replacement intent while preserving these
        // still-mounted physical owners; do not start duplicate successors.
        setModuleTarget(slot, slot.owner?.descriptor); slot.retiringPeers = undefined;
        if (!slot.work) slot.processed = slot.intent;
      }
      continue;
    }
    const primary = previous.find(entry => entry.id === target.id) ?? previous[0]!;
    const { id, slot } = primary;
    const owner = slot.owner;
    if (pageHint && owner?.ready && !owner.lifetime.signal.aborted && sameModuleTarget(owner.descriptor, target)) {
      for (const { instanceId } of target.instances) if (pageHint.instances.has(instanceId)) retained.add(instanceId);
    }
    setModuleTarget(slot, target);
    // A publication can expose a page without changing its package revision.
    if (slot.initialWindow && target.instances.some(item => visible.has(item.instanceId))) slot.initialWindow.promote(slot);
    slot.retiringPeers = previous.filter(entry => entry !== primary).map(entry => ({ ...entry, owner: entry.slot.owner }));
    if (slot.owner) {
      const revoked = slot.owner.descriptor.instances.some(instance => !target.instances.some(next => next.instanceId === instance.instanceId));
      if (revoked || target.resourceMode !== 'package' && !sameDescriptor(slot.owner.descriptor, target)) cancelOwner(slot.owner);
    }
    work.push(startModuleWork(id, slot));
  }
  const startup = startupOrder(desired, catalog.snapshot, presentation);
  const initial = pageHint && startup.some(item => item.priority === "low")
    ? initialManifestWindow(startup.filter(item => item.priority === "high").length) : undefined;
  for (const { descriptor, priority } of startup) {
    const id = descriptor.id;
    const slot: ModuleSlot = { desired: descriptor, intent: 1, processed: 0 };
    if (initial && priority === "low" && descriptor.resourceMode === "package") slot.initialWindow = initial;
    if (initial && priority === "high") slot.foregroundStarted = initial.finish;
    modules.set(id, slot); work.push(startModuleWork(id, slot, priority));
  }
  webPluginRecoverySnapshot.value = pageHint;
  moduleActivity.value++;
  return { work, failures: catalog.failures };
}

/** Reactive intent state only; removed owners remain joined but cannot hold a healthy page loading. */
export function webPluginModulesPending(presentation?: WebPluginCatalog | null): boolean {
  void moduleActivity.value;
  const pageHint = webPluginRecoverySnapshot.value;
  const pages = presentation && pageHint?.presentation === presentation ? pageHint.instances : undefined;
  return [...modules.values()].some(slot => !!slot.desired && !!slot.work && !slot.failure && !slot.owner?.loading?.aborted
    && (!pages || slot.desired.instances.some(item => pages.has(item.instanceId)))
    && (!presentation || !slot.owner?.activating?.aborted)
    && (!slot.owner?.ready || slot.owner.lifetime.signal.aborted || !sameDescriptor(slot.owner.descriptor, slot.desired)));
}

export async function refreshWebPluginModules(options: Readonly<{ initialization?: "await" | "background"; prefetched?: PrefetchedModuleCatalog; presentation?: WebPluginCatalog | null }> = {}): Promise<void> {
  const epoch = metadataEpoch;
  const intent = syncQueue.then(() => syncIntent(epoch, options.prefetched, options.presentation));
  syncQueue = intent.then(() => {}, () => {});
  const scheduled = await intent;
  const failures = [...scheduled.failures];
  if (options.initialization !== "background") {
    const settled = await Promise.allSettled(scheduled.work);
    failures.push(...settled.flatMap(result => result.status === "rejected" ? [result.reason] : []));
  }
  if (failures.length) throw new AggregateError(failures, "Some Web plugin modules could not be refreshed.");
}

/** Revoke this snapshot immediately; later explicit catalogs can start independent new owners. */
export function disposeWebPluginModules(): Promise<void> {
  disposing = true; deferredReplacement = false; metadataEpoch++;
  webPluginRecoverySnapshot.value = undefined;
  catalogRead?.abort(new Error('Web module catalog intent was revoked.'));
  const work: Promise<unknown>[] = [syncQueue];
  try {
    for (const [id, slot] of modules) {
      setModuleTarget(slot); slot.confirmed = undefined;
      if (slot.owner) {
        cancelOwner(slot.owner);
        work.push(stopOwner(slot.owner));
      }
      // This per-id producer may consume a later intent; the close receipt
      // above joins only the captured original physical owner.
      void startModuleWork(id, slot);
    }
    moduleActivity.value++;
  } finally { disposing = false; }
  return Promise.allSettled(work).then(settled => {
    const failures = settled.flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, 'Web module host retirement is unconfirmed.');
  });
}
