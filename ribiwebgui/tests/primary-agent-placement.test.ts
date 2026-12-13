import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/pages/RouteConfigPage.vue", import.meta.url), "utf8");

test("the role profile owns primary Agent details while the standalone route keeps its selector", () => {
  const profile = source.slice(source.indexOf('<div v-if="primaryOnly && gateway"'), source.indexOf('<div v-show="!primaryOnly"'));
  assert.match(profile, /<PrimaryAgentSelect[\s\S]*@click="openPrimaryAgentSettings"/);
  const messageSectionIndex = source.indexOf('<div class="section-title">消息端</div>');
  const agentSectionIndex = source.indexOf('<div class="section-title">Agent 端</div>');
  const primarySelectorIndex = source.indexOf('<PrimaryAgentSelect', agentSectionIndex);
  const agentListIndex = source.indexOf('<div class="message-endpoint-grid">', agentSectionIndex);

  assert.ok(messageSectionIndex >= 0);
  assert.ok(agentSectionIndex > messageSectionIndex);
  assert.ok(primarySelectorIndex > agentSectionIndex);
  assert.ok(agentListIndex > primarySelectorIndex);
  assert.match(source.slice(agentSectionIndex, primarySelectorIndex), /v-if="!roleSection && primaryAgentItems\.length"/);
});

test("role connection cards link to Agent Services while the profile retains binding details", () => {
  assert.equal((source.match(/icon="mdi-cog-outline"/g) ?? []).length, 3);
  assert.match(source, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(source, /grid-template-areas: "icon title title" "controls controls settings"/);
  assert.match(source, /v-if="!connectionsOnly && agentCardOpened\[agent\.type\]"[\s\S]*<AgentAdapterCardHost :renderer="agent\.renderer"/);
  assert.match(source, /v-if="!connectionsOnly && remoteAgentCardOpened\[target\.id\]"[\s\S]*<PeerRouteAgentSettings v-else-if="target\.ownerDeviceId"/);
  assert.match(source, /@click="openAgentConnectionSettings\(agent\.id, agent\.type\)"/);
  assert.match(source, /@click="openAgentConnectionSettings\(target\.id, target\.provider\)"/);
  assert.equal((source.match(/role-agent-binding-controls"/g) ?? []).length, 2);
  assert.equal((source.match(/>\s*主控 Agent 配置\s*<\/v-btn>/g) ?? []).length, 1);
  assert.equal((source.match(/primaryOnly \? "主控 Agent 配置" : "配置详情"/g) ?? []).length, 2);
  assert.match(source, /if \(scan\.hostReady !== undefined\) return scan\.hostReady \? "已连接" : "未连接"/);
  assert.doesNotMatch(source, /maturityLabel|maturityColor/);
});

test("Codex managed-task controls are rendered through capability gates", () => {
  assert.match(source, /supportsManagedTaskFeature\(agent\.type, 'messageProcessingAgent'\) && primaryLocalAgentType === agent\.type/);
  assert.match(source, /supportsManagedTaskFeature\(agent\.type, 'memoryConsolidationAgent'\)/);
  assert.match(source, /supportsManagedTaskFeature\(agent\.type, 'planAssistantSessions'\)/);
  assert.match(source, /supportsManagedTaskFeature\(agent\.type, 'hooks'\)/);
  assert.doesNotMatch(source, /此 Agent 类型暂时只保存配置/);
});

test("memory consolidation settings configure the model without a routing switch", () => {
  assert.doesNotMatch(source, /gateway\.codexMemoryConsolidationAgentEnabled === true/);
  assert.match(source, /DEFAULT_CODEX_MEMORY_CONSOLIDATION_AGENT_MODEL/);
  assert.match(source, /记忆整理/);
});

test("message-processing board opens on demand for the managed primary Agent", () => {
  assert.match(source, /defineAsyncComponent\(\(\) => import\("\.\.\/components\/MessageProcessingBoard\.vue"\)\)/);
  assert.match(source, /const messageProcessingBoardOpen = ref\(false\)/);
  assert.doesNotMatch(source, /primaryMessageProcessingAgentEnabled\(gateway\.value\)/);
  assert.match(source, /打开消息处理看板/);
  assert.match(source, /<v-dialog v-model="messageProcessingBoardOpen" max-width="1200" scrollable>/);
  assert.match(source, /v-if="messageProcessingBoardOpen"/);
});
