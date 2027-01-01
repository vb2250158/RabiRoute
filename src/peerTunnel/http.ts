import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { apiRequestHeaderAllowed, apiRequestTimingPolicy } from "../../packages/rabi-api-contract/request.mjs";
import http from "node:http";
import https from "node:https";
import { Duplex, Transform, Writable, pipeline } from "node:stream";
import type { TunnelSession, TunnelStream, TunnelRequest } from "./session.js";
import type { ApiUpgradeInput, ApiHttpProxyInput } from "../manager/apiOperationContract.js";
import { COMPUTER_WEBGUI_HEADER, COMPUTER_PEER_INTENT_HEADER, COMPUTER_PEER_SOURCE_HEADER } from "../shared/peerTunnelContract.js";

export const PEER_PROXY_UPGRADE_HANDSHAKE_MS = 10_000;
export const PEER_PROXY_CONTRACT_HEADER = "x-rabiroute-proxy-contract";
export const PEER_PROXY_TARGET_HEADERS = "x-rabiroute-target-headers";
export const PEER_PROXY_TRANSPORT_HEADER = "x-rabiroute-peer-transport";

/** Consume current-hop version metadata without changing legacy target headers. */
export function peerProxyRequestHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  let forwarded = tunnelHeaders(headers);
  if (headers[PEER_PROXY_CONTRACT_HEADER] !== undefined) {
    delete forwarded[PEER_PROXY_CONTRACT_HEADER];
    delete forwarded["x-rabiroute-expected-application-generation-id"];
    delete forwarded["x-rabiroute-expected-manager-instance-id"];
  }
  const encoded = headers[PEER_PROXY_TARGET_HEADERS];
  if (encoded !== undefined) {
    if (typeof encoded !== "string") throw new Error("Invalid peer target headers.");
    const target = JSON.parse(encoded) as unknown;
    if (!target || typeof target !== "object" || Array.isArray(target)) throw new Error("Invalid peer target headers.");
    const entries = Object.entries(target);
    if (new Set(entries.map(([name]) => name.toLowerCase())).size !== entries.length
      || entries.some(([name, value]) => !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name)
        || (typeof value !== "string" && !Array.isArray(value)) || (Array.isArray(value) ? value : [value]).some(item => typeof item !== "string" || /[\r\n\0]/.test(item)))) throw new Error("Invalid peer target headers.");
    delete forwarded[PEER_PROXY_TARGET_HEADERS];
    forwarded = { ...forwarded, ...tunnelHeaders(target as Record<string, unknown>) };
  }
  delete forwarded[COMPUTER_PEER_SOURCE_HEADER];
  delete forwarded[COMPUTER_WEBGUI_HEADER];
  delete forwarded[COMPUTER_PEER_INTENT_HEADER];
  return forwarded;
}

export type TunnelService = {
  baseUrl: string; pathPrefix?: string; headers?: Record<string, string>;
  prepare?(request: Pick<TunnelRequest, "method" | "path" | "upgrade">, assertCurrent: () => void): Promise<string>;
  internalHeaders?(method: string, target: string): Record<string, string>;
  requestAllowed?(request: Pick<TunnelRequest, "method" | "path" | "upgrade"> & { redirect?: boolean }): boolean;
};
export function tunnelHeaders(headers: Record<string, unknown>, response = false): Record<string, string | string[]> {
  const connection = String(headers.connection || "").toLowerCase().split(",").map(value => value.trim());
  const excluded = new Set(["host", "connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-authorization", "proxy-authenticate", "cookie", "set-cookie", "origin", "referer", "authorization", "content-length", PEER_PROXY_TRANSPORT_HEADER, ...connection]);
  const result: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (!excluded.has(key) && apiRequestHeaderAllowed(key) && (typeof value === "string" && !/[\r\n\0]/.test(value) || Array.isArray(value) && value.every(item => typeof item === "string" && !/[\r\n\0]/.test(item)))) {
      Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
    }
  }
  return result;
}
export function serviceEndpoint(service: TunnelService, requested: string): URL {
  if (typeof requested !== "string" || requested.length > 8192 || !requested.startsWith("/") || requested.startsWith("//") || /[\\#\r\n]/.test(requested)) throw new Error("Invalid tunnel path.");
  const base = new URL(service.baseUrl);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error("Invalid registered service.");
  const prefix = (service.pathPrefix || "").replace(/\/$/, "");
  const url = new URL(prefix + requested, base.origin);
  const decoded = decodeURIComponent(url.pathname);
  if (url.origin !== base.origin || prefix && !decoded.startsWith(prefix + "/") || /(?:^|\/)\.\.(?:\/|$)/.test(decoded)
    ) throw new Error("Tunnel path denied.");
  return url;
}
/** Explicit nested Manager forwarding is finite; private connection protocols are not data APIs. */
function assertPeerForwardingPath(pathname: string, receiverDeviceId: string): void {
  let remaining = pathname.split("?")[0];
  for (let depth = 0; depth < 8; depth++) {
    const decoded = decodeURIComponent(remaining);
    if (decoded === remaining) break;
    remaining = decoded;
    if (depth === 7) throw new Error("Peer forwarding path too deeply encoded.");
  }
  const visited = new Set([receiverDeviceId]);
  let hops = 0;
  while (true) {
    if (["/api/rabilink/peer/tunnel/socket", "/api/rabilink/peer/receive"].includes(remaining)) throw new Error("Private peer connection protocol.");
    const nested = remaining.match(/^\/api\/rabilink\/peer\/http\/([^/]+)\/([^/]+)(\/.*)$/);
    if (!nested) return;
    if (++hops > 4 || visited.has(nested[1])) throw new Error("Peer forwarding loop or hop limit.");
    visited.add(nested[1]); remaining = nested[3];
  }
}
export function serveTunnel(session: TunnelSession, services: () => Record<string, TunnelService>, authorize: (service: string) => boolean = service => session.grant.services.includes(service)) {
  session.on("request", (stream: TunnelStream, request: TunnelRequest) => session.trackProducer((async () => {
    let upstream: http.ClientRequest | undefined;
    const guards: Transform[] = [];
    const assertAuthorized = () => {
      if (stream.closed || !authorize(request.service)) throw new Error("Tunnel service authorization expired.");
    };
    const fail = () => stream.destroy(new Error("Target service connection interrupted; request result may be unknown."));
    const guard = () => {
      const checked = new Transform({
        transform(chunk, _encoding, callback) {
          try { assertAuthorized(); callback(null, chunk); } catch (error) { callback(error as Error); }
        },
        flush(callback) { try { assertAuthorized(); callback(); } catch (error) { callback(error as Error); } }
      });
      checked.on("error", fail); guards.push(checked); return checked;
    };
    const reply = (head: Parameters<TunnelStream["reply"]>[0], consume: () => void) => {
      try { assertAuthorized(); }
      catch { fail(); return; }
      void stream.reply(head).then(() => { assertAuthorized(); consume(); }).catch(fail);
    };
    stream.once("close", () => { upstream?.destroy(); for (const checked of guards) checked.destroy(); });
    try {
      if (!request || typeof request.service !== "string" || !/^[A-Z]{1,20}$/.test(request.method) || ["CONNECT", "TRACE"].includes(request.method)) throw new Error("Service denied.");
      assertAuthorized();
      const service = services()[request.service];
      if (!service) throw new Error("Service unavailable.");
      if (service.requestAllowed && !service.requestAllowed(request)) throw new Error("Service request denied.");
      let endpoint = serviceEndpoint(service, request.path);
      assertPeerForwardingPath(endpoint.pathname, session.remote.target);
      const normalized = { ...request, path: endpoint.pathname + endpoint.search };
      const assertCurrent = () => {
        assertAuthorized();
        if (service.requestAllowed && !service.requestAllowed(normalized)) throw new Error("Service endpoint denied.");
      };
      assertCurrent();
      if (service.prepare) {
        const baseUrl = await service.prepare(normalized, assertCurrent);
        assertCurrent();
        endpoint = serviceEndpoint({ ...service, baseUrl }, request.path);
      }
      // Remote headers cannot create a local identity; application-owned headers are added last.
      const headers: Record<string, string | string[]> = { ...tunnelHeaders(request.headers || {}), ...service.headers, "x-rabiroute-peer-proxy": "1",
        ...(typeof service.internalHeaders === "function" ? service.internalHeaders(request.method, endpoint.pathname + endpoint.search) : {}) };
      if (service.internalHeaders && request.headers?.[COMPUTER_WEBGUI_HEADER] === "1")
        headers[COMPUTER_WEBGUI_HEADER] = "1";
      if (request.upgrade) { headers.connection = "Upgrade"; headers.upgrade = "websocket"; }
      upstream = (endpoint.protocol === "https:" ? https : http).request(endpoint, { method: request.method, headers }, response => {
        session.trackProducer(new Promise<void>(resolve => response.once("close", resolve)));
        // A short body can outlive its ClientRequest while the tunnel is still
        // sending headers. Until pipeline starts, the stream owns that body.
        if (stream.destroyed) { response.destroy(); return; }
        stream.once("close", () => response.destroy());
        const responseHeaders = tunnelHeaders(response.headers, true);
        if (responseHeaders.location) {
          let location: URL | undefined;
          try { location = new URL(String(responseHeaders.location), endpoint); } catch { /* Invalid redirects are denied. */ }
          if (!location || location.origin !== endpoint.origin || service.requestAllowed && !service.requestAllowed({ ...request, path: location.pathname + location.search, redirect: true })) {
            response.destroy(); reply({ status: 403, headers: { "content-type": "text/plain" } }, () => stream.end("Service redirect denied.")); return;
          }
          responseHeaders.location = location.pathname + location.search;
        }
        reply({ status: response.statusCode || 502, headers: responseHeaders }, () => pipeline(response, guard(), stream, () => {}));
      });
      session.trackProducer(new Promise<void>(resolve => upstream!.once("close", resolve)));
      upstream.once("upgrade", (response, socket, head) => {
        session.trackProducer(new Promise<void>(resolve => socket.once("close", resolve)));
        if (service.requestAllowed && !service.requestAllowed({ ...request, upgrade: true })) {
          socket.destroy(); reply({ status: 403, headers: { "content-type": "text/plain" } }, () => stream.end("Service upgrade denied.")); return;
        }
        // Own the upgraded socket before awaiting the reply, including cancellation during headers.
        stream.once("close", () => socket.destroy()); socket.once("error", fail);
        reply({ status: 101, headers: tunnelHeaders(response.headers, true) }, () => {
          if (head.length) stream.write(head);
          stream.pipe(guard()).pipe(socket); socket.pipe(guard()).pipe(stream);
        });
      });
      upstream.once("error", fail);
      // A WebSocket GET finishes HTTP headers but leaves the tunnel byte stream open.
      if (request.upgrade) upstream.end(); else {
        // Caller framing is deliberately stripped. Rebuild framing here even for
        // DELETE/GET, for which Node otherwise omits a streamed request body.
        upstream.setHeader("transfer-encoding", "chunked");
        stream.pipe(guard()).pipe(upstream);
      }
    } catch {
      upstream?.destroy();
      void stream.reply({ status: 403, headers: { "content-type": "text/plain" } }).then(() => stream.end("Target service unavailable or access denied.")).catch(fail);
      stream.resume();
    }
  })()));
}
export async function proxyTunnel(session: TunnelSession, service: string, pathname: string, request: http.IncomingMessage, response: http.ServerResponse, authorize?: () => void,
  binding?: Pick<ApiHttpProxyInput, "prepareResponse" | "signal" | "assertCurrent"> & {
    requestHeaders: Record<string, string | string[]>; verifiedTransport?: "lan" | "p2p"; bufferedBody?: Buffer;
  }) {
  const assertCurrent = () => { binding?.assertCurrent(); authorize?.(); };
  assertCurrent();
  const timing = apiRequestTimingPolicy({ method: request.method, path: pathname }, { defaultBudgetMs: getTimeoutMs("history.transport", 3000) });
  const headers = { ...(binding?.requestHeaders ?? tunnelHeaders(request.headers)) };
  delete headers[COMPUTER_PEER_SOURCE_HEADER];
  delete headers[COMPUTER_WEBGUI_HEADER];
  delete headers[COMPUTER_PEER_INTENT_HEADER];
  const stream = session.open({ service, path: pathname, method: request.method || "GET", headers }, assertCurrent);
  const streamClosed = stream.closed ? Promise.resolve() : new Promise<void>(resolve => stream.once("close", resolve));
  const cancel = () => { if (!response.writableFinished) stream.destroy(); };
  const requestError = (error: Error) => stream.destroy(error);
  response.once("close", cancel); request.once("aborted", cancel); request.once("error", requestError);
  const aborted = () => stream.destroy(new Error("HTTP proxy request cancelled."));
  binding?.signal.addEventListener("abort", aborted, { once: true }); if (binding?.signal.aborted) aborted();
  let deadlineExceeded = false;
  const timer = setTimeout(() => {
    deadlineExceeded = Boolean(timing);
    stream.destroy(new Error(timing ? "SEARCH_DEADLINE_EXCEEDED" : "Tunnel response headers timed out."));
  }, timing?.budgetMs ?? getTimeoutMs("peer.responseHeaders", 190000));
  const input = new Writable({
    write(chunk, encoding, done) {
      try { assertCurrent(); stream.write(chunk, encoding, done); }
      catch (error) { done(error as Error); }
    },
    final(done) { try { assertCurrent(); stream.end(done); } catch (error) { done(error as Error); } }
  });
  const inputClosed = input.closed ? Promise.resolve() : new Promise<void>(resolve => input.once("close", resolve));
  // An input denial must abort the pending header wait, not leave an unhandled sink error.
  input.on("error", error => stream.destroy(error));
  try {
    assertCurrent();
    if (binding?.bufferedBody) input.end(binding.bufferedBody);
    else request.pipe(input);
    const head = await stream.response; if (!timing) clearTimeout(timer);
    assertCurrent();
    // Keep redirects in the same selected target scope.
    const location = head.headers.location;
    if (typeof location === "string") head.headers.location = "/api/rabilink/peer/http/" + encodeURIComponent(session.remote.deviceId) + "/" + encodeURIComponent(service) + location;
    delete head.headers[PEER_PROXY_TRANSPORT_HEADER];
    if (binding?.verifiedTransport) head.headers[PEER_PROXY_TRANSPORT_HEADER] = binding.verifiedTransport;
    binding?.prepareResponse(head.status, head.headers);
    response.writeHead(head.status, head.headers);
    const output = new Writable({
      write(chunk, encoding, done) {
        try { assertCurrent(); response.write(chunk, encoding, done); }
        catch (error) { done(error as Error); }
      },
      final(done) { try { assertCurrent(); response.end(done); } catch (error) { done(error as Error); } }
    });
    await new Promise<void>((resolve, reject) => pipeline(stream, output, error => error ? reject(error) : resolve()));
  } catch (error) {
    stream.destroy();
    if (response.headersSent) { response.destroy(); throw error; }
    // Propagate original authority denial to the caller's sanitized JSON boundary.
    assertCurrent();
    if (deadlineExceeded) {
      binding?.prepareResponse(503, { "content-type": "application/json" });
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: -1, errorCode: "SEARCH_DEADLINE_EXCEEDED" }));
      return;
    }
    binding?.prepareResponse(502, { "content-type": "text/plain" });
    response.writeHead(502, { "content-type": "text/plain" });
    response.end("Remote connection interrupted; request result may be unknown.");
  } finally {
    clearTimeout(timer);
    request.unpipe(input);
    input.destroy();
    stream.destroy();
    await Promise.all([streamClosed, inputClosed]);
    binding?.signal.removeEventListener("abort", aborted);
    response.off("close", cancel); request.off("aborted", cancel); request.off("error", requestError);
  }
}
export async function tunnelFetch(session: TunnelSession, service: string, pathname: string, init: RequestInit = {}, authorize?: () => void): Promise<Response> {
  const timing = apiRequestTimingPolicy({ method: init.method, path: pathname }, { defaultBudgetMs: getTimeoutMs("history.transport", 3000) });
  const deadline = timing ? AbortSignal.timeout(timing.budgetMs) : undefined;
  const signal = deadline && init.signal ? AbortSignal.any([init.signal, deadline]) : deadline ?? init.signal;
  signal?.throwIfAborted();
  const request = new Request("http://tunnel.local" + pathname, { ...init, signal });
  const stream = session.open({ service, path: pathname, method: request.method, headers: Object.fromEntries(request.headers) }, authorize);
  const abort = () => stream.destroy(new Error(deadline?.aborted ? "SEARCH_DEADLINE_EXCEEDED" : "Tunnel request cancelled."));
  if (request.signal.aborted) abort(); else request.signal.addEventListener("abort", abort, { once: true });
  stream.once("close", () => request.signal.removeEventListener("abort", abort));
  if (request.body) {
    const reader = request.body.getReader();
    void (async () => { try { while (!stream.destroyed) { const next = await reader.read(); if (next.done) break; await new Promise<void>((resolve, reject) => stream.write(Buffer.from(next.value), error => error ? reject(error) : resolve())); } stream.end(); }
      catch (error) { stream.destroy(error as Error); } finally { await reader.cancel().catch(() => {}); } })();
  } else stream.end();
  const head = await stream.response;
  const headers = new Headers(); for (const [name, value] of Object.entries(head.headers)) for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  const body = [204, 205, 304].includes(head.status) || request.method === "HEAD" ? null : Duplex.toWeb(stream).readable as ReadableStream<Uint8Array>;
  if (!body) stream.resume();
  return new Response(body, { status: head.status, headers });
}

export async function proxyTunnelUpgrade(session: TunnelSession, service: string, pathname: string, request: http.IncomingMessage, socket: Duplex, initial: Buffer, authorize?: () => void,
  binding?: Pick<ApiUpgradeInput, "prepareHandshake" | "accept" | "signal" | "assertCurrent"> & { requestHeaders?: Record<string, string | string[]> }) {
  const assertCurrent = () => { binding?.assertCurrent(); authorize?.(); };
  try { assertCurrent(); } catch { socket.destroy(); return; }
  const headers = { ...(binding?.requestHeaders ?? (binding ? peerProxyRequestHeaders(request.headers) : tunnelHeaders(request.headers))) };
  delete headers[COMPUTER_PEER_SOURCE_HEADER];
  delete headers[COMPUTER_WEBGUI_HEADER];
  delete headers[COMPUTER_PEER_INTENT_HEADER];
  const stream = session.open({ service, path: pathname, method: "GET", headers, upgrade: true }, assertCurrent);
  const timer = setTimeout(() => stream.destroy(new Error("WebSocket upgrade timed out.")), getTimeoutMs("peer.proxyHandshake", PEER_PROXY_UPGRADE_HANDSHAKE_MS));
  const guards: Transform[] = [];
  const closeEvent = (resource: Duplex): Promise<void> => resource.closed ? Promise.resolve() : new Promise(resolve => resource.once("close", resolve));
  const guardClosures: Promise<void>[] = [];
  const closed = Promise.all([closeEvent(socket), closeEvent(stream)]).then(() => Promise.all(guardClosures)).then(() => undefined);
  const cancel = () => { stream.destroy(); socket.destroy(); };
  binding?.signal.addEventListener("abort", cancel, { once: true });
  if (binding?.signal.aborted) cancel();
  void closed.then(() => binding?.signal.removeEventListener("abort", cancel));
  let accepted = false;
  const guard = () => {
    const checked = new Transform({
      transform(chunk, _encoding, callback) { try { assertCurrent(); callback(null, chunk); } catch (error) { callback(error as Error); } },
      flush(callback) { try { assertCurrent(); callback(); } catch (error) { callback(error as Error); } }
    });
    checked.on("error", cancel); guards.push(checked); guardClosures.push(closeEvent(checked)); return checked;
  };
  socket.once("close", () => stream.destroy()); socket.once("error", () => stream.destroy());
  stream.once("close", () => { socket.destroy(); for (const checked of guards) checked.destroy(); });
  try {
    const head = await stream.response;
    assertCurrent();
    if (head.status !== 101) throw new Error("Remote WebSocket rejected.");
    const headers = { ...tunnelHeaders(head.headers, true), connection: "Upgrade", upgrade: "websocket" };
    binding?.prepareHandshake(headers);
    const incoming = guard(), outgoing = guard();
    socket.write("HTTP/1.1 101 Switching Protocols\r\n" + Object.entries(headers).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map(item => key + ": " + item + "\r\n")).join("") + "\r\n");
    binding?.accept({ closed, close: async () => { cancel(); await closed; } }); accepted = true;
    if (initial.length) { assertCurrent(); stream.write(initial); }
    socket.pipe(incoming).pipe(stream); stream.pipe(outgoing).pipe(socket);
    stream.once("error", () => socket.destroy());
  } catch { stream.destroy(); socket.destroy(); }
  finally { clearTimeout(timer); if (binding && !accepted) { cancel(); await closed; } }
}
