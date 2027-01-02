import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { rabiLinkModelCategories } from "../../src/shared/rabiLinkModelServices";
import { modelLibraryCategories, modelLibraryTabs } from "../src/components/modelLibraryCategories";

test("model management renders the catalog as a table instead of cards", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");

  const table = fs.readFileSync(new URL("../src/components/ModelLibraryTable.vue", import.meta.url), "utf8");
  assert.match(source, /<ModelLibraryTable v-else[^>]*:api-rows="apiRows"[^>]*@api-details="viewService"/);
  assert.match(table, /<table class="model-table">/);
  assert.match(table, /<th scope="col" class="model-column">\{\{ services \? .* : labels\.model \}\}<\/th>/);
  assert.match(table, /<template v-for="\{ type, row \} in entries"/);
  assert.match(table, /<td :colspan="showSize && !services \? 5 : 4">/);
  assert.doesNotMatch(table, /class="(?:runtime|source)-column"/);
  assert.ok(table.indexOf("props.apiRows ?? []") > table.indexOf("props.rows.map"));
  assert.match(table, /<ModelLibraryTags v-else :name="row.name" :abilities="row.abilities"/);
  assert.match(table, /row.workflows \? \{ count: row.workflows.count, models: row.workflows.matches \}/);
  assert.match(table, /<template v-for="workflow in selectedModel.workflows.models" :key="workflow.id"/);
  assert.match(table, /模型类型/);
  assert.doesNotMatch(source, /class="model-grid"|class="model-card app-card"/);
});

test("environment and jobs use compact rows with collapsed guidance", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");

  assert.match(source, /<section class="environment-bar"/);
  assert.match(source, /<section v-if="!apiManagement && displayedJob && [^"]+" class="job-row" role="status"/);
  assert.match(source, /activeJob\.value \?\? snapshot\.value\?\.lastJob/);
  assert.match(source, /<details class="model-help">\s*<summary>/);
  assert.doesNotMatch(source, /runtime-grid|runtime-card|job-card|section-kicker|01 \/ RUNTIME|02 \/ TASK|03 \/ CATALOG|min-height: 250px/);
  assert.match(source, /@click="installRuntime"/);
  assert.match(source, /@click="installModel\(model\)"/);
  assert.match(source, /speech_model_management_changed/);
});

test("model requirements do not claim an isolated environment is missing", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");

  assert.match(source, /download: "下载模型"/);
  assert.match(source, /download: "Download model"/);
  assert.match(source, /isolatedRuntime: "需独立环境"/);
  assert.match(source, /isolatedRuntime: "Requires an isolated environment"/);
  assert.doesNotMatch(source, /还需要单独安装隔离运行环境/);
  assert.match(source, /!model\.downloaded/);
});

test("catalog defaults to TTS and scopes search to the selected capability", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");

  assert.match(source, /modelLibraryTabs\.find\(item => item\.value === tab\)\?\.value \?\? "tts"/);
  assert.match(source, /const models = computed\(\(\) => \(snapshot\.value\?\.models \?\? speechPreview\.value \?\? \[\]\)\.filter\(model => model\.capability === capability\.value\)\);/);
  assert.match(source, /return localSpeechRows\.value\.filter\(\(\{ model, abilities \}\) => model\.downloaded/);
  assert.doesNotMatch(source, /"all"|copy\.value\.all|all: "全部"/);
  assert.match(source, /capabilityItems = computed\(\(\) => modelLibraryTabs\.map/);
  assert.deepEqual(modelLibraryTabs.map(item => item.value), ["llm", "tts", "asr", "speaker", "image", "video"]);
  assert.deepEqual(modelLibraryCategories.map(item => item.value), rabiLinkModelCategories);
  assert.deepEqual(rabiLinkModelCategories, ["llm", "tts", "asr", "speaker", "image", "video", "search"]);
});

test("the main library shows saved API models and completed downloads", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");
  const media = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/WorkbenchModelService.vue", import.meta.url), "utf8");
  assert.match(source, /remoteSpeech\.value\.filter\(model => model\.installed/);
  assert.match(source, /"Add model" : "添加模型"/);
  assert.match(source, /<ModelLibraryTable v-else :rows="isSpeechCategory \? speechRows : \[\]" :api-rows="apiRows"/);
  assert.match(source, /<AddModelDialog[\s\S]+<ModelLibraryTable :rows="speechDownloads"/);
  assert.match(media, /installedMediaLibraryRows\(libraryRows\.value\.filter\(row => row\.model\.installed\)/);
  assert.match(media, /<ModelLibraryTable :rows="downloadedRows" :api-rows="apiRows"/);
  assert.match(media, /<AddModelDialog[\s\S]+<ModelLibraryTable :rows="downloadRows"/);
});

test("directory editing is collapsed, local-only and saved through the Manager", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");
  assert.match(source, /<details class="model-help directory-settings">/);
  assert.match(source, /v-if="directoryLocalOnly"/);
  assert.match(source, /expectedRevision: directorySettings\.value\.revision/);
  assert.match(source, /directorySaving \|\| Boolean\(activeJob\)/);
  assert.match(source, /await speechModelManagementClient\.updateDirectorySettings/);
  assert.match(source, /directorySaved\.value = true;\s*await loadSnapshot\(\)/);
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
});

test("compact controls retain accessible names, selection and theme tokens", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");

  assert.match(source, /:aria-label="searchHint"/);
  assert.match(source, /:aria-label="copy\.refresh"/);
  assert.match(source, /<section v-if="!settings && !apiManagement && !callsOpen" \:id="servicesOpen \? 'model-services-panel' : 'model-library-panel'"[^>]*>[\s\S]*?:aria-pressed="capability === item\.value"/);
  const table = fs.readFileSync(new URL("../src/components/ModelLibraryTable.vue", import.meta.url), "utf8");
  assert.match(table, /class="model-table-shell"[^>]*tabindex="0" role="region"/);
  assert.match(source, /summary:focus-visible/);
  assert.match(source, /prefers-reduced-motion: reduce/);
  assert.match(source, /\.capability-filter\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.doesNotMatch(source.split("<style scoped>")[1] ?? "", /#[0-9a-fA-F]{3,8}\b|color: white|linear-gradient/);
});

test("call history has a deep link and loads separately from the catalog", () => {
  const source = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");
  assert.match(source, /route\.query\.view === "calls"/);
  assert.match(source, /route\.query\.tab === "calls"/);
  assert.match(source, /<v-tab\b[^>]*\bvalue="calls"[^>]*\baria-controls="model-calls-panel"[^>]*>/);
  assert.match(source, /<ModelCallHistory v-if="callsOpen" id="model-calls-panel" role="tabpanel"/);
  assert.match(source, /const remoteKind = computed\(\(\) => \{\s*if \(!deviceId\.value \|\| settings\.value \|\| apiManagement\.value \|\| callsOpen\.value \|\| servicesOpen\.value\) return ""/);
  assert.match(source, /return isSpeechCategory\.value \? "speech" : ""/);
  const watchStart = source.indexOf("watch([deviceId, remoteKind,");
  const skipCatalog = source.indexOf("if (!kind) return;", watchStart);
  const fetchCatalog = source.indexOf("await readPeerModelCatalogScope(device, signal)", watchStart);
  assert.ok(watchStart >= 0 && skipCatalog > watchStart && fetchCatalog > skipCatalog);
});

test("the services tab leads the page, with individual text models linking back to their service", () => {
  const page = fs.readFileSync(new URL("../src/pages/ModelManagementPage.vue", import.meta.url), "utf8");
  const api = fs.readFileSync(new URL("../src/components/ApiModelServices.vue", import.meta.url), "utf8");
  assert.match(page, /<v-tab value="services"[\s\S]*?<v-tab value="library"/);
  assert.match(page, /!route.query.view && !route.query.tab/);
  assert.match(page, /view: "services", tab: capability.value, service: id/);
  assert.match(page, /<ModelLibraryTable :services="services.rows"/);
  assert.match(api, /if \(props.library\) return apiModelIndividualRows/);
  assert.match(api, /groups.filter\(row => row.id === props.focusedService\)/);
  assert.equal(modelLibraryTabs.find(item => item.value === "llm")?.zh, "文本模型");
  assert.doesNotMatch(page, /readPeerCliProviders|remoteCliRows|大小 \/ 额度|CLI 模型|canManageCodexAccounts/);
});
