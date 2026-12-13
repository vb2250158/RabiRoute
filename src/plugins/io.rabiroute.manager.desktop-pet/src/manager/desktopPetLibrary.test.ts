import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createDesktopPetOperations } from "./desktopPetOperations.js";
import { DesktopPetOwner, type DesktopPetOwnerContext, type DesktopPetSettingsAccess } from "./desktopPetRoutes.js";
import { readDesktopPetArchiveEntries } from "./desktopPetPackImport.js";
import type { DesktopPetLibraryConfig, DesktopPetLibrarySnapshot, DesktopPetLibraryWriteResult } from "./desktopPetLibrary.js";
import { DesktopSettingsStore } from "../../../../manager/desktopSettings.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";

type Reply = { status: number; headers: http.IncomingHttpHeaders; bytes: Buffer; json(): any };

function listTree(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return (fs.readdirSync(root, { recursive: true }) as string[]).map(entry => entry.split(path.sep).join("/")).sort();
}

function zipStore(files: Array<{ name: string; data?: Buffer | string; method?: number }>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = file.name.endsWith("/") ? Buffer.alloc(0) : Buffer.from(file.data ?? "");
    const method = file.method ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x800, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(file.name.endsWith("/") ? ((0o040755 << 16) >>> 0) : ((0o100644 << 16) >>> 0), 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuffer, end]);
}

function packManifest(personaId: string, packId: string, name: string, full: boolean): Record<string, unknown> {
  const sequence = { type: "png-sequence", source: "frames/thinking", pattern: "thinking_*.png" };
  const states: Record<string, unknown> = {
    idle: { type: "gif", source: "idle.gif" },
    thinking: { ...sequence }
  };
  if (full) {
    states["idle-reading"] = { ...sequence, loop: false, next: "idle" };
    states.sleep = { ...sequence, loop: true };
    states["focus-read"] = { ...sequence, loop: false, next: "thinking" };
  }
  return {
    schemaVersion: 1,
    id: packId,
    name,
    personaId,
    canvas: { width: 512, height: 512, anchorX: 0.5, anchorY: 0.96 },
    defaults: { fps: 12, scale: 0.5, loop: true },
    idleBehavior: {
      randomIntervalSeconds: { min: 75, max: 180 },
      randomStates: ["idle-reading", "thinking", "missing"],
      sleepAfterSeconds: 900,
      sleepState: "sleep"
    },
    ...(full ? {
      companionStates: { watch: "sleep" },
      modeAnimationSets: { play: { idleState: "thinking", randomIntervalSeconds: { min: 45, max: 120 }, randomStates: ["focus-read"], clickStates: ["focus-read"] } }
    } : {}),
    states
  };
}

function writePack(roleDir: string, options: { personaId?: string; packId?: string; name?: string; full?: boolean } = {}): string {
  const personaId = options.personaId ?? "YeYu";
  const packId = options.packId ?? "yeyu-library-default-v2";
  const packDir = path.join(roleDir, "desktop-pet", "packs", packId);
  fs.mkdirSync(path.join(packDir, "frames", "thinking"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "idle.gif"), Buffer.from("GIF89a"));
  fs.writeFileSync(path.join(packDir, "frames", "thinking", "thinking_2.png"), Buffer.from("png2"));
  fs.writeFileSync(path.join(packDir, "frames", "thinking", "thinking_10.png"), Buffer.from("png10"));
  fs.writeFileSync(path.join(packDir, "pet-pack.json"), JSON.stringify(packManifest(personaId, packId, options.name ?? "夜雨 · 图书馆日常", options.full !== false)), "utf8");
  return packDir;
}

async function fixture(t: TestContext, options: Partial<DesktopPetOwnerContext> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-pet-library-"));
  const roleDir = path.join(root, "roles", "YeYu");
  const cacheRoot = path.join(root, "cache");
  fs.mkdirSync(roleDir, { recursive: true });
  fs.mkdirSync(cacheRoot, { recursive: true });
  const settings = new DesktopSettingsStore(path.join(root, "settings.json"));
  // Controllable settings owner: a commit can fail after the config file was already replaced.
  const settingsState = { failWrites: false };
  const settingsAccess: DesktopPetSettingsAccess = {
    read: () => settings.read(),
    write: value => {
      if (settingsState.failWrites) throw new Error("Controlled desktop settings failure.");
      return settings.write(value);
    }
  };
  const events: Array<{ eventType: string; data: unknown }> = [];
  const owner = new DesktopPetOwner({
    resolveRoleDir: () => roleDir,
    settings: settingsAccess,
    cacheRoot,
    publishEvent: (eventType, data) => { events.push({ eventType, data }); },
    ...options
  });
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations("pet-library-fixture", createDesktopPetOperations(owner));
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url || "/", "http://127.0.0.1"), response)) response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    const retired = registration.dispose();
    await Promise.all([retired, owner.stop()]);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + (server.address() as import("node:net").AddressInfo).port;
  const send = (tail: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<Reply> =>
    new Promise<Reply>((resolve, reject) => {
      const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : typeof body === "string" ? Buffer.from(body) : Buffer.from(JSON.stringify(body));
      const request = http.request(base + "/api/desktop-pet/roles/YeYu" + tail, {
        method,
        headers: { ...(payload ? { "content-type": "application/json", ...headers } : headers) }
      }, response => {
        const chunks: Buffer[] = [];
        response.on("data", chunk => chunks.push(Buffer.from(chunk)));
        response.on("error", reject);
        response.on("end", () => {
          const bytes = Buffer.concat(chunks);
          resolve({ status: response.statusCode ?? 0, headers: response.headers, bytes, json: () => JSON.parse(bytes.toString("utf8")) });
        });
      });
      request.on("error", reject);
      request.setTimeout(20000, () => request.destroy(new Error("Library fixture request timed out.")));
      request.end(payload);
    });
  const snapshot = async (): Promise<DesktopPetLibrarySnapshot> => (await send("/library")).json().data;
  const migrate = async (body: unknown = {}): Promise<Reply> => send("/library/migrate", "POST", body);
  return { root, roleDir, cacheRoot, settings, settingsState, owner, events, send, snapshot, migrate, base };
}

function libraryConfig(roleDir: string): DesktopPetLibraryConfig {
  return JSON.parse(fs.readFileSync(path.join(roleDir, "desktop-pet", "animations.json"), "utf8")) as DesktopPetLibraryConfig;
}

test("migration keeps the runtime's pick-after-each-loop behaviour when no interval is stored", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  f.settings.write({ pets: { YeYu: { enabled: true, idleRotationEnabled: true, idleAnimations: ["idle-reading"] } } });

  const reply = await f.migrate();
  assert.equal(reply.status, 201);
  const result = reply.json().data as DesktopPetLibraryWriteResult;
  assert.deepEqual(libraryConfig(f.roleDir).rules.daily.random, { enabled: true, unit: "rotate", min: 1, max: 3, animations: ["idle-reading"] });
  assert.equal(result.binding.idleRotationEnabled, true);
  assert.equal(result.binding.randomIdleIntervals.daily, undefined);
  assert.deepEqual(result.binding.idleAnimations, ["idle-reading"]);
});

test("migration copies one pack into the animations directory and derives the rules from manifest and binding", async t => {
  const f = await fixture(t);
  const legacyDir = writePack(f.roleDir, { packId: "legacy-pack", name: "旧图集", full: false });
  const versionedDir = writePack(f.roleDir);
  f.settings.write({ pets: { YeYu: {
    enabled: true,
    randomIdleIntervals: { daily: { unit: "loops", min: 2, max: 5 }, "mode:old": { unit: "seconds", min: 10, max: 20 } },
    clickAnimations: ["idle-reading"],
    workAnimations: { thinking: ["idle-reading"] }
  } } });

  assert.equal((await f.migrate({ packId: "does-not-exist" })).status, 400);
  const reply = await f.migrate();
  assert.equal(reply.status, 201);
  const result = reply.json().data as DesktopPetLibraryWriteResult;

  const text = fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations.json"), "utf8");
  assert.ok(text.endsWith("\n"));
  assert.match(text, /\n {2}"schemaVersion": 1,/);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations", "idle.gif")), true);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations", "thinking", "thinking_2.png")), true);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations", "thinking", "thinking_10.png")), true);

  const config = libraryConfig(f.roleDir);
  assert.equal(config.name, "夜雨 · 图书馆日常");
  assert.deepEqual(config.canvas, { width: 512, height: 512, anchorX: 0.5, anchorY: 0.96 });
  assert.deepEqual(config.defaults, { fps: 12, scale: 0.5, loop: true });
  assert.equal(config.personaId, "YeYu");
  assert.deepEqual(config.animations.idle, { type: "gif", source: "idle.gif", fps: 12, loop: true });
  assert.deepEqual(config.animations.thinking, { type: "png-sequence", source: "thinking", pattern: "thinking_*.png", fps: 12, loop: true });
  assert.deepEqual(config.animations["idle-reading"], { type: "png-sequence", source: "thinking", pattern: "thinking_*.png", fps: 12, loop: false, next: "idle" });
  assert.deepEqual(config.animations.sleep, { type: "png-sequence", source: "thinking", pattern: "thinking_*.png", fps: 12, loop: true });

  assert.deepEqual(config.rules.daily.random, { enabled: true, unit: "loops", min: 2, max: 5, animations: ["idle-reading"] });
  assert.deepEqual(config.rules.daily.click.animations, ["idle-reading"]);
  assert.deepEqual(config.rules.daily.sleep, { enabled: true, animation: "sleep", afterSeconds: 900 });
  assert.equal(config.rules.work.enabled, true);
  assert.deepEqual(config.rules.work.phases.thinking, ["idle-reading"]);
  assert.deepEqual(config.rules.work.phases.reviewing, ["idle-reading"]);
  assert.deepEqual(config.rules.work.phases.waiting, []);
  assert.deepEqual(config.rules.modes.play, {
    idle: "thinking",
    random: { enabled: true, unit: "seconds", min: 45, max: 120, animations: ["focus-read"] },
    click: ["focus-read"]
  });
  assert.deepEqual(config.rules.modes.watch, { idle: "sleep" });
  assert.deepEqual(config.rules.modes.work, { idle: "thinking" });

  assert.equal(result.binding.packId, "library");
  assert.equal(result.binding.idleRotationEnabled, false);
  assert.deepEqual(result.binding.randomIdleIntervals.daily, { unit: "loops", min: 2, max: 5 });
  assert.equal(result.binding.randomIdleIntervals["mode:old"], undefined);
  assert.deepEqual(result.binding.idleAnimations, ["idle-reading"]);
  assert.deepEqual(result.binding.clickAnimations, ["idle-reading"]);
  assert.deepEqual(result.binding.workAnimations, { thinking: ["idle-reading"], working: ["thinking", "idle-reading"], reviewing: ["idle-reading"] });
  assert.equal(result.revision?.length, 64);

  assert.ok(fs.existsSync(path.join(legacyDir, "pet-pack.json")));
  assert.ok(fs.existsSync(path.join(legacyDir, "frames", "thinking", "thinking_2.png")));
  assert.ok(fs.existsSync(path.join(versionedDir, "pet-pack.json")));
  assert.deepEqual(f.events, [
    { eventType: "desktop_settings_changed", data: { scope: "desktop-pet", personaId: "YeYu" } },
    { eventType: "desktop_pet_catalog_changed", data: { personaId: "YeYu", packId: "library" } }
  ]);
  assert.equal((await f.migrate()).status, 409);
});

test("the catalog returns only the library pack in both scopes with library asset URLs", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  writePack(f.roleDir, { packId: "legacy-pack", name: "旧图集", full: false });
  assert.equal((await f.migrate()).status, 201);

  for (const tail of ["/packs?scope=runtime", "/packs"]) {
    const catalog = (await f.send(tail)).json().data;
    assert.deepEqual(catalog.packs.map((pack: { id: string }) => pack.id), ["library"]);
    assert.deepEqual(catalog.diagnostics, []);
    const pack = catalog.packs[0];
    assert.equal(pack.name, "夜雨 · 图书馆日常");
    assert.equal(pack.personaId, "YeYu");
    assert.equal(pack.scale, 0.5);
    assert.equal(pack.sourceFacing, "right");
    assert.deepEqual(Object.keys(pack.states).sort(), ["focus-read", "idle", "idle-reading", "sleep", "thinking"]);
    assert.equal(pack.states.idle.assets[0], "/api/desktop-pet/roles/YeYu/library/assets/idle.gif");
    assert.deepEqual(pack.states.thinking.assets.map((url: string) => url.split("/").at(-1)), ["thinking_2.png", "thinking_10.png"]);
    assert.ok(pack.states.thinking.assets.every((url: string) => url.startsWith("/api/desktop-pet/roles/YeYu/library/assets/")));
    assert.deepEqual(pack.idleBehavior, { randomMinSeconds: 75, randomMaxSeconds: 180, randomStates: ["idle-reading"], sleepState: "sleep", sleepAfterSeconds: 900 });
    assert.deepEqual(pack.companionStates, { watch: "sleep", work: "thinking" });
    assert.deepEqual(pack.modeAnimationSets, { play: {
      idleState: "thinking", randomMinSeconds: 45, randomMaxSeconds: 120, randomStates: ["focus-read"], clickStates: ["focus-read"]
    } });
  }
  assert.equal((await f.send("", "PATCH", { packId: "legacy-pack" })).status, 400);
  assert.equal((await f.send("", "PATCH", { packId: "" })).status, 200);
  assert.equal((await f.send("", "PATCH", { packId: "library" })).status, 200);
  assert.equal((await f.send("")).json().data.binding.packId, "library");
  assert.equal((await f.send("/packages")).status, 404);
});

test("the asset route serves animation frames and rejects traversal", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const catalog = (await f.send("/packs?scope=runtime")).json().data;
  const frame = catalog.packs[0].states.thinking.assets[0] as string;
  const served = await f.send(frame.replace("/api/desktop-pet/roles/YeYu", ""));
  assert.equal(served.status, 200);
  assert.equal(served.headers["content-type"], "image/png");
  assert.equal(served.headers["cache-control"], "private, max-age=3600");
  assert.equal(served.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(served.bytes, Buffer.from("png2"));

  const traversal = await f.send("/library/assets/..%2F..%2Fsettings.json");
  assert.ok(traversal.status >= 400 && traversal.status < 500, "traversal must be refused, got " + traversal.status);
  assert.equal(traversal.bytes.toString("utf8").includes("pets"), false);
  assert.equal((await f.send("/library/assets/missing.png")).status, 404);
  assert.equal((await f.send("/library/assets/idle.gif/../animations.json")).status >= 400, true);
});

test("write applies a matching revision, projects the binding and rejects stale or invalid configs", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const current = await f.snapshot();
  assert.ok(current.revision);
  const config = JSON.parse(JSON.stringify(current.config)) as DesktopPetLibraryConfig;
  config.name = "夜雨 · 新图集";
  config.rules.daily.random = { enabled: true, unit: "seconds", min: 30, max: 60, animations: ["idle-reading"] };

  const written = await f.send("/library", "PUT", { revision: current.revision, config });
  assert.equal(written.status, 200);
  const result = written.json().data as DesktopPetLibraryWriteResult;
  assert.notEqual(result.revision, current.revision);
  assert.equal(result.config?.name, "夜雨 · 新图集");
  assert.deepEqual(result.binding.randomIdleIntervals.daily, { unit: "seconds", min: 30, max: 60 });
  assert.deepEqual(result.binding.idleAnimations, ["idle-reading"]);
  assert.equal(result.binding.idleRotationEnabled, false);
  assert.equal(libraryConfig(f.roleDir).name, "夜雨 · 新图集");
  assert.deepEqual(f.events.slice(-2), [
    { eventType: "desktop_settings_changed", data: { scope: "desktop-pet", personaId: "YeYu" } },
    { eventType: "desktop_pet_catalog_changed", data: { personaId: "YeYu", packId: "library" } }
  ]);

  const stale = await f.send("/library", "PUT", { revision: current.revision, config });
  assert.equal(stale.status, 409);

  const looping = JSON.parse(JSON.stringify(config)) as DesktopPetLibraryConfig;
  looping.rules.daily.random.animations = ["thinking"];
  const rejected = await f.send("/library", "PUT", { revision: result.revision, config: looping });
  assert.equal(rejected.status, 400);
  assert.match(rejected.json().message, /one-shot/);
  assert.equal(libraryConfig(f.roleDir).name, "夜雨 · 新图集");
});

test("a single GIF import adds one looping animation to the library", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const imported = await f.send("/library/import?fileName=wave.gif&state=wave&name=Wave", "POST", Buffer.from("GIF89a-wave"), { "content-type": "image/gif" });
  assert.equal(imported.status, 201);
  const result = imported.json().data as DesktopPetLibraryWriteResult;
  assert.deepEqual(result.config?.animations.wave, { type: "gif", source: "wave/wave.gif", fps: 12, loop: true, name: "Wave" });
  assert.equal(result.config?.animations.wave?.next, undefined);
  assert.deepEqual(fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations", "wave", "wave.gif")), Buffer.from("GIF89a-wave"));
  assert.deepEqual(result.states.wave?.assets, ["/api/desktop-pet/roles/YeYu/library/assets/wave/wave.gif"]);
  assert.equal(result.binding.packId, "library");

  const duplicate = await f.send("/library/import?fileName=wave.gif&state=wave", "POST", Buffer.from("GIF89a-again"), { "content-type": "image/gif" });
  assert.equal(duplicate.status, 409);
  assert.equal(libraryConfig(f.roleDir).animations.wave?.source, "wave/wave.gif");
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations", "wave")), true);

  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
  const png = await f.send("/library/import?fileName=note.png&state=note", "POST", pngBytes, { "content-type": "image/png" });
  assert.equal(png.status, 201);
  const pngResult = png.json().data as DesktopPetLibraryWriteResult;
  assert.deepEqual(pngResult.config?.animations.note, { type: "png-sequence", source: "note", pattern: "note_*.png", fps: 12, loop: true });
  assert.deepEqual(fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations", "note", "note_0001.png")), pngBytes);
});

test("a ZIP import with an existing animation id is refused without leftovers", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const animationsRoot = path.join(f.roleDir, "desktop-pet", "animations");
  const before = listTree(animationsRoot);
  const configBefore = fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations.json")) as unknown as Buffer;
  const archive = zipStore([
    { name: "pet-pack.json", data: JSON.stringify(packManifest("YeYu", "conflicting", "冲突图集", false)) },
    { name: "idle.gif", data: Buffer.from("GIF89a") },
    { name: "frames/thinking/thinking_2.png", data: Buffer.from("png2") }
  ]);
  const reply = await f.send("/library/import?fileName=pack.zip", "POST", archive, { "content-type": "application/zip" });
  assert.equal(reply.status, 409);
  assert.match(reply.json().message, /idle/);
  assert.deepEqual(listTree(animationsRoot), before);
  assert.deepEqual(fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations.json")), configBefore);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", ".imports")), false);
});

test("a ZIP import that fails validation restores the previous config and removes what it wrote", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const animationsRoot = path.join(f.roleDir, "desktop-pet", "animations");
  const before = listTree(animationsRoot);
  const configBefore = fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations.json")) as unknown as Buffer;
  const archive = zipStore([
    { name: "pet-pack.json", data: JSON.stringify({ schemaVersion: 1, id: "broken-pack", name: "坏图集", personaId: "YeYu",
      canvas: { width: 512, height: 512, anchorX: 0.5, anchorY: 0.96 }, defaults: { fps: 12, scale: 0.5, loop: true },
      states: { broken: { type: "png-sequence", source: "frames/broken", pattern: "broken_*.png" } } }) },
    { name: "frames/broken/", data: "" }
  ]);
  const reply = await f.send("/library/import?fileName=pack.zip", "POST", archive, { "content-type": "application/zip" });
  assert.equal(reply.status, 400);
  assert.match(reply.json().message, /PNG frames/);
  assert.deepEqual(listTree(animationsRoot), before);
  assert.deepEqual(fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations.json")), configBefore);
});

test("a role without a library keeps the legacy catalog and binding behaviour", async t => {
  const f = await fixture(t);
  writePack(path.join(f.cacheRoot, "YeYu"), { packId: "legacy-pack", name: "旧图集", full: false });

  const runtime = (await f.send("/packs?scope=runtime")).json().data;
  assert.deepEqual(runtime.packs.map((pack: { id: string }) => pack.id), ["legacy-pack"]);
  const shared = (await f.send("/packs")).json().data;
  assert.deepEqual(shared.packs.map((pack: { id: string }) => pack.id), ["legacy-pack"]);

  const snapshot = await f.snapshot();
  assert.equal(snapshot.exists, false);
  assert.equal(snapshot.revision, null);
  assert.equal(snapshot.config, null);
  assert.deepEqual(snapshot.states, {});
  assert.deepEqual(snapshot.diagnostics, []);
  assert.deepEqual(snapshot.packs, [{ id: "legacy-pack", name: "旧图集", states: 2 }]);

  const binding = await f.send("", "PATCH", { enabled: true, packId: "legacy-pack", scale: 0.75 });
  assert.equal(binding.status, 200);
  assert.equal(binding.json().data.binding.packId, "legacy-pack");
  assert.equal(binding.json().data.binding.scale, 0.75);

  const missing = await f.send("/library", "PUT", { revision: "0".repeat(64), config: {} });
  assert.equal(missing.status, 404);
});

test("an unreadable library config reports a diagnostic instead of falling back to legacy packs", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  fs.mkdirSync(path.join(f.roleDir, "desktop-pet"), { recursive: true });
  fs.writeFileSync(path.join(f.roleDir, "desktop-pet", "animations.json"), "{ not json", "utf8");

  const snapshot = await f.snapshot();
  assert.equal(snapshot.exists, true);
  assert.ok(snapshot.revision);
  assert.equal(snapshot.config, null);
  assert.deepEqual(snapshot.states, {});
  assert.deepEqual(snapshot.packs, []);
  assert.match(snapshot.diagnostics[0]?.message ?? "", /not valid JSON/);

  const catalog = (await f.send("/packs?scope=runtime")).json().data;
  assert.deepEqual(catalog.packs, []);
  assert.equal(catalog.diagnostics[0]?.packId, "library");
  assert.match(catalog.diagnostics[0]?.message ?? "", /not valid JSON/);

  const broken = await f.send("/library/import?fileName=wave.gif&state=wave", "POST", Buffer.from("GIF89a-wave"), { "content-type": "image/gif" });
  assert.equal(broken.status, 400);
  assert.equal(fs.readFileSync(path.join(f.roleDir, "desktop-pet", "animations.json"), "utf8"), "{ not json");
});

test("the archive reader defers decompression per entry and refuses duplicate names", async t => {
  const archive = zipStore([
    { name: "idle.gif", data: Buffer.from("GIF89a") },
    { name: "frames/broken.png", data: Buffer.from("not-a-deflate-stream"), method: 8 }
  ]);
  const entries = readDesktopPetArchiveEntries(archive);
  assert.deepEqual(entries.map(entry => entry.name), ["idle.gif", "frames/broken.png"]);
  assert.equal(Object.hasOwn(entries[0]!, "payload"), false);
  assert.deepEqual(entries[0]!.read(), Buffer.from("GIF89a"));
  assert.throws(() => entries[1]!.read());

  const duplicate = zipStore([
    { name: "frames/idle.png", data: Buffer.from("a") },
    { name: "./frames/idle.png", data: Buffer.from("b") }
  ]);
  assert.throws(() => readDesktopPetArchiveEntries(duplicate), /duplicate/i);

  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const animationsRoot = path.join(f.roleDir, "desktop-pet", "animations");
  const before = listTree(animationsRoot);
  const reply = await f.send("/library/import?fileName=pack.zip", "POST", archive, { "content-type": "application/zip" });
  assert.equal(reply.status, 400);
  assert.deepEqual(listTree(animationsRoot), before);
});

test("a one-shot animation without a stored next is published as returning to idle", async t => {
  const f = await fixture(t);
  const packDir = writePack(f.roleDir);
  const manifestPath = path.join(packDir, "pet-pack.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.states.wave = { type: "png-sequence", source: "frames/thinking", pattern: "thinking_*.png", loop: false };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");

  assert.equal((await f.migrate()).status, 201);
  assert.equal(libraryConfig(f.roleDir).animations.wave?.next, undefined);
  assert.equal(libraryConfig(f.roleDir).animations.wave?.loop, false);
  const snapshot = await f.snapshot();
  assert.equal(snapshot.states.wave?.next, "idle");
  const pack = (await f.send("/packs?scope=runtime")).json().data.packs[0];
  assert.equal(pack.states.wave.next, "idle");
  assert.equal(pack.states.wave.loop, false);
  assert.equal(pack.states.wave.assets.length, 2);
});

test("a binding failure restores the committed config instead of stranding the pet", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const configPath = path.join(f.roleDir, "desktop-pet", "animations.json");
  const before = fs.readFileSync(configPath);
  const current = await f.snapshot();
  const config = JSON.parse(JSON.stringify(current.config)) as DesktopPetLibraryConfig;
  config.name = "夜雨 · 回滚";
  const eventsBefore = f.events.length;
  f.settingsState.failWrites = true;

  const failedWrite = await f.send("/library", "PUT", { revision: current.revision, config });
  assert.ok(failedWrite.status >= 400, "expected a refused write, got " + failedWrite.status);
  assert.deepEqual(fs.readFileSync(configPath), before);
  assert.equal(f.events.length, eventsBefore);

  const failedImport = await f.send("/library/import?fileName=wave.gif&state=wave", "POST", Buffer.from("GIF89a-wave"), { "content-type": "image/gif" });
  assert.ok(failedImport.status >= 400, "expected a refused import, got " + failedImport.status);
  assert.deepEqual(fs.readFileSync(configPath), before);
  assert.equal(libraryConfig(f.roleDir).animations.wave, undefined);
  assert.equal(f.events.length, eventsBefore);

  f.settingsState.failWrites = false;
  assert.equal((await f.snapshot()).config?.name, "夜雨 · 图书馆日常");
  assert.equal((await f.send("")).json().data.binding.packId, "library");
});

test("a binding failure after migration removes the animations directory it created", async t => {
  const f = await fixture(t);
  const packDir = writePack(f.roleDir);
  f.settingsState.failWrites = true;
  const failed = await f.migrate();
  assert.ok(failed.status >= 400, "expected a refused migration, got " + failed.status);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations.json")), false);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations")), false);
  assert.deepEqual(f.events, []);
  assert.ok(fs.existsSync(path.join(packDir, "pet-pack.json")));
  f.settingsState.failWrites = false;
  assert.equal((await f.migrate()).status, 201);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "animations", "idle.gif")), true);
});

test("legacy pack import and cache are refused once the role owns a library", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const eventsBefore = f.events.length;
  const imported = await f.send("/packs/import?fileName=extra.gif&packId=blocked-pack", "POST", Buffer.from("GIF89a"), { "content-type": "image/gif" });
  assert.equal(imported.status, 409);
  assert.equal(fs.existsSync(path.join(f.roleDir, "desktop-pet", "packs", "blocked-pack")), false);
  const cached = await f.send("/packs/yeyu-library-default-v2/cache", "POST");
  assert.equal(cached.status, 409);
  assert.equal(fs.existsSync(path.join(f.cacheRoot, "YeYu", "desktop-pet", "packs", "yeyu-library-default-v2")), false);
  assert.equal(f.events.length, eventsBefore);
});

test("an animations directory without its config is kept aside instead of deleted", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  const stray = path.join(f.roleDir, "desktop-pet", "animations", "stray");
  fs.mkdirSync(stray, { recursive: true });
  fs.writeFileSync(path.join(stray, "note.png"), Buffer.from("stray"));

  assert.equal((await f.migrate()).status, 201);
  const desktopPet = path.join(f.roleDir, "desktop-pet");
  const orphans = fs.readdirSync(desktopPet).filter(name => name.startsWith("animations.orphan-"));
  assert.equal(orphans.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(desktopPet, orphans[0]!, "stray", "note.png")), Buffer.from("stray"));
  assert.equal(fs.existsSync(path.join(desktopPet, "animations", "idle.gif")), true);
});

test("validation rejects next chains that revisit an animation", async t => {
  const f = await fixture(t);
  writePack(f.roleDir);
  assert.equal((await f.migrate()).status, 201);
  const current = await f.snapshot();
  const config = JSON.parse(JSON.stringify(current.config)) as DesktopPetLibraryConfig;
  config.animations["cycle-a"] = { type: "png-sequence", source: "thinking", pattern: "thinking_*.png", fps: 12, loop: false, next: "cycle-b" };
  config.animations["cycle-b"] = { type: "png-sequence", source: "thinking", pattern: "thinking_*.png", fps: 12, loop: false, next: "cycle-a" };

  const cyclic = await f.send("/library", "PUT", { revision: current.revision, config });
  assert.equal(cyclic.status, 400);
  assert.match(cyclic.json().message, /revisit/);

  const selfReferencing = JSON.parse(JSON.stringify(config)) as DesktopPetLibraryConfig;
  selfReferencing.animations["cycle-b"]!.next = "cycle-b";
  const looped = await f.send("/library", "PUT", { revision: current.revision, config: selfReferencing });
  assert.equal(looped.status, 400);
  assert.equal(libraryConfig(f.roleDir).animations["cycle-a"], undefined);
});

test("library.read lists legacy packs in the read worker and stays synchronous once the library exists", async t => {
  let calls = 0;
  const f = await fixture(t, {
    catalogQuery: async (_roleId, _roleDir, _cacheRoot, _options, _timeoutMs, onReleased) => {
      calls += 1;
      try {
        return { personaId: "YeYu", packs: [{
          id: "worker-pack", name: "Worker 图集", personaId: "YeYu",
          canvas: { width: 512, height: 512, anchorX: 0.5, anchorY: 0.96 }, scale: 0.5, sourceFacing: "right" as const,
          states: { idle: { type: "gif" as const, assets: ["/api/desktop-pet/roles/YeYu/library/assets/idle.gif"], fps: 12, loop: true } }
        }], diagnostics: [] };
      } finally { onReleased(); }
    }
  });
  writePack(f.roleDir, { packId: "legacy-pack", name: "旧图集", full: false });

  const snapshot = await f.snapshot();
  assert.equal(calls, 1);
  assert.equal(snapshot.exists, false);
  assert.deepEqual(snapshot.packs, [{ id: "worker-pack", name: "Worker 图集", states: 1 }]);

  assert.equal((await f.migrate()).status, 201);
  const callsAfterMigrate = calls;
  const withLibrary = await f.snapshot();
  assert.equal(withLibrary.exists, true);
  assert.deepEqual(withLibrary.packs, []);
  assert.equal(calls, callsAfterMigrate);
});
