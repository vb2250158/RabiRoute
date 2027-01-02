import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const voice = (file: string) => readFileSync(new URL("../../src/plugins/io.rabiroute.manager.voice-assistant/web/" + file, import.meta.url), "utf8");
const page = voice("VoiceAssistantPage.vue");
const panel = voice("assistant-app.jsx");
const model = readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");

test("the voice lobby mirrors the existing session and keeps the command owner mounted", () => {
  const lobby = panel.slice(panel.indexOf("export function VoiceLobby"), panel.indexOf("export const Panel="));
  assert.match(lobby, /disabled:disabled\|\|!canStart/);
  assert.match(lobby, /onClick:start/);
  assert.match(lobby, /setLobby\(\{[\s\S]*?personaId:current\?\.personaId/);
  assert.doesNotMatch(lobby, /setInterval|fetch\(|adapter\.command|localStorage|sessionStorage|state\.messages/);
  assert.equal(page.split("mountAssistantPanel(").length, 2);
  assert.match(page, /<div ref="container" class="rabi-voice-assistant-body" \/>\s*<aside v-if="lobby"/);
  assert.match(page, /<Teleport v-if="lobby" :to="lobby.portrait"/);
});

test("speech history opens on demand without leaving the call or uploading a file", () => {
  assert.match(page, /defineAsyncComponent\(\(\)=>import\(.*SpeechRecordsAndSpeakers.vue/);
  assert.match(page, /@click="recordsOpen = true"/);
  assert.match(page, /<v-card v-if="recordsOpen"[\s\S]*?<SpeechRecordsAndSpeakers/);
  assert.match(page, /section:'speech-diagnostics'/);
  assert.match(page, /query:\{role:lobby\.value\.personaId\}/);
  assert.doesNotMatch(page, /getUserMedia|setInterval|speechControlClient\.records\(/);
});

test("model actions respect the active computer and retain the service details and quota table", () => {
  const local = model.slice(model.indexOf('v-if="servicesOpen && !deviceId"'), model.indexOf('<template #default="{ apiRows'));
  assert.match(local, /@click="importApi\(\)"[\s\S]*?<v-menu/);
  assert.match(local, /:disabled="!canAddApi" @click="addApi\(\)"/);
  assert.match(model, /<ModelLibraryTable :services="services.rows"[^>]*@cli-details="editCliModel"[\s\S]*?:codex-quota-revision="codexQuotaRevision" @api-details="editApiModel"/);
  assert.doesNotMatch(model, /cliInspector|本机 CLI|section: 'local-cli'/);
  assert.match(model, /section === "local-cli"\) selectView\("services"\)/);
  const api = readFileSync(new URL("../src/components/ApiModelServices.vue", import.meta.url), "utf8");
  assert.match(api, /v-if="allServices && !deviceId">\s*<LocalCliCatalog[^>]*>\s*<AntigravityCliCatalog/);
  assert.match(model, /@click="selectView\('library'\)"/);
});
