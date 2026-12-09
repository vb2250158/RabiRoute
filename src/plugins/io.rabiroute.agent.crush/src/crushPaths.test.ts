import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  crushProjectDataDir, crushSessionDatabasePath, normalizeCrushPath, parseCrushProjects,
  readCrushProjects, resolveCrushPaths, sameCrushPath
} from "./crushPaths.js";

const windowsEnv = {
  USERPROFILE: "C:\\Users\\tester",
  LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local"
};

test("Windows data lives under LOCALAPPDATA while configuration stays XDG-style", () => {
  const paths = resolveCrushPaths({ env: windowsEnv, platform: "win32" });
  assert.equal(paths.dataDir, path.join("C:\\Users\\tester\\AppData\\Local", "crush"));
  assert.equal(paths.configDir, path.join("C:\\Users\\tester", ".config", "crush"));
  assert.equal(paths.projectsFile, path.join(paths.dataDir, "projects.json"));
  assert.equal(paths.globalConfigFile, path.join(paths.configDir, "crush.json"));
  assert.equal(paths.globalRcFile, path.join(paths.configDir, "crushrc"));
  assert.equal(paths.cacheDir, path.join("C:\\Users\\tester\\AppData\\Local", "crush", "cache"));
});

test("LOCALAPPDATA falls back to the profile directory exactly like the owner", () => {
  const paths = resolveCrushPaths({ env: { USERPROFILE: "C:\\Users\\tester" }, platform: "win32" });
  assert.equal(paths.dataDir, path.join("C:\\Users\\tester", "AppData", "Local", "crush"));
});

test("XDG and the owner's own override variables win over the platform default", () => {
  const xdg = resolveCrushPaths({
    env: { ...windowsEnv, XDG_DATA_HOME: "D:\\xdg-data", XDG_CONFIG_HOME: "D:\\xdg-config" },
    platform: "win32"
  });
  assert.equal(xdg.dataDir, path.join("D:\\xdg-data", "crush"));
  assert.equal(xdg.configDir, path.join("D:\\xdg-config", "crush"));
  const explicit = resolveCrushPaths({
    env: { ...windowsEnv, CRUSH_GLOBAL_DATA: "E:\\crush-data", CRUSH_GLOBAL_CONFIG: "E:\\crush-config" },
    platform: "win32"
  });
  assert.equal(explicit.dataDir, "E:\\crush-data");
  assert.equal(explicit.configDir, "E:\\crush-config");
  assert.equal(explicit.dataConfigFile, path.join("E:\\crush-data", "crush.json"));
});

test("Unix keeps the documented ~/.local/share and ~/.config roots", () => {
  const paths = resolveCrushPaths({ env: { HOME: "/home/tester" }, platform: "linux" });
  assert.equal(paths.dataDir, path.join("/home/tester", ".local", "share", "crush"));
  assert.equal(paths.configDir, path.join("/home/tester", ".config", "crush"));
});

test("sessions are per project: <project>/.crush/crush.db", () => {
  const project = path.join(os.tmpdir(), "rabiroute-crush-project");
  assert.equal(crushProjectDataDir(project), path.join(project, ".crush"));
  assert.equal(crushSessionDatabasePath(crushProjectDataDir(project)), path.join(project, ".crush", "crush.db"));
});

test("projects.json uses the owner's field names", () => {
  const parsed = parseCrushProjects(JSON.stringify({
    projects: [
      { path: "C:\\work\\one", data_dir: "C:\\work\\one\\.crush", last_accessed: "2026-12-09T10:00:00Z" },
      { path: "C:\\work\\two" },
      { path: "" },
      "junk"
    ]
  }));
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.dropped, 2);
  assert.equal(parsed.rows[0]?.dataDir, "C:\\work\\one\\.crush");
  assert.equal(parsed.rows[0]?.lastAccessed, "2026-12-09T10:00:00.000Z");
  // A project without its own data_dir defaults to the in-project .crush directory.
  assert.equal(parsed.rows[1]?.dataDir, path.join("C:\\work\\two", ".crush"));
  assert.throws(() => parseCrushProjects("not json"), /不是可解析的 JSON/);
});

test("a missing registry is empty, not an error, and is never created", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-crush-paths-"));
  const file = path.join(directory, "projects.json");
  try {
    const read = readCrushProjects(file);
    assert.equal(read.ok, true);
    assert.equal(read.ok && read.rows.length, 0);
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("path comparison normalizes separators, trailing slashes and case", () => {
  const caseInsensitive = process.platform === "win32";
  assert.equal(sameCrushPath("C:\\Work\\One", "C:\\Work\\One\\"), true);
  assert.equal(sameCrushPath("C:\\Work\\One", "C:/Work/One/"), true);
  assert.equal(sameCrushPath("C:\\Work\\One", "C:\\Work\\Two"), false);
  assert.equal(sameCrushPath("", ""), false);
  // Windows paths are compared case-insensitively; elsewhere the case is part of the path.
  assert.equal(sameCrushPath("C:\\Work\\One", "c:/work/one"), caseInsensitive);
  assert.equal(normalizeCrushPath("C:\\Work\\One\\"), normalizeCrushPath("C:\\Work\\One"));
});
