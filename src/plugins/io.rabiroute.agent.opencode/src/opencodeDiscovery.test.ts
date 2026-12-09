import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  discoverOpencode, filterSessionRows, opencodeActionableError, paginateSessionRows, parseModelList, parseSessionRows,
  projectsFromSessions, type OpencodeSessionRow
} from "./opencodeDiscovery.js";
import type { OpencodeProcessOutcome } from "./opencodeCli.js";

const outcome = (patch: Partial<OpencodeProcessOutcome> = {}): OpencodeProcessOutcome => ({
  stdout: "", stderr: "", code: 0, signal: null, timedOut: false, ...patch
});

function row(id: string, directory: string, updated: number, patch: Partial<OpencodeSessionRow> = {}): OpencodeSessionRow {
  return { id, title: `title-${id}`, directory, updatedAt: new Date(updated).toISOString(), archived: false, ...patch };
}

test("session rows keep opaque ids and drop rows without one", () => {
  const { rows, dropped } = parseSessionRows(JSON.stringify([
    { id: "ses_a", title: "RabiRoute Smoke Test", directory: "C:\\work", time_updated: 1796802712854, time_archived: null },
    { title: "no id", time_updated: 1 },
    { id: "ses_b", title: "", directory: "C:\\other", time_updated: 1796802712855, time_archived: 1796802712856 }
  ]));
  assert.equal(rows.length, 2);
  assert.equal(dropped, 1);
  assert.equal(rows[0].id, "ses_a");
  assert.equal(rows[0].title, "RabiRoute Smoke Test");
  assert.equal(rows[0].archived, false);
  assert.equal(rows[1].title, "ses_b");
  assert.equal(rows[1].archived, true);
});

test("unparseable session output fails loudly instead of inventing sessions", () => {
  assert.throws(() => parseSessionRows("not json"), /不是可解析的 JSON/);
  assert.throws(() => parseSessionRows('{"id":"ses_a"}'), /不是数组/);
});

test("query and paging are applied to the owner's own list", () => {
  const rows = [row("ses_a", "C:\\work", 3), row("ses_b", "C:\\other", 2), row("ses_c", "C:\\work", 1)];
  assert.equal(filterSessionRows(rows, "work").length, 2);
  assert.equal(filterSessionRows(rows, "ses_b").length, 1);
  assert.equal(filterSessionRows(rows, "").length, 3);
  const first = paginateSessionRows(rows, 0, 2);
  assert.equal(first.page.length, 2);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextOffset, 2);
  const last = paginateSessionRows(rows, 2, 2);
  assert.equal(last.page.length, 1);
  assert.equal(last.hasMore, false);
  assert.equal(last.nextOffset, undefined);
});

test("projects are derived from session directories, never invented", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-project-"));
  const projects = projectsFromSessions([row("ses_a", directory, 1), row("ses_b", directory.toUpperCase(), 2)]);
  assert.equal(projects.length, 1);
  assert.equal(projects[0].exists, true);
  assert.equal(projectsFromSessions([row("ses_c", path.join(directory, "missing"), 3)])[0].exists, false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("the model list keeps only provider/model identifiers", () => {
  assert.deepEqual(parseModelList("opencode/big-pickle\nopencode-go/glm-5.3\nnot a model\n\n"), [
    { id: "opencode/big-pickle", name: "opencode/big-pickle" },
    { id: "opencode-go/glm-5.3", name: "opencode-go/glm-5.3" }
  ]);
});

test("a scan reports install, auth, projects and paged sessions from the CLI", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-scan-"));
  const authFile = path.join(directory, "auth.json");
  fs.writeFileSync(authFile, JSON.stringify({ "opencode-go": { type: "api", key: "x" } }), "utf8");
  const previous = process.env.OPENCODE_DATA_DIR;
  process.env.OPENCODE_DATA_DIR = directory;
  try {
    const scan = await discoverOpencode({
      cliBin: process.execPath,
      limit: 1,
      runner: async input => {
        if (input.args[0] === "--version") return outcome({ stdout: "1.18.30\n" });
        if (input.args[0] === "db") {
          return outcome({ stdout: JSON.stringify([
            { id: "ses_a", title: "A", directory, time_updated: 3, time_archived: null },
            { id: "ses_b", title: "B", directory, time_updated: 2, time_archived: null },
            { id: "ses_c", title: "C", directory, time_updated: 1, time_archived: 5 }
          ]) });
        }
        if (input.args[0] === "models") return outcome({ stdout: "opencode/free\n" });
        return outcome({ code: 1, stderr: "unexpected" });
      }
    });
    assert.equal(scan.installed, true);
    assert.equal(scan.version, "1.18.30");
    assert.equal(scan.auth?.loggedIn, true);
    assert.deepEqual(scan.authProviders, ["opencode-go"]);
    assert.equal(scan.sessionCount, 2);
    assert.equal(scan.sessions?.length, 1);
    assert.equal(scan.sessions?.[0].id, "ses_a");
    assert.equal(scan.sessions?.[0].projectPath, directory);
    assert.equal(scan.sessionPage?.hasMore, true);
    assert.equal(scan.sessionPage?.nextOffset, 1);
    assert.equal(scan.projects?.length, 1);
    assert.equal(scan.models?.[0].id, "opencode/free");
    assert.ok(scan.warnings.some(warning => warning.includes("归档")));
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_DATA_DIR;
    else process.env.OPENCODE_DATA_DIR = previous;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a missing CLI is reported with an install action, not a crash", async () => {
  const previous = process.env.OPENCODE_DATA_DIR;
  process.env.OPENCODE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-empty-"));
  try {
    const scan = await discoverOpencode({
      cliBin: path.join(process.env.OPENCODE_DATA_DIR, "definitely-missing-opencode.exe"),
      includeModels: false,
      runner: async () => outcome({ code: 1, stderr: "not found" })
    });
    assert.equal(scan.installed, false);
    assert.equal(scan.sessions?.length, 0);
    assert.ok(scan.warnings.some(warning => warning.includes("未找到 opencode")));
    assert.ok(scan.warnings.some(warning => warning.includes("provider 凭据")));
    assert.ok(scan.installCandidates?.some(candidate => candidate.url));
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_DATA_DIR;
    else process.env.OPENCODE_DATA_DIR = previous;
  }
});

test("a broken session read is reported as a warning, not as zero sessions", async () => {
  const previous = process.env.OPENCODE_DATA_DIR;
  process.env.OPENCODE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-opencode-broken-"));
  try {
    const scan = await discoverOpencode({
      cliBin: process.execPath,
      includeModels: false,
      runner: async input => input.args[0] === "--version" ? outcome({ stdout: "1.18.30" }) : outcome({ code: 1, stderr: "database is locked" })
    });
    assert.equal(scan.installed, true);
    assert.ok(scan.warnings.some(warning => warning.includes("读取会话失败")));
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_DATA_DIR;
    else process.env.OPENCODE_DATA_DIR = previous;
  }
});

test("actionable errors never leak internal wording as the only guidance", () => {
  assert.match(opencodeActionableError({ code: "OPENCODE_SESSION_NOT_FOUND" }), /重新选择会话/);
  assert.match(opencodeActionableError({ code: "OPENCODE_AUTH_REQUIRED" }), /auth login/);
  assert.match(opencodeActionableError({ code: "OPENCODE_CLI_MISSING" }), /CLI 路径/);
  assert.match(opencodeActionableError(new Error("raw")), /raw/);
});
