<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import ShortcutStepEditor from './ShortcutStepEditor.vue';
import RrEmptyState from '../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue';

const { fetch, events } = usePersonaService();

type Labels = { game?: string; app?: string; devices?: string[]; tags?: string[]; folder?: string[] };
type Parameter = { name: string; type: "string" | "number" | "boolean" | "json"; label?: string; default?: unknown };
type Shortcut = Labels & {
  id: string; title: string; description?: string; steps?: string[]; successCondition: string; revision: string;
  executable?: { steps: { id: string; kind: string; action?: string; label?: string; when?: unknown }[]; completeWhen: unknown; parameters?: Parameter[] };
  resources?: { name: string; digest: string; bytes: number }[];
};
type Catalog = { total: number; items: Shortcut[]; warnings: { id: string; code: string }[] };
type Target = { key: string; name: string; online: boolean; target: Record<string, unknown> };
type Run = { executionId: string; state: string; startedAt: number; completionConfirmed?: boolean; error?: string;
  target: Target["target"]; initiatedBy?: { kind: "web" | "agent" | "api"; provider?: string };
  steps: { id: string; label?: string; action: string; state: string; startedAt: number; error?: string; detail?: { state?: string } }[] };
const props = defineProps<{ roleId: string; english: boolean }>();
const message = (zh: string, en: string) => props.english ? en : zh;
const query = ref(""), catalog = ref<Catalog>();
const loading = ref(false), unavailable = ref(false), saveError = ref("");
const editing = ref<Shortcut>(), saving = ref(false), draft = ref({ id: "", title: "", description: "", successCondition: "", game: "", app: "",
  devices: [] as string[], tags: [] as string[], folder: "", program: "" });
const runItem = ref<Shortcut>(), targets = ref<Target[]>([]), selectedTarget = ref<string>(), submitting = ref(false), runError = ref("");
const runParameters = computed(() => runItem.value?.executable?.parameters ?? []);
const parameterValues = ref<Record<string, string | undefined>>({});
const booleanChoices = computed(() => [
  { title: message("是", "Yes"), value: "true" }, { title: message("否", "No"), value: "false" }
]);
const execution = ref<Run>(), attempt = ref<{ id: string; item: Shortcut }>();
const historyOnly = ref(false), stopping = ref(false);
const activeRun = computed(() => execution.value?.executionId === attempt.value?.id && execution.value
  ? execution.value.state === "running" : submitting.value);
const onlineTargets = computed(() => targets.value.filter(target => target.online));
const recentRuns = ref<Run[]>([]);
const runLifetime = new AbortController();
const resourceFiles = ref<File[]>([]);
const catalogue = ref<string>();
let listRequest: AbortController | undefined, saveRequest: AbortController | undefined;
const path = () => `/api/roles/${encodeURIComponent(props.roleId)}/shortcuts`;
const filtered = computed(() => {
  const terms = (query.value ?? "").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return (catalog.value?.items ?? []).filter(item => {
    const text = [item.title, item.description, item.game, item.app, ...item.folder ?? [], ...item.devices ?? [], ...item.tags ?? []].join(" ").toLocaleLowerCase();
    return (!catalogue.value || item.folder?.join(" / ") === catalogue.value) && terms.every(term => text.includes(term));
  });
});
const folders = computed(() => [...new Set(catalog.value?.items.flatMap(item => item.folder?.length ? [item.folder.join(" / ")] : []) ?? [])]);
const runLabel = (state: string) => ({ running: message("执行中", "Running"), succeeded: message("成功", "Succeeded"), failed: message("失败", "Failed"),
  cancelled: message("已取消", "Cancelled"), skipped: message("已跳过", "Skipped"), uncertain: message("结果待确认", "Result unconfirmed") })[state] ?? state;
const observationLabel = (state = "") => ({ matched: message("已匹配", "Matched"), "not-matched": message("未匹配", "No match"),
  ambiguous: message("找到多个匹配", "Multiple matches"), recognized: message("已识别", "Recognized") })[state] ?? "";
const originLabel = (origin?: Run["initiatedBy"]) => origin?.kind === "agent" ? ["Agent", origin.provider].filter(Boolean).join(" · ")
  : origin?.kind === "web" ? message("网页", "Web") : origin?.kind === "api" ? "API" : "";
function targetLabel(target: Run["target"]) {
  return targets.value.find(item => Object.entries(target).every(([key, value]) => item.target[key] === value))?.name
    ?? String(target.instanceId ?? target.deviceId ?? target.surfaceId ?? target.bridgeId ?? target.kind);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw Error([body.message, body.errorCode, body.repair].filter(Boolean).join(" · ") || `HTTP ${response.status}`);
  return body.data;
}

async function refresh() {
  listRequest?.abort();
  const request = listRequest = new AbortController();
  loading.value = true;
  unavailable.value = false;
  try {
    const response = await fetch(path(), { signal: request.signal });
    const result = await response.json();
    if (!response.ok || result.code !== 0 || !Array.isArray(result.data?.items)) throw Error("Shortcut catalog unavailable");
    if (!request.signal.aborted) catalog.value = result.data;
  } catch { if (!request.signal.aborted) unavailable.value = true; }
  finally { if (!request.signal.aborted) loading.value = false; }
}
function edit(item: Shortcut = { id: "", revision: "new", title: "", successCondition: "" }) {
  editing.value = item;
  resourceFiles.value = [];
  draft.value = { id: item.id, title: item.title, description: item.description ?? "", successCondition: item.successCondition,
    game: item.game ?? "", app: item.app ?? "", devices: [...item.devices ?? []], tags: [...item.tags ?? []], folder: item.folder?.join(" / ") ?? "",
    program: item.executable ? JSON.stringify(item.executable, null, 2) : item.revision === "new" ? JSON.stringify({
      steps: [{ id: "observe", kind: "device", action: "screen.capture", parameters: {} }],
      completeWhen: { step: "observe", path: "/mimeType", equals: "image/png" }
    }, null, 2) : "" };
  saveError.value = "";
}
async function saveShortcut() {
  if (!editing.value || saving.value) return;
  const { revision, steps } = editing.value;
  const id = draft.value.id.trim();
  const { title, description, successCondition, game, app, folder, program } = draft.value;
  const normalize = (values: string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))];
  const request = saveRequest = new AbortController();
  saving.value = true;
  saveError.value = "";
  try {
    const attachments = await Promise.all(resourceFiles.value.map(async file => {
      if (file.size > 2 * 1024 ** 2) throw Error(message("附件超过 2 MiB。", "An attachment exceeds 2 MiB."));
      if (!file.name.toLowerCase().endsWith(".png")) return { name: file.name, content: await file.text() };
      const data = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < data.length; offset += 16_384) binary += String.fromCharCode(...data.subarray(offset, offset + 16_384));
      return { name: file.name, content: btoa(binary) };
    }));
    const response = await fetch(`${path()}/${encodeURIComponent(id)}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, signal: request.signal,
      body: JSON.stringify({ expectedRevision: revision, definition: {
        title, description: description.trim() || undefined, game: game.trim() || undefined, app: app.trim() || undefined, devices: normalize(draft.value.devices),
        folder: folder.split("/").map(value => value.trim()).filter(Boolean), tags: normalize(draft.value.tags), steps, successCondition,
        executable: program.trim() ? JSON.parse(program) : undefined
      }, attachments })
    });
    const result = await response.json();
    if (!response.ok || result.code !== 0) {
      saveError.value = response.status === 412
        ? message("动作已更新，请重新打开标签编辑。", "This shortcut changed. Reopen the label editor.")
        : result.message || result.repair || message("保存失败，请刷新后重试。", "Save failed. Refresh and try again.");
      if (response.status === 412) void refresh();
      return;
    }
    editing.value = undefined;
    await refresh();
  } catch (reason) {
    if (!request.signal.aborted) saveError.value = reason instanceof SyntaxError ? message("步骤 JSON 格式有误。", "Step JSON is invalid.")
      : message("保存结果未知，请刷新列表确认。", "Save outcome unknown. Refresh to verify.");
  }
  finally { if (!request.signal.aborted) saving.value = false; }
}

const itemRuns = (item: Shortcut) => `${path()}/${encodeURIComponent(item.id)}/runs`;
const parameterDefault = (parameter: Parameter) => !Object.hasOwn(parameter, "default") ? undefined
  : parameter.type === "string" ? String(parameter.default) : JSON.stringify(parameter.default);

async function openRunDialog(item: Shortcut, run: boolean) {
  if (activeRun.value) {
    if (attempt.value?.item.id === item.id) runItem.value = item;
    return;
  }
  historyOnly.value = !run;
  runItem.value = item;
  attempt.value = undefined;
  execution.value = undefined;
  selectedTarget.value = undefined;
  parameterValues.value = Object.fromEntries(runParameters.value.map(parameter => [parameter.name, parameterDefault(parameter)]));
  runError.value = "";
  recentRuns.value = [];
  void request<{ items: Run[] }>(itemRuns(item), { signal: runLifetime.signal }).then(result => {
    if (runItem.value?.id === item.id) recentRuns.value = result.items;
  }).catch(() => {});
  try {
    const response = await request<{ targets: Omit<Target, "key">[] }>("/api/device-control/targets", { signal: runLifetime.signal });
    if (runItem.value?.id !== item.id) return;
    targets.value = response.targets.map(target => ({ ...target, key: JSON.stringify(target.target) }));
    if (!run) return;
    const named = onlineTargets.value.filter(target => item.devices?.includes(target.name));
    const available = named.length ? named : onlineTargets.value;
    if (available.length === 1) {
      selectedTarget.value = available[0].key;
      if (!runParameters.value.length) await startRun();
    }
  } catch (reason) {
    if (!runLifetime.signal.aborted) runError.value = reason instanceof Error ? reason.message : String(reason);
  }
}

function showRun(result: Run) {
  if (attempt.value?.id !== result.executionId) return;
  if (result.state === "running" && execution.value?.executionId === result.executionId && execution.value.state !== "running") return;
  execution.value = result;
}

async function readRun(current = attempt.value, signal = runLifetime.signal) {
  if (!current) return;
  const result = await request<Run>(`${itemRuns(current.item)}/${current.id}`, { signal });
  if (!signal.aborted) showRun(result);
}

watch([activeRun, () => attempt.value?.id, () => props.roleId], ([active, id, roleId], _, onCleanup) => {
  const current = attempt.value;
  if (!active || !current || !id) return;
  let closed = false;
  let reading = false;
  let changed = false;
  let stream: EventSource | undefined;
  let receiptRequest: AbortController | undefined;
  async function update() {
    changed = true;
    if (reading) return;
    reading = true;
    try {
      while (changed && !closed && !document.hidden) {
        changed = false;
        receiptRequest = new AbortController();
        try { await readRun(current, receiptRequest.signal); }
        catch { /* The first notification may precede the POST's receipt claim. */ }
        finally { receiptRequest = undefined; }
      }
    } finally { reading = false; }
  }
  function visibilityChanged() {
    if (document.hidden) {
      stream?.close();
      stream = undefined;
      receiptRequest?.abort();
      return;
    }
    if (stream) return;
    const source = stream = events("/api/events");
    source.addEventListener("ready", () => { if (stream === source) void update(); });
    source.addEventListener("persona_shortcut_run_changed", ({ data }: MessageEvent<string>) => {
      if (stream !== source) return;
      try {
        const event = JSON.parse(data);
        if (event.roleId === roleId && event.shortcutId === current?.item.id && event.executionId === id) void update();
      } catch { /* Ignore malformed notifications. */ }
    });
  }
  document.addEventListener("visibilitychange", visibilityChanged);
  visibilityChanged();
  onCleanup(() => {
    closed = true;
    stream?.close();
    stream = undefined;
    receiptRequest?.abort();
    document.removeEventListener("visibilitychange", visibilityChanged);
  });
});

function showRecent(run: Run) {
  if (!runItem.value || activeRun.value) return;
  runError.value = "";
  attempt.value = { id: run.executionId, item: runItem.value };
  execution.value = run;
}

async function startRun() {
  const item = runItem.value, target = onlineTargets.value.find(value => value.key === selectedTarget.value);
  if (!item || !target || activeRun.value || attempt.value) return;
  const parameters: [string, unknown][] = [];
  runError.value = "";
  for (const parameter of runParameters.value) {
    const input = Object.hasOwn(parameterValues.value, parameter.name) ? parameterValues.value[parameter.name] : undefined;
    if (Object.hasOwn(parameter, "default") && input === parameterDefault(parameter)) continue;
    try {
      if (typeof input !== "string") throw Error();
      const value = parameter.type === "string" ? input : JSON.parse(input);
      if (parameter.type !== "json" && typeof value !== parameter.type || parameter.type === "number" && !Number.isFinite(value)) throw Error();
      parameters.push([parameter.name, value]);
    } catch {
      runError.value = message(`请检查参数「${parameter.label ?? parameter.name}」的值。`, `Check the value for ${parameter.label ?? parameter.name}.`);
      return;
    }
  }
  const id = browserUuid();
  attempt.value = { id, item };
  submitting.value = true;
  try {
    showRun(await request<Run>(itemRuns(item), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: target.target, executionId: id, revision: item.revision, webSessionToken: browserUuid(),
        ...(parameters.length && { parameters: Object.fromEntries(parameters) }) }), signal: runLifetime.signal }));
  } catch (reason) {
    if (!runLifetime.signal.aborted) {
      runError.value = reason instanceof Error ? reason.message : String(reason);
      await readRun().catch(() => {});
    }
  } finally { submitting.value = false; }
}

async function stopRun() {
  if (!attempt.value || stopping.value) return;
  stopping.value = true;
  try {
    await request(`${itemRuns(attempt.value.item)}/${attempt.value.id}/stop`, { method: "POST", signal: runLifetime.signal });
    await readRun();
  } catch (reason) { runError.value = reason instanceof Error ? reason.message : String(reason); }
  finally { stopping.value = false; }
}

async function refreshRun() {
  try { await readRun(); runError.value = ""; }
  catch (reason) { runError.value = reason instanceof Error ? reason.message : String(reason); }
}
onMounted(() => void refresh());
onScopeDispose(() => { listRequest?.abort(); saveRequest?.abort(); runLifetime.abort(); });
</script>

<template>
  <v-card class="shortcut-catalog app-card app-card--flat">
      <v-card-title class="d-flex align-center flex-wrap ga-2">{{ message("快捷操作", "Shortcuts") }}<span v-if="catalog">{{ catalog.total }}</span>
        <v-spacer /><v-btn color="primary" prepend-icon="mdi-plus" variant="tonal" @click="edit()">{{ message("新建快捷操作", "New shortcut") }}</v-btn>
      </v-card-title>
      <v-progress-linear v-if="loading" indeterminate color="primary" />
      <v-card-text>
        <v-alert v-if="unavailable" type="warning" variant="tonal" class="mb-3">{{ message("快捷操作暂时无法读取。", "Shortcuts are temporarily unavailable.") }}</v-alert>
        <v-alert v-if="catalog?.warnings.length" type="warning" variant="tonal" class="mb-3">
          {{ message("部分动作无法读取", "Some shortcuts could not be read") }}（{{ catalog.warnings.length }}）
        </v-alert>
        <div v-if="catalog?.total" class="shortcut-filters">
          <v-autocomplete v-if="folders.length" v-model="catalogue" :items="folders" hide-details clearable density="compact" variant="outlined" :label="message('分类文件夹', 'Folder')" />
          <v-text-field v-model="query" :label="message('搜索快捷操作', 'Search shortcuts')"
            prepend-inner-icon="mdi-magnify" density="compact" variant="outlined" hide-details clearable />
        </div>
        <RrEmptyState v-if="catalog && !catalog.total" compact icon="mdi-lightning-bolt-outline"
          :title="message('这个角色还没有保存快捷操作。', 'This role has no saved shortcuts yet.')" />
        <RrEmptyState v-else-if="catalog && !filtered.length" compact icon="mdi-magnify"
          :title="message('没有匹配的快捷操作。', 'No matching shortcuts.')" />
        <v-expansion-panels v-if="filtered.length" variant="accordion" flat class="shortcut-rows">
          <TransitionGroup name="rr-list">
          <v-expansion-panel v-for="item in filtered" :key="item.id">
            <v-expansion-panel-title>
              <span class="shortcut-heading" data-no-i18n>
                <strong>{{ item.title }}</strong>
                <span v-if="item.folder?.length">{{ item.folder.join(" / ") }}</span>
              </span>
              <v-icon v-if="item.executable" class="shortcut-run-icon" size="19" aria-hidden="true">mdi-play-circle-outline</v-icon>
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <p v-if="item.description" class="mb-2">{{ item.description }}</p>
              <div class="d-flex flex-wrap ga-1 mb-3">
                <v-chip v-if="item.game" size="small" prepend-icon="mdi-gamepad-variant-outline">{{ item.game }}</v-chip>
                <v-chip v-if="item.app" size="small" prepend-icon="mdi-application-outline">{{ item.app }}</v-chip>
                <v-chip v-for="device in item.devices" :key="device" size="small" prepend-icon="mdi-devices">{{ device }}</v-chip>
                <v-chip v-for="tag in item.tags" :key="tag" size="small" prepend-icon="mdi-tag-outline">{{ tag }}</v-chip>
              </div>
              <ol v-if="item.executable" class="ps-5 mb-3"><li v-for="step in item.executable.steps" :key="step.id">{{ step.label || step.action || step.kind }}</li></ol>
              <ol v-else class="ps-5 mb-3"><li v-for="(step, index) in item.steps" :key="index">{{ step }}</li></ol>
              <p class="shortcut-condition"><strong>{{ message("完成条件", "Success condition") }}</strong> {{ item.successCondition }}</p>
              <v-btn v-if="item.executable" color="primary" variant="tonal" prepend-icon="mdi-play" :disabled="activeRun" @click="openRunDialog(item, true)">{{ message("执行", "Run") }}</v-btn>
              <v-btn variant="text" size="small" prepend-icon="mdi-history" @click="openRunDialog(item, false)">{{ message("执行记录", "Run history") }}</v-btn>
              <v-btn variant="text" size="small" prepend-icon="mdi-pencil-outline" @click="edit(item)">{{ message("编辑", "Edit") }}</v-btn>
            </v-expansion-panel-text>
          </v-expansion-panel>
          </TransitionGroup>
        </v-expansion-panels>
      </v-card-text>
      <v-card-actions>
        <v-btn :disabled="loading" @click="refresh">{{ message("刷新", "Refresh") }}</v-btn>
      </v-card-actions>
  </v-card>
  <v-dialog :model-value="!!editing" :persistent="saving" max-width="760" scrollable @update:model-value="value => { if (!value) editing = undefined }">
    <v-card>
      <v-card-title>{{ message("编辑快捷操作", "Edit shortcut") }}</v-card-title>
      <v-card-text>
        <v-text-field v-model="draft.id" :readonly="editing?.revision !== 'new'" :label="message('指令 ID', 'Shortcut ID')" maxlength="64" />
        <v-text-field v-model="draft.title" :label="message('名称', 'Name')" maxlength="120" />
        <v-text-field v-model="draft.description" :label="message('说明', 'Description')" maxlength="1000" />
        <v-text-field v-model="draft.folder" :label="message('分类文件夹', 'Folder')" />
        <ShortcutStepEditor v-model="draft.program" :english="english" :attachments="[...editing?.resources?.map(item => item.name) ?? [], ...resourceFiles.map(file => file.name)]" />
        <ul v-if="editing?.resources?.length" class="ps-5 mb-3">
          <li v-for="asset in editing.resources" :key="asset.name"><code>{{ asset.name }}</code> · {{ asset.digest.slice(0, 12) }}</li>
        </ul>
        <v-file-input v-model="resourceFiles" multiple accept=".js,.png" :label="message('脚本与模板图片', 'Scripts and template images')" />
        <v-text-field v-model="draft.successCondition" :label="message('完成条件说明', 'Success condition description')" maxlength="600" />
        <v-text-field v-model="draft.game" :label="message('游戏', 'Game')" maxlength="100" />
        <v-text-field v-model="draft.app" :label="message('应用', 'App')" maxlength="100" />
        <v-combobox v-model="draft.devices" :label="message('设备', 'Devices')" multiple chips closable-chips />
        <v-combobox v-model="draft.tags" :label="message('标签', 'Tags')" multiple chips closable-chips />
        <v-alert v-if="saveError" type="warning" variant="tonal">{{ saveError }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer /><v-btn :disabled="saving" @click="editing = undefined">{{ message("取消", "Cancel") }}</v-btn>
        <v-btn color="primary" :loading="saving" @click="saveShortcut">{{ message("保存", "Save") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
  <v-dialog :model-value="!!runItem" max-width="680" scrollable @update:model-value="value => { if (!value) runItem = undefined }">
    <v-card v-if="runItem">
      <v-card-title>{{ runItem.title }}</v-card-title>
      <v-card-text>
        <v-autocomplete v-if="!attempt && !historyOnly" v-model="selectedTarget" :items="onlineTargets" item-title="name" item-value="key" :label="message('选择设备', 'Choose device')" />
        <template v-if="!attempt && !historyOnly">
          <template v-for="parameter in runParameters" :key="parameter.name">
            <v-autocomplete v-if="parameter.type === 'boolean'" v-model="parameterValues[parameter.name]" :items="booleanChoices" :label="parameter.label || parameter.name" />
            <v-textarea v-else-if="parameter.type === 'json'" v-model="parameterValues[parameter.name]" :label="parameter.label || parameter.name" rows="2" spellcheck="false" />
            <v-text-field v-else v-model="parameterValues[parameter.name]" :label="parameter.label || parameter.name"
              :type="parameter.type === 'number' ? 'number' : 'text'" :step="parameter.type === 'number' ? 'any' : undefined" />
          </template>
        </template>
        <v-progress-linear v-if="activeRun" indeterminate />
        <v-alert v-if="runError || execution?.error" type="warning" variant="tonal" class="my-3">{{ runError || execution?.error }}</v-alert>
        <div v-if="execution" aria-live="polite">
          <strong>{{ runLabel(execution.state) }}</strong>
          <p class="text-caption">{{ [originLabel(execution.initiatedBy), targetLabel(execution.target)].filter(Boolean).join(" · ") }}</p>
          <ol class="ps-5 mt-2">
            <li v-for="step in execution.steps" :key="step.id">
              {{ ((step.startedAt - execution.startedAt) / 1000).toFixed(3) }}s · {{ step.label || step.action }} · {{ runLabel(step.state) }}
              <span v-if="observationLabel(step.detail?.state)"> · {{ observationLabel(step.detail?.state) }}</span>
              <span v-if="step.error"> · {{ step.error }}</span>
            </li>
          </ol>
        </div>
        <p v-if="attempt" class="text-caption mt-3">{{ message('执行编号', 'Execution ID') }} {{ attempt.id }}</p>
        <p v-if="historyOnly && !recentRuns.length" class="text-medium-emphasis">{{ message("暂无执行记录", "No runs yet") }}</p>
        <details v-if="recentRuns.length" :open="historyOnly" class="mt-3">
          <summary>{{ message('最近结果', 'Recent runs') }}</summary>
          <ol class="ps-5"><li v-for="run in recentRuns" :key="run.executionId">
            <v-btn variant="text" size="small" :disabled="activeRun" @click="showRecent(run)">{{ [new Date(run.startedAt).toLocaleString(), runLabel(run.state), originLabel(run.initiatedBy)].filter(Boolean).join(" · ") }}</v-btn>
          </li></ol>
        </details>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn v-if="!attempt && !historyOnly" color="primary" :disabled="!selectedTarget" @click="startRun">{{ message("执行", "Run") }}</v-btn>
        <v-btn v-if="activeRun" :loading="stopping" @click="stopRun">{{ message("停止", "Stop") }}</v-btn>
        <v-btn v-else-if="attempt && runError" @click="refreshRun">{{ message("回查结果", "Check result") }}</v-btn>
        <v-btn @click="runItem = undefined">{{ message("关闭", "Close") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.shortcut-catalog { container:shortcuts / inline-size; }
.shortcut-catalog :deep(.v-card-title) { white-space:normal; }
.shortcut-catalog :deep(.v-card-title > span:first-child) { color:var(--rr-muted); font-size:13px; font-variant-numeric:tabular-nums; }
.shortcut-filters { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr); gap:14px; margin-bottom:18px; }
.shortcut-filters > :only-child { grid-column:1/-1; }
.shortcut-rows :deep(.v-expansion-panel) { min-width:0; border-block-start:1px solid var(--rr-border); }
.shortcut-rows :deep(.v-expansion-panel-title) { min-height:58px; padding:12px 14px; gap:12px; }
.shortcut-heading { display:grid; gap:4px; min-width:0; overflow-wrap:anywhere; line-height:1.5; }
.shortcut-heading strong { font-size:15px; color:var(--rr-heading); }
.shortcut-heading span { font-size:12px; color:var(--rr-muted); }
.shortcut-run-icon, .shortcut-rows li::marker { color:var(--rr-accent-text); }
.shortcut-rows :deep(.v-expansion-panel-text__wrapper) { padding:4px 14px 18px; line-height:1.75; overflow-wrap:anywhere; }
.shortcut-condition { padding:10px 12px; margin-bottom:12px; background:var(--rr-subtle); border-radius:var(--rr-radius-m); }
.shortcut-condition strong { margin-inline-end:6px; color:var(--rr-accent-text); }
@container shortcuts (max-width:620px) {
  .shortcut-filters { grid-template-columns:minmax(0,1fr); }
  .shortcut-rows :deep(.v-expansion-panel-title) { padding-inline:4px; }
}
</style>
