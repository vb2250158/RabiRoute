import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ApiOperationDefinition, ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { createDesktopRepairApproval } from "../windowsDesktopRepairApproval.js";
import { installWindowsDesktopRepair } from "../windowsDesktopRepairInstall.js";
import { closeConfirmedWindowsCodexDesktop, discoverWindowsCodexDesktopForRepair, openWindowsCodexDesktop,
  type WindowsCodexDesktopTarget } from "../windowsDesktopRepairLifecycle.js";
import { connectRepairedCodexOwner } from "../windowsDesktopRepairOwnerConnection.js";
import { activeDesktopRepairDirectory, desktopRepairStateDirectory, publishDesktopRepairRevision } from "../windowsDesktopRepairState.js";

const empty = { type: "object", additionalProperties: false } as const;
const response = { mediaType: "application/json", schema: { type: "object", additionalProperties: true } } as const;
const route = "/api/agent-adapters/codex-desktop-repair";

function localBrowserRequest(input: ApiOperationInput, mutation: boolean): boolean {
  const normalize = (address?: string) => address?.replace(/^::ffff:/i, "");
  const remote = normalize(input.request.socket.remoteAddress);
  const local = normalize(input.request.socket.localAddress);
  if (!remote || (remote !== local && remote !== "127.0.0.1" && remote !== "::1")) return false;
  if (!mutation) return true;
  const origin = input.request.headers.origin;
  if (typeof origin !== "string" || input.request.headers["sec-fetch-site"] !== "same-origin") return false;
  try { return new URL(origin).host === input.request.headers.host; } catch { return false; }
}

export function createCodexDesktopRepairOperations(options: {
  pluginDirectory: string;
  originalReady: () => Promise<boolean>;
  readOnly: () => boolean;
  signal: AbortSignal;
}): ApiOperationDefinition[] {
  if (process.platform !== "win32") return [];
  const stateDirectory = desktopRepairStateDirectory();
  let latestTarget: WindowsCodexDesktopTarget | undefined;
  const approval = createDesktopRepairApproval({
    async currentTarget() {
      options.signal.throwIfAborted();
      if (options.readOnly() || await options.originalReady()) return undefined;
      const active = await activeDesktopRepairDirectory(stateDirectory);
      if (active) {
        const connection = await connectRepairedCodexOwner(active).catch(() => undefined);
        if (connection) { connection.socket.close(); return undefined; }
      }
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
      try { await openWindowsCodexDesktop(original, { launcher: installation.launcher, launchId }); }
      catch (error) {
        await openWindowsCodexDesktop(original).catch(() => {});
        throw error;
      }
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
      throw new Error("Codex Desktop restarted, but the repaired connection did not verify.");
    }
  });

  return (["GET", "POST"] as const).map(method => ({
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
      if (!localBrowserRequest(input, method === "POST")) return { status: 403, body: { code: -1, message: "Open the local RabiRoute WebGUI to manage Codex Desktop repair." } };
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
}
