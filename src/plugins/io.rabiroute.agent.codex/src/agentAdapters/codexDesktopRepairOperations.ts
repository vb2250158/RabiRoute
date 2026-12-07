import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { createDesktopRepairApproval } from "../windowsDesktopRepairApproval.js";
import { installWindowsDesktopRepair } from "../windowsDesktopRepairInstall.js";
import { closeConfirmedWindowsCodexDesktop, discoverWindowsCodexDesktopForRepair, openCodexRepairThroughExplorer, recoverWindowsCodexDesktop,
  type WindowsCodexDesktopTarget } from "../windowsDesktopRepairLifecycle.js";
import { connectRepairedCodexOwner } from "../windowsDesktopRepairOwnerConnection.js";
import { desktopRepairStateDirectory, publishDesktopRepairRevision } from "../windowsDesktopRepairState.js";

const empty = { type: "object", additionalProperties: false } as const;
const response = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } } as const;
const route = "/api/agent-adapters/codex-desktop-repair";

export function localDesktopRepairRequest(request: ApiOperationInput["request"], mode: "read" | "browser" | "tray"): boolean {
  const { headers, socket } = request;
  const normalize = (address?: string) => address?.toLowerCase().replace(/^\[|\]$/g, "").replace(/^::ffff:/, "");
  const loopback = (address?: string) => address === "127.0.0.1" || address === "::1";
  const remote = normalize(socket.remoteAddress);
  const local = normalize(socket.localAddress);
  if (!remote || !local || typeof headers.host !== "string") return false;
  if (["forwarded", "x-forwarded-for", "x-rabilink-internal-hop", "x-rabilink-tunnel-local", "x-rabiroute-relay-proxy", "x-rabiroute-peer-proxy"]
    .some(header => headers[header] !== undefined)) return false;

  let url: URL;
  try { url = new URL(`http://${headers.host}`); } catch { return false; }
  if (url.host !== (headers.host.toLowerCase().replace(/:80$/, "")) || Number(url.port || 80) !== socket.localPort) return false;

  const host = normalize(url.hostname);
  const directLoopback = loopback(remote) && loopback(local) && (host === "localhost" || loopback(host));
  const directLocalIp = !loopback(remote) && remote === local && host === local;
  if (!directLoopback && !directLocalIp) return false;
  if (mode === "tray") {
    return directLoopback && headers.origin === undefined && headers["sec-fetch-site"] === undefined;
  }
  if (mode === "read") return true;

  // Browsers omit Fetch Metadata on plain HTTP LAN origins. Still require
  // the exact same Origin and the bound local socket for the write.
  const site = headers["sec-fetch-site"];
  return headers.origin === url.origin && (site === "same-origin" || (directLocalIp && site === undefined));
}

async function currentTrayManager(input: ApiOperationInput): Promise<boolean> {
  const { headers, socket } = input.request;
  const expectedGeneration = headers["x-rabiroute-expected-application-generation-id"];
  const expectedManager = headers["x-rabiroute-expected-manager-instance-id"];
  if (typeof expectedGeneration !== "string" || !expectedGeneration
    || typeof expectedManager !== "string" || !expectedManager) return false;
  // Read the lifecycle identity from the listener that received this request.
  // The Agent host's managerInstanceId identifies the device's delivery authority.
  const address = socket.localAddress === "::1" ? "[::1]" : "127.0.0.1";
  const budget = AbortSignal.timeout(5_000);
  const signal = input.signal ? AbortSignal.any([budget, input.signal]) : budget;
  const response = await fetch(`http://${address}:${socket.localPort}/meta`, { signal, redirect: "error" });
  if (!response.ok) throw new Error("The local Manager lifecycle identity is unavailable.");
  const identity = await response.json() as { applicationGenerationId?: string; managerInstanceId?: string };
  return identity.applicationGenerationId === expectedGeneration && identity.managerInstanceId === expectedManager;
}

export function createCodexDesktopRepairOperations(options: {
  pluginDirectory: string;
  desktopReady: () => Promise<boolean>;
  readOnly: () => boolean;
  signal: AbortSignal;
}): ApiOperationDefinition[] {
  if (process.platform !== "win32") return [];
  const stateDirectory = desktopRepairStateDirectory();
  let latestTarget: WindowsCodexDesktopTarget | undefined;
  const approval = createDesktopRepairApproval({
    async currentTarget() {
      options.signal.throwIfAborted();
      if (options.readOnly() || await options.desktopReady()) return undefined;
      latestTarget = await discoverWindowsCodexDesktopForRepair();
      return latestTarget;
    },
    async install(target) {
      const original = latestTarget;
      if (!original || original.processId !== target.processId || original.backendDigest !== target.backendDigest || original.started !== target.started) {
        throw new Error("Codex Desktop changed before installation.");
      }
      const installation = await installWindowsDesktopRepair({ stateDirectory, pluginDirectory: options.pluginDirectory,
        runtime: process.execPath, original: original.original, backendDigest: target.backendDigest }, () => options.signal.throwIfAborted());
      return { original, installation };
    },
    async activate({ original, installation }) {
      options.signal.throwIfAborted();
      if (options.readOnly()) throw new Error("This RabiRoute installation is read-only.");
      const launchId = randomUUID();
      await closeConfirmedWindowsCodexDesktop(original);
      try {
        await openCodexRepairThroughExplorer(original.desktop, { launcher: installation.launcher, launchId });
        const deadline = Date.now() + 40_000;
        do {
          const connection = await connectRepairedCodexOwner(installation.directory, launchId).catch(() => undefined);
          if (connection) {
            connection.socket.close();
            if (connection.owner.desktop.package !== original.packageId) break;
            await publishDesktopRepairRevision(stateDirectory, installation.revision);
            return { state: "connected", revision: installation.revision };
          }
          await delay(500);
        } while (Date.now() < deadline);
        throw new Error("The repaired Codex Desktop connection did not verify.");
      } catch (error) {
        const reason = error instanceof Error ? error.message.split(/\r?\n/)[0] : "Unknown startup error.";
        try {
          await recoverWindowsCodexDesktop();
        } catch (recoveryError) {
          throw new Error(`Codex Desktop repair failed. ${reason} Windows could not confirm that the window reopened.`, { cause: recoveryError });
        }
        throw new Error(`Codex Desktop reopened. The repair did not complete. ${reason}`, { cause: error });
      }
    }
  });

  const manual: ApiOperationDefinition[] = (["GET", "POST"] as const).map(method => ({
    contract: {
      operationId: `agent.providers.codex.desktop-repair.${method === "GET" ? "offer" : "confirm"}`,
      contractVersion: "1.0.0", method, pathTemplate: route, exposure: "internal", transport: "http",
      description: "Offer or confirm a repair for the original Windows Codex Desktop process from its local WebGUI.",
      request: { path: empty, query: empty, headers: { type: "object" }, deadlineMs: method === "GET" ? 25_000 : 115_000,
        body: method === "GET" ? { kind: "none" } : { kind: "json", maxBytes: 512,
          schema: { type: "object", additionalProperties: false, required: ["id", "install", "restart"], properties: {
            id: { type: "string", format: "uuid" }, install: { const: true }, restart: { type: "boolean" }
          } } } },
      responses: { "200": response, "403": response, "409": response, "503": response },
      effects: { mode: method === "GET" ? "owner-read" : "installation-write", description: "Only explicit confirmation can install the repair or restart the recorded Desktop process." },
      recovery: { strategy: "owner-read", description: "Read the current Desktop state after a lost confirmation response. Never automatically repeat a restart." },
      validators: []
    },
    async handler(input) {
      if (!localDesktopRepairRequest(input.request, method === "POST" ? "browser" : "read")) return { status: 403, body: { code: -1, message: "Open the local RabiRoute WebGUI to manage Codex Desktop repair." } };
      try {
        input.signal?.throwIfAborted();
        if (method === "GET") {
          const offer = await approval.offer();
          return { status: 200, body: { code: 0, data: offer ? { id: offer.id, version: offer.target.packageId.split("_")[1], restartRequired: offer.target.needsRestart } : null } };
        }
        const result = await approval.confirm(input.body as { id: string; install: boolean; restart: boolean });
        return { status: 200, body: { code: 0, data: result } };
      } catch (error) {
        const message = error instanceof Error ? error.message.split(/\r?\n/)[0] : "Codex Desktop repair could not be completed.";
        return { status: 409, body: { code: -1, message } };
      }
    }
  }));
  let lastAutomaticRepairAt: number | undefined;
  return [...manual, {
    contract: {
      operationId: "agent.providers.codex.desktop-repair.before-delivery", contractVersion: "1.0.0",
      method: "POST", pathTemplate: route + "/before-delivery", exposure: "internal", transport: "http",
      description: "Restore the local Windows Codex Desktop connection for tray delivery or a pending local mobile delivery.",
      request: { path: empty, query: empty, headers: { type: "object" }, deadlineMs: 115_000,
        body: { kind: "json", maxBytes: 64, schema: {
          type: "object", additionalProperties: false, properties: { automatic: { type: "boolean" } }
        } } },
      responses: { "200": response, "403": response, "409": response, "503": response },
      effects: { mode: "installation-write", description: "May install the repair and restart the identified local Desktop before any delivery is sent." },
      recovery: { strategy: "owner-read", description: "Read the current Desktop state after a lost response. Do not replay the restart." },
      validators: []
    },
    async handler(input) {
      if (!localDesktopRepairRequest(input.request, "tray")) {
        return { status: 403, body: { code: -1, message: "Codex Desktop automatic repair requires the current local tray connection." } };
      }
      try {
        input.signal?.throwIfAborted();
        if (!await currentTrayManager(input)) {
          return { status: 409, body: { code: -1, message: "The tray no longer matches the active RabiRoute Manager generation." } };
        }
        input.signal?.throwIfAborted();
        if ((input.body as { automatic?: boolean } | undefined)?.automatic === true) {
          const now = Date.now();
          if (lastAutomaticRepairAt !== undefined && now - lastAutomaticRepairAt < 120_000) {
            return { status: 200, body: { code: 0, data: { state: "waiting_for_recovery" } } };
          }
          lastAutomaticRepairAt = now;
        }
        const result = await approval.repairForDelivery();
        return { status: 200, body: { code: 0, data: result ?? null } };
      } catch (error) {
        const message = error instanceof Error ? error.message.split(/\r?\n/)[0] : "Codex Desktop repair could not be completed.";
        return { status: 409, body: { code: -1, message } };
      }
    }
  }];
}
