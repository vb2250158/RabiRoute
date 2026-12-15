import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileApiContract, validateApiOperationResult, type ApiOperationInput } from "@rabiroute/host-api/manager/apiOperationContract";
import { DesktopSettingsStore, desktopSettingsPath } from "@rabiroute/host-api/manager/desktopSettings";
import { DEFAULT_DESKTOP_SETTINGS } from "@rabiroute/host-api/shared/desktopSettingsContract";
import { parseThemeIndex, parseThemeText, themeLink, themeResourceId, describeTheme, validateWallpaperCode, compareThemeVersion } from "../themePackage.js";
import { createThemeOperations } from "./themeWorkshop.js";

const root = path.resolve("themes");
const templates = parseThemeIndex(JSON.parse(fs.readFileSync(path.join(root, "marketplace.json"), "utf8")));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sample = templates.find(e => e.source === "html")!;
const content = fs.readFileSync(path.join(root, "packages", path.basename(sample.archive!)), "utf8");
const payload = { text: content, archive: sample.archive, sha256: sha(content) };

test("repository catalog records match exact release bytes, identity and metadata", () => {
  assert.ok(templates.length >= 6);
  for (const entry of templates) {
    if (!entry.archive?.includes("/vb2250158/RabiRoute/main/themes/packages/")) continue;
    const text = fs.readFileSync(path.join(root, "packages", path.basename(entry.archive)), "utf8");
    const pack = parseThemeText(text);
    assert.deepEqual(describeTheme(pack, sha(text), Buffer.byteLength(text), entry.archive), entry);
  }
  assert.ok(compareThemeVersion("1.11.0", "1.2.9") > 0);
  assert.throws(() => parseThemeIndex({ schemaVersion: 1, themes: [sample, { ...sample, sha256: "a".repeat(64) }] }));
});

test("shared links are public GitHub JSON files, decoration stays inert", () => {
  const pin = "#sha256=" + payload.sha256;
  const normalized = themeLink("https://github.com/alice/styles/blob/main/sky.json" + pin);
  assert.equal(normalized.archive, "https://raw.githubusercontent.com/alice/styles/main/sky.json");
  assert.equal(normalized.sha256, payload.sha256);
  for (const url of ["http://github.com/a/b/blob/main/a.json", "https://github.com/owner/repo",
    "https://github.com/a/b/blob/main/x.json?token=example", "https://example.com/owner/repo/main/theme.json",
    "https://github.com@other.invalid/x/y/blob/main/x.json", normalized.archive + "#sha256=broken"]) {
    assert.throws(() => themeLink(url));
  }
  for (const input of ["<script>void 0</script>", "<meta http-equiv=refresh>", "<svg></svg>", "<div onclick='x'>",
    "<style>@import 'a';</style>", "<style>div{background:url(image)}</style>", "x".repeat(96 * 1024 + 1)]) {
    assert.throws(() => validateWallpaperCode(input));
  }
  assert.throws(() => parseThemeText(content.replace(sample.themeId, "../invalid")));
  assert.throws(() => parseThemeText(content.replace(sample.version, "v2")));
});

function fixture(dir: string, readOnly = false) {
  const settings = new DesktopSettingsStore(desktopSettingsPath(dir));
  const events: string[] = [];
  const operations = createThemeOperations({
    rootDir: dir, settings, readOnly, settingsChanged: value => { events.push(value.webTheme); },
    openConfigFilePayload: async () => ({})
  });
  const call = async (action: string, body: unknown = undefined, query: Record<string, string> = {}) => {
    const op = operations.find(o => o.contract.operationId.endsWith("." + action))!;
    const compiled = compileApiContract(op);
    const result = await op.handler({ body, query, path: {} } as ApiOperationInput);
    validateApiOperationResult(compiled, result);
    return { status: result.status, ...(result.body as { code: number; data: any; message?: string }) };
  };
  return { settings, events, call };
}

function testIcon() {
  function chunk(tag: string, data: Buffer) {
    const row = Buffer.alloc(data.length + 12);
    row.writeUInt32BE(data.length, 0);
    row.write(tag, 4, "ascii");
    data.copy(row, 8);
    row.writeUInt32BE(crc32(row.subarray(4, -4)), row.length - 4);
    return row;
  }
  const bytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.from("00000100000001000806000000", "hex")),
    chunk("IDAT", deflateSync(Buffer.alloc(256 * 1025))), chunk("IEND", Buffer.alloc(0))]);
  return "data:image/png;base64," + bytes.toString("base64");
}

test("personal startup design is local, revision checked and independent of exported themes", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-startup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { settings, events, call } = fixture(dir);
  const before = settings.read(), initial = (await call("startup")).data;
  assert.deepEqual(initial, { personal: null, inherited: null, revision: sha("null") });
  const icon = testIcon();
  const body = { personal: { motion: "aurora", icon }, previous: initial.revision };
  assert.equal((await fixture(dir, true).call("customize", body)).status, 403);
  for (const personal of [{ motion: "script" }, { motion: "none", icon: "https://example.com/x.ico" },
    { motion: "breathe", icon: "../x.ico" }, { motion: "orbit", icon: icon.slice(0, -18) },
    { motion: "orbit", icon: icon.slice(0, 93) + "!" + icon.slice(94) }]) {
    assert.equal((await call("customize", { personal, previous: initial.revision })).status, 400);
  }
  const corrupt = Buffer.from(icon.slice(22), "base64");
  corrupt[45] ^= 1;
  const badDesign = { motion: "none", icon: "data:image/png;base64," + corrupt.toString("base64") };
  assert.equal((await call("customize", { personal: badDesign, previous: initial.revision })).status, 400);
  const saved = await call("customize", body);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.personal, body.personal);
  assert.deepEqual(settings.read(), before);
  assert.deepEqual((await fixture(dir).call("startup")).data, saved.data);
  assert.equal((await call("customize", { ...body, personal: null })).status, 400);
  assert.deepEqual(events, [before.webTheme]);

  const pack = JSON.parse(content);
  const install = async (design: unknown) => {
    pack.theme.startup = design;
    const text = JSON.stringify(pack);
    return call("install", { text, sha256: sha(text) });
  };
  assert.equal((await install(badDesign)).status, 400);
  const inherited = { motion: "breathe" };
  assert.equal((await install(inherited)).status, 200);
  const sha256 = sha(JSON.stringify(pack));
  const palette = { colors: {}, styles: {}, baseTheme: "dark" };
  assert.equal((await call("apply", { palette, previous: before.webTheme, sha256 })).status, 200);
  assert.deepEqual((await call("startup")).data, { ...saved.data, inherited });
  const exported = (await call("read", undefined, { sha256 })).data.text;
  assert.deepEqual(parseThemeText(exported).theme.startup, inherited);
  assert.ok(!exported.includes(icon));
  const clear = await call("customize", { previous: saved.data.revision, personal: null });
  assert.deepEqual(clear.data, { ...initial, inherited });
  assert.equal(settings.read().webTheme, themeResourceId(sha256));
});

test("install, update, apply, roll back and remove preserve unrelated desktop preferences", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-themes-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { settings, events, call } = fixture(directory);
  const readOnly = fixture(directory, true);
  const original = settings.write({ ...DEFAULT_DESKTOP_SETTINGS, screenshot: { ...DEFAULT_DESKTOP_SETTINGS.screenshot, enabled: false } });
  assert.equal((await readOnly.call("install", payload)).status, 403);
  assert.equal((await call("install", { ...payload, text: content + " " })).status, 400);
  assert.equal((await call("read")).data.themes.length, 0);
  assert.equal((await call("install", payload)).status, 200);
  assert.equal((await call("install", payload)).code, 0);
  assert.equal((await call("install", { ...payload, text: content + " ", sha256: sha(content + " ") })).status, 400);
  assert.equal((await call("read")).data.themes.length, 1);
  assert.equal((await call("read", undefined, { sha256: payload.sha256 })).data.text, content);
  assert.equal((await call("read", undefined, { sha256: "../../other" })).status, 400);
  assert.deepEqual(settings.read(), original);
  const palette = { colors: {}, styles: {}, baseTheme: "light" };
  const apply = (hash: string, previous = settings.read().webTheme) => call("apply", { palette, previous, sha256: hash });
  const oldId = themeResourceId(payload.sha256);
  assert.equal((await apply(payload.sha256, "dark")).status, 400);
  assert.equal((await apply(payload.sha256)).data.webTheme, oldId);
  assert.equal((await call("read", undefined, { resource: oldId })).data.text, content);
  assert.equal((await call("remove", undefined, { sha256: payload.sha256 })).status, 400);
  const updated = content.replace(sample.version, "2.1.0");
  const next = sha(updated);
  assert.equal((await call("install", { text: updated, sha256: next })).code, 0);
  assert.equal(settings.read().webTheme, oldId);
  assert.equal((await apply(next)).data.webTheme, themeResourceId(next));
  assert.equal(settings.read().customThemes.length, 1);
  assert.equal((await apply(payload.sha256)).data.webTheme, oldId);
  assert.equal((await call("remove", undefined, { sha256: next })).code, 0);
  assert.deepEqual(events, [oldId, themeResourceId(next), oldId]);
  assert.deepEqual(settings.read().screenshot, original.screenshot);
  assert.equal((await readOnly.call("read")).data.themes.length, 1);
  fs.appendFileSync(path.join(directory, "data", "desktop", "themes", payload.sha256 + ".json"), " ");
  assert.equal((await call("read", undefined, { sha256: payload.sha256 })).status, 400);
  assert.equal((await apply(payload.sha256)).status, 400);
});
