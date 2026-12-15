<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "../i18n/index";
import PeerServerSelect from "./PeerServerSelect.vue";
import { requestApiModel } from "./apiModelCatalog";

type TransferItem = { kind?: string; id: string; name: string; model: string; provider: string };
type ManagerIdentity = { applicationGenerationId: string; managerInstanceId: string };
const props = defineProps<{ kind: string }>();
const emit = defineEmits<{ close: []; imported: [count: number] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const title = computed(() => label("从其他电脑导入", "Import from another computer"));
const device = ref("");
const services = ref<TransferItem[]>([]);
const selected = ref<string>();
const loading = ref(false);
const importing = ref(false);
const error = ref("");
const choice = computed(() => services.value.find(row => row.id === selected.value));
let identity: ManagerIdentity | undefined;
let request: AbortController | undefined;
onBeforeUnmount(() => request?.abort());

function message(cause: unknown) {
  const code = cause instanceof Error ? cause.message : "";
  switch (code) {
    case "HTTP_404":
    case "MODEL_SERVICE_TRANSFER_UPGRADE_REQUIRED":
      return label("请将两台电脑的模型服务更新到支持导入的版本。", "Update model services on both computers to a version that supports imports.");
    case "MODEL_SERVICE_ACCESS_DENIED":
    case "MODEL_SERVICE_TRANSFER_UNAVAILABLE":
      return label("请在本机打开控制台，并确认两台电脑在线且已登录同一 RabiLink 账号。", "Use the local console. Both computers must be online and signed into the same RabiLink account.");
    case "MODEL_SERVICE_SHARING_DISABLED":
      return label("来源电脑没有提供这项服务，请检查设备互联中的模型共享设置。", "Check model sharing on the source computer.");
    case "MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE":
      return label("本机暂不支持安全保存该订阅。", "This computer cannot store this subscription securely.");
    case "MODEL_SERVICE_LIMIT":
      return label("本机保存的服务数量已达上限。", "The saved service limit has been reached.");
    case "MODEL_SERVICE_MANAGER_CHANGED":
    case "MODEL_SERVICE_TRANSFER_CHANGED":
      return label("服务配置已变化，请重新读取后选择。", "The service changed. Reload and select it again.");
    default:
      return importing.value ? label("未能确认导入结果，请先刷新本机的服务列表。", "Import not confirmed. Check the local service list before trying again.")
        : label("读取失败，请检查来源电脑的连接并重试。", "Check the connection to the source computer and retry.");
  }
}

function call<T>(action: "list" | "import", target: ManagerIdentity, signal: AbortSignal, id?: string) {
  return requestApiModel<T>("/api/model-services/transfer/" + action, {
    method: "POST", signal, cache: "no-store",
    headers: {
      "content-type": "application/json",
      "x-rabiroute-expected-application-generation-id": target.applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id": target.managerInstanceId
    },
    body: JSON.stringify({ deviceId: device.value, kind: action === "list" ? props.kind : choice.value?.kind ?? props.kind, id })
  });
}

async function load(id: string) {
  if (importing.value) return;
  request?.abort();
  const { signal } = request = new AbortController();
  device.value = id;
  error.value = "";
  selected.value = undefined;
  identity = undefined;
  services.value = [];
  loading.value = Boolean(id);
  if (!id) return;
  try {
    const response = await fetch("/meta", { signal, cache: "no-store" });
    const target: ManagerIdentity = await response.json();
    if (!response.ok || !target.applicationGenerationId || !target.managerInstanceId) throw Error("MODEL_SERVICE_MANAGER_CHANGED");
    const result = await call<{ services: TransferItem[] }>("list", target, signal);
    if (signal.aborted) return;
    services.value = result.services.filter(item => props.kind !== "all" || item.kind);
    identity = target;
  } catch (cause) {
    if (!signal.aborted) error.value = message(cause);
  } finally { if (!signal.aborted) loading.value = false; }
}

async function confirm() {
  if (importing.value || !choice.value || !identity || !request) return;
  const { signal } = request;
  importing.value = true;
  error.value = "";
  try {
    const result = await call<{ imported: number }>("import", identity, signal, choice.value.id);
    if (!signal.aborted) emit("imported", result.imported);
  } catch (cause) {
    if (!signal.aborted) {
      error.value = message(cause);
      selected.value = undefined;
      services.value = [];
    }
  } finally { importing.value = false; }
}
</script>

<template>
  <v-dialog :model-value="true" :persistent="importing" max-width="540" scrollable :aria-label="title"
    @update:model-value="open => { if (!open && !importing) emit('close') }">
    <v-card :title="title">
      <v-card-text class="d-flex flex-column ga-4 pt-4">
        <PeerServerSelect :model-value="device" remote-only :label="label('来源电脑', 'Source computer')"
          :disabled="importing" @changed="load" />
        <v-progress-linear v-if="loading" indeterminate />
        <v-alert v-else-if="error" type="warning" variant="tonal" density="compact">
          {{ error }} <v-btn size="small" variant="text" @click="load(device)">{{ label('重新读取', 'Reload') }}</v-btn>
        </v-alert>
        <v-autocomplete v-else-if="services.length" v-model="selected" :items="services" :disabled="importing"
          :item-title="(item: TransferItem) => [item.name, item.provider.endsWith('-subscription') ? item.model : ''].filter(Boolean).join(' · ')" item-value="id"
          :label="label('选择服务', 'Choose service')" variant="outlined" density="compact" hide-details />
        <p v-else-if="device">{{ label('这台电脑没有可导入的 API 服务。请检查来源电脑的模型共享设置。', 'No matching services. Check model sharing on the source computer.') }}</p>
        <p class="text-body-2">{{ label('此 API 的连接和授权将加密保存在本机。模型会按类型加入模型库，后续更改不会自动同步。', 'This computer stores the encrypted connection and credentials. Models appear in the library by type. Later changes will not sync.') }}</p>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="importing" @click="emit('close')">{{ label('取消', 'Cancel') }}</v-btn>
        <v-btn color="primary" variant="tonal" :loading="importing" :disabled="!choice" @click="confirm">{{ label('导入到本机', 'Import to this computer') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
