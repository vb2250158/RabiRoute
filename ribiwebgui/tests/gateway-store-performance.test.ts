import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const storeSource = fs.readFileSync(
  new URL("../src/stores/gatewayStore.ts", import.meta.url),
  "utf8"
);
const personaPageSource = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url),
  "utf8"
);
const identityWorkspaceSource = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/RoleIdentityWorkspace.vue", import.meta.url),
  "utf8"
);

test("the WebGUI paints from the compact gateway payload before requesting diagnostics", () => {
  assert.match(storeSource, /fetch\(`\$\{apiBase\}\/gateways\?summary=1&includeConfig=1`\)/);
  assert.match(storeSource, /async function ensureDiagnostics/);
  assert.doesNotMatch(storeSource, /async function load\([^)]*\)[\s\S]{0,800}fetch\(`\$\{apiBase\}\/gateways`\)/);
});

test("persona sync UI sources and requests have been removed", () => {
  for (const source of ["components/PersonaSyncCard.vue", "pages/PersonaSyncPage.vue", "persona/personaSyncClient.ts"]) {
    assert.equal(fs.existsSync(new URL(`../src/${source}`, import.meta.url)), false);
  }
  const contributions = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/contributions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(contributions, /PersonaSync|persona-sync|persona\/sync/);
  assert.doesNotMatch(personaPageSource, /PersonaSync|persona_sync|persona-sync/);
  const historyPageSource = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleMessageHistoryPage.vue", import.meta.url), "utf8");
  assert.match(historyPageSource, /persona_chat_history_changed/);
  assert.match(identityWorkspaceSource, /identity_relation_changed/);
});

test("persona voice history is not scanned before the user opens that panel", () => {
  const knowledgePage = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleKnowledgePage.vue", import.meta.url), "utf8");
  assert.doesNotMatch(personaPageSource, /refreshVoiceIdentityReview/);
  assert.match(knowledgePage, /<RoleIdentityWorkspace v-if="identityOpen && roleId"/);
  assert.match(identityWorkspaceSource, /voiceIdentityLoaded\.value && relevantPersonaEvent/);
});
