import { localManagerEventUrl, type ManagerEventCommand, type ManagerEventMessage } from "./managerEventWorkerProtocol";

type EventHandler<T extends Event> = ((this: EventSource, event: T) => unknown) | null;
type EventTransport = Pick<EventSource, "url" | "withCredentials" | "readyState" | "close"> & EventTarget;

type SharedConnection = {
  source: EventTransport;
  clients: Set<ManagerEventSubscription>;
  ready?: MessageEvent;
};

const connections = new Map<string, SharedConnection>();

class WorkerEventTransport extends EventTarget implements EventTransport {
  readonly withCredentials = false;
  readyState = 0;
  private port?: MessagePort;
  private fallback?: EventSource;
  private readonly types = new Set<string>();
  private closed = false;

  constructor(readonly url: string) {
    super();
    window.addEventListener("pagehide", this.pause);
    window.addEventListener("pageshow", this.resume);
    this.start();
  }

  private post(command: ManagerEventCommand): void { this.port?.postMessage(command); }

  private start(): void {
    this.readyState = 0;
    try {
      const worker = new SharedWorker(new URL("./managerEventWorker.ts", import.meta.url), { type: "module" });
      const port = this.port = worker.port;
      worker.addEventListener("error", () => {
        if (this.port !== port) return;
        this.stop();
        this.startFallback();
      }, { once: true });
      port.onmessage = ({ data }: MessageEvent<ManagerEventMessage>) => {
        if (this.port !== port) return;
        this.readyState = data.state;
        this.dispatchEvent(data.message ? new MessageEvent(data.type, data.message) : new Event(data.type));
      };
      queueMicrotask(() => {
        if (this.port === port) this.post({ action: "connect", url: this.url, types: [...this.types] });
      });
    } catch {
      this.startFallback();
    }
  }

  private forwardFallback = (event: Event) => {
    if (!this.fallback) return;
    this.readyState = this.fallback.readyState;
    this.dispatchEvent(copyEvent(event));
  };

  private startFallback(): void {
    this.readyState = 0;
    this.fallback = new EventSource(this.url);
    for (const type of this.types) this.fallback.addEventListener(type, this.forwardFallback);
  }

  override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
    if (!this.types.has(type)) {
      this.types.add(type);
      this.post({ action: "listen", type });
      this.fallback?.addEventListener(type, this.forwardFallback);
    }
    super.addEventListener(type, listener, options);
  }

  private stop(): void {
    this.post({ action: "disconnect" });
    this.port?.close();
    this.port = undefined;
    this.fallback?.close();
    this.fallback = undefined;
  }

  private pause = () => {
    this.stop();
    this.readyState = 0;
  };

  private resume = (event: PageTransitionEvent) => {
    if (event.persisted && !this.closed && !this.port && !this.fallback) this.start();
  };

  close(): void {
    this.closed = true;
    window.removeEventListener("pagehide", this.pause);
    window.removeEventListener("pageshow", this.resume);
    this.stop();
    this.readyState = 2;
  }
}

function openEventTransport(url: string): EventTransport {
  if (typeof SharedWorker === "function") {
    const endpoint = localManagerEventUrl(url, window.location.origin);
    if (endpoint) return new WorkerEventTransport(endpoint.href);
  }
  return new EventSource(url);
}

function copyEvent(event: Event): Event {
  return event instanceof MessageEvent ? new MessageEvent(event.type, {
    data: event.data, origin: event.origin, lastEventId: event.lastEventId
  }) : new Event(event.type);
}

/** Each component owns its listeners while the WebGUI shares the transport. */
class ManagerEventSubscription extends EventTarget implements EventSource {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  onopen: EventHandler<Event> = null;
  onerror: EventHandler<Event> = null;
  onmessage: EventHandler<MessageEvent> = null;
  private readonly forwarders = new Map<string, EventListener>();
  private closed = false;

  constructor(private readonly connection: SharedConnection, private readonly key: string) {
    super();
    connection.clients.add(this);
    super.addEventListener("open", event => this.onopen?.(event));
    super.addEventListener("error", event => this.onerror?.(event));
    super.addEventListener("message", event => this.onmessage?.(event as MessageEvent));
    for (const type of ["open", "error", "message"]) this.forward(type);
    if (connection.source.readyState === this.OPEN) {
      const ready = connection.ready;
      queueMicrotask(() => {
        if (this.readyState !== this.OPEN) return;
        this.deliver(new Event("open"));
        if (ready && !this.closed && connection.ready === ready) this.deliver(ready);
      });
    }
  }

  get url(): string { return this.connection.source.url; }
  get withCredentials(): boolean { return this.connection.source.withCredentials; }
  get readyState(): number { return this.closed ? this.CLOSED : this.connection.source.readyState; }

  private deliver(event: Event): void {
    this.dispatchEvent(copyEvent(event));
  }

  private forward(type: string): void {
    if (this.closed || this.forwarders.has(type)) return;
    const listener: EventListener = event => { if (!this.closed) this.deliver(event); };
    this.forwarders.set(type, listener);
    this.connection.source.addEventListener(type, listener);
  }

  override addEventListener<K extends keyof EventSourceEventMap>(type: K, callback: (this: EventSource, event: EventSourceEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, callback: (this: EventSource, event: MessageEvent) => unknown, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  override addEventListener(type: string, callback: unknown, options?: boolean | AddEventListenerOptions): void {
    this.forward(type);
    super.addEventListener(type, callback as EventListenerOrEventListenerObject | null, options);
  }

  override removeEventListener<K extends keyof EventSourceEventMap>(type: K, callback: (this: EventSource, event: EventSourceEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, callback: (this: EventSource, event: MessageEvent) => unknown, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
  override removeEventListener(type: string, callback: unknown, options?: boolean | EventListenerOptions): void {
    super.removeEventListener(type, callback as EventListenerOrEventListenerObject | null, options);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const { source, clients } = this.connection;
    for (const [type, listener] of this.forwarders) source.removeEventListener(type, listener);
    this.forwarders.clear();
    clients.delete(this);
    if (clients.size === 0) {
      source.close();
      if (connections.get(this.key) === this.connection) connections.delete(this.key);
    }
  }
}

export function subscribeToManagerEvents(url: string): EventSource {
  let connection = connections.get(url);
  if (!connection || connection.source.readyState === 2) {
    const source = openEventTransport(url);
    const shared: SharedConnection = { source, clients: new Set() };
    source.addEventListener("open", () => { shared.ready = undefined; });
    source.addEventListener("ready", event => { shared.ready = event as MessageEvent; });
    source.addEventListener("error", () => { shared.ready = undefined; });
    connection = shared;
    connections.set(url, shared);
  }
  return new ManagerEventSubscription(connection, url);
}
