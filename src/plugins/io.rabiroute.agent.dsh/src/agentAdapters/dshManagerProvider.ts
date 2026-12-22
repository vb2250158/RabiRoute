import { DshConnectionStore } from "../dshConnectionStore.js";
import { observeDshMobileSession, type DshMobileRecordListener, type DshMobileSnapshotListener } from "../dshMobileSessionFollow.js";
import { createDshNativeOperations, readDshNativeHistory } from "../manager/providerNativeOperations.js";
import { sendDshTask } from "../../apps/rabi-agent/lib/dsh.mjs";
import { movedDshOwner } from "../dshHttpAuth.js";
import * as endpointOwner from "./dshOwnerExecution.js";
import * as runtime from '../dshSessionBridge.js';
import { createDshConnectionOperations } from '../manager/dshConnectionOperations.js';
import { DshOwnerRecovery } from '../dshOwnerRecovery.js';
import { updateHooks } from './dshHookInstallation.js';
import { installSkills, inspectSkills, dshSkillDirectory } from './dshSkillInstallation.js';
import { autoSyncRabiSkills } from '@rabiroute/host-api/agentAdapters/agentSkillInstallation';
import { handleDshConnectionRequest } from '../manager/dshConnectionRoutes.js';
import { inspectDshHook } from '../manager/dshHookInspection.js';
import { commonManagerOperations, nativeOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import type http from 'node:http';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const recovery = new DshOwnerRecovery();
  return {
    start() {
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'dsh', packageRoot: options.host.packageRoot, targetRoot: dshSkillDirectory(), signal });
    },
    operations: {
      "setup.inspect": (_payload, invocation) => inspectDshHook({
        assertAuthorized: invocation?.assertCurrent,
        signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal
      }),
      "binding.lookup": (payload, invocation) => recovery.lookup(payload, {
        assertAuthorized: invocation?.assertCurrent,
        signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal
      }),
      "binding.recover": (payload, invocation) => recovery.recoverBinding({
        ...payload,
        replacementSessionId: typeof payload.reservationId === "string" ? `session-${payload.reservationId}` : undefined
      }, {
        assertAuthorized: invocation?.assertCurrent,
        signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal
      }),
      "threads.history": (payload, invocation) => readDshNativeHistory(payload.sessionId, {
        baseUrl: payload.baseUrl, beforeSeq: payload.cursor === undefined ? undefined : Number(payload.cursor),
        maxMessages: payload.limit, signal: invocation?.signal, assertAuthorized: invocation?.assertCurrent
      }),
      "mobile-dsbot.observe": (payload, invocation) => {
        const [onRecord, onSnapshotReady] = Array.isArray(invocation?.nativeArgs) ? invocation.nativeArgs : [];
        if (typeof onRecord !== "function" || (onSnapshotReady !== undefined && typeof onSnapshotReady !== "function")) {
          throw new Error("The native DSH session listeners are required.");
        }
        return observeDshMobileSession({ sessionId: payload.sessionId, baseUrl: payload.baseUrl,
          onRecord: onRecord as DshMobileRecordListener, onSnapshotReady: onSnapshotReady as DshMobileSnapshotListener | undefined,
          signal: invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal, assertAuthorized: invocation?.assertCurrent });
      },
      "ds-bot.request": (payload, invocation) => {
        const guard = Array.isArray(invocation?.nativeArgs) ? invocation.nativeArgs[0] : undefined;
        if (guard !== undefined && typeof guard !== "function") throw new Error("Original new-task admission callback is invalid.");
        return endpointOwner.executeDsBotRequestOnOwner(payload.request, { baseUrl: payload.baseUrl, assertAuthorized: invocation?.assertCurrent,
          assertNewAgentTask: typeof guard === "function" ? () => guard() : undefined, signal: invocation?.signal });
      },
      "remote.task": async (payload, invocation) => {
        await invocation?.assertCurrent?.();
        const moved = movedDshOwner(payload.baseUrl);
        if (moved) {
          const abort = invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal;
          await runtime.sendMovedDshTask(moved, payload.threadId, payload.prompt, invocation?.assertCurrent, abort);
          return;
        }
        return sendDshTask({ baseUrl: payload.baseUrl, sessionId: payload.threadId }, payload.prompt);
      },
      "endpoint.execute": (_payload, invocation) => {
        // The shared host tuple ends in transport options, not an AbortSignal.
        const args = invocation?.nativeArgs as Parameters<typeof import('@rabiroute/host-api/agentRequests/ownerExecution').executeEndpointOnOwner> | undefined;
        if (!args) throw new Error("Original native endpoint arguments are required.");
        const [delivery, options, guard] = args;
        const assertCurrent = async () => {
          invocation?.assertCurrent?.();
          await guard();
        };
        return endpointOwner.executeEndpointOnOwner(delivery, options, assertCurrent, invocation?.signal);
      },
      "endpoint.recover": () => undefined,
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'dshModel', reasoningEffort: 'dshReasoningEffort', dshBaseUrl: 'dshBaseUrl'
      }),
      ...nativeOperations({
        readDshPrimaryBindingAsync: runtime.readDshPrimaryBindingAsync,
        listDshSessions: runtime.listDshSessions, resolveDshSession: runtime.resolveDshSession, openDshSession: runtime.openDshSession, renameDshSession: runtime.renameDshSession, sendDshSessionMessage: runtime.sendDshSessionMessage
      }),
      "native.readDshSession": (_payload, invocation) => {
        const args = invocation?.nativeArgs as Parameters<typeof runtime.readDshSession> | undefined;
        if (!args) throw new Error("Original native invocation arguments are required.");
        const [sessionId, baseUrl, guard, requestedSignal] = args;
        const signals = [requestedSignal, invocation?.signal].filter((value): value is AbortSignal => value !== undefined);
        const assertCurrent = async () => {
          invocation?.assertCurrent?.();
          await guard?.();
        };
        return runtime.readDshSession(sessionId, baseUrl, assertCurrent, signals.length > 0 ? AbortSignal.any(signals) : undefined);
      },
      ensureCompanionOwner: async (payload, invocation) => {
        invocation?.assertCurrent?.();
        const binding = await runtime.readDshPrimaryBindingAsync(payload.configPath);
        if (!binding)
          throw new Error('The original DSH binding is unavailable.');
        const result = await recovery.ensure(binding);
        invocation?.assertCurrent?.();
        return result;
      },
      connection: (_payload, invocation) => {
        if (!invocation?.request || !invocation.url)
          throw new Error('The original connection request is required.');
        return handleDshConnectionRequest(invocation.request as http.IncomingMessage, invocation.url as URL, undefined, invocation.signal, invocation.parsedBody as {
          value: unknown;
          signal?: AbortSignal;
        } | undefined);
      },
      'hooks.update': (_payload, invocation) => updateHooks(options.host.packageRoot),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {
        dshLimit: 200, dshOffset: 0, dshQuery: null, dshBaseUrl: null
      }, invoke, ['/api/scan/agents/dsh'], ['agent.adapters.dsh.get']), ...createDshConnectionOperations(invoke), ...createDshNativeOperations({ configuredTargets: () => {
        const definitions = [...options.host.getRuntimes()].map(runtime => runtime.definition);
        return {
          localBaseUrls: [...definitions.filter(definition => definition.agentAdapters?.includes("dsh") && definition.dshBaseUrl).map(definition => definition.dshBaseUrl!), ...new DshConnectionStore().readMetadata().connections.filter(connection => connection.state !== "disconnected").map(connection => connection.baseUrl)],
          remoteTargetIds: [...new Set(definitions.flatMap(definition => (definition.remoteAgentTargets ?? []).filter(target => target.provider === "dsh").map(target => target.id)))]
        };
      } })]
  };
}
