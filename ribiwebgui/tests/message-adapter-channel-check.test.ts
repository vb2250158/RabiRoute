import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";

const pageSource = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/pages/RouteConfigPage.vue", import.meta.url), "utf8");
const styleSource = fs.readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

test("connector tiles render the cached status until the live result arrives", async () => {
  const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/components/ConnectorTileStatusControl.vue", import.meta.url), "utf8");
  const compiled = compileScript(parse(source).descriptor, { id: "connector-tile-fixture", inlineTemplate: true });
  const code = ts.transpileModule(compiled.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {} as { default: Parameters<typeof h>[0] };
  const dependency = createRequire(import.meta.url);
  vm.runInNewContext(code, { exports, require: (id: string) => id.endsWith("/i18n/index") ? { translateText: (text: string) => text } : dependency(id) });

  const render = (status: string, previewStatus?: string) => {
    const app = createSSRApp({ render: () => h(exports.default, { status, previewStatus, name: "Test adapter" },
      { default: () => h("button", "Enabled") }) });
    app.component("v-progress-circular", { render: () => h("span", "Loading") });
    app.component("v-btn", { render() { return h("button", this.$slots.default?.()); } });
    return renderToString(app);
  };
  assert.match(await render("loading"), /正在读取状态/);
  const preview = await render("loading", "offline");
  assert.match(preview, /暂不可用/);
  assert.doesNotMatch(preview, /正在读取状态|重新连接/);
  assert.match(await render("loading", "switch"), /Enabled/);
  assert.match(await render("login", "switch"), /需要登录/);
  assert.match(await render("login", "switch"), /重新连接/);
});

test("channel checking shows connection status and limits real delivery tests to the standalone route", () => {
  const button = pageSource.indexOf('prepend-icon="mdi-connection"');
  const folderButton = pageSource.indexOf('prepend-icon="mdi-folder-open-outline"');
  assert.ok(button >= 0 && button < folderButton, "channel check belongs in the page header before file operations");
  assert.match(pageSource, /async function runChannelCheck\(\): Promise<void> \{[\s\S]*if \(!inspectAgentConnections\.value\) \{[\s\S]*await runMessageAdapterScan\(\);[\s\S]*return;[\s\S]*Promise\.all\(\[runMessageAdapterScan\(\), runAgentScan\(\), refreshLanAgentNodes\(\)\]\)/);
  assert.match(pageSource, /function openChannelCheckDialog\(\): void \{[\s\S]*channelCheckDialogOpen\.value = true;[\s\S]*void runChannelCheck\(\);/);
  assert.match(pageSource, /<v-dialog v-model="channelCheckDialogOpen" max-width="1180" scrollable>/);
  assert.match(pageSource, /channel-topology': !connectionsOnly/);
  assert.match(pageSource, /class="channel-topology-column channel-topology-messages"/);
  assert.match(pageSource, /class="channel-topology-node channel-topology-manager-node"/);
  assert.match(pageSource, /class="channel-topology-column channel-topology-agents"/);
  assert.match(pageSource, /点击 Agent 节点的“投递测试”会发送一条带测试编号的真实消息/);
  assert.match(pageSource, /v-for="item in channelCheckItems"/);
  assert.match(pageSource, /v-for="agent in channelCheckAgentItems"/);
  assert.match(pageSource, /function enabledChannelCheckScans\(\)[\s\S]*filter\(item => !isAdapterDisabled/);
  assert.match(pageSource, /@click="openMessageEndpointDetails\(item\.type\)"/);
  assert.match(pageSource, /@click="openMessageEndpointDetails\(card\.type\)"/);
  assert.match(pageSource, /async function runAgentDeliveryTest\(type: AgentAdapterType, targetId = localAgentTargetKey\(type\)\): Promise<void>/);
  assert.match(pageSource, /store\.testAgentDelivery\(gateway\.value\.id, type, targetId\)/);
  assert.match(pageSource, /@click="runAgentDeliveryTest\(target\.provider, target\.id\)"/);
  assert.match(pageSource, /@click="runAgentDeliveryTest\(agent\.type\)"/);
  assert.equal((pageSource.match(/<v-btn\s+v-if="!roleSection"[^>]*prepend-icon="mdi-send-check-outline"/g) ?? []).length, 2);
  assert.match(pageSource, /@click="openChannelCheckAgentDetails\(agent\.type\)"/);
  assert.match(pageSource, /目标 Agent 已收到测试消息/);
  assert.match(styleSource, /\.channel-topology \{[\s\S]*grid-template-columns: minmax\(240px, 1fr\) 56px minmax\(180px, \.7fr\) 56px minmax\(240px, 1fr\)/);
  assert.match(styleSource, /@media \(max-width: 960px\) \{[\s\S]*\.channel-topology \{[\s\S]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(styleSource, /\.channel-topology-manager-node \{[\s\S]*grid-template-columns: 1fr/);
  assert.match(styleSource, /\.channel-topology-node-actions \{/);
  assert.match(styleSource, /\.channel-delivery-test-details \{/);
});
