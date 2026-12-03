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

export function localDesktopRepairRequest(request: ApiOperationInput["request"], mutation: boolean): boolean {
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
  if (!mutation) return true;

  // Browsers omit Fetch Metadata on plain HTTP LAN origins. Still require
  // the exact same Origin and the bound local socket for the write.
  const site = headers["sec-fetch-site"];
  return headers.origin === url.origin && (site === "same-origin" || (directLocalIp && site === undefined));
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
      if (!localDesktopRepairRequest(input.request, method === "POST")) return { status: 403, body: { code: -1, message: "Open the local RabiRoute WebGUI to manage Codex Desktop repair." } };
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
