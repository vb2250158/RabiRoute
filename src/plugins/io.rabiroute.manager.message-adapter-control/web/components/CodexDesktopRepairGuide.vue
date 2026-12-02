<script setup lang="ts">
import { ref, watch } from "vue";
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";

type RepairOffer = { id: string; version: string; restartRequired: boolean };
const props = defineProps<{ eligible: boolean }>();
const emit = defineEmits<{ repaired: [] }>();
const endpoint = "/api/agent-adapters/codex-desktop-repair";
const offer = ref<RepairOffer>();
const open = ref(false);
const applying = ref(false);
const error = ref("");

async function readOffer(signal?: AbortSignal, prompt = true) {
  const response = await fetch(endpoint, { signal });
  if (!response.ok) return;
  const { data } = await response.json() as { data?: RepairOffer | null };
  if (signal?.aborted) return;
  if (!data?.id || !data.version) { offer.value = undefined; open.value = false; return; }
  offer.value = data;
  error.value = "";
  let dismissed = false;
  try { dismissed = !!sessionStorage.getItem(`rabiroute:codex-repair-dismissed:${data.version}`); } catch { /* Browser storage is optional. */ }
  open.value = !prompt || !dismissed;
}

watch(() => props.eligible, async (eligible, _previous, onCleanup) => {
  if (!eligible) {
    if (!applying.value) { offer.value = undefined; open.value = false; }
    return;
  }
  const request = new AbortController();
  onCleanup(() => request.abort());
  try { await readOffer(request.signal); }
  catch { /* Connection diagnostics and existing queue use are independent. */ }
}, { immediate: true });

function close() {
  if (applying.value) return;
  try { if (offer.value) sessionStorage.setItem(`rabiroute:codex-repair-dismissed:${offer.value.version}`, "1"); } catch { /* Browser storage is optional. */ }
  open.value = false;
}

async function recheck() {
  try { await readOffer(undefined, false); emit("repaired"); }
  catch (cause) { error.value = userFacingError(cause); }
}

async function confirm() {
  const accepted = offer.value;
  if (!accepted || applying.value) return;
  applying.value = true;
  error.value = "";
  try {
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: accepted.id, install: true, restart: accepted.restartRequired }) });
    const body = await response.json();
    if (!response.ok || body.data?.state !== "connected") {
      error.value = userFacingError(body);
      return;
    }
    offer.value = undefined;
    open.value = false;
    emit("repaired");
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally { applying.value = false; }
}
</script>

<template>
  <v-btn v-if="offer && !open && eligible" variant="tonal" size="small" prepend-icon="mdi-wrench-outline" @click="open = true">
    {{ translateText('修复 Codex 直连') }}
  </v-btn>
  <v-dialog :model-value="open" :persistent="applying" max-width="520" @update:model-value="value => { if (!value) close(); }">
    <v-card v-if="offer" rounded="xl">
      <v-card-title>{{ translateText('修复 Codex Desktop 直连') }}</v-card-title>
      <v-card-text>
        <p>{{ translateText('安装 RabiRoute 开源补丁后，Rabi 会连接 Codex Desktop 使用的同一个后端。') }}</p>
        <p v-if="offer.restartRequired" class="mt-3">{{ translateText('此补丁需要重新启动 Codex Desktop。重启会中断正在运行的轮次，请先保存工作。') }}</p>
        <v-alert v-if="error" class="mt-3" type="warning" variant="tonal">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn :disabled="applying" variant="text" @click="close">{{ translateText('稍后') }}</v-btn>
        <v-btn v-if="!error" :loading="applying" color="primary" variant="tonal" @click="confirm">
          {{ translateText(offer.restartRequired ? '安装补丁并重启 Codex' : '安装补丁') }}
        </v-btn>
        <v-btn v-else variant="tonal" @click="recheck">{{ translateText('重新检查') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
