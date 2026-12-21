import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeQaReport } from "./lib/qa-manager-report.mjs";
import { buildIdentity, buildUnchanged, parseOptions, runQueue, runScenario } from "./qa-manager.mjs";
import { scenarios, selectProfile } from "./lib/qa-manager-scenarios.mjs";

const desktop = {
  schemaVersion: 2, readyRequires: ["manager.core@1"],
  instances: [...scenarios.nodes.instances, "manager:unrelated"].map(id => ({ id, enabled: true, version: "1.0.1" }))
};

test("defaults cover both browser paths and each can be replayed alone", () => {
  assert.deepEqual(parseOptions([]), { jobs: 2, repeat: 1, cases: ["nodes", "skills"], browser: true, full: false });
  const single = parseOptions(["--jobs", "1", "--case", "nodes", "--api-only", "--full-profile"]);
  assert.deepEqual(single, { jobs: 1, repeat: 1, cases: ["nodes"], browser: false, full: true });
  for (const invalid of [["--case", "__proto__"], ["--case", "nodes", "--case", "nodes"], ["--jobs", "0"],
    ["--repeat", "0"], ["--repeat", "1.5"], ["--jobs", "1.5"], ["--case"], ["--manager-url", "unexpected"]]) assert.throws(() => parseOptions(invalid));
});

test("a backend-only rebuild or missing output invalidates the shared QA input", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "qa-input-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ["manager.js", "manager/controlPlaneRoutes.js", "automatic-code/catalog.json",
    "plugins/profiles/desktop.json", "plugins/build-evidence.json", "web-patches/latest.json"]) {
    const full = path.join(root, "dist", file);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, "{}");
  }
  const initial = await buildIdentity(root);
  assert.ok(await buildUnchanged(initial, root));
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
  const cancelled = await runQueue(["a", "b"], 1, () => assert.fail("unexpected launch"), AbortSignal.abort());
  assert.ok(cancelled.every(r => !r.passed && r.error.includes("aborted")));
});

test("an assertion failure shuts down only its own Manager and releases both temporary roots", async t => {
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
    verify: async manager => assert.ok(manager.identity.managerInstanceId.startsWith("Qaskills")) };
  const rows = await runQueue(options.cases, 2, (name, row) => runScenario(config, name, row));
  assert.deepEqual(rows.map(r => r.passed), [false, true]);
  assert.equal(rows[0].error, "needle");
  assert.equal(rows[0].stage, "business");
  assert.equal(rows[1].stage, "done");
  assert.equal(new Set(closed).size, 2);
  assert.equal(directories.size, 2);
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
  const result = { input: "a".repeat(64), jobs: 1, repeat: 2, elapsedMs: 3400, browser: true,
    rows: [{ name: "nodes", passed: false, error: "<script>unexpected()</script>", stage: "browser",
      rounds: [{ checks: { plugins: 6 } }, {}], rerun: "npm run qa:parallel -- --case nodes --repeat 2" }] };
  await writeQaReport(output, result);
  const html = await readFile(path.join(output, "index.html"), "utf8");
  assert.match(html, /nodes\/round-2\/failed\.png/);
  assert.match(html, /--case nodes --repeat 2/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>|unlisted\.png|https?:\/\//);
  await assert.rejects(writeQaReport(output, result), { code: "EEXIST" });
  await assert.rejects(writeQaReport(output, { ...result, rows: [{ name: "../bad" }] }), /case path/);
});
