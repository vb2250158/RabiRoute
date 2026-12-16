import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyCatalog, channelUrl } from "./catalog.js";
import { download, fetchCatalog } from "./download.js";
import { proxySettings } from "./request.js";
import { repository } from "./contract.js";
import { PluginProfileSettings } from "../../plugin-runtime-host/profileSettings.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keys = { test: publicKey.export({ format: "der", type: "spki" }).toString("base64") };
const now = Date.now();
const fixture = { schemaVersion: 1, repository, channel: "stable", sequence: 8,
  platform: "win32-x64", issuedAt: new Date(now - 10000), expiresAt: new Date(now + 10000), hosts: [], plugins: [] };
function envelope(data: unknown) {
  const payload = JSON.stringify(data);
  return JSON.stringify({ keyId: "test", payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64url") });
}
test("GitHub follows HTTPS proxy, system bypass and explicit environment settings", () => {
  const windows = { ProxyEnable: 1, ProxyServer: "http=localhost:8080;https=localhost:8443", ProxyOverride: "*.example.org;<local>" };
  assert.deepEqual(proxySettings({ NO_PROXY: "example.net" }, windows), { httpsProxy: "http://localhost:8443/", noProxy: "example.net,*.example.org" });
  assert.deepEqual(proxySettings({ HTTPS_PROXY: "https://proxy.example", no_proxy: "*" }, windows), { httpsProxy: "https://proxy.example/", noProxy: "*" });
  assert.equal(proxySettings({}, { ...windows, ProxyEnable: 0 }), undefined);
  assert.throws(() => proxySettings({ HTTPS_PROXY: "file:///invalid" }, windows), /代理/);
});
test("untrusted key, edited bytes, wrong feed, expired, old or equivocal catalog fail closed", () => {
  const raw = envelope(fixture);
  assert.equal(verifyCatalog(raw, "stable", { keys, now }).sequence, 8);
  assert.throws(() => verifyCatalog(raw, "stable"), /签名/);
  assert.throws(() => verifyCatalog(raw.replace("win32", "linux"), "stable", { keys }), /签名/);
  assert.throws(() => verifyCatalog(raw, "main", { keys, now }));
  assert.throws(() => verifyCatalog(raw, "stable", { keys, now: now + 20000 }), /过期/);
  for (const sequence of [8, 9]) assert.throws(() => verifyCatalog(raw, "stable", { keys, now, previous: { sequence, signature: "other" } }), /过旧/);
});
test("only verified GitHub assets may be cached, with no authorization forwarded", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rr-download-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from("official bytes");
  const a = { url: channelUrl("stable").replace("catalog.json", "test.zip"), bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex") };
  let n = 0;
  const request: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "manual");
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    n++;
    if (input.toString() === a.url) return Response.redirect("https://release-assets.githubusercontent.com/obj?sig=example", 302);
    return new Response(bytes);
  };
  const file = await download(a, dir, { request });
  assert.equal(file, await download(a, dir, { request }));
  assert.equal(n, 2);
  await assert.rejects(download({ ...a, sha256: "a".repeat(64) }, dir, { request }), /校验失败/);
  assert.deepEqual(await fs.readdir(dir), [path.basename(file)]);
  for (const location of ["http://github.com/unsafe", "https://github.com/other/repo/releases/download/v1/foo.zip",
    "https://release-assets.githubusercontent.com.attacker.invalid/test", "https://localhost/foo"]) {
    await assert.rejects(fetchCatalog("stable", { request: async () => Response.redirect(location, 302) }));
  }
});
test("atomic release-specific selection preserves user overrides, pins, rollback and CAS", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rr-selection-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const settingsRoot = path.join(root, "data", "settings");
  const instance = { id: "sample", package: "sample", version: "1.0.0", enabled: true, grants: [], config: { color: "blue" } };
  async function prepare(name: string) {
    const profilePath = path.join(root, name, "dist", "plugins", "profiles", "desktop.json");
    await fs.mkdir(path.dirname(profilePath), { recursive: true });
    await fs.writeFile(profilePath, JSON.stringify({ schemaVersion: 2, readyRequires: [], instances: [instance] }));
    return new PluginProfileSettings({ profilePath, settingsRoot, migrationsPath: path.join(root, "migrations.json") });
  }
  const one = await prepare("old"), two = await prepare("new");
  const before = await one.snapshot();
  const current = await one.update("sample", { expectedRevision: before.revision, config: { color: "green" } });
  const old = await one.selections();
  const selection = { ...old, instances: [{ id: "sample", package: "sample", enabled: true, grants: [], version: "1.1.0" }] };
  await assert.rejects(one.selectVersions(selection, before.revision, () => {}), /changed/);
  await one.selectVersions(selection, current.revision, () => {}, "new");
  assert.equal((await one.snapshot()).profile.instances[0].version, "1.0.0");
  assert.equal((await two.snapshot()).profile.instances[0].version, "1.1.0");
  const result = await one.selectVersions(selection, current.revision, () => {});
  assert.deepEqual(result.profile.instances[0].config, { color: "green" });
  const pin = await one.update("sample", { version: "1.0.0", expectedRevision: result.revision });
  assert.deepEqual(pin.pinnedInstances, ["sample"]);
  assert.equal((await two.snapshot()).profile.instances[0].version, "1.0.0");
  const restored = await one.selectVersions(old, pin.revision, () => {});
  assert.equal(restored.profile.instances[0].version, "1.0.0");
});
