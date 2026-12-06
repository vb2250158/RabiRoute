import { localManagerEventUrl, type ManagerEventCommand, type ManagerEventMessage } from "./managerEventWorkerProtocol";

type Connection = {
  source: EventSource;
  clients: Map<MessagePort, Set<string>>;
  listeners: Set<string>;
  ready?: ManagerEventMessage;
};

const connections = new Map<string, Connection>();

function listen(connection: Connection, types: Set<string>, type: string): void {
  if (typeof type !== "string" || !/^[\w.:-]{1,100}$/.test(type)) return;
  types.add(type);
  if (connection.listeners.has(type)) return;
  connection.listeners.add(type);
  const { source } = connection;
  source.addEventListener(type, (event: Event) => {
    const value: ManagerEventMessage = { type, state: source.readyState };
    if (event instanceof MessageEvent) {
      value.message = { data: event.data, origin: event.origin, lastEventId: event.lastEventId };
    }
    if (type === "ready") connection.ready = value;
    if (type === "error") connection.ready = undefined;
    for (const [port, subscribed] of connection.clients) {
      if (subscribed.has(type)) port.postMessage(value);
    }
  });
}

export function acceptManagerEventPort(port: MessagePort, origin: string): void {
  let key: string | undefined;
  let connection: Connection | undefined;
  const types = new Set<string>();
  function disconnect() {
    if (connection && key) {
      connection.clients.delete(port);
      if (!connection.clients.size) {
        connection.source.close();
        if (connections.get(key) === connection) connections.delete(key);
      }
      connection = undefined;
    }
    port.close();
  }
  port.addEventListener("close", disconnect, { once: true });
  port.onmessage = ({ data }: MessageEvent<ManagerEventCommand>) => {
    if (!data) return;
    if (data.action === "disconnect") {
      disconnect();
      return;
    }
    if (connection) {
      if (data.action === "listen") listen(connection, types, data.type);
      return;
    }
    if (data.action !== "connect" || !Array.isArray(data.types)) return;
    key = localManagerEventUrl(data.url, origin)?.href;
    if (!key) {
      port.postMessage({ type: "error", state: EventSource.CLOSED } satisfies ManagerEventMessage);
      disconnect();
      return;
    }
    // URL includes the exact Manager endpoint, filters and any per-session token.
    connection = connections.get(key);
    if (!connection || connection.source.readyState === EventSource.CLOSED) {
      connection = { source: new EventSource(key), clients: new Map(), listeners: new Set() };
      connections.set(key, connection);
    }
    connection.clients.set(port, types);
    for (const type of ["open", "error", "ready", ...data.types]) listen(connection, types, type);
    if (connection.source.readyState === EventSource.OPEN) {
      port.postMessage({ type: "open", state: EventSource.OPEN } satisfies ManagerEventMessage);
      if (connection.ready) port.postMessage(connection.ready);
    }
  };
}

globalThis.addEventListener?.("connect", event => {
  const [port] = (event as MessageEvent).ports;
  if (port) acceptManagerEventPort(port, globalThis.location.origin);
});
