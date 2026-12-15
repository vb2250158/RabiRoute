import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import type { ApiOperationDefinition } from "@rabiroute/host-api/manager/apiOperationContract";
import { hasAuthenticatedConnectionRequest } from "@rabiroute/host-api/manager/connectionRequestAccess";
import type { InteractiveContext } from "./lanAgentInteractiveContract.js";

const flag = { type: "boolean" };
const id = { type: "string", minLength: 1, maxLength: 256 };
const shortcut = { type: "object", additionalProperties: false, required: ["code", "ctrlKey", "shiftKey", "altKey", "metaKey"],
  properties: { code: { ...id, pattern: "^[A-Za-z][A-Za-z0-9]+$" }, ctrlKey: flag, shiftKey: flag, altKey: flag, metaKey: flag } };
const body = { type: "object", additionalProperties: false, required: ["action"],
  properties: { action: { enum: ["probe", "open"] }, instanceId: id, ownerDeviceId: id, name: id, exitShortcut: shortcut, autoFps: flag, autoWidth: flag,
    fps: { enum: [5, 10, 15, 24, 30, 60, 90, 120, 144, 165, 240] }, maxWidth: { type: "integer", minimum: 1, maximum: 3840 } },
  anyOf: [{ properties: { action: { const: "probe" } } }, { properties: { instanceId: {}, exitShortcut: {}, fps: {}, maxWidth: {} }, required: ["instanceId", "exitShortcut", "fps", "maxWidth"] }] };

export function sameDesktop(request: IncomingMessage) {
  const { headers, socket } = request;
  const local = socket.localAddress?.replace(/^::ffff:/, "");
  if (!local || socket.remoteAddress?.replace(/^::ffff:/, "") !== local || !socket.localPort
    || headers.forwarded || headers["x-forwarded-for"] || headers["x-rabilink-internal-hop"]
    || headers["sec-fetch-site"] && headers["sec-fetch-site"] !== "same-origin") return false;
  const host = headers.host;
  const address = local.includes(":") ? "[" + local + "]" : local;
  return (host === address + ":" + socket.localPort ||
    (local === "127.0.0.1" || local === "::1") && host === "localhost:" + socket.localPort)
    && headers.origin === "http://" + host;
}

async function openViewer(exe: string, viewer: string, config: object) {
  // Only a positive ready receipt may start control. Before that point a
  // process exit is a safe fallback. A lost receipt must never start a second lease.
  return new Promise<boolean | null>(resolve => {
    const child = spawn(exe, ["-E", "-s", "-B", viewer], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    const timeout = setTimeout(() => resolve(null), 15000);
    const finish = (value: boolean | null) => { clearTimeout(timeout); resolve(value); };
    child.once("error", () => finish(false));
    child.stdin.on("error", () => finish(null));
    child.stdout.once("data", data => finish(data.toString().trim() === "READY" ? true : null));
    child.once("close", () => finish(false));
    child.stdin.end(JSON.stringify(config));
  });
}

export function desktopRendererOperation(context: InteractiveContext, computer: ApiOperationDefinition): ApiOperationDefinition {
  const empty = { type: "object", additionalProperties: false };
  return {
    contract: {
      ...computer.contract, operationId: "manager.lan-agent.desktop-renderer", pathTemplate: "/api/lan-agent/desktop-renderer",
      description: "Check or launch the optional native viewer from the same PC's WebGUI.",
      request: { path: empty, query: empty, headers: { type: "object", additionalProperties: true },
        body: { kind: "json", maxBytes: 4096, schema: body } },
      responses: { ...computer.contract.responses, "200": { mediaType: "application/json", schema: {
        type: "object", required: ["code", "data"], properties: { code: { const: 0 }, data: {
          type: "object", required: ["available", "opened"], properties: { available: flag, opened: { enum: [true, false, null] } } } } } } },
      effects: { mode: "remote-interactive-action", description: "Only open creates a visible local viewer." },
      recovery: { strategy: "check-window", description: "Check the original window before repeating an uncertain launch." },
      validators: [{ id: "desktop-renderer.local", description: "Same-machine, same-origin WebGUI and fixed installed viewer only." }]
    },
    async handler({ request, url, body }) {
      const root = join(process.env.LOCALAPPDATA || "", "RabiRoute", "components", "remote-viewer");
      const exe = join(root, "runtime", "Scripts", "python.exe");
      const installed = ["1.1.0", "1.0.0"].find(version =>
        existsSync(join(root, version, "viewer.py")) && existsSync(join(root, version, "session.py")));
      const available = process.platform === "win32" && !!process.env.LOCALAPPDATA && sameDesktop(request)
        && (hasAuthenticatedConnectionRequest(request) || context.isManagementRequestAuthorized(request, url))
        && existsSync(exe) && !!installed;
      const command = body as { action: string };
      const opened = available && command.action === "open" && await openViewer(exe, join(root, installed!, "viewer.py"), { ...command, port: request.socket.localPort });
      return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data: { available, opened } } };
    }
  };
}
