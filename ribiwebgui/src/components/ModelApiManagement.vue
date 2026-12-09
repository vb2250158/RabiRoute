<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { copyTextToClipboard } from "../clipboard";
import { useI18n } from "../i18n/index";
import { pageRefreshEvent } from "../managerApi";
import { peerManagerPath } from "../peerManagerTarget";
import { previewAccessDenied, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "../readPreviewCache";
import { userFacingError } from "../userFacingError";
import PeerServerSelect from "./PeerServerSelect.vue";

type ApiKey = { id: string; name: string; models: string[]; expiresAt: string | null };
type ApiModel = { id: string; name: string; ready: boolean; kind?: string; provider?: string };
type Settings = {
  keys: ApiKey[];
  models: ApiModel[];
  endpoints: Array<{ kind: "lan" | "relay"; label: string; url: string }>;
  unavailableProviders: string[];
};

const { isEnglish } = useI18n();
const props = defineProps<{ deviceId: string }>();
const emit = defineEmits<{ changed: [deviceId: string] }>();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const base = "/api/model-services/api-management";
const previewKey = (device: string) => ["model-api-management", device];
function readSettingsPreview(device: string): Settings | undefined {
  const read = device ? readPreview : readPersistentPreview;
  return read<Settings>(previewKey(device));
}
function writeSettingsPreview(device: string, value?: Settings): void {
  const write = device ? writePreview : writePersistentPreview;
  write(previewKey(device), value && {
    keys: value.keys.map(({ id, name, models, expiresAt }) => ({ id, name, models, expiresAt })),
    models: value.models.map(({ id, name, kind, provider }) => ({ id, name, kind, provider, ready: false })),
    endpoints: [],
    unavailableProviders: []
  });
}
const settings = ref(readSettingsPreview(props.deviceId));
const settingsConfirmed = ref(false);
const busy = ref(false);
const loading = ref(false);
const error = ref("");
const notice = ref("");
const mode = ref<"create" | "edit" | "delete" | "reveal">();
const selected = ref<ApiKey>();
const name = ref("");
const models = ref<string[]>([]);
const durationDays = ref<number>();
const generatedKey = ref("");
const clock = ref(Date.now());
const categories = [
  ["llm", "大语言模型", "Language"], ["tts", "语音合成", "Speech synthesis"],
  ["asr", "语音识别", "Transcription"], ["speaker", "说话人识别", "Speaker recognition"],
  ["image", "图像生成", "Image generation"], ["video", "视频生成", "Video generation"],
  ["search", "联网搜索", "Web search"]
];
const categoryLabels = computed(() => new Map(categories.map(([kind, zh, en]) => [kind, label(zh, en)])));
const durationOptions = computed(() => [
  ...[7, 30, 90, 180, 365].map(days => ({ value: days, title: label(`${days} 天`, `${days} days`) })),
  { value: 0, title: label("长期有效", "No expiry") }
]);
const modelChoices = computed(() => (settings.value?.models ?? []).map(model => ({
  id: model.id,
  title: model.name,
  category: categoryLabels.value.get(model.kind ?? "video") ?? "",
  details: [categoryLabels.value.get(model.kind ?? "video"), model.provider, model.ready ? undefined : label("未就绪", "Not ready")].filter(Boolean).join(" · "),
  props: { disabled: !model.ready }
})).sort((left, right) => left.category.localeCompare(right.category) || left.title.localeCompare(right.title)));
const hasReadyModels = computed(() => modelChoices.value.some(model => !model.props.disabled));
const modelNames = computed(() => new Map(settings.value?.models.map(model => [model.id, model.name])));
const example = computed(() => {
  const url = settings.value?.endpoints[0]?.url ?? "BASE_URL";
  return `curl -H "Authorization: Bearer YOUR_API_KEY" "${url}/models"`;
});
let expiryTimer: number | undefined;
let loadVersion = 0;

async function request<T>(suffix = "", method = "GET", body?: object): Promise<T> {
  const response = await fetch(peerManagerPath(props.deviceId, base + suffix), {
    method, cache: "no-store",
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
  });
  if (response.status === 401 || response.status === 403) {
    throw Object.assign(new Error(label("请从已登录的 RabiRoute 控制台管理 API Key。", "Open an authenticated RabiRoute console to manage API keys.")), { status: response.status });
  }
  if (response.status === 404 && !suffix) {
    throw Object.assign(new Error(label("所选电脑尚未提供模型 API 管理。", "The selected computer does not offer model API management yet.")), { status: response.status });
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => undefined);
    throw new Error(detail?.message || detail?.error || `HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

async function refresh() {
  const version = ++loadVersion;
  const device = props.deviceId;
  loading.value = true;
  error.value = "";
  try {
    const next = await request<Settings>();
    if (version === loadVersion) {
      settings.value = next;
      settingsConfirmed.value = true;
      writeSettingsPreview(device, next);
    }
  } catch (cause) {
    if (version === loadVersion) {
      if (previewAccessDenied((cause as { status?: number })?.status)) {
        settings.value = undefined;
        settingsConfirmed.value = false;
        generatedKey.value = "";
        mode.value = undefined;
        selected.value = undefined;
        writeSettingsPreview(device);
      }
      error.value = userFacingError(cause);
    }
  } finally {
    if (version === loadVersion) loading.value = false;
  }
}

function begin(action: "create" | "edit" | "delete", row?: ApiKey) {
  if (!settingsConfirmed.value) return;
  error.value = "";
  notice.value = "";
  selected.value = row;
  name.value = "";
  models.value = [];
  durationDays.value = action === "create" ? 30 : undefined;
  mode.value = action;
}


function close() {
  if (busy.value) return;
  generatedKey.value = "";
  mode.value = undefined;
  error.value = "";
}

async function save() {
  if (busy.value || !settingsConfirmed.value) return;
  const device = props.deviceId;
  busy.value = true;
  error.value = "";
  try {
    if (mode.value === "delete" && selected.value) {
      await request(`/keys/${selected.value.id}`, "DELETE");
      mode.value = undefined;
    } else {
      if (typeof durationDays.value !== "number") return;
      const expiresInDays = durationDays.value || null;
      if (mode.value === "create") {
        const created = await request<{ apiKey: string }>("/keys", "POST", { name: name.value.trim(), models: models.value, expiresInDays });
        generatedKey.value = created.apiKey;
        mode.value = "reveal";
      } else if (mode.value === "edit" && selected.value) {
        await request(`/keys/${selected.value.id}`, "PATCH", { expiresInDays });
        mode.value = undefined;
      }
    }
    writeSettingsPreview(device);
    await refresh();
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    busy.value = false;
  }
}

async function copy(value: string) {
  notice.value = "";
  error.value = "";
  try {
    await copyTextToClipboard(value);
    notice.value = label("已复制", "Copied");
  } catch (cause) {
    error.value = userFacingError(cause);
  }
}

function trackExpiry() {
  window.clearTimeout(expiryTimer);
  const now = Date.now();
  clock.value = now;
  const nextExpiry = Math.min(...(settings.value?.keys ?? [])
    .flatMap(row => row.expiresAt ? [Date.parse(row.expiresAt)] : [])
    .filter(value => value > now));
  expiryTimer = Number.isFinite(nextExpiry)
    ? window.setTimeout(trackExpiry, Math.min(nextExpiry - now, 2_147_483_647))
    : undefined;
}

onMounted(() => {
  trackExpiry();
  void refresh();
  window.addEventListener(pageRefreshEvent, refresh);
});
watch(settings, trackExpiry);
watch(() => props.deviceId, device => {
  settings.value = readSettingsPreview(device);
  settingsConfirmed.value = false;
  notice.value = "";
  void refresh();
});
onUnmounted(() => {
  loadVersion += 1;
  window.removeEventListener(pageRefreshEvent, refresh);
  window.clearTimeout(expiryTimer);
});
</script>

<template>
  <section class="model-api">
    <PeerServerSelect class="api-host" :model-value="deviceId" :label="label('模型服务电脑', 'Model host')"
      :disabled="busy || Boolean(mode)" @changed="emit('changed', $event)" />
    <v-progress-linear v-if="loading && !settings" indeterminate color="primary" />
    <v-alert v-if="error && !mode" type="error" variant="tonal">{{ error }}</v-alert>
    <div v-if="notice && !mode" role="status">{{ notice }}</div>

    <template v-if="settings">
      <section v-if="settingsConfirmed" class="api-section">
        <h2>{{ label("访问地址", "API addresses") }}</h2>
        <div v-for="endpoint in settings.endpoints" :key="endpoint.url" class="api-address">
          <span>{{ endpoint.kind === "lan" ? label("局域网", "LAN") : label("广域网中转", "WAN relay") }} · {{ endpoint.label }}</span>
          <code>{{ endpoint.url }}</code>
          <v-btn variant="text" prepend-icon="mdi-content-copy" @click="copy(endpoint.url)">{{ label("复制", "Copy") }}</v-btn>
        </div>
        <p v-if="!settings.endpoints.length">{{ label("暂无外部访问地址。启用局域网访问或连接 RabiLink 中转后，刷新此页。", "No external addresses. Enable LAN access or connect RabiLink Relay, then refresh.") }}</p>
        <details v-if="settings.endpoints.length">
          <summary>{{ label("调用示例", "Request example") }}</summary>
          <div class="api-address">
            <code>{{ example }}</code>
            <v-btn variant="text" prepend-icon="mdi-content-copy" @click="copy(example)">{{ label("复制", "Copy") }}</v-btn>
          </div>
          <p>{{ label("文字用 /chat/completions，语音用 /audio/speech 或 /audio/transcriptions，搜索用 /search。图像和视频分别通过 /images 和 /videos 提交任务，提交时带上 Idempotency-Key。", "Use /chat/completions for text, /audio/speech or /audio/transcriptions for audio and /search for web search. Submit image and video jobs at /images and /videos with an Idempotency-Key.") }}</p>
        </details>
      </section>

      <section class="api-section">
        <div class="api-section-header">
          <h2>API Key</h2>
          <v-btn color="primary" variant="tonal" prepend-icon="mdi-plus" :disabled="!hasReadyModels" @click="begin('create')">{{ label("添加 API Key", "Add API key") }}</v-btn>
        </div>
        <v-alert v-if="settings.unavailableProviders.length" type="warning" variant="tonal" density="compact">
          {{ label("暂时无法读取下列模型来源", "Model sources currently unavailable") }} · {{ settings.unavailableProviders.join(", ") }}
        </v-alert>
        <v-table v-if="settings.keys.length" density="compact" class="api-keys">
          <thead><tr>
            <th>{{ label("名称", "Name") }}</th><th>{{ label("授权模型", "Allowed models") }}</th>
            <th>{{ label("有效期", "Expiry") }}</th><th>{{ label("操作", "Actions") }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="row in settings.keys" :key="row.id">
              <td>{{ row.name }}</td>
              <td>{{ row.models.map(id => modelNames.get(id) ?? id).join(", ") }}</td>
              <td>
                {{ row.expiresAt ? new Date(row.expiresAt).toLocaleString() : label("长期有效", "No expiry") }}
                <v-chip v-if="row.expiresAt && Date.parse(row.expiresAt) <= clock" size="small" color="warning" class="ms-2">{{ label("已过期", "Expired") }}</v-chip>
              </td>
              <td class="key-actions">
                <v-btn variant="text" size="small" :disabled="!settingsConfirmed" @click="begin('edit', row)">{{ label("修改有效期", "Edit expiry") }}</v-btn>
                <v-btn variant="text" color="error" size="small" :disabled="!settingsConfirmed" @click="begin('delete', row)">{{ label("删除", "Delete") }}</v-btn>
              </td>
            </tr>
          </tbody>
        </v-table>
        <p v-else>{{ label("还没有 API Key。", "No API keys yet.") }}</p>
      </section>
    </template>

    <v-dialog :model-value="Boolean(mode)" max-width="640" :persistent="busy || mode === 'reveal'" @update:model-value="open => { if (!open) close(); }">
      <v-card>
        <v-card-title v-if="mode === 'create'">{{ label("添加 API Key", "Add API key") }}</v-card-title>
        <v-card-title v-else-if="mode === 'edit'">{{ label("修改有效期", "Edit expiry") }} · {{ selected?.name }}</v-card-title>
        <v-card-title v-else-if="mode === 'delete'">{{ label("删除 API Key", "Delete API key") }}</v-card-title>
        <v-card-title v-else>{{ label("已创建 API Key", "API key created") }}</v-card-title>
        <v-card-text class="api-dialog-content">
          <v-alert v-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
          <template v-if="mode === 'create'">
            <v-text-field v-model="name" :label="label('名称', 'Name')" maxlength="100" variant="outlined" density="compact" hide-details />
          </template>
          <template v-if="mode === 'create' || mode === 'edit'">
            <p v-if="mode === 'edit'">
              {{ selected?.expiresAt
                ? label(`当前到期时间 ${new Date(selected.expiresAt).toLocaleString()}`, `Current expiry ${new Date(selected.expiresAt).toLocaleString()}`)
                : label("当前长期有效", "Currently no expiry") }}
            </p>
            <v-autocomplete v-model="durationDays" :items="durationOptions" :label="label('有效期', 'Validity')"
              :hint="label('从保存时开始计算。', 'Starts when saved.')" persistent-hint variant="outlined" density="compact" />
          </template>
          <v-autocomplete v-if="mode === 'create'" v-model="models" :items="modelChoices" item-value="id"
            :filter-keys="['title', 'raw.details', 'raw.id']" :label="label('授权模型', 'Allowed models')"
            multiple chips closable-chips variant="outlined" density="compact"
            :no-data-text="label('没有匹配的模型', 'No matching models')">
            <template #item="{ props: itemProps, item }">
              <v-list-item v-bind="itemProps" :subtitle="item.raw.details" />
            </template>
          </v-autocomplete>
          <p v-if="mode === 'delete'">{{ label(`删除「${selected?.name}」后，持有者将无法再用它调用模型或读取结果。`, `Deleting “${selected?.name}” ends access to models and results for this key.`) }}</p>
          <template v-if="mode === 'reveal'">
            <p>{{ label("请现在复制并保存。完整密钥只显示这一次。", "Copy and store this key now. The full key is shown only once.") }}</p>
            <v-text-field :model-value="generatedKey" readonly variant="outlined" density="compact" hide-details aria-label="API Key" />
            <p v-if="notice" role="status">{{ notice }}</p>
          </template>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn :disabled="busy" @click="close">{{ mode === 'reveal' ? label("完成", "Done") : label("取消", "Cancel") }}</v-btn>
          <v-btn v-if="mode === 'reveal'" color="primary" variant="tonal" @click="copy(generatedKey)">{{ label("复制密钥", "Copy key") }}</v-btn>
          <v-btn v-else :color="mode === 'delete' ? 'error' : 'primary'" variant="tonal" :loading="busy"
            :disabled="(mode === 'create' && (!name.trim() || !models.length)) || ((mode === 'create' || mode === 'edit') && typeof durationDays !== 'number')"
            @click="save">{{ mode === 'delete' ? label("删除", "Delete") : label("保存", "Save") }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </section>
</template>

<style scoped>
.model-api, .api-section, .api-dialog-content { display: grid; min-width: 0; gap: 12px; }
.model-api { gap: 18px; }
.api-host { width: min(100%, 25rem); }
.api-section { border: 1px solid var(--rr-border); background: var(--rr-surface); border-radius: 8px; padding: 14px; }
.api-section-header, .api-address { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; }
.api-section-header { justify-content: space-between; }
.api-section h2 { font-size: 17px; margin: 0; color: var(--rr-heading); }
.api-address code { flex: 1 1 280px; min-width: 0; overflow-wrap: anywhere; user-select: all; }
.api-keys { background: transparent; }
.key-actions { white-space: nowrap; }
summary { cursor: pointer; }
</style>
