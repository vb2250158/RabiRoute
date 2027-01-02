import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as turn } from "node:timers/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { readWithSignal } from "../src/readWithinDeadline";

const component = readFileSync(new URL("../src/components/ModelQuota.vue", import.meta.url), "utf8");
const block = component.slice(component.indexOf("async function load(preload"), component.indexOf("async function refreshAfterSync"));
const script = ts.transpileModule(block, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const ok = (id: string) => Response.json({ code: 0, data: { accounts: [{ id, buckets: [] }] } });

function fixture() {
  const pending: Array<{ path: string; resolve: (response: Response) => void }> = [];
  const ref = <T>(value: T) => ({ value });
  const watchers: Array<(busy?: boolean) => void> = [];
  const state = {
    request: undefined, removing: ref(""), removalNotice: ref(null), failed: ref(false), loading: ref(false),
    quotaLoaded: ref(false), filter: ref(undefined), switchedSource: ref<unknown>("old"),
    accounts: ref<Array<{ id: string; stale?: boolean }>>([]), buckets: ref(["private"]), proxyFailure: ref(""),
    canConfigure: ref(false), credentialSource: ref("none"), proxyState: ref(""), proxyRequests: ref(undefined),
    configurationRequired: ref(false), unsupportedHost: ref(false), accountQuota: ref(true),
    syncOpen: ref(false), detailsOpen: ref(false), props: { source: "codex-subscription", deviceId: "", connectionId: "" },
    isMediaQuotaSource: () => false, updateQuotaClock() {}, refreshDesktop() {},
    peerManagerPath: (id: string, path: string) => id + path,
    readWithSignal, AbortController, clearTimeout,
    expire: () => {},
    setTimeout: (fn: () => void, ms: number) => { assert.equal(ms, 45_000); state.expire = fn; },
    watch: (_: unknown, listen: (busy?: boolean) => void) => { watchers.push(listen); },
    fetch: (path: string) => new Promise<Response>(resolve => pending.push({ path, resolve }))
  };
  vm.createContext(state);
  vm.runInContext(script, state);
  return { state, pending, watchers, read: (first = false, login = false) =>
    vm.runInContext("load(" + first + "," + login + ")", state) as Promise<void> };
}

test("a delayed preview and a replaced quota request cannot clear or replace newer account rows", async () => {
  const { state, pending, read } = fixture();
  const old = read(true);
  assert.equal(pending.length, 2);
  pending[0].resolve(ok("preview"));
  await turn();
  assert.equal(state.accounts.value[0].stale, true);
  const next = read(false, true);
  pending[2].resolve(ok("current"));
  await next;
  pending[1].resolve(new Response(null, { status: 403 }));
  await old;
  await turn();
  assert.equal(state.accounts.value[0].id, "current");
  assert.equal(state.failed.value, false);
  assert.equal(state.loading.value, false);
  const late = read(true);
  pending[4].resolve(ok("newest"));
  await late;
  pending[3].resolve(ok("late preview"));
  await turn();
  assert.equal(state.accounts.value[0].id, "newest");
});

test("a stalled quota body yields to timeout, supports retry and clears both types of result on revocation", async () => {
  const { state, pending, read } = fixture();
  const first = read();
  pending[0].resolve(ok("first"));
  await first;
  const slow = read();
  pending[1].resolve({ ok: true, status: 200, json: () => new Promise(() => {}) } as unknown as Response);
  await turn();
  state.expire();
  await slow;
  assert.equal(state.failed.value, true);
  assert.equal(state.loading.value, false);
  assert.equal(state.accounts.value[0].stale, true);
  const retry = read();
  pending[2].resolve(ok("confirmed"));
  await retry;
  assert.equal(state.accounts.value[0].id, "confirmed");
  const denied = read();
  pending[3].resolve(new Response("denied", { status: 403 }));
  await denied;
  assert.equal(state.accounts.value.length, 0);
  assert.equal(state.buckets.value.length, 0);
  assert.equal(state.switchedSource.value, undefined);
});

test("switching computer during removal clears previous data and queues one preview and one live read", async () => {
  const { state, watchers, pending, read } = fixture();
  const old = read();
  state.accounts.value = [{ id: "prior" }];
  state.detailsOpen.value = true;
  state.removing.value = "prior";
  state.props.deviceId = "peer";
  watchers[0]();
  assert.equal(state.accounts.value.length, 0);
  assert.equal(state.detailsOpen.value, false);
  assert.equal(pending.length, 1);
  state.removing.value = "";
  watchers[1](false);
  watchers[1](false);
  assert.equal(pending.length, 3);
  assert(pending[1].path.startsWith("peer/") && pending[1].path.includes("view=preview"));
  pending[2].resolve(ok("next"));
  await old;
  await turn();
  pending[0].resolve(ok("ignored"));
  pending[1].resolve(ok("also ignored"));
  await turn();
  assert.equal(state.accounts.value[0].id, "next");
  assert.equal(state.failed.value, false);
});
