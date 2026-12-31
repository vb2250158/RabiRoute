import assert from "node:assert/strict";
import test from "node:test";
import { ComputerControlClient } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlClient";
import { createComputerControlState } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlState";
import type { ComputerTarget } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";
import { readAndroidDisplayDirectory } from "../src/rabiLinkHomeClient";

function row(id: string): ComputerTarget {
  return { id, instanceId: id, name: id, kind: "host", local: true, status: "online" };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

for (const status of [401, 403]) {
  test(`computer and Android directory reads preserve a non-JSON ${status} before decoding`, async () => {
    const calls: string[] = [];
    const request: typeof fetch = async (url, init) => {
      calls.push(String(url));
      assert.equal(init?.cache, "no-store");
      return new Response("denied", { status });
    };
    const client = new ComputerControlClient(request);
    const signal = new AbortController().signal;
    await assert.rejects(client.list(signal), { status });
    await assert.rejects(client.list(signal, "local"), { status });
    await assert.rejects(readAndroidDisplayDirectory(signal, undefined, request), { status });
    assert.deepEqual(calls, ["/api/computers", "/api/computers?scope=local", "/api/device-control/targets?kind=android-display"]);
  });

  test(`full directory ${status} drops early or late previews and requires a fresh full result`, async () => {
    for (const early of [true, false]) {
      const editor = createComputerControlState();
      const local = deferred<ComputerTarget[]>();
      const full = deferred<Response>();
      const client = new ComputerControlClient(async () => full.promise);
      let previewSignal: AbortSignal | undefined;
      const pending = editor.refresh(signal => client.list(signal), signal => {
        previewSignal = signal;
        return local.promise;
      });
      if (early) {
        local.resolve([row("first")]);
        await local.promise;
        assert.equal(editor.state.rows[0]?.id, "first");
      }
      full.resolve(new Response("denied", { status }));
      await pending;
      assert.equal(previewSignal?.aborted, true);
      if (!early) {
        local.resolve([row("late")]);
        await local.promise;
      }
      assert.equal(editor.state.accessDenied, true);
      assert.equal(editor.state.rows.length, 0);
      let previews = 0;
      await editor.refresh(async () => { throw new Error("unavailable"); }, async () => { previews++; return [row("stale")]; });
      assert.equal(previews, 0);
      assert.equal(editor.state.accessDenied, true);
      assert.equal(editor.state.rows.length, 0);
      await editor.refresh(async () => [row("authorized")]);
      assert.equal(editor.state.accessDenied, false);
      assert.deepEqual(editor.state.rows.map(item => item.id), ["authorized"]);
    }
  });
}

test("a current refusal clears prior work and drafts, a late refusal cannot clear the new owner", async () => {
  const editor = createComputerControlState();
  const settings = { settings: { enabled: true }, schema: {}, etag: "v1" };
  await editor.refresh(async () => ({ computers: [row("before")], latestVersion: "1" }));
  editor.acceptSettings("before", settings);
  const denied = new ComputerControlClient(async () => new Response(null, { status: 403 }));
  await editor.refresh(signal => denied.list(signal));
  editor.acceptSettings("before", settings);
  assert.equal(editor.state.accessDenied, true);
  assert.equal(editor.state.rows.length, 0);
  assert.equal(editor.state.latestVersion, undefined);
  assert.equal(editor.state.drafts.size, 0);
  const late = deferred<Response>();
  const previous = new ComputerControlClient(async () => late.promise);
  const waiting = editor.refresh(signal => previous.list(signal));
  await editor.refresh(async () => [row("new")]);
  late.resolve(new Response("denied", { status: 403 }));
  await waiting;
  assert.equal(editor.state.accessDenied, false);
  assert.deepEqual(editor.state.rows.map(item => item.id), ["new"]);
});

test("an optional Android display directory can be missing and return later", async () => {
  const signal = new AbortController().signal;
  const entry = { name: "Phone", online: true, capabilities: [], target: { kind: "android-display", bridgeId: "local" } };
  assert.deepEqual(await readAndroidDisplayDirectory(signal, undefined, async () => new Response(null, { status: 404 })), []);
  const result = await readAndroidDisplayDirectory(signal, undefined, async () => Response.json({ code: 0, data: { targets: [entry] } }));
  assert.deepEqual(result, [entry]);
});
