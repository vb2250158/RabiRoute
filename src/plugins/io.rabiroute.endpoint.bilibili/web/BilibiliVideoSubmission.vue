<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";

const props = defineProps<{ accountRef: string; routeId: string; inboxUid?: string }>();
const { t } = useI18n();
type Category = { id: number; name: string; parentName: string };
type Profile = { name: string; openId: string };
type Receipt = { uploadRef: string; expiresAt: string };
type Action = "verify" | "inspect" | "upload" | "submit";
function blankDraft() {
  return {
    profile: undefined as Profile | undefined, categories: [] as Category[],
    file: "", sha256: "", bytes: 0, receipt: undefined as Receipt | undefined,
    title: "", description: "", category: null as number | null, tags: "",
    copyright: null as number | null, source: "", confirmed: false,
    busy: "" as Action | "", problem: "", uncertain: false, requestId: "", resourceId: ""
  };
}
const draft = ref(blankDraft());
const configured = computed(() => !!props.routeId && /^[A-Z][A-Z0-9_]{0,47}$/.test(props.accountRef));
const choices = computed(() => draft.value.categories.map(item => ({
  title: item.parentName + " / " + item.name, value: item.id
})));
const validFile = computed(() => {
  const file = draft.value.file.trim();
  return /\.(mp4|flv)$/i.test(file) && !/[<>:"|?*]/.test(file)
    && file.split(/[\\/]/).every(part => !!part && !/[. ]$/.test(part));
});
const submission = computed(() => {
  const d = draft.value;
  const tags = d.tags.split(/[,，]/u).map(s => s.trim()).filter(Boolean);
  if (!d.receipt || !d.title.trim() || !tags.length || [...tags.join(",")].length >= 200 ||
    !d.categories.some(item => item.id === d.category) || !d.copyright || (d.copyright === 2 && !d.source.trim())) return;
  return {
    uploadRef: d.receipt.uploadRef, title: d.title.trim(), description: d.description.trim(),
    category: d.category, tags, copyright: d.copyright, allowReprint: false,
    ...(d.copyright === 2 ? { repostSource: d.source.trim() } : {})
  };
});

watch(submission, () => { draft.value.confirmed = false; }, { flush: "sync" });
watch(() => draft.value.file, () => { draft.value.sha256 = ""; draft.value.bytes = 0; }, { flush: "sync" });
watch(() => [props.routeId, props.accountRef, props.inboxUid], () => { draft.value = blankDraft(); }, { flush: "sync" });
onScopeDispose(() => { draft.value = blankDraft(); });

async function execute(action: Action) {
  const d = draft.value;
  if (!configured.value || d.busy || d.uncertain || d.resourceId) return;
  if (action === "inspect" && (!d.profile || d.receipt || !validFile.value)) return;
  if (action === "upload" && (!d.profile || d.receipt || !validFile.value || !d.sha256)) return;
  if (action === "submit" && (!d.profile || !submission.value || !d.confirmed)) return;
  if (action === "verify" && d.profile) return;
  const base = "/api/bilibili/accounts/" + encodeURIComponent(props.accountRef);
  const file = d.file;
  const sha256 = d.sha256;
  d.busy = action;
  d.problem = "";
  d.requestId = "";
  let writePending = false;
  let verified = false;
  try {
    if (action === "inspect") {
      const response = await fetch(base + "/video-inspection", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ relativePath: file.trim() }), redirect: "error"
      });
      const result = await response.json();
      if (d !== draft.value || file !== d.file) return;
      if (!response.ok || result.code !== 0 || !/^[a-f0-9]{64}$/.test(result.sha256)
        || !Number.isSafeInteger(result.bytes) || result.bytes < 1) throw new Error();
      d.sha256 = result.sha256;
      d.bytes = result.bytes;
      return;
    }
    const profile = await fetch(base + "/profile", { redirect: "error", cache: "no-store" });
    const person = await profile.json();
    if (d !== draft.value) return;
    if (!profile.ok || person.code !== 0 || !person.openId || !person.name) throw new Error();
    if (action === "verify") {
      const response = await fetch(base + "/video-categories", { redirect: "error", cache: "no-store" });
      const result = await response.json();
      if (!response.ok || result.code !== 0 || !Array.isArray(result.items) || !result.items.length) throw new Error();
      d.categories = result.items;
      d.profile = { name: person.name, openId: person.openId };
      return;
    }
    if (person.openId !== d.profile?.openId) {
      draft.value = { ...blankDraft(), problem: t("投稿账号已变更，请重新核对。") };
      return;
    }
    verified = true;
    const uploading = action === "upload";
    if (uploading && (d.file !== file || d.sha256 !== sha256)) return;
    const body = uploading ? { relativePath: file.trim(), sha256 } : submission.value;
    if (!body || (!uploading && !d.confirmed)) return;
    writePending = true;
    const response = await fetch(base + (uploading ? "/video-uploads" : "/videos"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error"
    });
    d.requestId = response.headers.get("x-request-id") || "";
    const result = await response.json();
    d.requestId = result.requestId || d.requestId;
    if (!response.ok || result.code !== 0) {
      if (result.code === -1 && !result.uncertain && [400, 403, 422].includes(response.status)) writePending = false;
      throw new Error();
    }
    if (uploading) {
      if (!result.uploadRef || !result.expiresAt) throw new Error();
      d.receipt = { uploadRef: result.uploadRef, expiresAt: result.expiresAt };
    } else {
      if (!result.resourceId) throw new Error();
      d.resourceId = result.resourceId;
    }
  } catch {
    d.uncertain = writePending;
    if (action === "upload" && !writePending) d.sha256 = "";
    if (writePending) d.problem = t("操作结果待确认，请核对原请求和 B 站创作中心，避免重复提交。");
    else if (action === "inspect") d.problem = t("请检查投稿目录、文件路径和格式。");
    else if (!verified) d.problem = t("请检查账号授权、投稿权限和连接。");
    else d.problem = t("操作未完成，请检查投稿文件、分区和稿件信息。");
  } finally {
    d.busy = "";
    d.confirmed = false;
  }
}
</script>

<template>
  <div class="d-flex flex-column ga-3">
    <p v-if="!configured" class="text-body-2">{{ t("请先保存投稿账号引用。") }}</p>
    <v-btn v-else-if="!draft.profile" class="align-self-start" variant="tonal" color="primary"
      :loading="draft.busy === 'verify'" @click="execute('verify')">{{ t("核对投稿账号") }}</v-btn>
    <template v-else>
      <div class="text-body-2 text-break">
        {{ t("投稿账号") }} · <strong>{{ draft.profile.name }}</strong> · Open ID {{ draft.profile.openId }}
        <p v-if="inboxUid">{{ t("私信 UID") }} {{ inboxUid }} · {{ t("请确认两个授权对应同一账号。") }}</p>
      </div>
      <template v-if="!draft.resourceId && !draft.uncertain">
        <template v-if="!draft.receipt">
          <p class="text-body-2">{{ t("选择服务电脑投稿目录下的 MP4 或 FLV。检查文件时仅计算摘要，上传后仍需确认投稿。") }}</p>
          <v-text-field v-model="draft.file" :disabled="!!draft.busy" :label="t('视频相对路径')" placeholder="final/video.mp4"
            maxlength="800" density="compact" hide-details />
          <v-btn v-if="!draft.sha256" class="align-self-start" color="primary" variant="tonal" :disabled="!validFile"
            :loading="draft.busy === 'inspect'" @click="execute('inspect')">{{ t("检查视频文件") }}</v-btn>
          <p v-if="draft.sha256" class="text-caption text-break">{{ draft.bytes.toLocaleString() }} bytes · SHA-256 {{ draft.sha256 }}</p>
          <v-btn v-if="draft.sha256" class="align-self-start" color="primary" variant="tonal" :disabled="!validFile"
            :loading="draft.busy === 'upload'" @click="execute('upload')">{{ t("上传到 B 站") }}</v-btn>
        </template>
        <template v-else>
          <p class="text-body-2 text-break">{{ draft.file }} · {{ t("请在此时间前投稿") }} {{ new Date(draft.receipt.expiresAt).toLocaleString() }}</p>
          <v-text-field v-model="draft.title" :disabled="!!draft.busy" :label="t('视频标题')" maxlength="79" density="compact" hide-details />
          <v-autocomplete v-model="draft.category" :items="choices" :disabled="!!draft.busy"
            :label="t('投稿分区')" density="compact" hide-details />
          <v-text-field v-model="draft.tags" :label="t('标签（用逗号分隔）')" :disabled="!!draft.busy" maxlength="199" density="compact" hide-details />
          <v-textarea v-model="draft.description" :label="t('视频简介（选填）')" :disabled="!!draft.busy" maxlength="249" rows="2" density="compact" hide-details />
          <v-radio-group v-model="draft.copyright" inline :disabled="!!draft.busy" density="compact" hide-details>
            <v-radio :value="1" :label="t('原创')" /><v-radio :value="2" :label="t('转载')" />
          </v-radio-group>
          <v-text-field v-if="draft.copyright === 2" v-model="draft.source" :disabled="!!draft.busy" :label="t('转载来源')"
            maxlength="500" density="compact" hide-details />
          <v-checkbox v-model="draft.confirmed" :label="t('确认以此账号提交视频审核，禁止转载')" :disabled="!submission || !!draft.busy"
            density="compact" hide-details />
          <v-btn class="align-self-start" color="primary" :loading="draft.busy === 'submit'"
            :disabled="!submission || !draft.confirmed" @click="execute('submit')">{{ t("提交 B 站审核") }}</v-btn>
        </template>
      </template>
      <template v-if="draft.resourceId">
        <p role="status" class="text-body-2 text-break">{{ t("已提交审核，稿件 ID") }} {{ draft.resourceId }}</p>
        <v-btn class="align-self-start" variant="text" @click="draft = blankDraft()">{{ t("投稿下一个视频") }}</v-btn>
      </template>
    </template>
    <p v-if="draft.problem" role="alert" class="text-body-2 text-error">{{ draft.problem }}</p>
    <p v-if="draft.requestId" class="text-caption text-break">{{ t("请求 ID") }} {{ draft.requestId }}</p>
  </div>
</template>
