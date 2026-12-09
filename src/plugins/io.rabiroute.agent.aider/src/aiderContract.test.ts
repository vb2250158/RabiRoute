import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAiderFailure,
  detectAiderCredentials,
  buildAiderArgs,
  parseAiderGitMode,
  parseAiderExtraArgs,
  parseAiderVersion,
  readAiderConfProviders,
  readAiderConfScalar,
  readEnvAssignmentNames,
  redactAiderArgs,
  resolveAiderModel,
  stripAnsi
} from "./aiderContract.js";

test("git 模式解析：未知值回退 auto，显式值原样保留", () => {
  assert.equal(parseAiderGitMode(undefined), "auto");
  assert.equal(parseAiderGitMode(""), "auto");
  assert.equal(parseAiderGitMode("AUTO"), "auto");
  assert.equal(parseAiderGitMode("git"), "git");
  assert.equal(parseAiderGitMode("Force-Git"), "git");
  assert.equal(parseAiderGitMode("no-git"), "no-git");
  assert.equal(parseAiderGitMode("none"), "no-git");
  assert.equal(parseAiderGitMode("乱七八糟"), "auto");
});

test("额外参数只接受 JSON 字符串数组，坏值给出可行动错误", () => {
  assert.deepEqual(parseAiderExtraArgs(undefined), []);
  assert.deepEqual(parseAiderExtraArgs("   "), []);
  assert.deepEqual(parseAiderExtraArgs('["--no-stream","--verbose"]'), ["--no-stream", "--verbose"]);
  assert.throws(() => parseAiderExtraArgs("{not json}"), /JSON 字符串数组/);
  assert.throws(() => parseAiderExtraArgs('"just-a-string"'), /JSON 字符串数组/);
  assert.throws(() => parseAiderExtraArgs('[1,2]'), /JSON 字符串数组/);
});

test("配置解析：只读顶层标量，忽略 api-key 块里的同名键", () => {
  const conf = ["model: deepseek/deepseek-chat", "api-key:", "  - model=not-a-model", "stream: false"].join("\n");
  assert.equal(readAiderConfScalar(conf, "model"), "deepseek/deepseek-chat");
  assert.equal(readAiderConfScalar(conf, "stream"), "false");
  assert.equal(readAiderConfScalar("model: 'gpt-4o'", "model"), "gpt-4o");
  assert.equal(readAiderConfScalar("model: \"gpt-4o\"  # comment", "model"), "gpt-4o");
  assert.equal(readAiderConfScalar("", "model"), "");
});

test("配置文件里的 api-key 两种写法都只报告提供商名", () => {
  assert.deepEqual(readAiderConfProviders(["model: x", "api-key:", "  - deepseek=sk-secret"].join("\n")), ["deepseek"]);
  assert.deepEqual(readAiderConfProviders("model: gpt-4o\nopenai-api-key: sk-secret\n"), ["openai"]);
  assert.deepEqual(readAiderConfProviders(""), []);
  // Values are never echoed: only provider ids leave this function.
  assert.ok(!readAiderConfProviders("api-key:\n  - openai=sk-secret\n").join(" ").includes("sk-secret"));
});

test(".env 只读取变量名，不读取变量值", () => {
  assert.deepEqual(readEnvAssignmentNames("OPENAI_API_KEY=sk-1\nexport DEEPSEEK_API_KEY = sk-2\n# comment\n").sort(), ["DEEPSEEK_API_KEY", "OPENAI_API_KEY"]);
  assert.deepEqual(readEnvAssignmentNames(""), []);
});

test("模型优先级：Route > AIDER_MODEL > 配置文件 > 未解析", () => {
  assert.deepEqual(resolveAiderModel({ routeModel: "route/model", env: { AIDER_MODEL: "env/model" }, confText: "model: conf/model" }), { model: "route/model", source: "route" });
  assert.deepEqual(resolveAiderModel({ env: { AIDER_MODEL: "env/model" }, confText: "model: conf/model" }), { model: "env/model", source: "env" });
  assert.deepEqual(resolveAiderModel({ confText: "model: conf/model" }), { model: "conf/model", source: "config" });
  assert.deepEqual(resolveAiderModel({}), { model: "", source: "none" });
});

test("凭据检测：环境变量命中即配置就绪", () => {
  const facts = detectAiderCredentials({ env: { DEEPSEEK_API_KEY: "sk-x" }, model: "deepseek/deepseek-chat", modelSource: "route" });
  assert.equal(facts.configured, true);
  assert.equal(facts.provider, "deepseek");
  assert.equal(facts.providerEnvKey, "DEEPSEEK_API_KEY");
  assert.equal(facts.keySource, "env");
  assert.deepEqual(facts.missingKeys, []);
  assert.equal(facts.interactiveRisk, false);
});

test("凭据检测：缺 key 时点名变量并标记交互风险，绝不假装可用", () => {
  const facts = detectAiderCredentials({ env: {}, model: "openai/gpt-4o", modelSource: "route" });
  assert.equal(facts.configured, false);
  assert.equal(facts.providerEnvKey, "OPENAI_API_KEY");
  assert.deepEqual(facts.missingKeys, ["OPENAI_API_KEY"]);
  assert.equal(facts.interactiveRisk, true);
  assert.match(facts.message, /OPENAI_API_KEY/);
});

test("凭据检测：没有模型也没有 key 时说明会进入 OpenRouter OAuth 路径", () => {
  const facts = detectAiderCredentials({ env: {}, model: "", modelSource: "none" });
  assert.equal(facts.configured, false);
  assert.equal(facts.interactiveRisk, true);
  assert.match(facts.message, /OpenRouter OAuth/);
});

test("凭据检测：配置文件与 .env 命中也算就绪，但来源可区分", () => {
  const fromConf = detectAiderCredentials({
    env: {},
    model: "gpt-4o",
    modelSource: "route",
    confText: "api-key:\n  - openai=sk-secret\n"
  });
  assert.equal(fromConf.configured, true);
  assert.equal(fromConf.keySource, "config");
  assert.deepEqual(fromConf.detectedProviders, ["openai"]);

  const fromEnvFile = detectAiderCredentials({
    env: {},
    model: "gpt-4o",
    modelSource: "route",
    envFileTexts: ["OPENAI_API_KEY=sk-secret\n"]
  });
  assert.equal(fromEnvFile.configured, true);
  assert.equal(fromEnvFile.keySource, "env-file");
});

test("凭据检测：本地推理端点不需要托管方 key", () => {
  const facts = detectAiderCredentials({ env: {}, model: "ollama/qwen2.5-coder:7b", modelSource: "route" });
  assert.equal(facts.configured, true);
  assert.equal(facts.provider, "local");
  assert.equal(facts.keySource, "local-endpoint");
  assert.deepEqual(facts.missingKeys, []);
  assert.equal(facts.interactiveRisk, false);
});

test("凭据检测：显式 --api-key/--set-env 额外参数被承认为配置来源", () => {
  const facts = detectAiderCredentials({
    env: {},
    model: "some-custom-model",
    modelSource: "route",
    extraArgs: ["--api-key", "custom=sk-x"]
  });
  assert.equal(facts.configured, true);
  assert.equal(facts.keySource, "inline-args");
});

test("投递参数：消息只走 --message-file，无人值守标志固定出现", () => {
  const args = buildAiderArgs({ promptPath: "C:\\data\\aider-prompts\\1.md", model: "deepseek/deepseek-chat", gitMode: "auto", insideGitRepository: false });
  assert.deepEqual(args, [
    "--no-check-update",
    "--yes-always",
    "--no-auto-commits",
    "--model",
    "deepseek/deepseek-chat",
    "--no-git",
    "--message-file",
    "C:\\data\\aider-prompts\\1.md"
  ]);
  assert.equal(args.at(-2), "--message-file");
  assert.ok(!args.join(" ").includes("\n"));
});

test("投递参数：git 行为按模式与工作目录决定", () => {
  const base = { promptPath: "/data/prompt.md", model: "deepseek/deepseek-chat" } as const;
  assert.ok(!buildAiderArgs({ ...base, gitMode: "auto", insideGitRepository: true }).includes("--no-git"));
  assert.ok(buildAiderArgs({ ...base, gitMode: "auto", insideGitRepository: false }).includes("--no-git"));
  assert.ok(!buildAiderArgs({ ...base, gitMode: "git", insideGitRepository: false }).includes("--no-git"));
  assert.ok(buildAiderArgs({ ...base, gitMode: "no-git", insideGitRepository: true }).includes("--no-git"));
  // An omitted mode is auto, which is the safe default.
  assert.ok(buildAiderArgs(base).includes("--no-git"));
});

test("投递参数：额外参数在 --message-file 之前，不能吞掉提示词路径", () => {
  const args = buildAiderArgs({ promptPath: "/data/prompt.md", model: "m", gitMode: "auto", insideGitRepository: true, extraArgs: ["--no-stream"] });
  assert.deepEqual(args.slice(-3), ["--no-stream", "--message-file", "/data/prompt.md"]);
});

test("失败分类：超时、未安装、参数、配置、git、凭据、限流、网络分别可行动", () => {
  assert.equal(classifyAiderFailure({ timedOut: true, exitCode: null })?.class, "timeout");
  assert.equal(classifyAiderFailure({ exitCode: 0, stderr: "" }), undefined);
  assert.equal(classifyAiderFailure({ exitCode: 1, stderr: "/usr/bin/env: No module named 'aider'" })?.class, "not-installed");
  assert.match(classifyAiderFailure({ exitCode: 1, stderr: "usage: aider", spawnFailed: "spawn aider ENOENT" })?.repair ?? "", /aider-install/);
  assert.equal(classifyAiderFailure({ exitCode: 2, stderr: "aider: error: unrecognized arguments: --yes-always" })?.class, "args");
  assert.equal(classifyAiderFailure({ exitCode: 1, stderr: "Error loading aider model settings: bad yaml" })?.class, "config");
  assert.equal(classifyAiderFailure({ exitCode: 1, stderr: "Unable to create git repo in C:\\x" })?.class, "git");
  assert.equal(classifyAiderFailure({ exitCode: 1, stderr: "Missing API key for provider" })?.class, "credentials");
  assert.equal(classifyAiderFailure({ exitCode: 1, stderr: "litellm.RateLimitError: rate limited" })?.class, "provider");
  assert.equal(classifyAiderFailure({ exitCode: 1, stderr: "APIConnectionError: Connection error." })?.class, "network");
  assert.equal(classifyAiderFailure({ exitCode: 1, stdout: "Traceback ...\nEverything else fine" })?.class, "turn");
  assert.equal(classifyAiderFailure({ exitCode: null, stderr: "", signal: "SIGTERM" })?.class, "cancelled");
});

test("失败分类：工作目录缺失优先于通用 turn 兜底", () => {
  const failure = classifyAiderFailure({ exitCode: 1, stderr: "some unrelated output", workspaceExists: false });
  assert.equal(failure?.class, "workspace");
  assert.match(failure?.repair ?? "", /工作目录/);
});

test("版本与 ANSI 处理", () => {
  assert.equal(parseAiderVersion("aider 0.86.2"), "0.86.2");
  assert.equal(parseAiderVersion("\u001b[32maider 0.86.2\u001b[0m\n"), "0.86.2");
  assert.equal(parseAiderVersion(""), "");
  assert.equal(stripAnsi("\u001b[31mred\u001b[0m"), "red");
});

test("回执参数脱敏：密钥值被掩码，提供商名与结构保留", () => {
  assert.deepEqual(
    redactAiderArgs(["--model", "m", "--api-key", "deepseek=sk-secret", "--message-file", "p.md"]),
    ["--model", "m", "--api-key", "deepseek=***", "--message-file", "p.md"]
  );
  assert.deepEqual(redactAiderArgs(["--openai-api-key", "sk-secret"]), ["--openai-api-key", "***"]);
  assert.ok(!redactAiderArgs(["--set-env", "OPENAI_API_KEY=sk-secret"]).join(" ").includes("sk-secret"));
  assert.deepEqual(redactAiderArgs(["--no-stream"]), ["--no-stream"]);
});

test("回执参数脱敏：--api-key 在末尾时不会越界", () => {
  assert.deepEqual(redactAiderArgs(["--api-key"]), ["--api-key"]);
});
