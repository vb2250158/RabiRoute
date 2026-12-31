import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyWebPatch, webPatchHash, type WebPatchManifest } from "./webPatchCatalog.js";

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-web-verify-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const manifest: WebPatchManifest = { schemaVersion: 1, backend: "a".repeat(64), modules: [], files: [] };
  for (const name of ["web/index.html", "docs/readme.md", ...Array.from({ length: 18 }, (_, index) => `web/assets/${index}.js`)]) {
    const content = name === "web/index.html" ? '<head><script src="./assets/0.js"></script></head>' : `fixture ${name}`;
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
    manifest.files.push({ path: name, size: Buffer.byteLength(content), sha256: webPatchHash(content) });
  }
  const save = async () => { const raw = JSON.stringify(manifest); await fs.writeFile(path.join(root, "manifest.json"), raw); return webPatchHash(raw); };
  return { root, manifest, save };
}

test("Web verification keeps eight active files at most and verifies all content", async t => {
  const f = await fixture(t), expected = await f.save();
  const original = fs.realpath.bind(fs);
  let active = 0, maximum = 0, files = 0;
  t.mock.method(fs, "realpath", async (file: Parameters<typeof fs.realpath>[0], ...args: unknown[]) => {
    if (String(file) === f.root) return original(file);
    active++; files++; maximum = Math.max(maximum, active);
    try { await new Promise(resolve => setImmediate(resolve)); return await Reflect.apply(original, fs, [file, ...args]); }
    finally { active--; }
  });
  assert.deepEqual(await verifyWebPatch(f.root, expected), f.manifest);
  assert.equal(files, f.manifest.files.length);
  assert.equal(maximum, 8);
  assert.equal(active, 0);
});

for (const mode of ["failure", "abort"] as const) test(`Web verification ${mode} stops claiming files and joins every started worker`, { timeout: 10_000 }, async t => {
  const f = await fixture(t), expected = await f.save(), controller = new AbortController();
  const original = fs.realpath.bind(fs), gates: Array<{ resolve(): void; reject(error: unknown): void }> = [];
  let entered!: () => void;
  let releasing = false;
  const full = new Promise<void>(resolve => { entered = resolve; });
  t.mock.method(fs, "realpath", async (file: Parameters<typeof fs.realpath>[0]) => {
    if (String(file) === f.root) return original(file);
    if (!releasing) await new Promise<void>((resolve, reject) => { gates.push({ resolve, reject }); if (gates.length === 8) entered(); });
    return original(file);
  });
  const cause = new Error(`fixture verification ${mode}`);
  let finished = false;
  const checking = verifyWebPatch(f.root, expected, controller.signal).finally(() => { finished = true; });
  const outcome = checking.then(() => ({ status: "fulfilled" as const }), error => ({ status: "rejected" as const, error: error as unknown }));
  let fullTimer: ReturnType<typeof setTimeout> | undefined;
  let outcomeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([full, new Promise<never>((_, reject) => {
      fullTimer = setTimeout(() => reject(new Error("Eight verifier workers did not reach the fixture barrier within 3 seconds.")), 3_000);
    })]);
    clearTimeout(fullTimer);
    if (mode === "abort") { controller.abort(cause); gates[0]!.resolve(); }
    else gates[0]!.reject(cause);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false, "The first failure cannot abandon other active workers.");
    assert.equal(gates.length, 8);
    for (const gate of gates.slice(1)) gate.resolve();
    const result = await Promise.race([outcome, new Promise<never>((_, reject) => {
      outcomeTimer = setTimeout(() => reject(new Error("Verification did not reject and join workers within 3 seconds.")), 3_000);
    })]);
    clearTimeout(outcomeTimer);
    assert.equal(result.status, "rejected");
    if (result.status === "rejected") assert.ok(result.error === cause || mode === "abort"
      && result.error instanceof Error && result.error.name === "AbortError" && result.error.cause === cause,
    "Cancellation must reject from its supplied AbortSignal reason.");
    assert.equal(gates.length, 8, "No file can be claimed after failure or cancellation.");
  } finally {
    clearTimeout(fullTimer);
    clearTimeout(outcomeTimer);
    releasing = true;
    controller.abort(cause);
    for (const gate of gates) gate.resolve();
    await outcome;
  }
});

for (const mode of ["duplicate", "budget", "module"] as const) test(`Web manifest ${mode} fails before per-file work starts`, async t => {
  const f = await fixture(t);
  if (mode === "duplicate") f.manifest.files.push({ ...f.manifest.files[2]!, path: f.manifest.files[2]!.path.toUpperCase().replace("WEB/", "web/") });
  if (mode === "budget") f.manifest.files[2]!.size = 17 * 1024 * 1024;
  if (mode === "module") f.manifest.modules.push({ pluginId: "io.fixture", version: "1", entry: "web/assets/missing.js" });
  const expected = await f.save();
  let reads = 0;
  t.mock.method(fs, "realpath", async () => { reads++; throw new Error("Unexpected per-file verification"); });
  await assert.rejects(verifyWebPatch(f.root, expected), /Invalid Web patch file record|byte budget|Invalid Web Bundle entry/);
  assert.equal(reads, 0);
});

for (const mode of ["hash", "size", "ancestor", "containment", "html"] as const) test(`parallel Web verification preserves ${mode} rejection`, async t => {
  const f = await fixture(t);
  if (mode === "hash") f.manifest.files[2]!.sha256 = "b".repeat(64);
  if (mode === "size") f.manifest.files[2]!.size++;
  if (mode === "html") {
    const html = '<script src="./assets/missing.js"></script>';
    await fs.writeFile(path.join(f.root, "web/index.html"), html);
    Object.assign(f.manifest.files[0]!, { size: Buffer.byteLength(html), sha256: webPatchHash(html) });
  }
  const expected = await f.save();
  if (mode === "ancestor") {
    const original = fs.lstat.bind(fs);
    t.mock.method(fs, "lstat", async (file: Parameters<typeof fs.lstat>[0]) => String(file) === path.join(f.root, "web/assets")
      ? { isSymbolicLink: (): boolean => true } : original(file));
  }
  if (mode === "containment") {
    const original = fs.realpath.bind(fs);
    t.mock.method(fs, "realpath", async (file: Parameters<typeof fs.realpath>[0]) => String(file) === path.join(f.root, f.manifest.files[2]!.path)
      ? path.join(path.dirname(f.root), "outside.js") : original(file));
  }
  await assert.rejects(verifyWebPatch(f.root, expected), /verification failed|symbolic links|missing asset/);
});

test("Web verification shares parent checks only after all participating paths have resolved", async t => {
  const f = await fixture(t);
  f.manifest.files.splice(8);
  const expected = await f.save();
  const names = [f.root, ...f.manifest.files.map(file => path.join(f.root, file.path))];
  const paths = new Map<string, string>();
  for (const name of names) paths.set(name, await fs.realpath(name));
  // Resolve in one turn so all eight paths qualify for this directory check.
  t.mock.method(fs, "realpath", async (file: Parameters<typeof fs.realpath>[0]) => paths.get(String(file))!);
  const lstat = fs.lstat.bind(fs), web = path.join(f.root, "web"), assets = path.join(web, "assets");
  const counts = new Map<string, number>();
  t.mock.method(fs, "lstat", async (file: Parameters<typeof fs.lstat>[0]) => {
    const name = String(file);
    counts.set(name, (counts.get(name) ?? 0) + 1);
    return lstat(file);
  });
  assert.deepEqual(await verifyWebPatch(f.root, expected), f.manifest);
  assert.equal(counts.get(web), 1);
  assert.equal(counts.get(assets), 1);
  for (const name of names.slice(1)) assert.equal(counts.get(name), 2);
});

test("Web verification rechecks a directory for a later path without waiting for the slowest file", async t => {
  const f = await fixture(t), expected = await f.save();
  const realpath = fs.realpath.bind(fs), lstat = fs.lstat.bind(fs);
  const slow = path.join(f.root, "web/index.html"), directory = path.join(f.root, "web/assets");
  const late = path.join(directory, "6.js");
  let release!: () => void, notify!: () => void, changed = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  const detected = new Promise<void>(resolve => { notify = resolve; });
  t.mock.method(fs, "realpath", async (file: Parameters<typeof fs.realpath>[0]) => {
    if (String(file) === slow) await held;
    if (String(file) === late) changed = true;
    return realpath(file);
  });
  t.mock.method(fs, "lstat", async (file: Parameters<typeof fs.lstat>[0]) => {
    if (String(file) === directory && changed) {
      notify();
      return { isSymbolicLink: (): boolean => true };
    }
    return lstat(file);
  });
  const work = verifyWebPatch(f.root, expected);
  const rejected = assert.rejects(work, /symbolic links/);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([detected, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("A slow unrelated file blocked the next path.")), 3_000);
    })]);
  } finally {
    clearTimeout(timer);
    release();
    await rejected;
  }
});

for (const mode of ["replace", "grow"] as const) test(`Web verification rejects ${mode} during hashing`, async t => {
  const f = await fixture(t), expected = await f.save();
  const target = await fs.realpath(path.join(f.root, "web/assets/0.js")), stat = fs.stat.bind(fs);
  let changed = false;
  t.mock.method(fs, "stat", async (file: Parameters<typeof fs.stat>[0]) => {
    const before = await stat(file);
    if (String(file) === target && !changed) {
      changed = true;
      if (mode === "grow") await fs.appendFile(target, "extra");
      else {
        await fs.rename(target, target + ".old");
        await fs.copyFile(target + ".old", target);
        await fs.utimes(target, 1, 1);
      }
    }
    return before;
  });
  await assert.rejects(verifyWebPatch(f.root, expected), /verification failed/);
  assert.ok(changed);
});

test("Web verification stops metadata reads on return from a cancelled realpath", async t => {
  const f = await fixture(t), expected = await f.save(), controller = new AbortController();
  const realpath = fs.realpath.bind(fs), lstat = fs.lstat.bind(fs);
  const reason = new Error("owner stopped");
  let late = 0;
  t.mock.method(fs, "realpath", async (file: Parameters<typeof fs.realpath>[0]) => {
    const resolved = await realpath(file);
    if (String(file) !== f.root) controller.abort(reason);
    return resolved;
  });
  t.mock.method(fs, "lstat", async (file: Parameters<typeof fs.lstat>[0]) => {
    if (controller.signal.aborted) late++;
    return lstat(file);
  });
  await assert.rejects(verifyWebPatch(f.root, expected, controller.signal),
    (error: unknown) => error === reason || (error as { cause?: unknown })?.cause === reason);
  assert.equal(late, 0);
});

test("Web verification stops before opening a file if cancellation arrives during stat", async t => {
  const f = await fixture(t);
  f.manifest.files.splice(2);
  const expected = await f.save(), controller = new AbortController();
  const reason = new Error("stop before open"), stat = fs.stat.bind(fs);
  let count = 0, release!: () => void;
  const both = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(fs, "stat", async (file: Parameters<typeof fs.stat>[0]) => {
    const result = await stat(file);
    if (++count === 2) { controller.abort(reason); release(); }
    await both;
    return result;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      assert.rejects(verifyWebPatch(f.root, expected, controller.signal), (error: unknown) => error === reason),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("File checks did not settle.")), 3_000); })
    ]);
    assert.equal(count, 2);
  } finally {
    clearTimeout(timer);
    release();
  }
});
