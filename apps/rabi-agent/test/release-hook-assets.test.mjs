import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectReleaseAssetPaths, readReleaseAsset } from "../lib/release-assets.mjs";

const scripts = name => 'dist/agent-hooks/plugins/rabi-' + name + '-context/scripts';
const runner = "rabi-hook.exe";
const worker = "windows-hook-worker.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-release-hooks-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function put(dir, name) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, dir, name), "fixture " + name);
  }
  return { root, put };
}

test("Hook inventory admits only the three paired package launchers on every publishing platform", t => {
  const { root, put } = fixture(t);
  const expected = [];
  for (const name of ["codex", "antigravity", "workbuddy"]) {
    const dir = scripts(name);
    put(dir, worker);
    put(dir, runner);
    put(dir, "other.exe");
    expected.push(dir + "/" + runner);
  }
  for (const dir of [scripts("other"), scripts("codex") + "/nested", "dist/agent-hooks/bridge", "unrelated/scripts"]) {
    put(dir, worker);
    put(dir, runner);
  }
  const files = collectReleaseAssetPaths(root);
  assert.deepEqual(files.filter(file => file.endsWith(".exe")).sort(), expected.sort());
  for (const file of expected) {
    assert.equal(readReleaseAsset(root, file).toString(), "fixture " + runner);
    assert(files.includes(file.replace(runner, worker)));
  }
});

test("Portable and previous Hook packages retain their files without a native launcher", t => {
  const { root, put } = fixture(t);
  const dir = scripts("codex");
  put(dir, "rabi-codex-hook.mjs");
  put(dir, worker);
  const previous = collectReleaseAssetPaths(root).sort();
  assert.deepEqual(previous, [dir + "/rabi-codex-hook.mjs", dir + "/" + worker]);
  put(scripts("workbuddy"), runner);
  put(scripts("antigravity"), runner);
  fs.mkdirSync(path.join(root, scripts("antigravity"), worker));
  assert.deepEqual(collectReleaseAssetPaths(root).sort(), previous);
  for (const file of previous) assert.equal(readReleaseAsset(root, file).toString(), "fixture " + path.basename(file));
});

test("A linked worker or launcher cannot add an executable to the Hook inventory", t => {
  const { root, put } = fixture(t);
  put(scripts("codex"), runner);
  put(scripts("workbuddy"), worker);
  const link = (target, name) => {
    // Directory junctions exercise a real Windows reparse point without Developer Mode.
    const type = process.platform === "win32" ? "junction" : "file";
    fs.symlinkSync(type === "junction" ? path.join(root, "empty") : target, name, type);
  };
  fs.mkdirSync(path.join(root, "empty"));
  link(path.join(root, scripts("workbuddy"), worker), path.join(root, scripts("codex"), worker));
  link(path.join(root, scripts("codex"), runner), path.join(root, scripts("workbuddy"), runner));
  const files = collectReleaseAssetPaths(root);
  assert.deepEqual(files, [scripts("workbuddy") + "/" + worker]);
});
