import { CodexNativeHistoryReader, createCodexDesktopActivityOperation, createCodexNativeOperations } from "../manager/providerNativeOperations.js";
import { createCodexQuotaEvidence, createCodexQuotaOperation } from "../manager/codexQuotaOperation.js";
import { CodexRemoteTaskOwner } from "./codexRemoteTask.js";
import type { CodexDesktopProgressMessage, CodexDesktopTurnOutcome } from "../codexDesktopProgress.js";
import * as endpointOwner from "./codexOwnerExecution.js";
import { createCodexRuntime } from '../codexRuntime.js';
import { resolveCodexSession } from '../codexSessionResolver.js';
import { promptConfirmsDelivery } from '../agentRequests/rolloutReceipt.js';
import { activateCodexDesktop, findCodexDesktopStateDatabase, readCodexDesktopOwnerThread, readCodexDesktopThread, readCodexDesktopThreadsByIds, codexDesktopDeepLinkForTest, subscribeCodexDesktopDelivery, openCodexDesktopThread, codexDesktopDeliveryReceiptConfirmed, waitForCodexDesktopOwnerThread } from '../codexDesktopBridge.js';
import { readCodexTurnImages } from '../manager/completionImages.js';
import { recoverAgentResponseDeliveryFromRollout } from './codexReceiptRecovery.js';
import { inspectCodexSetup, readCodexHooks } from './codexSetupInspection.js';
import { updateHooks } from './codexHookInstallation.js';
import { installSkills, inspectSkills, codexSkillDirectory } from './codexSkillInstallation.js';
import { autoSyncRabiSkills } from '@rabiroute/host-api/agentAdapters/agentSkillInstallation';
import path from 'node:path';
import { createCodexDesktopRepairOperations } from './codexDesktopRepairOperations.js';
import { createCodexConfiguredBindingOperations, createCodexConfiguredDesktopStartup, type ReserveConfiguredCodexSession } from './codexConfiguredBinding.js';
import { discoverWindowsCodexDesktopForSwitch, sameDesktopBackend, startConfiguredWindowsCodexDesktop } from '../windowsDesktopRepairLifecycle.js';
import { createDesktopSwitchHealth } from '../desktopSwitchHealth.js';
import { watchDesktopQuotaEvents } from '../desktopQuotaEvents.js';
import { createDesktopSwitchRecovery } from '../desktopSwitchRecovery.js';
import { createDesktopSwitchContinue } from '../desktopSwitchContinue.js';
import { createDesktopAccountSwitch, type AccountSwitchCallbacks } from '../windowsDesktopAccountSwitch.js';
import { desktopRepairStateDirectory, reconcileDesktopRepairActivation } from '../windowsDesktopRepairState.js';
import type { AgentRequestStore } from '@rabiroute/host-api/agentRequests/store';
import { commonManagerOperations, nativeOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal):
  AgentOwnedManager & Pick<ReturnType<typeof createDesktopSwitchHealth>, "readAccountSwitchHealth"> &
    { restartForAccountSwitch(callbacks: AccountSwitchCallbacks): Promise<void>;
      watchAccountQuota(onUpdate: () => void): () => void;
      accountRecoveryReady(): Promise<boolean>;
      accountSwitchReady(): Promise<boolean>;
      captureAccountSwitch: ReturnType<typeof createDesktopSwitchRecovery>["capture"];
      recoverAccountSwitch: ReturnType<typeof createDesktopSwitchRecovery>["recover"] } {
  const runtime = createCodexRuntime({ desktopBridgeOptions: {
    onThreadActivity(threadId, active) {
      if (!signal.aborted) options.host.publishManagerEvent('codex_session_activity', { threadId, active });
    }
  } });
  const desktop = {
    signal, home: path.dirname(codexSkillDirectory()),
    activity: () => runtime.readActiveCodexDesktopSessions(signal),
    discover: discoverWindowsCodexDesktopForSwitch
  };
  const health = createDesktopSwitchHealth(desktop);
  const recovery = createDesktopSwitchRecovery({
    ...desktop, sameBackend: sameDesktopBackend, ...createDesktopSwitchContinue(runtime, signal, () => options.host.readOnly())
  });
  const { restartForAccountSwitch, withDesktopChange } = createDesktopAccountSwitch(
    () => !signal.aborted && !options.host.readOnly(), undefined, health);
  const historyReader = new CodexNativeHistoryReader();
  const remoteTasks = new CodexRemoteTaskOwner(options.host);
  const configuredBinding = createCodexConfiguredBindingOperations({
    readExact(sessionId) {
      const database = findCodexDesktopStateDatabase();
      if (!database) throw new Error("Codex Desktop task index is unavailable.");
      return readCodexDesktopOwnerThread(sessionId, database);
    },
    ensureDesktop: createCodexConfiguredDesktopStartup({
      ready: () => runtime.isCodexDesktopReady(),
      activate: assertCurrent => withDesktopChange(async () => {
        if (process.platform !== "win32") return activateCodexDesktop();
        if (await reconcileDesktopRepairActivation(desktopRepairStateDirectory(), () => {
          signal.throwIfAborted();
          assertCurrent?.();
        })) return;
        await startConfiguredWindowsCodexDesktop(signal);
      })
    }),
    awaitCreated: waitForCodexDesktopOwnerThread,
    create: runtime.createCodexThread,
    rename: runtime.renameCodexThread
  });
  const bindingInvocation = (invocation?: { assertCurrent?: () => void; signal?: AbortSignal }) => ({
    signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal,
    assertCurrent() {
      if (options.host.readOnly()) throw new Error("This RabiRoute installation is read-only.");
      invocation?.assertCurrent?.();
    }
  });
  const quota = createCodexQuotaEvidence(signal);
  const inspect = (invocationSignal?: AbortSignal) => {
    const home = path.dirname(codexSkillDirectory());
    return inspectCodexSetup(home, () => readCodexHooks(home, options.host.packageRoot,
      path.join(options.host.rootDir, "data"), invocationSignal ? AbortSignal.any([signal, invocationSignal]) : signal));
  };
  let unsubscribe: (() => void) | undefined;
  let activity: AbortController | undefined;
  return {
    restartForAccountSwitch,
    watchAccountQuota: onUpdate => watchDesktopQuotaEvents({ home: desktop.home, signal, onUpdate }),
    accountRecoveryReady: () => runtime.isCodexDesktopReady(),
    accountSwitchReady: async () => !!await discoverWindowsCodexDesktopForSwitch(),
    captureAccountSwitch: recovery.capture,
    recoverAccountSwitch: recovery.recover,
    readAccountSwitchHealth: health.readAccountSwitchHealth,
    operations: {
      'setup.inspect': async (_, invocation) => ({ ...quota.inspect(), ...await inspect(invocation?.signal) }),
      "binding.lookup": (payload, invocation) => configuredBinding.lookup(payload, bindingInvocation(invocation)),
      "binding.recover": (payload, invocation) => {
        const reserve = Array.isArray(invocation?.nativeArgs) ? invocation.nativeArgs[0] : undefined;
        if (typeof reserve !== "function") throw new Error("The original Codex Desktop task-creation reservation is required.");
        return configuredBinding.recover(payload, reserve as ReserveConfiguredCodexSession, bindingInvocation(invocation));
      },
      "threads.history": (payload, invocation) => historyReader.read(payload.sessionId, {
        cursor: payload.cursor, limit: payload.limit, signal: invocation?.signal, maxBytes: 2 * 1024 * 1024,
        includeRecord: record => {
          const value = record as { type?: string; payload?: { type?: string; role?: string; phase?: string } } | null;
          const item = value?.payload;
          return value?.type === "event_msg" && (item?.type === "user_message" || item?.type === "task_complete")
            || value?.type === "response_item" && item?.type === "message"
              && (item.role === "user" || item.role === "assistant" && item.phase === "final_answer");
        }
      }),
      "threads.metadata": payload => readCodexDesktopThreadsByIds(payload.sessionIds).map(task => ({ id: task.id, title: task.title, url: codexDesktopDeepLinkForTest(task.id) })),
      "remote.task": (payload, invocation) => remoteTasks.execute(payload, invocation),
      "progress.observe": async (payload, invocation) => {
        const observe = invocation?.onProgress as ((message: CodexDesktopProgressMessage) => void) | undefined;
        const onOutcome = invocation?.onOutcome as ((outcome: CodexDesktopTurnOutcome) => void) | undefined;
        if ((!observe && !onOutcome) || signal.aborted || options.host.readOnly()) return;
        await runtime.watchCodexProgress(payload.threadId, payload.turnId, message => {
          if (!signal.aborted) observe?.(message);
        }, outcome => {
          if (!signal.aborted) onOutcome?.(outcome);
        });
      },
      "endpoint.execute": (_payload, invocation) => {
        const args = invocation?.nativeArgs as Parameters<typeof endpointOwner.executeEndpointOnOwner> | undefined;
        if (!args) throw new Error("Original native endpoint arguments are required.");
        return endpointOwner.executeEndpointOnOwner(args[0], args[1], args[2], {
          ipcReady: runtime.isCodexDesktopReady,
          ...args[3], sendCodex: args[3]?.sendCodex ?? runtime.sendCodexThreadMessage });
      },
      "endpoint.recover": (_payload, invocation) => {
        const args = invocation?.nativeArgs as Parameters<typeof endpointOwner.recoverEndpointOwnerReceipt> | undefined;
        if (!args) throw new Error("Original native receipt arguments are required.");
        return endpointOwner.recoverEndpointOwnerReceipt(...args);
      },
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'agentModel', reasoningEffort: 'agentReasoningEffort'
      }),
      ...nativeOperations({
        createCodexThread: runtime.createCodexThread, listCodexThreads: runtime.listCodexThreads, readCodexThread: runtime.readCodexThread, renameCodexThread: runtime.renameCodexThread, sendCodexThreadMessage: runtime.sendCodexThreadMessage, openCodexDesktopThread, codexDesktopDeliveryReceiptConfirmed,
        notifyCodex: runtime.notifyCodex, notifyCodexWhenIdle: runtime.notifyCodexWhenIdle, isCodexMonitorThreadActive: runtime.isCodexMonitorThreadActive,
        isCodexDesktopReady: runtime.isCodexDesktopReady, listCodexModels: runtime.listCodexModels, resolveCodexSession, promptConfirmsDelivery
      }),
      readCodexDesktopThread: payload => readCodexDesktopThread(payload.sessionId),
      recoverResponseDelivery: (payload, invocation) => {
        if (!invocation?.store)
          throw new Error('The original Agent request store is required.');
        return recoverAgentResponseDeliveryFromRollout(invocation.store as AgentRequestStore, payload.sourceThreadId, payload.pendingDeliveryId);
      },
      readCompletionImages: async (payload, invocation) => {
        const thread = readCodexDesktopThread(payload.sessionId);
        return thread?.rolloutPath ? readCodexTurnImages(thread.rolloutPath, payload.turnId, invocation?.onError as ((error: Error) => void) | undefined, thread.id) : [];
      },
      'hooks.update': (_, invocation) => updateHooks({ packageRoot: options.host.packageRoot, stateRoot: options.host.rootDir, inspect: () => inspect(invocation?.signal) }),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {
      codexLimit: 200, codexOffset: 0, codexQuery: null, codexCatalogTimeoutMs: null
    }, invoke), ...createCodexNativeOperations({ readActivity: runtime.readCodexSessionActivity }), createCodexDesktopActivityOperation(runtime.readActiveCodexDesktopSessions),
    createCodexQuotaOperation(requestSignal => runtime.readCodexQuota(options.host.rootDir, requestSignal), signal, quota),
    ...createCodexDesktopRepairOperations({ withDesktopChange, pluginDirectory: path.dirname(path.dirname(options.scannerEntry)),
      desktopReady: () => runtime.isCodexDesktopReady(), readOnly: () => options.host.readOnly(), signal })],
    start() {
      if (!activity) {
        activity = new AbortController();
        runtime.observeActivity(AbortSignal.any([signal, activity.signal]), () => options.host.publishManagerEvent('codex_activity_snapshot', {}));
      }
      if (!options.host.readOnly()) runtime.primeCodexDesktopRepair();
      unsubscribe ??= subscribeCodexDesktopDelivery(event => {
        options.host.publishManagerEvent('agent.delivery-receipt', { ...event, provider: 'codex' });
      });
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'codex', packageRoot: options.host.packageRoot, targetRoot: codexSkillDirectory(), signal });
    },
    unpublish() {
      activity?.abort();
      activity = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
    },
    async dispose() {
      activity?.abort();
      activity = undefined;
      unsubscribe?.();
      unsubscribe = undefined;
      remoteTasks.dispose();
      await runtime.disposeCodexAdapterTransport?.();
    }
  };
}
