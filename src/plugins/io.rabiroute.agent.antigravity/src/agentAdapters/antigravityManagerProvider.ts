import fs from 'node:fs/promises';
import { aborted } from 'node:util';
import { antigravitySummariesDatabasePath, readAntigravitySession, type listAntigravitySessions } from '../antigravitySessionStore.js';
import { readAntigravityHistory } from '../antigravityTranscript.js';
import { inspectAntigravityHooks, updateHooks } from './antigravityHookInstallation.js';
import { commonManagerOperations, nativeOperations, createAgentScanOperations, type AgentNativeOperation, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';

type SessionPage = ReturnType<typeof listAntigravitySessions>;

// A published adapter can have no local installation. Probe again after a miss,
// share a slow filesystem lookup across timeouts, and leave established indexes to the worker.
function inventoryIndexProbe() {
  let knownPath: string | undefined;
  let pending: { path: string; result: Promise<boolean> } | undefined;
  return (file: string, signal: AbortSignal) => {
    if (knownPath === file) return true;
    if (pending?.path !== file) {
      const result = fs.access(file).then(() => {
        knownPath = file;
        return true;
      }, (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR")
        .finally(() => { if (pending?.result === result) pending = undefined; });
      pending = { path: file, result };
    }
    return Promise.race([pending.result, aborted(signal, pending.result).then(() => { throw signal.reason; })]);
  };
}

function sessionIndexReader(options: AgentManagerImplementationOptions, lifetime: AbortSignal): AgentNativeOperation {
  // One directory refresh requests up to four consecutive pages under one read signal.
  // Keep only its next pages. Interactive queries and later refreshes always get a new snapshot.
  const continuations = new WeakMap<AbortSignal, { databasePath: string; offset: number; page: SessionPage }>();
  const indexAvailable = inventoryIndexProbe();
  return async (_payload, invocation) => {
    invocation?.assertCurrent?.();
    if (!Array.isArray(invocation?.nativeArgs)) throw new Error("Original native invocation arguments are required.");
    const [input = {}] = invocation.nativeArgs as Parameters<typeof listAntigravitySessions>;
    const databasePath = input.databasePath ?? antigravitySummariesDatabasePath();
    const { limit, offset = 0, query, workspace, appDataDir, includeEmpty } = input;
    const request = invocation.signal;
    lifetime.throwIfAborted();
    request?.throwIfAborted();
    const inventory = request && limit === 200 && query === undefined && workspace === undefined
      && appDataDir === undefined && includeEmpty === undefined;
    const next = request && continuations.get(request);
    if (request && next) continuations.delete(request);
    let page: SessionPage;
    if (inventory && next?.databasePath === databasePath && next.offset === offset) {
      page = next.page;
    } else {
      const signal = request ? AbortSignal.any([lifetime, request]) : lifetime;
      const firstInventoryPage = inventory && offset === 0;
      if (firstInventoryPage && input.databasePath === undefined) {
        const available = await indexAvailable(databasePath, signal);
        signal.throwIfAborted();
        invocation.assertCurrent?.();
        if (!available) return { sessions: [], total: 0, hasMore: false };
      }
      const workerOptions = {
        databasePath, appDataDir, includeEmpty, antigravityLimit: limit, antigravityOffset: offset,
        antigravityQuery: query, antigravityWorkspace: workspace, inventory: firstInventoryPage
      };
      page = await options.host.runScan({
        kind: "provider", entry: options.scannerEntry, exportName: "scanAntigravitySessionIndex",
        rootDir: options.host.rootDir, runtimes: [], manifest: options.manifest,
        runtimeLayout: options.runtimeLayout ?? { packageRoot: options.host.packageRoot, stateRoot: options.host.rootDir },
        options: workerOptions
      }, { signal }) as SessionPage;
      signal.throwIfAborted();
      invocation.assertCurrent?.();
    }
    if (!inventory || page.sessions.length <= limit) return page;
    const end = offset + limit;
    continuations.set(request, { databasePath, offset: end, page: { ...page, sessions: page.sessions.slice(limit) } });
    return { sessions: page.sessions.slice(0, limit), total: page.total, hasMore: true };
  };
}

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  return {
    operations: {
      "setup.inspect": () => inspectAntigravityHooks(),
      // The transcript is the only readable form of an Antigravity conversation, so this
      // provider answers threads.history from it instead of leaving the shared caller to fail.
      "threads.history": payload => readAntigravityHistory(payload.sessionId, { limit: payload.limit }),
      ...commonManagerOperations(options, descriptor, signal),
      ...nativeOperations({ readAntigravitySession }),
      "native.listAntigravitySessions": sessionIndexReader(options, signal),
      'hooks.update': (_payload, invocation) => updateHooks(options.host.packageRoot, undefined, {
        signal: invocation?.signal
      })
    }, apiOperations: invoke => createAgentScanOperations(descriptor.type, {
      antigravityLimit: 200, antigravityOffset: 0, antigravityQuery: null, antigravityWorkspace: null
    }, invoke)
  };
}
