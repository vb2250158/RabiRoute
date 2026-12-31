import assert from "node:assert/strict";
import test from "node:test";
import { desktopSettingsClient } from "../src/desktopSettingsClient";

test("a hung settings read expires for all consumers and a later read can recover", async t => {
  let deadline = new AbortController();
  const calls: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => { calls.push(ms); return deadline.signal; });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    assert.equal(url, "/api/desktop/settings");
    if (++requests > 1) return Response.json({ code: 0, data: { lastRoleSelection: null } });
    assert.equal(init?.signal, deadline.signal);
    return new Promise<Response>((_, reject) => {
      deadline.signal.addEventListener("abort", () => reject(deadline.signal.reason), { once: true });
    });
  });
  const first = desktopSettingsClient.read(), second = desktopSettingsClient.read();
  assert.equal(first, second);
  assert.deepEqual(calls, [15000]);
  deadline.abort(new DOMException("timeout", "TimeoutError"));
  await assert.rejects(first, { name: "TimeoutError" });
  await assert.rejects(second, { name: "TimeoutError" });
  deadline = new AbortController();
  assert.equal((await desktopSettingsClient.read()).lastRoleSelection, null);
  assert.equal(requests, 2);
});

test("an older read cannot retire a newer settings request after invalidation", async t => {
  let resolved!: (response: Response) => void;
  let requests = 0;
  t.mock.method(globalThis, "fetch", () => {
    requests++;
    return new Promise<Response>(finish => { resolved = finish; });
  });
  const original = desktopSettingsClient.read();
  const early = resolved;
  desktopSettingsClient.invalidateRead();
  const replacement = desktopSettingsClient.read();
  early(Response.json({ code: 0, data: { webTheme: "old" } }));
  await original;
  assert.equal(desktopSettingsClient.read(), replacement);
  resolved(Response.json({ code: 0, data: { webTheme: "updated" } }));
  assert.equal((await replacement).webTheme, "updated");
  assert.equal(requests, 2);
});
