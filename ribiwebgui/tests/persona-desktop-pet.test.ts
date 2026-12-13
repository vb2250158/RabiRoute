import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const personaPage = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url),
  "utf8"
);
const panel = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaDesktopPetPanel.vue", import.meta.url),
  "utf8"
);
const studio = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/DesktopPetMotionStudio.vue", import.meta.url),
  "utf8"
);
const library = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/pet/PetAssetLibrary.vue", import.meta.url),
  "utf8"
);
const desktopSettings = fs.readFileSync(
  new URL("../../src/plugins/io.rabiroute.manager.desktop/web/components/renderers/DesktopSettingsRenderer.vue", import.meta.url),
  "utf8"
);

test("desktop pet configuration belongs to the current persona page", () => {
  assert.match(personaPage, /<v-tab value="avatar"[^>]*>虚拟形象<\/v-tab>/);
  assert.match(personaPage, /<PersonaDesktopPetPanel[^>]*:persona-id="gateway\.agentRoleId \|\| ''"/);
  assert.doesNotMatch(desktopSettings, /夜雨桌宠|启用桌宠|desktopPetClient|petBinding/);
});

test("persona desktop pet editor separates persona assets from local display preferences", () => {
  assert.match(panel, /desktopPetClient\.binding\(personaId\)/);
  assert.match(panel, /libraryClient\.read\(personaId\)/);
  assert.match(panel, /label="在本机启用"/);
  assert.match(panel, /动作素材保存在[\s\S]*personaId[\s\S]*角色目录/);
  assert.match(panel, /大小、位置和窗口行为只影响这台电脑/);
  assert.match(panel, /registerPageSaveAction/);
  assert.doesNotMatch(panel, /store\.save\(/);
  assert.match(panel, /bindingSnapshot\.value !== submitted/);
  assert.doesNotMatch(panel, /const petPersonaId = "YeYu"/);
});

test("desktop pet cannot be enabled before the role has animation assets", () => {
  assert.match(panel, /v-model="binding\.enabled"[\s\S]*:disabled="!loaded \|\| !binding\.packId"/);
  assert.match(panel, /这个角色还没有动作素材/);
});

test("a role that still uses action packs is migrated into one animations directory", () => {
  assert.match(panel, /libraryClient\.migrate\(props\.personaId, migratePackId\.value \|\| undefined\)/);
  assert.match(panel, /把动作素材合并成一个目录/);
  assert.match(panel, /旧目录留在原处，不会删除/);
});

test("the animation library owns the binding fields the runtime reads as a projection", () => {
  assert.match(panel, /projectedFields[\s\S]*"packId"[\s\S]*"clickAnimations"[\s\S]*"workAnimations"/);
  assert.match(panel, /if \(library\.value\?\.exists\) for \(const field of projectedFields\) delete payload\[field\]/);
});

test("the motion studio edits the library config through the library routes", () => {
  assert.match(studio, /libraryClient\.write\(props\.personaId, revision\.value/);
  assert.match(studio, /libraryClient\.importFile\(props\.personaId, payload\.file/);
  assert.match(studio, /petSlotAdd\(config\.value, key, id, index\)/);
  assert.doesNotMatch(studio, /desktopPetClient/);
});

test("the asset library is a searchable floating panel that starts pointer drags", () => {
  assert.match(library, /placeholder="搜索动作名称或 ID"/);
  assert.match(library, /drag\.begin\(event, \{ id: item\.id, name: item\.name \}/);
  assert.match(library, /<Teleport to="body">/);
});
