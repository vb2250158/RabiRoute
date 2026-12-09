import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeQoderProjectKey,
  parseQoderAppStatus,
  parseQoderRouterRecord,
  probeQoderVariants,
  qoderSessionDisplayName,
  qoderVariantProfiles,
  readQoderProjectRootFromSegment,
  resolveQoderCli,
  resolveQoderHomeCandidates,
  scanQoderSessions,
  selectDeliveryVariant,
  type QoderDirectoryEntry,
  type QoderProbe,
  type QoderVariant,
  type QoderVariantProbe
} from "./qoderDiscovery.js";

const BASE_MTIME = Date.parse("2026-10-29T03:36:00.000Z");

function parentOf(value: string): string {
  const index = Math.max(value.lastIndexOf("\\"), value.lastIndexOf("/"));
  return index <= 0 ? value : value.slice(0, index);
}

function childName(value: string): string {
  const index = Math.max(value.lastIndexOf("\\"), value.lastIndexOf("/"));
  return index < 0 ? value : value.slice(index + 1);
}

function normalize(value: string): string {
  return value.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

type FakeNode =
  | { kind: "file"; path: string; content: string; mtimeMs: number }
  | { kind: "dir"; path: string };

/** A Windows-shaped tree so the probe can be exercised without touching a real Qoder install. */
class FakeFileSystem {
  private readonly nodes = new Map<string, FakeNode>();

  directory(target: string): this {
    this.ensureParents(target);
    this.nodes.set(normalize(target), { kind: "dir", path: target });
    return this;
  }

  file(target: string, content: string, mtimeMs = BASE_MTIME): this {
    this.ensureParents(parentOf(target));
    this.nodes.set(normalize(target), { kind: "file", path: target, content, mtimeMs });
    return this;
  }

  probe(overrides: Partial<QoderProbe> = {}): QoderProbe {
    return {
      platform: "win32",
      env: { USERPROFILE: "C:\\Users\\Fixture", ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\Fixture\\AppData\\Local", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      homeDirectory: "C:\\Users\\Fixture",
      listDirectory: target => this.list(target),
      readTextFile: (target, maxBytes) => {
        const node = this.nodes.get(normalize(target));
        if (!node || node.kind !== "file") return undefined;
        return node.content.slice(0, maxBytes);
      },
      fileExists: target => this.nodes.get(normalize(target))?.kind === "file",
      directoryExists: target => this.nodes.get(normalize(target))?.kind === "dir",
      processAlive: () => false,
      resolveCommand: () => undefined,
      ...overrides
    };
  }

  private list(target: string): readonly QoderDirectoryEntry[] | undefined {
    const key = normalize(target);
    const node = this.nodes.get(key);
    if (!node || node.kind !== "dir") return undefined;
    const entries: QoderDirectoryEntry[] = [];
    for (const [path, value] of this.nodes) {
      if (path === key || normalize(parentOf(value.path)) !== key) continue;
      entries.push({
        name: childName(value.path),
        isDirectory: value.kind === "dir",
        size: value.kind === "file" ? value.content.length : 0,
        mtimeMs: value.kind === "file" ? value.mtimeMs : BASE_MTIME
      });
    }
    return entries;
  }

  private ensureParents(target: string): void {
    let current = parentOf(target);
    while (current && current !== parentOf(current)) {
      const key = normalize(current);
      const existing = this.nodes.get(key);
      this.nodes.set(key, { kind: "dir", path: existing?.path ?? current });
      current = parentOf(current);
    }
  }
}

function statusFile(product: string, name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ logged_in: true, name, version: "0.4.3", product, snapshot_at: "2026-10-29T03:36:00.020Z", ...extra });
}

function segmentLine(projectRoot: string): string {
  return `${JSON.stringify({
    ts: "2026-10-29T11:36:06.201+08:00",
    seq: 7,
    level: "info",
    type: "session.config.loaded",
    data: { project_root: projectRoot, target_dir: projectRoot, model: "qfmodel", permission_mode: "yolo" }
  })}\n`;
}

const GLOBAL_HOME = "C:\\Users\\Fixture\\.qoder";
const CN_HOME = "C:\\Users\\Fixture\\.qoder-cn";

function installGlobal(tree: FakeFileSystem, options: Readonly<{ cli?: boolean; ide?: boolean }> = {}): FakeFileSystem {
  tree.directory(GLOBAL_HOME);
  tree.file(`${GLOBAL_HOME}\\.qoder-app-status.json`, statusFile("qoder", "示例账号A", { email: "fixture@example.com" }));
  tree.file(`${GLOBAL_HOME}\\entry\\qoder.cmd`, "@echo off\r\n");
  tree.directory(`${GLOBAL_HOME}\\logs\\sessions\\C--Users-Fixture-repo\\11111111-2222-3333-4444-555555555555\\segments`);
  tree.file(
    `${GLOBAL_HOME}\\logs\\sessions\\C--Users-Fixture-repo\\11111111-2222-3333-4444-555555555555\\segments\\run-global.jsonl`,
    segmentLine("C:\\Users\\Fixture\\repo"),
    BASE_MTIME + 60_000
  );
  if (options.cli) tree.file(`${GLOBAL_HOME}\\bin\\qodercli\\qodercli.exe`, "fixture");
  if (options.ide !== false) tree.file("C:\\Program Files\\Qoder\\Qoder.exe", "fixture");
  return tree;
}

function installCn(tree: FakeFileSystem, options: Readonly<{ cli?: boolean; ide?: boolean }> = {}): FakeFileSystem {
  tree.directory(CN_HOME);
  tree.file(`${CN_HOME}\\.qoder-app-status.json`, statusFile("qodercn", "示例账号B"));
  tree.file(`${CN_HOME}\\entry\\qodercn.cmd`, "@echo off\r\n");
  tree.directory(`${CN_HOME}\\logs\\sessions\\C--Users-Fixture-cn-repo\\aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\\segments`);
  tree.file(
    `${CN_HOME}\\logs\\sessions\\C--Users-Fixture-cn-repo\\aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\\segments\\run-cn.jsonl`,
    segmentLine("C:\\Users\\Fixture\\cn-repo"),
    BASE_MTIME + 120_000
  );
  if (options.cli) tree.file(`${CN_HOME}\\bin\\qoderclicn\\qoderclicn.exe`, "fixture");
  if (options.ide !== false) tree.file("C:\\Users\\Fixture\\AppData\\Local\\Programs\\Qoder CN\\Qoder CN.exe", "fixture");
  return tree;
}

function variantOf(probes: readonly QoderVariantProbe[], variant: QoderVariant): QoderVariantProbe {
  return probes.find(probe => probe.variant === variant)!;
}

test("only the global distribution is installed", () => {
  const tree = installGlobal(new FakeFileSystem(), { cli: true });
  const probes = probeQoderVariants({ probe: tree.probe(), selection: "auto" });
  const global = variantOf(probes, "global");
  const cn = variantOf(probes, "cn");

  assert.equal(global.homeExists, true);
  assert.equal(global.loggedIn, true);
  assert.equal(global.accountName, "示例账号A");
  assert.equal(global.cli?.path, `${GLOBAL_HOME}\\bin\\qodercli\\qodercli.exe`);
  assert.equal(global.cli?.source, "home");
  assert.equal(global.dispatcher, `${GLOBAL_HOME}\\entry\\qoder.cmd`);
  assert.equal(global.sessions.length, 1);
  assert.equal(global.sessions[0]?.projectPath, "C:\\Users\\Fixture\\repo");
  assert.equal(global.sessions[0]?.variant, "global");

  assert.equal(cn.homeExists, false);
  assert.equal(cn.loggedIn, false);
  assert.equal(cn.cli, undefined);
  assert.ok(cn.warnings.some(warning => warning.includes("用户数据目录不存在")));

  const delivery = selectDeliveryVariant(probes, "auto");
  assert.equal(delivery?.variant, "global");
});

test("only the China distribution is installed", () => {
  const tree = installCn(new FakeFileSystem(), { cli: true });
  const probes = probeQoderVariants({ probe: tree.probe(), selection: "auto" });
  const global = variantOf(probes, "global");
  const cn = variantOf(probes, "cn");

  assert.equal(global.homeExists, false);
  assert.equal(global.loggedIn, false);

  assert.equal(cn.homeExists, true);
  assert.equal(cn.loggedIn, true);
  assert.equal(cn.accountName, "示例账号B");
  assert.equal(cn.product, "qodercn");
  assert.equal(cn.cli?.path, `${CN_HOME}\\bin\\qoderclicn\\qoderclicn.exe`);
  assert.equal(cn.sessions.length, 1);
  assert.equal(cn.sessions[0]?.variant, "cn");

  const delivery = selectDeliveryVariant(probes, "auto");
  assert.equal(delivery?.variant, "cn");
});

test("both distributions stay separately labelled", () => {
  const tree = installCn(installGlobal(new FakeFileSystem(), { cli: true }), { cli: true });
  const probes = probeQoderVariants({ probe: tree.probe(), selection: "auto" });
  const global = variantOf(probes, "global");
  const cn = variantOf(probes, "cn");

  assert.equal(global.loggedIn, true);
  assert.equal(cn.loggedIn, true);
  assert.deepEqual(
    probes.flatMap(probe => probe.sessions.map(session => session.variant)).sort(),
    ["cn", "global"]
  );
  // Each session keeps the home that produced it, so a merged list never hides its origin.
  assert.equal(global.sessions[0]?.home, GLOBAL_HOME);
  assert.equal(cn.sessions[0]?.home, CN_HOME);
  assert.equal(variantOf(probes, "global").documentationUrl, "https://qoder.com");
  assert.equal(variantOf(probes, "cn").documentationUrl, "https://qoder.cn");
});

test("neither distribution installed yields an actionable absence", () => {
  const probes = probeQoderVariants({ probe: new FakeFileSystem().probe(), selection: "auto" });
  assert.equal(probes.length, 2);
  for (const probe of probes) {
    assert.equal(probe.homeExists, false);
    assert.equal(probe.loggedIn, false);
    assert.equal(probe.cli, undefined);
    assert.equal(probe.ide, undefined);
    assert.equal(probe.sessions.length, 0);
    assert.ok(probe.warnings.some(warning => warning.includes("用户数据目录不存在")));
    assert.ok(probe.warnings.some(warning => warning.includes("未发现 IDE 与 CLI")));
  }
  assert.equal(selectDeliveryVariant(probes, "auto"), probes.find(probe => probe.homeExists) ?? probes[0]);
});

test("a distribution with only the IDE reports the missing CLI", () => {
  const tree = installGlobal(new FakeFileSystem());
  const probes = probeQoderVariants({ probe: tree.probe(), selection: "auto" });
  const global = variantOf(probes, "global");
  assert.equal(global.ide?.path, "C:\\Program Files\\Qoder\\Qoder.exe");
  assert.equal(global.cli, undefined);
  assert.ok(global.warnings.some(warning => warning.includes("已安装 IDE")));
  assert.ok(global.warnings.some(warning => warning.includes("未找到命令行 qodercli")));
});

test("explicit selection probes one distribution only", () => {
  const tree = installCn(installGlobal(new FakeFileSystem()), { cli: true });
  assert.deepEqual(probeQoderVariants({ probe: tree.probe(), selection: "cn" }).map(probe => probe.variant), ["cn"]);
  assert.deepEqual(probeQoderVariants({ probe: tree.probe(), selection: "global" }).map(probe => probe.variant), ["global"]);
});

test("home candidates follow configured, environment, default precedence", () => {
  const tree = installGlobal(new FakeFileSystem());
  const probe = tree.probe({ env: { ...tree.probe().env, QODER_HOME: "D:\\QoderHome" } });
  const candidates = resolveQoderHomeCandidates({ probe, selection: "global", configuredHome: "E:\\Explicit" });
  assert.deepEqual(candidates.map(item => [item.home, item.source]), [
    ["E:\\Explicit", "configured"],
    ["D:\\QoderHome", "environment"],
    [GLOBAL_HOME, "default"]
  ]);
});

test("CLI resolution prefers environment, then PATH, then the per-user bin", () => {
  const tree = new FakeFileSystem()
    .file("C:\\custom\\qodercli.exe", "fixture")
    .file("C:\\Users\\Fixture\\.qoder\\bin\\qodercli\\qodercli.exe", "fixture");
  const base = tree.probe();

  assert.equal(resolveQoderCli(base, "global", GLOBAL_HOME, "C:\\custom\\qodercli.exe")?.source, "environment");
  assert.equal(resolveQoderCli({ ...base, env: { ...base.env, QODER_CLI_BIN: "C:\\custom\\qodercli.exe" } }, "global", GLOBAL_HOME)?.path, "C:\\custom\\qodercli.exe");
  assert.equal(resolveQoderCli({ ...base, resolveCommand: () => "C:\\custom\\qodercli.exe" }, "global", GLOBAL_HOME)?.source, "path");
  assert.equal(resolveQoderCli(base, "global", GLOBAL_HOME)?.source, "home");
  assert.equal(resolveQoderCli(base, "cn", CN_HOME), undefined);
});

test("a missing session log falls back to the decoded directory name and says so", () => {
  const tree = new FakeFileSystem();
  tree.directory(`C:\\Users\\Fixture\\.qoder\\logs\\sessions\\C--Users-Fixture-no-log\\99999999-0000-0000-0000-000000000000\\segments`);
  tree.file(
    `C:\\Users\\Fixture\\.qoder\\logs\\sessions\\C--Users-Fixture-no-log\\99999999-0000-0000-0000-000000000000\\segments\\run.jsonl`,
    "{\"type\":\"cli.route.entered\"}\n"
  );
  const scan = scanQoderSessions(tree.probe(), "global", GLOBAL_HOME);
  assert.equal(scan.sessions.length, 1);
  assert.equal(scan.sessions[0]?.projectPath, "C:\\Users\\Fixture\\no\\log");
  assert.equal(scan.sessions[0]?.projectPathSource, "directory-name");
  assert.ok(scan.warnings.some(warning => warning.includes("由目录名推断")));
});

test("sessions without a segment file are not invented", () => {
  const tree = new FakeFileSystem();
  tree.directory(`C:\\Users\\Fixture\\.qoder\\logs\\sessions\\C--Users-Fixture-emptydir\\session-without-segments`);
  const scan = scanQoderSessions(tree.probe(), "global", GLOBAL_HOME);
  assert.equal(scan.sessions.length, 0);
});

test("project candidates come from both the session log and projects/", () => {
  const tree = installGlobal(new FakeFileSystem());
  tree.directory(`${GLOBAL_HOME}\\projects\\C--Users-Fixture-other`);
  tree.directory(`${GLOBAL_HOME}\\projects\\C--Users-Fixture-other\\memory`);
  const scan = scanQoderSessions(tree.probe(), "global", GLOBAL_HOME);
  const paths = scan.projects.map(project => project.path).sort();
  assert.deepEqual(paths, ["C:\\Users\\Fixture\\other", "C:\\Users\\Fixture\\repo"]);
  const decoded = scan.projects.find(project => project.path === "C:\\Users\\Fixture\\other");
  assert.equal(decoded?.pathSource, "directory-name");
  assert.equal(decoded?.variant, "global");
});

test("project keys decode known shapes and stay undecoded when ambiguous", () => {
  assert.equal(decodeQoderProjectKey("C--Users-example"), "C:\\Users\\example");
  assert.equal(decodeQoderProjectKey("C--Users-example-Documents-Qoder-2026-09-23-dbfee01a"), "C:\\Users\\example\\Documents\\Qoder\\2026\\09\\23\\dbfee01a");
  assert.equal(decodeQoderProjectKey("--server-share-team-project"), "\\\\server\\share\\team\\project");
  assert.equal(decodeQoderProjectKey("relative-path"), undefined);
  assert.equal(decodeQoderProjectKey("   "), undefined);
});

test("app status parsing never surfaces the recorded address", () => {
  const status = parseQoderAppStatus(statusFile("qoder", "示例账号A", { email: "fixture@example.com" }));
  assert.equal(status?.loggedIn, true);
  assert.equal(status?.name, "示例账号A");
  assert.equal(status?.hasEmail, true);
  assert.equal(Object.values(status ?? {}).some(value => value === "fixture@example.com"), false);
  assert.deepEqual(parseQoderAppStatus("{not json"), undefined);
  assert.deepEqual(parseQoderAppStatus(""), undefined);
  assert.deepEqual(parseQoderAppStatus("[1,2]"), undefined);
});

test("a mismatched product is reported instead of trusted", () => {
  const tree = new FakeFileSystem();
  tree.directory(GLOBAL_HOME);
  // A China snapshot inside the global home means the directory was copied or a variant changed.
  tree.file(`${GLOBAL_HOME}\\.qoder-app-status.json`, statusFile("qodercn", "示例账号B"));
  const global = variantOf(probeQoderVariants({ probe: tree.probe(), selection: "global" }), "global");
  assert.ok(global.warnings.some(warning => warning.includes("product 为 qodercn")));
});

test("router records are accepted only when they carry an address or a pid", () => {
  assert.deepEqual(parseQoderRouterRecord(JSON.stringify({ schemaVersion: 2, pid: 123492, baseUrl: "http://127.0.0.1:3514", startedAt: 1793244959492 })),
    { pid: 123492, baseUrl: "http://127.0.0.1:3514", startedAt: 1793244959492 });
  assert.deepEqual(parseQoderRouterRecord(JSON.stringify({ schemaVersion: 2 })), undefined);
  assert.deepEqual(parseQoderRouterRecord("nonsense"), undefined);
  assert.equal(parseQoderRouterRecord(JSON.stringify({ pid: -1 })), undefined);
});

test("project root is read from the first session.config.loaded line only", () => {
  const text = `{"type":"other","data":{"project_root":"C:\\\\wrong"}}\n${segmentLine("C:\\right")}`;
  assert.equal(readQoderProjectRootFromSegment(text), "C:\\right");
  assert.equal(readQoderProjectRootFromSegment(undefined), undefined);
  assert.equal(readQoderProjectRootFromSegment("\n\n"), undefined);
});

test("display names stay readable without an official Qoder title", () => {
  assert.equal(qoderSessionDisplayName("C:\\Users\\Fixture\\repo", "11111111-2222-3333-4444-555555555555"), "repo · 11111111");
  assert.equal(qoderSessionDisplayName(undefined, "11111111-2222-3333-4444-555555555555"), "11111111");
});

test("variant profiles keep both command names and entries distinct", () => {
  assert.equal(qoderVariantProfiles.global.cliCommand, "qodercli");
  assert.equal(qoderVariantProfiles.cn.cliCommand, "qoderclicn");
  assert.equal(qoderVariantProfiles.global.cliEnvironmentVariable, "QODER_CLI_BIN");
  assert.equal(qoderVariantProfiles.cn.cliEnvironmentVariable, "QODERCN_CLI_BIN");
  assert.deepEqual(qoderVariantProfiles.cn.dispatcherRelativePath, ["entry", "qodercn.cmd"]);
});

test("session scan truncates to the requested limit and reports it", () => {
  const tree = installGlobal(new FakeFileSystem());
  const scan = scanQoderSessions(tree.probe(), "global", GLOBAL_HOME, { limit: 1 });
  assert.equal(scan.sessions.length, 1);
  assert.equal(scan.truncated, false);

  tree.directory(`${GLOBAL_HOME}\\logs\\sessions\\C--Users-Fixture-repo\\22222222-2222-3333-4444-555555555555\\segments`);
  tree.file(
    `${GLOBAL_HOME}\\logs\\sessions\\C--Users-Fixture-repo\\22222222-2222-3333-4444-555555555555\\segments\\run2.jsonl`,
    segmentLine("C:\\Users\\Fixture\\repo"),
    BASE_MTIME + 10 * 60_000
  );
  const limited = scanQoderSessions(tree.probe(), "global", GLOBAL_HOME, { limit: 1 });
  assert.equal(limited.sessions.length, 1);
  assert.equal(limited.truncated, true);
  assert.ok(limited.warnings.some(warning => warning.includes("只返回最近 1 个")));
});
