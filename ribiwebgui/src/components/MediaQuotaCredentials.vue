<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { requestApiModel } from "./apiModelCatalog";

const props = defineProps<{
  provider: "autodl-comfyui" | "volcengine";
  connectionId: string;
  credentialSource: "saved" | "environment" | "none";
}>();
const emit = defineEmits<{ saved: [] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const autoDl = computed(() => props.provider === "autodl-comfyui");
const title = computed(() => (autoDl.value ? "AutoDL" : label("火山引擎", "Volcengine")) + label("额度查询", " quota"));
const open = ref(false);
const confirming = ref(false);
const saving = ref(false);
const warning = ref("");
const token = ref("");
const accessKeyId = ref("");
const secretAccessKey = ref("");
const project = ref("");
const valid = computed(() => confirming.value ? props.credentialSource === "saved"
  : Boolean(autoDl.value ? token.value.trim() : accessKeyId.value.trim() && secretAccessKey.value.trim()));
let pending: AbortController | undefined;

function resetFields() {
  token.value = accessKeyId.value = secretAccessKey.value = project.value = "";
}
function close() {
  pending?.abort();
  pending = undefined;
  open.value = confirming.value = saving.value = false;
  warning.value = "";
  resetFields();
}
watch(() => [props.provider, props.connectionId, props.credentialSource], close, { flush: "sync" });
onBeforeUnmount(close);

async function submit() {
  if (!open.value || saving.value || !valid.value || !props.connectionId) return;
  const controller = new AbortController();
  pending = controller;
  saving.value = true;
  warning.value = "";
  const clear = confirming.value;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
  let sent = false;
  try {
    const response = await fetch("/meta", { signal, cache: "no-store", redirect: "error" });
    if (!response.ok) throw Error();
    const identity = await response.json();
    if (pending !== controller) return;
    signal.throwIfAborted();
    if (!identity?.applicationGenerationId || !identity.managerInstanceId) throw Error();
    const body = JSON.stringify({
      provider: props.provider, connectionId: props.connectionId,
      ...(clear ? { clear: true } : autoDl.value ? { token: token.value.trim() }
        : { accessKeyId: accessKeyId.value.trim(), secretAccessKey: secretAccessKey.value.trim(), project: project.value.trim() || "default" }),
    });
    resetFields();
    sent = true;
    const result = await requestApiModel<{ credentialSource: string }>("/api/model-services/provider-quota/credentials", {
      method: "POST", signal, cache: "no-store", redirect: "error", body, headers: {
        "content-type": "application/json",
        "x-rabiroute-request-id": crypto.randomUUID(),
        "x-rabiroute-expected-application-generation-id": identity.applicationGenerationId,
        "x-rabiroute-expected-manager-instance-id": identity.managerInstanceId,
      },
    });
    if (pending !== controller) return;
    if (clear ? !["none", "environment"].includes(result?.credentialSource) : result?.credentialSource !== "saved") throw Error();
    close();
    emit("saved");
  } catch (cause) {
    if (pending !== controller) return;
    const status = (cause as { status?: number })?.status;
    warning.value = status === 401 || status === 403
      ? label("请在模型服务电脑上配置查询凭据。", "Configure quota access on the model host.")
      : sent ? label("未确认操作结果，请刷新额度后核对。", "Could not confirm the change. Refresh quota to check.")
      : label("无法连接模型服务，请稍后重试。", "Could not reach the model service. Try again later.");
  } finally {
    if (pending === controller) {
      pending = undefined;
      saving.value = false;
    }
  }
}
</script>

<template>
  <v-dialog :model-value="open" max-width="480" scrollable :persistent="saving" :aria-label="title"
    @update:model-value="value => value ? open = true : close()">
    <template #activator="{ props: trigger }">
      <v-btn v-bind="trigger" color="primary" size="small" variant="text" prepend-icon="mdi-key-outline">
        {{ credentialSource === "none" ? label("配置查询", "Set up quota") : label("管理查询", "Manage quota") }}
      </v-btn>
    </template>
    <v-card :title="title">
      <v-card-text>
        <p v-if="confirming">{{ label("清除本机保存的查询凭据？模型调用配置会保留。", "Clear the saved quota credentials on this computer? Model connections will be kept.") }}</p>
        <div v-else class="d-flex flex-column ga-4">
          <p class="text-body-2">{{ autoDl
            ? label("在 AutoDL 控制台的「设置」中获取开发者 Token，用于查询钱包余额。", "Get a developer token in AutoDL console settings to check your wallet balance.")
            : label("使用有权查询账户余额和语音资源包的访问密钥。", "Use an access key with permission to read your balance and speech packages.") }}</p>
          <p v-if="credentialSource === 'environment'" class="text-body-2">{{ label("保存后优先使用本机填写的凭据。", "Saved credentials take precedence over environment settings.") }}</p>
          <v-text-field v-if="autoDl" v-model="token" type="password" maxlength="8192" autocomplete="new-password" hide-details
            :disabled="saving" :label="label('开发者 Token', 'Developer token')" @keydown.enter.prevent="submit" />
          <template v-else>
            <v-text-field v-model="accessKeyId" type="password" maxlength="8192" autocomplete="new-password" hide-details :disabled="saving" label="Access Key ID" />
            <v-text-field v-model="secretAccessKey" type="password" maxlength="8192" autocomplete="new-password" hide-details :disabled="saving" label="Secret Access Key" />
            <v-text-field v-model="project" maxlength="128" autocomplete="off" hide-details :disabled="saving" placeholder="default" persistent-placeholder
              :label="label('语音项目（可选）', 'Speech project (optional)')" @keydown.enter.prevent="submit" />
          </template>
        </div>
        <v-alert v-if="warning" class="mt-3" type="warning" variant="tonal" density="compact">{{ warning }}</v-alert>
      </v-card-text>
      <v-card-actions class="flex-wrap">
        <v-btn v-if="credentialSource === 'saved' && !confirming" :disabled="saving" color="error" variant="text"
          @click="resetFields(); warning = ''; confirming = true">{{ label("清除凭据", "Clear credentials") }}</v-btn>
        <v-spacer />
        <v-btn variant="text" :disabled="saving" @click="close">{{ label("取消", "Cancel") }}</v-btn>
        <v-btn variant="flat" :color="confirming ? 'error' : 'primary'" :disabled="!valid" :loading="saving" @click="submit">
          {{ confirming ? label("确认清除", "Confirm removal") : label("保存并查询", "Save and check") }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
