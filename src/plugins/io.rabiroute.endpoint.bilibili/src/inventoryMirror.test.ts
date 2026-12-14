import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveInventoryCredentialPath, writeInventoryCredential } from "./inventoryMirror.js";

test("the default path follows the data root the other Rabi features use", () => {
  const env = { LOCALAPPDATA: "C:/Users/x/AppData/Local" };
  assert.match(resolveInventoryCredentialPath(env), /RabiRoute[\\/]data[\\/]bilibili-inventory[\\/]credential\.json$/);
  assert.equal(resolveInventoryCredentialPath({ RABIROUTE_DATA_ROOT: "D:/custom" }),
    path.join("D:/custom", "bilibili-inventory", "credential.json"));
  assert.equal(resolveInventoryCredentialPath({ RABIROUTE_BILIBILI_INVENTORY_CREDENTIAL: "E:/mine.json" }), "E:/mine.json");
});

test("a scan writes the same session the check and submission read", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-mirror-"));
  try {
    const env = { RABIROUTE_DATA_ROOT: root };
    assert.equal(writeInventoryCredential({ uid: "2557971", sessdata: "example-sessdata" }, env), true);
    const written = JSON.parse(fs.readFileSync(resolveInventoryCredentialPath(env), "utf8"));
    assert.equal(written.sessdata, "example-sessdata");
    assert.equal(written.dedeuserid, "2557971");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("an existing bili_jct for the same account is kept when the scan has none", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bili-mirror2-"));
  try {
    const env = { RABIROUTE_DATA_ROOT: root };
    const target = resolveInventoryCredentialPath(env);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify({ sessdata: "old", bili_jct: "example-jct", dedeuserid: "2557971" }));
    writeInventoryCredential({ uid: "2557971", sessdata: "example-sessdata-new" }, env);
    const written = JSON.parse(fs.readFileSync(target, "utf8"));
    assert.equal(written.sessdata, "example-sessdata-new");
    assert.equal(written.bili_jct, "example-jct");
    // Another account's jct must not be carried over to this one.
    writeInventoryCredential({ uid: "42", sessdata: "other" }, env);
    assert.equal(JSON.parse(fs.readFileSync(target, "utf8")).bili_jct, "");  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
