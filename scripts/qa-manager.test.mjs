import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeQaReport } from "./lib/qa-manager-report.mjs";
import { buildIdentity, buildUnchanged, parseOptions, qaCommand, runQueue, runScenario } from "./qa-manager.mjs";
import { draftFixture } from "./lib/qa-manager-draft.mjs";
import { checkScenario, recordReadiness, scenarios, selectProfile, unexpectedApiFailure } from "./lib/qa-manager-scenarios.mjs";

const desktop = {
  schemaVersion: 2, readyRequires: ["manager.core@1"],
  instances: [...new Set([...scenarios.nodes.instances, ...scenarios.draft.instances]), "manager:unrelated"].map(id => ({ id, enabled: true, version: "1.0.1" }))
};

test("defaults cover all browser paths and each can be replayed alone", () => {
  assert.deepEqual(parseOptions([]), { jobs: 2, repeat: 1, cases: ["nodes", "skills", "draft"], browser: true, full: false });
  assert.deepEqual(parseOptions(["--case", "draft"]).cases, ["draft"]);
  assert.equal(parseOptions(["--jobs", "3"]).jobs, 3);
  const single = parseOptions(["--jobs", "1", "--case", "nodes", "--api-only", "--full-profile"]);
  assert.deepEqual(single, { jobs: 1, repeat: 1, cases: ["nodes"], browser: false, full: true });
  for (const invalid of [["--case", "__proto__"], ["--case", "nodes", "--case", "nodes"], ["--jobs", "0"],
    ["--repeat", "0"], ["--repeat", "1.5"], ["--jobs", "1.5"], ["--case"], ["--manager-url", "unexpected"]]) assert.throws(() => parseOptions(invalid));
});

test("report commands retain workload and budget without retaining private output paths", () => {
  const args = "--jobs 2 --case draft --case skills --repeat 3 --full-profile --api-only";
  const options = parseOptions([...args.split(" "), "--output", "private-output"]);
  assert.equal(qaCommand(options), "npm run qa:parallel -- " + args);
  options.windowsCpuPercent = 10;
  const prefix = "python tests/qa-manager-windows.py --cpu-percent 10 ";
  assert.equal(qaCommand(options), prefix + args);
  assert.equal(qaCommand(options, ["skills"]), prefix + "--case skills --repeat 3 --full-profile --api-only");
});

test("QA polls activation progress and loads the full instance catalog only for final version verification", async t => {
  const id = "qa-instance";
  const manager = { baseUrl: "http://qa.invalid", pid: 11, identity: { managerInstanceId: id, applicationGenerationId: "qa" } };
  const profile = { instances: [{ id: "one", enabled: true, version: "1" }, { id: "off", enabled: false }] };
  let samples = 0, lists = 0, runningVersion = "1", failed = [], diagnostics = [];
  t.mock.method(globalThis, "fetch", async url => {
    switch (new URL(url).pathname) {
      case "/meta": return Response.json({ ...manager.identity, routeLifecycle: { catalog: { state: "ready" } }, health: { pid: 11, live: true, state: "healthy", requiredReady: true } });
      case "/api/plugins/reconciliation": {
        const ready = samples++ > 0;
        return Response.json({ code: 0, data: { active: ready && !failed.length ? ["one"] : [], waiting: ready ? [] : ["one"], failed, diagnostics } });
      }
      case "/api/plugins/instances":
        lists++;
        return Response.json({ code: 0, data: { managerInstanceId: id, instances: [{ instanceId: "one", status: "active", runningVersion }] } });
      case "/api/personas": return Response.json({ personas: [{ personaId: "qa" }] });
      case "/api/lan-agent/instances": return Response.json({ instances: [] });
      default: throw new Error("Unexpected request");
    }
  });
  const trace = [];
  const check = () => checkScenario(manager, "qa", scenarios.nodes, profile, AbortSignal.timeout(5000), trace);
  assert.equal((await check()).plugins, 1);
  assert.equal(lists, 1);
  assert.equal(samples, 2);
  assert.deepEqual(trace.map(step => step.active), [0, 1]);
  assert.deepEqual(trace[0].waiting, [["one", "waiting_dependency"]]);
  runningVersion = "2";
  await assert.rejects(check(), /one/);
  assert.equal(lists, 2);
  failed = ["one"];
  await assert.rejects(check(), /Plugin activation failed for one$/);
  const reason = "Plugin synchronous work exceeded 1000ms: API operation contract compilation.";
  diagnostics = [
    { identity: { instanceId: "other" }, status: "failed", error: { code: "activation_failed", message: reason } },
    { identity: { instanceId: "one" }, status: "failed", error: { code: "activation_failed", message: reason + " private" } }
  ];
  await assert.rejects(check(), /Plugin activation failed for one$/);
  diagnostics[1].error.message = reason;
  await assert.rejects(check(), /one \(api\.contractCompile 1000ms\)$/);
  diagnostics[1].error.message = "Plugin activation timed out after 60000ms.";
  await assert.rejects(check(), /one \(activation timeout 60000ms\)$/);
  diagnostics[1].error.message += " private";
  await assert.rejects(check(), /Plugin activation failed for one$/);
  assert.equal(JSON.stringify(trace).includes("private"), false);
  assert.equal(lists, 2);
});

test("QA waits for a complete role catalog and fails a bad response after publication", async t => {
  const manager = { baseUrl: "http://qa.invalid", pid: 12, identity: { managerInstanceId: "id", applicationGenerationId: "gen" } };
  const profile = { instances: [{ id: "one", enabled: true, version: "1" }] };
  const trace = [];
  const states = ["running", "degraded", "ready"];
  let catalog = "", personas = 0, lists = 0;
  t.mock.method(globalThis, "fetch", async url => {
    switch (new URL(url).pathname) {
      case "/meta":
        catalog = states.shift() ?? "ready";
        return Response.json({ ...manager.identity, health: { pid: 12, live: true, state: "healthy", requiredReady: true },
          routeLifecycle: { catalog: { state: catalog, lastError: "private" } } });
      case "/api/plugins/reconciliation": return Response.json({ data: { active: ["one"], waiting: [], failed: [] } });
      case "/api/plugins/instances":
        lists++;
        return Response.json({ data: { managerInstanceId: "id", instances: [{ instanceId: "one", status: "active", runningVersion: "1" }] } });
      case "/api/personas":
        personas++;
        return personas === 1 ? Response.json({ personas: [] }) : Response.json({}, { status: 503 });
      case "/api/lan-agent/instances": return Response.json({ instances: [] });
      default: throw new Error("Unexpected request");
    }
  });
  const check = () => checkScenario(manager, "qa", scenarios.nodes, profile, AbortSignal.timeout(5000), trace);
  await assert.rejects(check(), /Unexpected QA persona catalog/);
  assert.deepEqual(trace.map(x => x.catalogState), ["running", "degraded", "ready"]);
  assert.doesNotMatch(JSON.stringify(trace), /private/);
  assert.equal(lists, 1);
  assert.equal(personas, 1);
  await assert.rejects(check(), /HTTP 503/);
  assert.equal(personas, 2);
  states.push("stopped");
  await assert.rejects(check(), /Route catalog startup unavailable/);
  assert.equal(personas, 2);
});

test("the startup trace records transitions without storing instance configuration", () => {
  const trace = [];
  const wanted = Array.from({ length: 12 }, (_, i) => ({ id: "fixture-" + i }));
  const list = new Map(wanted.map(row => [row.id, { status: "inactive", config: "sensitive" }]));
  const sample = (t, ready = false) => recordReadiness(trace, wanted, list, ready, t);
  sample(20);
  sample(40);
  assert.equal(trace.length, 1);
  assert.equal(trace[0].waiting.length, 8);
  for (const plugin of list.values()) plugin.status = "active";
  list.delete("fixture-11");
  sample(60);
  assert.deepEqual(trace.at(-1).waiting, [["fixture-11", "missing"]]);
  list.set("fixture-11", { status: "active" });
  sample(80);
  sample(100, true);
  assert.deepEqual(trace.map(x => [x.elapsedMs, x.active, x.requiredReady]), [
    [20, 0, false], [60, 11, false], [80, 12, false], [100, 12, true]
  ]);
  assert.doesNotMatch(JSON.stringify(trace), /sensitive/);
});

test("a delayed QA read returns its snapshot and stale saves cannot replace the next revision", async () => {
  const initial = { revision: "initial", config: { speechTriggerKeywords: [] } };
  const a = draftFixture(initial), b = draftFixture(initial);
  const get = { method: () => "GET" };
  const put = { method: () => "PUT", headers: () => ({ "idempotency-key": "test" }),
    postDataJSON: () => ({ expectedRevision: "initial", config: { speechTriggerKeywords: ["小白"] } }) };
  const delayed = a.respond(get, true);
  const first = a.respond(put);
  assert.deepEqual((await a.respond(get)).json.data, initial);
  a.write.resolve();
  assert.equal((await first).json.data.revision, "qa-revision-1");
  a.read.resolve();
  assert.deepEqual((await delayed).json.data, initial);
  assert.equal((await a.respond(put)).status, 409);
  assert.deepEqual((await a.respond(get)).json.data.config.speechTriggerKeywords, ["小白"]);
  assert.deepEqual((await b.respond(get)).json.data, initial);
  assert.equal(b.saves.length, 0);
});

test("background HTTP failures are distinct from an intentional error on the same endpoint", () => {
  const forwarded = new WeakSet(), live = {}, fixture = {};
  const response = (request, status, path = "speech/status?private=1") => ({
    status: () => status, request: () => request, url: () => "http://qa.invalid/api/" + path
  });
  forwarded.add(live);
  assert.equal(unexpectedApiFailure(forwarded, response(live, 503)), "HTTP 503 /api/speech/status");
  assert.equal(unexpectedApiFailure(forwarded, response(fixture, 503)), undefined);
  assert.equal(unexpectedApiFailure(forwarded, response(live, 404)), undefined);
  assert.equal(unexpectedApiFailure(forwarded, response(live, 500, "roles/private-name/skills")), "HTTP 500 /api/…");
});

test("QA checks the local speech service even without a browser", async t => {
  const id = "manager:speech", manager = { baseUrl: "http://qa.invalid", pid: 81,
    identity: { managerInstanceId: "one", applicationGenerationId: "candidate" } };
  const profile = { instances: [{ id, enabled: true, version: "1" }] };
  const routes = {
    "/meta": { ...manager.identity, routeLifecycle: { catalog: { state: "ready" } }, health: { pid: 81, live: true, state: "healthy", requiredReady: true } },
    "/api/plugins/reconciliation": { data: { active: [id], waiting: [], failed: [] } },
    "/api/plugins/instances": { data: { managerInstanceId: "one", instances: [
      { instanceId: id, runningVersion: "1", status: "active" }] } },
    "/api/personas": { personas: [{ personaId: "qa" }] },
    "/api/lan-agent/instances": { instances: [] }
  };
  let status = 500;
  t.mock.method(globalThis, "fetch", async url => {
    const key = new URL(url).pathname;
    if (key === "/api/speech/status") return Response.json({ code: 0, data: { state: "offline", configuredUrl: "" } }, { status });
    return Response.json(routes[key]);
  });
  const run = () => checkScenario(manager, "qa", scenarios.nodes, profile, AbortSignal.timeout(5000));
  await assert.rejects(run(), /speech\/status returned HTTP 500/);
  status = 200;
  assert.equal((await run()).speech, "offline");
});

test("a backend-only rebuild or missing output invalidates the shared QA input", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "qa-input-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ["manager.js", "manager/controlPlaneRoutes.js", "manager/bundledApiValidators.cjs",
    "manager/apiOperationContract.js", "manager/apiSchemaCompiler.js", "manager/agentCallHistory.js",
    "manager/agentCallHistoryQuery.js", "manager/agentCallHistorySearch.js", "manager/agentCallHistoryWriter.js",
    "automatic-code/catalog.json",
    "plugins/profiles/desktop.json", "plugins/build-evidence.json", "web-patches/latest.json"]) {
    const full = path.join(root, "dist", file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, "{}");
  }
  const initial = await buildIdentity(root);
  assert.ok(await buildUnchanged(initial, root));
  const bundled = path.join(root, "dist/manager/bundledApiValidators.cjs");
  await writeFile(bundled, "changed");
  assert.equal(await buildUnchanged(initial, root), false);
  await writeFile(bundled, "{}");
  assert.equal(await buildUnchanged(initial, root), true);
  const worker = path.join(root, "dist/manager/agentCallHistoryWriter.js");
  await writeFile(worker, "changed");
  assert.equal(await buildUnchanged(initial, root), false);
  await writeFile(worker, "{}");
  const catalog = path.join(root, "dist/automatic-code/catalog.json");
  await writeFile(catalog, '{"inputHashes":{"src/manager/managerReadWorkerPool.ts":"new"}}');
  assert.equal(await buildUnchanged(initial, root), false);
  await rm(catalog);
  assert.equal(await buildUnchanged(initial, root), false);
  await assert.rejects(buildIdentity(root), { code: "ENOENT" });
});

test("focused profiles do not change the build, invent versions or enable disabled plugins", () => {
  const source = structuredClone(desktop);
  const result = selectProfile(source, scenarios.skills.instances);
  assert.equal(result.instances.length, scenarios.skills.instances.length);
  assert.deepEqual(result.readyRequires, desktop.readyRequires);
  assert.deepEqual(source, desktop);
  source.instances[0].enabled = false;
  assert.throws(() => selectProfile(source, scenarios.nodes.instances));
  assert.throws(() => selectProfile(desktop, ["unknown"]));
});

test("parallel scheduling caps work, isolates failures and preserves selection order", async () => {
  const first = Promise.withResolvers();
  let active = 0, max = 0;
  const rows = await runQueue(["a", "b", "c"], 2, async name => {
    max = Math.max(max, ++active);
    try {
      if (name === "a") await first.promise;
      if (name === "b") throw new Error("failure in b");
      if (name === "c") first.resolve();
    } finally { active--; }
  });
  assert.equal(max, 2);
  assert.deepEqual(rows.map(r => [r.name, r.passed]), [["a", true], ["b", false], ["c", true]]);
  assert.equal(rows[1].error, "failure in b");
  assert.ok(rows[1].rerun.endsWith("--case b"));
  const cancelled = await runQueue(["a", "b"], 1, () => assert.fail("unexpected launch"), AbortSignal.abort(), { windowsCpuPercent: 10 });
  assert.ok(cancelled.every(row => row.rerun.startsWith("python tests/qa-manager-windows.py --cpu-percent 10")));
  assert.ok(cancelled.every(r => !r.passed && r.error.includes("aborted")));
});

test("an assertion failure shuts down only its own Manager and releases all temporary roots", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "rabi-qa-report-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const closed = [], directories = new Set();
  const start = async ({ directory, roleId, profile }) => {
    assert.deepEqual(await readdir(directory), []);
    directories.add(directory);
    assert.ok(profile.instances.length > 0);
    return { pid: 100, baseUrl: "http://127.0.0.1:10000", identity: { managerInstanceId: roleId },
      stop: async () => { closed.push(roleId); return { code: 0 }; } };
  };
  const controller = new AbortController();
  const options = parseOptions(["--api-only"]);
  const config = { options, desktop, output, signal: controller.signal, start,
    check: async (_manager, roleId) => { if (roleId.startsWith("Qanodes")) throw new Error("needle"); return { roleId }; },
    verify: async manager => assert.ok(/^Qa(skills|draft)/.test(manager.identity.managerInstanceId)) };
  const rows = await runQueue(options.cases, 2, (name, row) => runScenario(config, name, row));
  assert.deepEqual(rows.map(r => r.passed), [false, true, true]);
  assert.equal(rows[0].error, "needle");
  assert.equal(rows[0].stage, "business");
  assert.equal(rows[1].stage, "done");
  assert.equal(new Set(closed).size, 3);
  assert.equal(directories.size, 3);
  for (const dir of directories) await assert.rejects(stat(dir), { code: "ENOENT" });
});

test("warm rounds reuse one isolated Manager per case and recheck identity before continuing", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "rabi-qa-warm-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const events = [];
  const options = parseOptions(["--case", "skills", "--repeat", "3", "--api-only"]);
  const identity = { managerInstanceId: "qa" };
  const config = {
    options, desktop, output, signal: new AbortController().signal,
    start: async () => {
      events.push("start");
      return { pid: 100, baseUrl: "http://127.0.0.1:10000", identity,
        stop: async () => { events.push("exit"); return { code: 0 }; } };
    },
    check: async manager => {
      assert.equal(manager.identity, identity);
      events.push("check");
      return { plugins: 5 };
    },
    verify: async () => { events.push("verify"); }
  };
  const [row] = await runQueue(options.cases, 2, (name, result) => runScenario(config, name, result));
  assert.equal(row.passed, true);
  assert.deepEqual(events, ["start", "check", "verify", "check", "verify", "check", "verify", "exit"]);
  assert.deepEqual(row.rounds.map(x => x.directory), ["round-1", "round-2", "round-3"]);
  assert.ok(row.rounds.every(x => x.elapsedMs >= 0));
  assert.ok(row.rerun.includes("--repeat 3"));
});

test("the offline QA report shows failed screenshots and escapes browser messages", async t => {
  const output = await mkdtemp(path.join(os.tmpdir(), "rabi-qa-review-"));
  t.after(() => rm(output, { recursive: true, force: true }));
  const folder = path.join(output, "nodes", "round-2");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "failed.png"), "");
  await writeFile(path.join(folder, "unlisted.png"), "");
  const result = { input: "a".repeat(64), rerun: "python tests/qa-manager-windows.py --cpu-percent 10 <script>", windowsCpuPercent: 10, jobs: 1, repeat: 2, elapsedMs: 3400, browser: true,
    rows: [{ name: "nodes", passed: false, error: "<script>unexpected()</script>", stage: "browser",
      rounds: [{ checks: { plugins: 6 }, browser: { shellMs: 40, actionableMs: 670, elapsedMs: 1400 } }, { readiness: [{ active: 5, total: 6, elapsedMs: 3700,
        waiting: [["manager:gateway-runtime", "<script>"]] }] }], rerun: "npm run qa:parallel -- --case nodes --repeat 2" }] };
  await writeQaReport(output, result);
  const html = await readFile(path.join(output, "index.html"), "utf8");
  assert.match(html, /nodes\/round-2\/failed\.png/);
  assert.match(html, /--case nodes --repeat 2/);
  assert.match(html, /CPU 上限 10%/);
  assert.match(html, /--cpu-percent 10 &lt;script&gt;/);
  assert.match(html, /5 \/ 6/);
  assert.match(html, /到目标控件可操作/);
  assert.match(html, /manager:gateway-runtime.*&lt;script&gt;/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|unlisted\.png|https?:\/\//);
  await assert.rejects(writeQaReport(output, result), { code: "EEXIST" });
  await assert.rejects(writeQaReport(output, { ...result, rows: [{ name: "../bad" }] }), /case path/);
});
