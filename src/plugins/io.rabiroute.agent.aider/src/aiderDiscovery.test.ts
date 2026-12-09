import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildAiderEnvironment,
  buildAiderProjects,
  collectWorkspaceDirs,
  findExecutableOnPath,
  findGitRoot,
  resolveAiderToolBinDir,
  resolveHistoryFacts,
  type AiderDiscoveryFacts,
  type AiderEnvironment
} from "./aiderDiscovery.js";

function tempRoot(t: { after(fn: () => void): void }, prefix = "rabi-aider-"): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

/** Path 1: nothing installed, no python, no credentials. */
test("未安装：结构完整、能力降级为 stub，且绝不伪造会话", () => {
  const environment = buildAiderEnvironment({ platform: "win32", homedir: "C:\\Users\\tester", env: {}, stateRoot: "C:\\state" });
  assert.equal(environment.cli.detected, false);
  assert.equal(environment.cli.bin, "");
  assert.equal(environment.cli.binSource, "none");
  assert.equal(environment.cli.launch.kind, "none");
  assert.equal(environment.capabilities.canDeliver, false);
  assert.equal(environment.capabilities.ready, false);
  assert.equal(environment.capabilities.hasSession, false);
  assert.equal(environment.capabilities.canListSessions, false);
  assert.equal(environment.capabilities.canCreateSession, false);
  assert.equal(environment.capabilities.canResumeSession, false);
  assert.equal(environment.capabilities.canListProjects, true);
  assert.equal(environment.capabilities.runtimeMaturity, "stub");
  assert.deepEqual(environment.projects, []);
  assert.ok(environment.warnings.some(warning => warning.includes("未发现 aider 可执行入口")));
  assert.ok(environment.warnings.some(warning => warning.includes("Aider 没有会话概念")));
  assert.ok(environment.warnings.some(warning => warning.includes("本适配器尚未在本机完成真实端到端烟测")));
  assert.equal(environment.downloadableCacheDir, path.join("C:\\Users\\tester", ".aider"));
});

/** Path 2: uv-tool launcher plus an environment key. */
test("已安装（uv tool 布局）+ 环境变量 key：experimental 且就绪", (t) => {
  const base = tempRoot(t);
  const toolBin = path.join(base, "bin");
  fs.mkdirSync(toolBin, { recursive: true });
  const launcher = path.join(toolBin, "aider.exe");
  fs.writeFileSync(launcher, "", "utf8");
  const environment = buildAiderEnvironment({
    platform: "win32",
    homedir: base,
    env: { DEEPSEEK_API_KEY: "sk-x" },
    stateRoot: path.join(base, "state"),
    routeModel: "deepseek/deepseek-chat",
    candidateBins: [{ path: launcher, source: "uv-tool-bin" }],
    cliVersion: "0.86.2",
    workspaces: []
  });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.bin, launcher);
  assert.equal(environment.cli.binSource, "uv-tool-bin");
  assert.equal(environment.cli.version, "0.86.2");
  assert.equal(environment.cli.versionSource, "command");
  assert.equal(environment.credentials.configured, true);
  assert.equal(environment.capabilities.canDeliver, true);
  assert.equal(environment.capabilities.ready, true);
  assert.equal(environment.capabilities.runtimeMaturity, "experimental");
});

/** Path 3: module installed in an interpreter but no launcher on PATH. */
test("只有 python -m aider：识别模块入口并说明启动方式", () => {
  const environment = buildAiderEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: { DEEPSEEK_API_KEY: "sk-x" },
    stateRoot: "C:\\state",
    routeModel: "deepseek/deepseek-chat",
    pythonPath: "C:\\Python312\\python.exe",
    pythonVersion: "0.86.2"
  });
  assert.equal(environment.cli.detected, true);
  assert.equal(environment.cli.binSource, "python-module");
  assert.equal(environment.cli.launch.kind, "python-module");
  assert.equal(environment.cli.bin, "C:\\Python312\\python.exe -m aider");
  assert.equal(environment.cli.versionSource, "python-metadata");
});

/** Path 4: launcher precedence. */
test("启动入口优先级：Route > AIDER_CLI_BIN > 安装目录 > PATH", (t) => {
  const base = tempRoot(t);
  const launcher = path.join(base, "aider.exe");
  fs.writeFileSync(launcher, "", "utf8");
  const route = buildAiderEnvironment({ platform: "win32", homedir: base, env: {}, stateRoot: base, routeBin: "D:\\tools\\aider.exe" });
  assert.equal(route.cli.binSource, "route");
  const fromEnv = buildAiderEnvironment({ platform: "win32", homedir: base, env: { AIDER_CLI_BIN: "E:\\bin\\aider.exe" }, stateRoot: base });
  assert.equal(fromEnv.cli.binSource, "env");
  const fromPath = buildAiderEnvironment({ platform: "win32", homedir: base, env: {}, stateRoot: base, pathBin: launcher });
  assert.equal(fromPath.cli.binSource, "path");
});

test("缺少模型或凭据时点名缺失的变量，并把交互风险写出来", () => {
  const environment = buildAiderEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: {},
    stateRoot: "C:\\state",
    routeModel: "openai/gpt-4o",
    pathBin: "C:\\tools\\aider.exe",
    cliVersion: "0.86.2"
  });
  assert.equal(environment.credentials.configured, false);
  assert.deepEqual(environment.credentials.missingKeys, ["OPENAI_API_KEY"]);
  assert.equal(environment.capabilities.ready, false);
  assert.equal(environment.capabilities.canDeliver, true);
  assert.ok(environment.warnings.some(warning => warning.includes("OPENAI_API_KEY")));
});

test("额外参数是坏 JSON 时不让能力标记为就绪", () => {
  const environment = buildAiderEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: { DEEPSEEK_API_KEY: "sk-x" },
    stateRoot: "C:\\state",
    routeModel: "deepseek/deepseek-chat",
    routeExtraArgs: "{not json}",
    pathBin: "C:\\tools\\aider.exe"
  });
  assert.match(environment.extraArgsError ?? "", /JSON 字符串数组/);
  assert.equal(environment.capabilities.ready, false);
  assert.equal(environment.capabilities.canDeliver, true);
});

test("项目聚合：以历史文件为证据，按最近使用排序，未使用的排在后面", () => {
  const projects = buildAiderProjects([
    { dir: "C:\\work\\unused", exists: true },
    { dir: "C:\\work\\older", exists: true, chatHistoryPath: "C:\\work\\older\\.aider.chat.history.md", updatedAt: "2026-12-01T00:00:00.000Z" },
    { dir: "C:\\work\\repo", exists: true, gitRoot: "C:\\work\\repo", chatHistoryPath: "C:\\work\\repo\\.aider.chat.history.md", inputHistoryPath: "C:\\work\\repo\\.aider.input.history", updatedAt: "2026-12-09T00:00:00.000Z" }
  ]);
  assert.deepEqual(projects.map(project => project.path), ["C:\\work\\repo", "C:\\work\\older", "C:\\work\\unused"]);
  assert.equal(projects[0]?.insideGitRepository, true);
  assert.equal(projects[0]?.label, "repo");
  assert.equal(projects[2]?.chatHistoryPath, undefined);
});

test("历史文件定位：git 仓库内默认落在 git 根，仓库外落在当前目录", (t) => {
  const base = tempRoot(t);
  const repo = path.join(base, "repo");
  const nested = path.join(repo, "pkg");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(path.join(repo, ".git"));
  assert.equal(findGitRoot(nested), repo);
  // No history yet: the directory is known but marked unused.
  const unused = resolveHistoryFacts(nested);
  assert.equal(unused.exists, true);
  assert.equal(unused.gitRoot, repo);
  assert.equal(unused.chatHistoryPath, undefined);

  fs.writeFileSync(path.join(repo, ".aider.chat.history.md"), "# aider chat started\n", "utf8");
  const used = resolveHistoryFacts(nested);
  assert.equal(used.chatHistoryPath, path.join(repo, ".aider.chat.history.md"));
  assert.ok(used.updatedAt);
  assert.equal(findGitRoot(path.join(base, "outside")), "");
});

test("PATH 扫描不启动进程，只认真实文件", (t) => {
  const base = tempRoot(t);
  const launcher = path.join(base, "aider.exe");
  fs.writeFileSync(launcher, "", "utf8");
  assert.equal(findExecutableOnPath(["aider"], { env: { Path: base }, platform: "win32" }), launcher);
  assert.equal(findExecutableOnPath(["aider"], { env: { PATH: base }, platform: "win32" }), launcher);
  assert.equal(findExecutableOnPath(["aider"], { env: { PATH: path.join(base, "missing") }, platform: "win32" }), "");
  assert.equal(findExecutableOnPath(["aider"], { env: { PATH: "" }, platform: "win32" }), "");
});

test("工具 bin 目录：UV_TOOL_BIN_DIR 覆盖，默认与 uv tool dir --bin 一致", () => {
  assert.equal(resolveAiderToolBinDir({ UV_TOOL_BIN_DIR: "D:\\uv-bin" }, "win32", "C:\\Users\\tester"), path.resolve("D:\\uv-bin"));
  assert.equal(resolveAiderToolBinDir({}, "win32", "C:\\Users\\tester"), path.join("C:\\Users\\tester", ".local", "bin"));
  assert.equal(resolveAiderToolBinDir({}, "linux", "/home/tester"), path.join("/home/tester", ".local", "bin"));
});

test("工作目录候选有界：只收存在的目录，并去重", (t) => {
  const base = tempRoot(t);
  const rootDir = path.join(base, "route");
  const sibling = path.join(base, "sibling");
  fs.mkdirSync(rootDir);
  fs.mkdirSync(sibling);
  const dirs = collectWorkspaceDirs(rootDir, [rootDir, sibling, "", path.join(base, "missing")], "win32");
  assert.deepEqual(dirs.sort(), [rootDir, sibling].sort());
});

test("状态版本未知时提示需要重新扫描，而不是假装版本可用", (): void => {
  const environment: AiderEnvironment = buildAiderEnvironment({
    platform: "win32",
    homedir: "C:\\Users\\tester",
    env: {},
    stateRoot: "C:\\state",
    pathBin: "C:\\tools\\aider.exe"
  });
  assert.equal(environment.cli.versionSource, "none");
  assert.ok(environment.warnings.some(warning => warning.includes("没有返回可用版本号")));
});

test("配置文件与 .env 只报告存在性", (t) => {
  const base = tempRoot(t);
  const confPath = path.join(base, ".aider.conf.yml");
  const envPath = path.join(base, ".env");
  fs.writeFileSync(confPath, "model: deepseek/deepseek-chat\napi-key:\n  - deepseek=sk-secret\n", "utf8");
  fs.writeFileSync(envPath, "ANTHROPIC_API_KEY=sk-other\n", "utf8");
  const facts: AiderDiscoveryFacts = {
    platform: "win32",
    homedir: base,
    env: {},
    stateRoot: base,
    confFiles: [{ path: confPath, text: fs.readFileSync(confPath, "utf8") }],
    envFiles: [{ path: envPath, text: fs.readFileSync(envPath, "utf8") }]
  };
  const environment = buildAiderEnvironment(facts);
  assert.deepEqual(environment.configFiles, [{ path: confPath, exists: true }]);
  assert.deepEqual(environment.envFiles, [{ path: envPath, exists: true }]);
  assert.equal(environment.model, "deepseek/deepseek-chat");
  assert.equal(environment.modelSource, "config");
  assert.equal(environment.credentials.configured, true);
  // .env hit belongs to anthropic, which does not cover the deepseek model; the
  // conf api-key entry does, so the source stays "config".
  assert.equal(environment.credentials.keySource, "config");
  assert.ok(!JSON.stringify(environment).includes("sk-secret"));
});
