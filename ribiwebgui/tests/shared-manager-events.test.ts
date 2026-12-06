import assert from "node:assert/strict";
import test from "node:test";
import { subscribeToManagerEvents } from "../src/sharedManagerEvents";
import { acceptManagerEventPort } from "../src/managerEventWorker";
import type { ManagerEventMessage } from "../src/managerEventWorkerProtocol";

class FakeEventSource extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 0;
  withCredentials = false;
  closes = 0;

  constructor(readonly url: string) {
    super();
    FakeEventSource.instances.push(this);
  }

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
    this.dispatchEvent(new MessageEvent("ready", { data: "manager-ready" }));
  }
  close() {
    this.closes++;
    this.readyState = 2;
  }
}

test("Manager event consumers share a connection and independently release their subscriptions", async t => {
  const original = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  t.after(() => { globalThis.EventSource = original; });
  const first = subscribeToManagerEvents("/api/events");
  const sibling = subscribeToManagerEvents("/api/events");
  const source = FakeEventSource.instances[0]!;
  assert.equal(FakeEventSource.instances.length, 1);
  source.open();

  const events: string[] = [];
  const late = subscribeToManagerEvents("/api/events");
  late.addEventListener("open", () => events.push("open"));
  late.addEventListener("ready", event => events.push((event as MessageEvent).data));
  await new Promise<void>(resolve => queueMicrotask(resolve));
  assert.deepEqual(events, ["open", "manager-ready"]);

  first.addEventListener("role_catalog_changed", () => assert.fail("closed consumer received an event"));
  sibling.addEventListener("role_catalog_changed", event => {
    events.push((event as MessageEvent).data);
  }, { once: true });
  first.close();
  source.dispatchEvent(new MessageEvent("role_catalog_changed", { data: "role" }));
  source.dispatchEvent(new MessageEvent("role_catalog_changed", { data: "ignored" }));
  assert.deepEqual(events, ["open", "manager-ready", "role"]);
  assert.equal(first.readyState, first.CLOSED);
  assert.equal(source.closes, 0);
  sibling.close();
  late.close();
  assert.equal(source.closes, 1);
});

test("loopback tabs share identical event streams and release them independently", async t => {
  const original = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.instances = [];
  t.after(() => { globalThis.EventSource = original; });
  const origin = "http://127.0.0.1:6334";
  function connect(url: string, types: string[]) {
    const { port1, port2 } = new MessageChannel();
    acceptManagerEventPort(port2, origin);
    t.after(() => { port1.close(); port2.close(); });
    const messages: ManagerEventMessage[] = [];
    port1.onmessage = ({ data }) => messages.push(data);
    port1.postMessage({ action: "connect", url, types });
    return { port1, messages };
  }
  async function until(predicate: () => boolean) {
    for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(predicate());
  }

  const first = connect("/api/events?webgui_token=fixture-one", ["plugin_event"]);
  await until(() => FakeEventSource.instances.length === 1);
  const source = FakeEventSource.instances[0]!;
  source.open();
  const tab = connect(`${origin}/api/events?webgui_token=fixture-one`, ["plugin_event"]);
  const otherToken = connect("/api/events?webgui_token=fixture-two", ["plugin_event"]);
  const otherEndpoint = connect("/api/rabilink/peer/events?ids=%5B%5D", ["status"]);
  const foreign = connect("http://example.test/api/events", []);
  await until(() => tab.messages.some(event => event.type === "ready") && FakeEventSource.instances.length === 3);
  assert.deepEqual(tab.messages.map(event => event.type), ["open", "ready"]);
  await until(() => foreign.messages.some(event => event.state === FakeEventSource.CLOSED));

  source.dispatchEvent(new MessageEvent("plugin_event", { data: "updated", lastEventId: "4" }));
  await until(() => [first, tab].every(client => client.messages.at(-1)?.message?.lastEventId === "4"));
  assert.equal(otherToken.messages.length, 0);
  assert.equal(otherEndpoint.messages.length, 0);
  first.port1.postMessage({ action: "disconnect" });
  tab.port1.postMessage({ action: "listen", type: "next" });
  await until(() => {
    source.dispatchEvent(new MessageEvent("next", { data: "still live" }));
    return tab.messages.some(event => event.type === "next");
  });
  assert.equal(source.closes, 0);
  tab.port1.postMessage({ action: "disconnect" });
  await until(() => source.closes === 1);
  assert.equal(FakeEventSource.instances.length, 3);
});
