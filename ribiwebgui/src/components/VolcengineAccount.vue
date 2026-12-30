<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { copyTextToClipboard } from "../clipboard";
import { volcengineName } from "../modelApiFamilies";
import { volcengineAccountRequest, type ApiModelService, type VolcengineCatalog } from "./apiModelCatalog";
import type { ApiModelLibraryRow } from "./modelLibraryPresentation";
import ModelUsage from "./ModelUsage.vue";

const props = defineProps<{
  group: ApiModelLibraryRow;
  account: ApiModelService;
  status?: VolcengineCatalog;
  selectedId: string;
  saving: boolean;
  loading: boolean;
  error: string;
  commit: (value: ReturnType<typeof volcengineAccountRequest>) => Promise<void>;
}>();
const emit = defineEmits<{
  close: [];
  refresh: [];
  settings: [serviceId: string];
}>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const accountName = computed(() => props.account.providerAccountName || volcengineName);
const name = ref(accountName.value === volcengineName ? "" : accountName.value);
const key = ref("");
const savedSeparate = computed(() => props.account.arkCredential === "separate");
const separate = ref(savedSeparate.value);
const arkKey = ref("");
const query = ref("");
const selected = ref(props.selectedId);
const copyState = ref<"copied" | "failed">();
watch(selected, () => { copyState.value = undefined; });
async function copyId(id: string) {
  const current = selected.value;
  try {
    await copyTextToClipboard(id);
    if (selected.value === current) copyState.value = "copied";
  } catch {
    if (selected.value === current) copyState.value = "failed";
  }
}
const selection = ref<HTMLElement[]>([]);
onMounted(async () => {
  if (!props.selectedId) return;
  await nextTick();
  selection.value[0]?.previousElementSibling?.scrollIntoView({ block: "start" });
});
const dirty = computed(() => Boolean(key.value.trim() || arkKey.value.trim() || separate.value !== savedSeparate.value
  || (name.value.trim() || volcengineName) !== accountName.value));
const needsArkKey = computed(() => separate.value && !savedSeparate.value);
const canSave = computed(() => Boolean((dirty.value || props.status?.status === "unconfigured")
  && (props.account.configured || key.value.trim()) && (!needsArkKey.value || arkKey.value.trim())));
const previous = computed(() => label("留空保留已保存密钥", "Blank keeps saved key"));
watch(separate, enabled => { if (!enabled) arkKey.value = ""; });

function save() {
  if (props.saving || !canSave.value) return;
  void props.commit(volcengineAccountRequest(name.value, key.value, props.account, separate.value, arkKey.value));
  key.value = "";
  arkKey.value = "";
}

const statusType = computed(() => props.status?.status === "ok" ? "success" : (!props.status || props.status.status === "pending") ? "info" : "warning");
const status = computed(() => {
  const state = props.status;
  switch (state?.status) {
    case "ok": return label(`方舟目录返回 ${state.count} 个模型。`, `Ark listed ${state.count} model${state.count === 1 ? "" : "s"}.`);
    case "auth-failed": return savedSeparate.value
      ? label("方舟 API Key 验证失败，请更新方舟密钥。", "Ark authentication failed. Update the separate Ark key.")
      : label("方舟未接受当前密钥。共用的 API Key 需要同时拥有语音和方舟权限。", "Ark rejected this key. A shared API key needs access to both speech and Ark.");
    case "forbidden": return label("当前密钥无权读取方舟模型目录，请检查方舟权限。", "This key cannot read the Ark catalog. Check its permissions.");
    case "unavailable": return label("暂时无法读取方舟模型目录，请重试。", "The Ark catalog is unavailable. Try again.");
    case "empty": return label("方舟未返回模型，请检查账号已开通的服务。", "Ark returned no models. Check the services enabled for this account.");
    case "unconfigured": return props.account.configured
      ? label("方舟尚未接入。留空保存可沿用原语音密钥，也可为方舟单独设置 API Key。", "Ark is not connected yet. Save with the key blank to reuse your speech key, or set a separate Ark key.")
      : label("请填写 API Key 后保存。", "Enter an API key and save.");
    case "pending": return props.loading ? label("正在读取方舟模型目录…", "Loading the Ark catalog…")
      : label("方舟尚未返回目录，请刷新。", "Ark has not returned the catalog yet. Refresh to check again.");
    default: return props.loading ? label("正在读取方舟模型目录…", "Loading the Ark catalog…")
      : label("尚未确认方舟模型目录。", "The Ark catalog has not been verified.");
  }
});
const models = computed(() => {
  const search = query.value?.trim().toLocaleLowerCase();
  const all = props.group.catalog?.allModels ?? [];
  return all.filter(model => !search || [model.label, model.id, model.kind, model.catalogReference ? label("仅供查看", "Reference only") : "",
    ...model.abilities.map(item => item.label)].some(value => value?.toLocaleLowerCase().includes(search)))
    .map(model => ({ ...model, title: model.label.replace(/\s*·\s*/g, "-") === model.id ? model.id : model.label }));
});
</script>

<template>
  <v-card :title="group.name" class="volcengine-card">
    <v-card-text>
      <form id="volcengine-account" class="account-form" @submit.prevent="save">
        <v-text-field v-model="name" :label="label('账号名称（可选）', 'Account name (optional)')" maxlength="128"
          :placeholder="label(volcengineName, 'Volcengine')" persistent-placeholder :disabled="saving" hide-details />
        <v-text-field v-model="key" type="password" autocomplete="new-password" maxlength="8192" :required="!account.configured"
          label="API Key" :placeholder="account.configured ? previous : undefined" persistent-placeholder :disabled="saving" hide-details />
        <v-alert :type="statusType" variant="tonal" density="compact" role="status">
          {{ status }}
          <a v-if="!savedSeparate && (props.status?.status === 'auth-failed' || props.status?.status === 'forbidden')"
            :href="'https://docs.volcengine.com/docs/ark/iam-api-key-best-practices?lang=' + label('zh', 'en')"
            class="text-decoration-underline text-current" target="_blank" rel="noopener noreferrer">
            {{ label("如何共用密钥", "How to share a key") }}
          </a>
          <template #append>
            <v-btn icon="mdi-refresh" size="small" variant="text" :aria-label="label('刷新方舟模型目录', 'Refresh Ark catalog')"
              :disabled="saving" :loading="loading" @click="emit('refresh')" />
          </template>
        </v-alert>
        <v-checkbox v-model="separate" :label="label('为方舟单独设置 API Key', 'Use a separate API key for Ark')"
          color="primary" :disabled="saving" density="compact" hide-details />
        <v-text-field v-if="separate" v-model="arkKey" type="password" autocomplete="new-password" maxlength="8192" :required="needsArkKey"
          :label="label('方舟 API Key', 'Ark API key')" :placeholder="savedSeparate ? previous : undefined" persistent-placeholder
          :hint="label('仅用于方舟，语音服务继续使用上方密钥。', 'Applies only to Ark. Speech keeps using the key above.')" persistent-hint :disabled="saving" />
        <p v-else-if="savedSeparate" class="text-body-2 text-warning" role="status">
          {{ label("保存后，方舟将改用上方密钥。", "Saving will switch Ark back to the key above.") }}
        </p>
        <v-alert v-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
      </form>
      <h3 class="text-subtitle-2 mt-4 mb-2">{{ group.catalog?.count }}</h3>
      <v-text-field v-if="(group.catalog?.allModels.length ?? 0) > 5" v-model="query" density="compact" prepend-inner-icon="mdi-magnify"
        :label="label('搜索模型或能力', 'Search models or capabilities')" hide-details clearable />
      <v-list density="compact">
        <template v-for="model in models" :key="model.serviceId">
          <v-list-item :title="model.title" :prepend-icon="model.abilities[0]?.icon" :active="selected === model.serviceId"
            :aria-expanded="selected === model.serviceId" @click="selected = selected === model.serviceId ? '' : model.serviceId">
            <template #subtitle>
              <span v-if="model.catalogReference">{{ label('仅供查看 · ', 'Reference only · ') }}</span>
              {{ model.abilities[0]?.label }}
            </template>
            <template #append><v-icon :icon="selected === model.serviceId ? 'mdi-chevron-up' : 'mdi-chevron-down'" /></template>
          </v-list-item>
          <section v-if="selected === model.serviceId" ref="selection" class="model-settings" :aria-label="model.label">
            <div class="model-identifier">
              <code v-if="model.title !== model.id">{{ model.id }}</code>
              <v-btn size="small" variant="text" :prepend-icon="copyState === 'copied' ? 'mdi-check' : 'mdi-content-copy'"
                @click="copyId(model.id)">{{ copyState === 'copied' ? label("已复制", "Copied") : label("复制型号 ID", "Copy model ID") }}</v-btn>
              <span v-if="copyState === 'failed'" role="status" class="text-caption">{{ label('请手动选择型号 ID 复制。', 'Select the model ID and copy it manually.') }}</span>
            </div>
            <p v-if="model.abilities.length > 1" class="text-body-2">{{ model.abilities.slice(1).map(item => item.label).join(label('、', ', ')) }}</p>
            <p v-if="model.catalogReference" class="text-body-2">{{ label('该模型列在方舟目录中，当前暂不支持调用。', 'Listed by Ark. Calls are not supported for this model yet.') }}</p>
            <ModelUsage v-else :kind="model.kind || 'llm'" :model-id="model.serviceId" />
            <v-btn v-if="model.speechSettings" variant="tonal" color="primary" size="small" prepend-icon="mdi-tune"
              :disabled="saving" @click="emit('settings', model.serviceId)">
              {{ model.kind === "tts" ? label("语音合成设置", "Text-to-speech settings") : label("语音识别设置", "Speech recognition settings") }}
            </v-btn>
            <v-btn v-if="model.sourceUrl" :href="model.sourceUrl" target="_blank" rel="noreferrer" variant="text" size="small"
              append-icon="mdi-open-in-new">{{ label("官方说明", "Documentation") }}</v-btn>
          </section>
        </template>
      </v-list>
      <p v-if="!models.length && query" class="text-body-2">{{ label('没有匹配的模型', 'No matching models') }}</p>
    </v-card-text>
    <v-card-actions>
      <v-spacer />
      <v-btn :disabled="saving" @click="emit('close')">{{ label("关闭", "Close") }}</v-btn>
      <v-btn form="volcengine-account" type="submit" color="primary" variant="tonal" :loading="saving" :disabled="!canSave">
        {{ label("保存", "Save") }}
      </v-btn>
    </v-card-actions>
  </v-card>
</template>

<style scoped>
.account-form { display: grid; gap: 12px; padding-block-start: 8px; grid-template-columns: minmax(0, 1fr); }
.volcengine-card :deep(.v-card-title), .volcengine-card :deep(.v-list-item-title),
.volcengine-card :deep(.v-list-item-subtitle) { white-space: normal; overflow-wrap: anywhere; -webkit-line-clamp: unset; }
.volcengine-card :deep(.v-list-item-title), .model-identifier code { user-select: text; }
.model-identifier { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.model-identifier code { min-width: 0; overflow-wrap: anywhere; }
.model-settings { padding: 10px 16px; border-inline-start: 2px solid var(--rr-border); overflow-wrap: anywhere; }
</style>
