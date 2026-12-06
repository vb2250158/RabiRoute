import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url),
  "utf8"
);

function pageSection(value: string, nextValue?: string): string {
  const openWindowItem = (tab: string) => new RegExp(`<v-window-item value="${tab}"(?:\\s[^>]*)?>`);
  const start = source.search(openWindowItem(value));
  assert.ok(start >= 0, `missing ${value} section`);
  const remaining = source.slice(start + 1);
  const end = nextValue
    ? remaining.search(openWindowItem(nextValue))
    : remaining.indexOf('<v-dialog v-model="automationDialog"');
  assert.ok(end >= 0, `missing end of ${value} section`);
  return source.slice(start, start + end + 1);
}

test("persona configuration splits dense content into accessible page tabs", () => {
  const tabs = source.match(/<v-tabs\b[^>]*v-model="activePersonaPageTab"[^>]*>([\s\S]*?)<\/v-tabs>/)?.[0] ?? "";
  assert.match(tabs, /:aria-label="t\('角色配置分区'\)"/);
  assert.match(tabs, /<v-tab value="profile"[^>]*>基础资料<\/v-tab>/);
  assert.deepEqual([...tabs.matchAll(/<v-tab value="([^"]+)"/g)].map(match => match[1]),
    ["profile", "messages", "expression", "avatar", "skills", "shortcuts", "automation"]);
  assert.match(tabs, /<v-tab value="messages"[^>]*:disabled="!hasPersona"[^>]*>消息连接器<\/v-tab>/);
  assert.match(tabs, /<v-tab value="expression"[^>]*:disabled="!hasPersona"[^>]*>表达与语音<\/v-tab>/);
  assert.match(tabs, /<v-tab value="avatar"[^>]*:disabled="!hasPersona"[^>]*>虚拟形象<\/v-tab>/);
  assert.match(tabs, /<v-tab value="skills"[^>]*:disabled="!hasPersona"[^>]*>\{\{ isEnglish \? "Skills" : "技能" \}\}<\/v-tab>/);
  assert.match(tabs, /<v-tab value="shortcuts"[^>]*:disabled="!hasPersona"[^>]*>\{\{ isEnglish \? "Shortcuts" : "快捷操作" \}\}<\/v-tab>/);
  assert.match(tabs, /<v-tab value="automation"[^>]*>自动化<\/v-tab>/);
  assert.match(source, /watch\(hasPersona,[\s\S]*\["expression", "avatar", "skills", "shortcuts"\][\s\S]*activePersonaPageTab\.value = "profile"/);
});

test("each persona page tab owns one coherent group of existing cards", () => {
  assert.match(source, /v-if="hasPersona && activePersonaPageTab === 'messages'"[^>]*>\s*<PersonaMessages\s*\/>/);
  assert.match(pageSection("profile", "expression"), /<PersonaAvatar[\s\S]*<PersonaMessages[^>]*primary-only[\s\S]*<details[\s\S]*文件与管理[\s\S]*人格预览/);
  const expressionSection = pageSection("expression", "avatar");
  assert.match(expressionSection, /<v-tabs v-model="expressionTab"[^>]*>[\s\S]*<v-tab value="text">文字表达<\/v-tab>[\s\S]*<v-tab value="voice">语音<\/v-tab>[\s\S]*<v-tab value="companion">陪伴模式<\/v-tab>/);
  assert.match(pageSection("text", "voice"), /<PersonaLanguageStylePreview/);
  assert.match(pageSection("voice", "companion"), /class="expression-layout"[\s\S]*角色语音[\s\S]*persona-speech-facts[\s\S]*persona-speech-quote[\s\S]*persona-file-row[\s\S]*语音唤醒/);
  assert.match(pageSection("companion", "avatar"), /<PersonaCompanionActivity[\s\S]*@session-changed="petCompanionSession = \$event"/);
  assert.doesNotMatch(expressionSection, /readonly/);
  assert.match(pageSection("avatar", "skills"), /<PersonaDesktopPetPanel[^>]*:companion-session="petCompanionSession"/);
  assert.match(pageSection("skills", "shortcuts"), /<RoleSkillBrowser/);
  assert.match(pageSection("shortcuts", "automation"), /<RoleShortcutBrowser/);
  const identityWorkspace = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/RoleIdentityWorkspace.vue", import.meta.url), "utf8");
  assert.match(identityWorkspace, /<PersonaIdentityRelationsCard[\s\S]*声纹识别工具/);
  const automationDialog = source.slice(source.indexOf('<v-dialog v-model="automationDialog"'));
  assert.match(automationDialog, /activeAutomation\.action\.type === 'deliver_agent'[\s\S]*activeAutomation\.trigger\.type === 'message'[\s\S]*label="携带最近消息"[\s\S]*label="最近消息条数"/);
  assert.match(automationDialog, /setAutomationRecentMessageLimit\(value \? DEFAULT_RECENT_MESSAGE_LIMIT : 0\)/);
  assert.match(automationDialog, /:model-value="automationRecentMessageLimit"[\s\S]*@update:model-value="setAutomationRecentMessageLimit"/);
  assert.doesNotMatch(pageSection("automation"), /路由变量/);
  const routePage = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/pages/RouteConfigPage.vue", import.meta.url), "utf8");
  assert.doesNotMatch(routePage, /RouteVariablesEditor/);
  assert.match(pageSection("automation"), /默认消息规则[\s\S]*automationWorkspaceTab[\s\S]*可用模板变量/);
});

test("the role embeds the currently registered message route page", () => {
  const component = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaMessages.vue", import.meta.url), "utf8");
  assert.match(component, /routeConfigPageId = "route.adapters"/);
  assert.match(component, /onTrustedWebPageRegistrationChange/);
  assert.match(component, /defineAsyncComponent\(page\.value\.loader\)/);
  assert.doesNotMatch(component, /import\([^)]*RouteConfigPage\.vue/);
});
