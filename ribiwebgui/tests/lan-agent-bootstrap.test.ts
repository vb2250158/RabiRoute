import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { buildLanAgentBootstrapPrompt } from "../src/lanAgentBootstrap";
import { peerManagerPath } from "../src/peerManagerTarget";
import { useI18n } from "../src/i18n/index";

const pageBindings = {
  computed: (read: () => unknown) => ({ get value() { return read(); } }),
  watch: () => {}, onBeforeUnmount: () => {},
  useRoute: () => ({ query: {} }), useRouter: () => ({ replace: () => {} }), peerManagerPath, useI18n
};

test("a known Manager selects a distinct node directory while retaining its existing enrollment", () => {
  const base = { managerUrl: "https://manager.test", token: "fixture-only", publicKeySha256: "a".repeat(64), platform: "windows" as const };
  const first = buildLanAgentBootstrapPrompt({ ...base, managerGuid: "fixture-host-a" });
  const second = buildLanAgentBootstrapPrompt({ ...base, managerGuid: "fixture-host-b" });
  assert.match(first, /instances\/fixture-host-a\/config\.json/);
  assert.match(second, /instances\/fixture-host-b\/config\.json/);
  assert.doesNotMatch(second, /fixture-host-a/);
  assert.match(second, /匹配本主机 guid 的现有配置留在原路径/);
});

test("LAN bootstrap includes the selected Mac platform, trust pin and explicit per-request targets", () => {
  const prompt = buildLanAgentBootstrapPrompt({ managerUrl: "http://192.168.1.20:23456/#/lan-agents", token: "fixture-only", publicKeySha256: "a".repeat(64), platform: "macos" });
  assert.match(prompt, /http:\/\/192\.168\.1\.20:23456\/api\/lan-agent\/releases\/manifest/);
  assert.match(prompt, /LaunchAgent.*launchd/);
  assert.match(prompt, /zsh\/bash/);
  assert.match(prompt, /Library\/Application Support\/RabiAgent/);
  assert.doesNotMatch(prompt, /%LOCALAPPDATA%|RABI_AGENT_TYPE=|RABI_AGENT_DSH_SESSION_ID=/);
  assert.match(prompt, /SPKI DER/);
  assert.match(prompt, /不等待它退出/);
  assert.doesNotMatch(prompt, /1728|8790|RABI_LAN_LINK_TOKEN|\/api\/lan-agent\/nodes/);
  assert.match(prompt, /RABI_AGENT_BOOTSTRAP_TICKET/);
  assert.match(prompt, /一次性接入票据/);
  assert.match(prompt, /nodeCredential/);
  assert.match(prompt, /30 分钟内有效，只能成功兑换一次/);
  assert.match(prompt, /成功兑换后立即失效/);
  assert.match(prompt, /保留原身份并用本提示词中的有效新票据完成重新接入/);
  assert.match(prompt, /普通已鉴权 Agent 同样可以查询计划、近期与沉淀记忆、Skill/);
  assert.match(prompt, /不要求它是主控 Agent/);
  assert.match(prompt, /明确指定 AgentType 和完整 Id/);
  assert.doesNotMatch(prompt, /允许使用 Manager API 与 skills|新接入默认没有此授权|等待管理员允许/);
  assert.match(prompt, /无需用户手填 WebGUI 密钥/);
  assert.match(prompt, /不重复兑换/);
  assert.match(prompt, /旧凭据被拒绝/);
  assert.match(prompt, /无需额外授权或主控 Agent 确认/);
  assert.match(prompt, /兑换响应丢失时自动/);
  assert.match(prompt, /不要求用户到 Manager 手工核对票据/);
  assert.match(prompt, /\/api\/lan-agent\/self/);
  assert.match(prompt, /--api METHOD/);
  assert.match(prompt, /\/api\/lan-agent\/resources/);
  assert.match(prompt, /docs\/rabi-agent-interfaces.md/);
});

test("every platform enrolls only the computer client without an installer Agent binding", () => {
  for (const platform of ["windows", "macos", "linux"] as const) {
  const prompt=buildLanAgentBootstrapPrompt({managerUrl:"http://192.168.1.20:23456",token:"fixture-only",publicKeySha256:"a".repeat(64),platform});
  assert.match(prompt,/新配置保持 agents: \[\]/);assert.match(prompt,/不要求安装或启动 Codex\/DSH/);
  assert.match(prompt,/不依赖一个“主控 Agent”/);assert.doesNotMatch(prompt,/Codex 必须使用已打开|数据、记忆、Skill 与流程由主控/);
  }
});

test("existing installations are inspected before download and retain their identity across repair", () => {
  for (const platform of ["windows", "macos", "linux"] as const) {
    const prompt = buildLanAgentBootstrapPrompt({ managerUrl: "https://manager.test", token: "fixture-only", publicKeySha256: "a".repeat(64), platform });
    assert.ok(prompt.indexOf("先盘点已有状态") < prompt.indexOf("/api/lan-agent/releases/manifest"));
    assert.match(prompt, /配置有效且运行版本、内容和能力均符合当前发布时直接复用/);
    assert.match(prompt, /已安装但离线时用原启动器恢复连接/);
    assert.match(prompt, /磁盘已更新而进程仍旧/);
    assert.match(prompt, /网络超时、服务异常或 connected=false 不等于凭据失效/);
    assert.match(prompt, /所有启动都明确 --config <同一私有配置绝对路径>/);
    assert.match(prompt, /多个配置或目标 Manager 身份不符时停止该实例的写入/);
    if (platform === "windows") {
      assert.ok(prompt.includes("%LOCALAPPDATA%/RabiRoute/Cache/Nodes/<节点ID的SHA256>/Workspace"));
      assert.doesNotMatch(prompt, /RABI_AGENT_(DEFAULT_CWD|ALLOWED_CWDS)|workspace、允许目录/);
    } else {
      assert.match(prompt, /nodeId、nodeCredential、执行程序设置、workspace、允许目录、autoUpdate 和用户禁用项/);
      assert.match(prompt, /RABI_AGENT_DEFAULT_CWD、RABI_AGENT_ALLOWED_CWDS/);
    }
    assert.match(prompt, /release-identity\.json/);
    assert.match(prompt, /不能因版本号相同跳过内容核验/);
    assert.match(prompt, /只下载新版或重跑旧 bootstrap 不会替换有效的旧指针/);
  }
});

test("replacement verifies the running connector before retiring old entrypoints or resuming work", () => {
  const prompt = buildLanAgentBootstrapPrompt({ managerUrl: "https://manager.test", token: "fixture-only", publicKeySha256: "a".repeat(64), platform: "windows" });
  assert.ok(prompt.indexOf("写前将原私有配置") < prompt.indexOf("先等已接收任务结束"));
  assert.ok(prompt.indexOf("验收以实际运行结果为准") < prompt.indexOf("先说明具体删除范围"));
  assert.match(prompt, /确认退出后才切换/);
  assert.match(prompt, /失败先确认候选退出，再恢复原指针/);
  assert.match(prompt, /凭据修复已经生效时保留有效新凭据/);
  assert.match(prompt, /无运行进程和当前指针\/Hook\/启动项引用、不属于其它配置/);
  assert.match(prompt, /不跟随符号链接或目录联接，不删除整个安装根/);
  assert.match(prompt, /验证失败不清旧版/);
  assert.match(prompt, /不保留可再次启动旧连接器的活跃入口/);
  assert.match(prompt, /回到原任务，复用已有构建产物、上传文件及回执/);
  assert.doesNotMatch(prompt, /安装到 .*releases\/<version>；|只检查返回的自身 nodeId 与 connected/);
});

test("copy installs only a freshly issued ticket, never the WebGUI admin token", async () => {
  const source = fs.readFileSync(new URL("../src/pages/LanAgentsPage.vue", import.meta.url), "utf8");
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1].replace(/^import .*;\r?\n/gm, "");
  const code = ts.transpileModule(script + "\nreturn { copyInstallPrompt, connectionToken, releasePublicKeySha256, targetPlatform, managerGuid };", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  let copied = "";
  let requested = false;
  let requestCount = 0;
  const expiresAt = Date.now() + 30 * 60_000;
  const context = {
    ...pageBindings,
    ref: (value: unknown) => ({ value }), onMounted: () => {},
    window: { location: { origin: "https://manager.test" } }, useGatewayStore: () => ({}),
    userFacingError: String, buildLanAgentBootstrapPrompt,
    copyTextToClipboard: async (value: string) => { assert.equal(requested, true); copied = value; },
    fetch: async (url: string, init: RequestInit) => {
      requested = true;
      requestCount++;
      assert.equal(url, "/api/lan-agent/enrollments");
      assert.equal(init.method, "POST");
      assert.equal((init.headers as Record<string, string>)["x-rabiroute-webgui-token"], "fixture-admin-secret");
      return new Response(JSON.stringify({ code: 0, data: { ticket: "fixture-ticket-only", expiresAt } }));
    }
  };
  const state = vm.runInNewContext(`(function() { ${code} })()`, context);
  state.connectionToken.value = "fixture-admin-secret";
  state.releasePublicKeySha256.value = "a".repeat(64);
  state.managerGuid.value = "fixture-host";
  await state.copyInstallPrompt();
  assert.equal(requestCount, 0);
  state.targetPlatform.value = "macos";
  await state.copyInstallPrompt();
  assert.equal(requestCount, 1);
  assert.match(copied, /Manager URL: https:\/\/manager\.test/);
  assert.match(copied, /Manager GUID: fixture-host/);
  assert.match(copied, /instances\/fixture-host\/config\.json/);
  assert.ok(copied.includes(new Date(expiresAt).toISOString()));
  assert.ok(copied.includes("Release public key SHA-256: " + "a".repeat(64)));
  assert.match(copied, /30 分钟内有效，只能成功兑换一次/);
  assert.match(copied, /node rabi-agent\.mjs --bootstrap/);
  assert.match(copied, /fixture-ticket-only/);
  assert.doesNotMatch(copied, /fixture-admin-secret/);
  assert.match(copied, /目标系统：Mac（macOS）/);
  assert.doesNotMatch(source, /linkAgentOnInstall|同时关联安装时使用的智能体/);
});

test("copy guards concurrent clicks and reports clipboard failure without success", async () => {
  const source = fs.readFileSync(new URL("../src/pages/LanAgentsPage.vue", import.meta.url), "utf8");
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1].replace(/^import .*;\r?\n/gm, "");
  const code = ts.transpileModule(script + "\nreturn { copyInstallPrompt, connectionToken, releasePublicKeySha256, targetPlatform, copied, issuingTicket, error };", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  const state = vm.runInNewContext(`(function() { ${code} })()`, {
    ...pageBindings,
    ref: (value: unknown) => ({ value }), onMounted: () => {},
    window: { location: { origin: "https://manager.test" } }, useGatewayStore: () => ({}),
    userFacingError: String, buildLanAgentBootstrapPrompt,
    copyTextToClipboard: async () => { throw new Error("fixture clipboard unavailable"); },
    fetch: async () => {
      requests++;
      await pending;
      return new Response(JSON.stringify({ code: 0, data: { ticket: "fixture-ticket-only", expiresAt: Date.now() + 30 * 60_000 } }));
    }
  });
  state.connectionToken.value = "fixture-admin-secret";
  state.releasePublicKeySha256.value = "a".repeat(64);
  state.targetPlatform.value = "windows";
  const first = state.copyInstallPrompt();
  await state.copyInstallPrompt();
  assert.equal(requests, 1);
  assert.equal(state.issuingTicket.value, true);
  release();
  await first;
  assert.equal(state.copied.value, false);
  assert.equal(state.issuingTicket.value, false);
  assert.match(state.error.value, /clipboard unavailable/);
});

test("LAN bootstrap rejects unusable addresses and missing trust material", () => {
  const input = { managerUrl: "http://127.0.0.1:1234", token: "fixture-only", publicKeySha256: "a".repeat(64), platform: "windows" as const };
  assert.throws(() => buildLanAgentBootstrapPrompt(input), /局域网地址/);
  assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, managerUrl: "https://manager.test", publicKeySha256: "" }), /指纹/);
  assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, platform: undefined! }), /请选择目标电脑系统/);
});
