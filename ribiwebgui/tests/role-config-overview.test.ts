import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const page = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url),
  "utf8"
);
const conversation = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.core/web/components/RoleChatConversation.vue", import.meta.url),
  "utf8"
);

test("the role profile tab leads with identity, real status tiles and the chat log", () => {
  assert.match(page, /class="persona-overview"/);
  assert.match(page, /<ul class="persona-stat-grid">[\s\S]*v-for="stat in personaOverviewStats"/);
  for (const tab of ["messages", "expression", "avatar", "skills", "shortcuts", "automation"]) {
    assert.match(page, new RegExp(`tab: "${tab}" as const`));
  }
  assert.match(page, /@click="activePersonaPageTab = stat.tab"/);
  assert.match(page, /class="app-card glass-card section-card persona-profile-card persona-chat-card app-card--flat"/);
  assert.match(page, /:to="roleChatLocation"/);
});

test("the chat log reads the role chat ledger and falls back to the recorded history", () => {
  assert.match(page, /\/role-chat\?limit=3/);
  assert.match(page, /\/chat-history\?limit=3&summary=true&metadata=recorded/);
  assert.match(page, /tab: roleChatPreview\.value\.source === "archive" \? "archive" : undefined/);
  assert.match(page, /path: roleServicesChatPath\("\/overview"\)/);
});

test("the chat interface opens the recorded history tab from the link", () => {
  assert.match(conversation, /const tab = ref<"chat" \| "archive">\(route\.query\.tab === "archive" \? "archive" : "chat"\);/);
  assert.match(conversation, /const archiveVisited = ref\(tab\.value === "archive"\);/);
});
