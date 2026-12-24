<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import WidgetFace from "./WidgetFace.vue";
import {
  newWidget, isBuiltin, widgetFile, widgetLink, saveWidget, readPhoto, parseWidget, widgetName,
  type EditorInput, type WidgetBehavior, type WidgetPack
} from "./widgetClient";

const props = defineProps<{ input: EditorInput; busy: boolean; error: string }>();
const emit = defineEmits<{
  close: []; save: [pack: WidgetPack, enabled: boolean, anchor?: number, behavior?: WidgetBehavior];
  remove: []; copy: [pack: WidgetPack]; refresh: [];
}>();
const { t } = useI18n();
const { item, imported } = props.input;
const pack = ref<WidgetPack>(JSON.parse(JSON.stringify(props.input.pack)));
const content = computed(() => pack.value.content);
const behavior = ref({ ...props.input.behavior });
const enabled = ref(item?.enabled ?? !imported);
const anchor = ref<number>();
const tab = ref("content");
const warn = ref("");
const info = ref("");
const ask = ref<"" | "discard" | "remove" | "restore">("");
const builtin = isBuiltin(pack.value.kind);
const localName = ref("");
const photo = ref<HTMLInputElement>();
const photoBusy = ref(false);
const git = ref("");
const shareLink = ref("");
const digest = computed(() => { try { return widgetFile(pack.value).hash; } catch { return ""; } });
const initial = JSON.stringify([pack.value, behavior.value, enabled.value]);
const dirty = computed(() => anchor.value !== undefined || initial !== JSON.stringify([pack.value, behavior.value, enabled.value]));
const fields = ["内容", "外观", "位置", "分享"];
const icons = ["mdi-text-box-outline", "mdi-palette-outline", "mdi-dots-grid", "mdi-share-variant-outline"];
const anchors = ["左上", "顶部居中", "右上", "左侧居中", "屏幕中心", "右侧居中", "左下", "底部居中", "右下"];
const showContent = computed(() => !builtin || pack.value.kind !== "agent-questions");
const privacyLabel = computed(() => {
  if (pack.value.kind === "agent-delivery") return t("隐藏电脑名、任务名和投递正文");
  if (pack.value.kind === "agent-completion") return t("隐藏电脑名和任务名");
  return t("隐藏会话标题");
});
const validSeconds = computed(() => {
  const n = behavior.value.completedRetentionSeconds;
  return pack.value.kind !== "agent-overlay" || (typeof n === "number" && Number.isSafeInteger(n) && n >= 0);
});
function close() {
  if (props.busy || photoBusy.value) return;
  if (dirty.value) ask.value = "discard";
  else emit("close");
}
function confirm() {
  const action = ask.value;
  ask.value = "";
  if (action === "discard") emit("close");
  if (action === "remove") emit("remove");
  if (action === "restore") pack.value.style = newWidget(pack.value.kind).style;
}
function submit() {
  warn.value = "";
  try {
    const result = parseWidget(pack.value);
    if (!validSeconds.value) throw new Error("请输入非负整数");
    const data = { ...behavior.value, enabled: enabled.value };
    emit("save", result, enabled.value, anchor.value, builtin ? data : undefined);
  } catch (e) { warn.value = userFacingError(e); tab.value = "content"; }
}
async function changePhoto() {
  const file = photo.value?.files?.[0];
  if (!file) return;
  photoBusy.value = true;
  warn.value = "";
  try { content.value.photo = await readPhoto(file); localName.value = file.name; }
  catch (e) { warn.value = userFacingError(e); }
  finally { photoBusy.value = false; if (photo.value) photo.value.value = ""; }
}
function exportFile() {
  info.value = warn.value = "";
  try { saveWidget(pack.value); info.value = t("组件包已导出"); }
  catch (e) { warn.value = userFacingError(e); }
}
async function copyLink() {
  info.value = warn.value = shareLink.value = "";
  try {
    const link = widgetLink(git.value);
    const file = widgetFile(pack.value);
    shareLink.value = link.archive + "#sha256=" + file.hash;
    await navigator.clipboard.writeText(shareLink.value);
    info.value = t("分享链接已复制");
  } catch (e) { warn.value = shareLink.value ? t("请手动复制链接") : userFacingError(e); }
}
</script>

<template>
  <v-dialog :model-value="true" max-width="950" :persistent="busy || !!ask || photoBusy" scrollable
    :aria-label="t(item ? '编辑组件' : '新建组件')" @update:model-value="!$event && close()">
    <v-card class="ws-editor">
      <header class="ws-bar">
        <h2>{{ t(imported ? (builtin ? "应用内置组件样式" : "添加到组件库") : item ? "编辑组件" : "新建组件") }}</h2>
        <v-btn icon="mdi-close" variant="text" size="small" :disabled="busy" :aria-label="t('关闭')" @click="close" />
      </header>
      <div class="ws-edit-grid">
        <aside>
          <div class="ws-demo" :class="{ 'ws-preview-off': !enabled }">
            <WidgetFace :pack="pack" />
          </div>
          <div class="ws-inline">
            <span><v-icon icon="mdi-palette-swatch-outline" /> {{ t(pack.style.theme === 'follow' ? '跟随外观主题' : pack.style.theme === 'accent' ? '自选强调色' : '独立配色') }}</span>
            <small class="ws-inline" data-no-i18n>
              <span v-if="!builtin">{{ content.width }} px</span>
              <v-icon :icon="enabled ? 'mdi-eye-outline' : 'mdi-eye-off-outline'" :title="t(enabled ? '已启用' : '已关闭')" />
            </small>
          </div>
          <p class="ws-sub">{{ t("预览使用示例内容，桌面以本机显示效果为准。") }}</p>
        </aside>
        <section class="ws-options">
          <div class="ws-tabs">
            <button v-for="(key, i) in ['content','style','position','share']" :key="key" type="button"
              :aria-pressed="tab === key" @click="tab = key; warn = ''; info = ''">
              <v-icon :icon="icons[i]" />{{ t(fields[i]) }}
            </button>
          </div>
          <div class="ws-fields" v-if="tab === 'content'">
            <v-alert v-if="imported" type="info" density="compact" variant="tonal">{{ t(builtin
              ? "保存会更新此内置组件的设计，点击行为和本机位置保持不变。"
              : "导入后作为新组件保存，默认关闭。") }}</v-alert>
            <v-text-field v-model="pack.name" :label="t('组件名称')" maxlength="40" hide-details density="comfortable" />
            <v-textarea v-if="pack.kind === 'note'" v-model="content.text" :label="t('便签内容')" rows="4" maxlength="600" counter />
            <v-text-field v-if="pack.kind === 'countdown'" v-model="content.date" type="date" :label="t('目标日期')" hide-details />
            <template v-if="pack.kind === 'photo'">
              <input ref="photo" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="changePhoto" />
              <v-btn variant="outlined" prepend-icon="mdi-image-plus-outline" :loading="photoBusy" @click="photo?.click()">{{ t("选择照片") }}</v-btn>
              <span v-if="localName" class="ws-sub" data-no-i18n>{{ localName }}</span>
              <p class="ws-sub">{{ t("照片将居中裁为方形，导出时会包含在组件包内。") }}</p>
            </template>
            <template v-if="pack.kind === 'clock'">
              <v-switch v-model="content.seconds" :label="t('显示秒数')" color="primary" hide-details inset density="compact" />
              <v-switch v-model="content.clock12" :label="t('使用 12 小时制')" color="primary" hide-details inset density="compact" />
            </template>
            <v-switch v-if="!builtin" v-model="content.title" :label="t('显示组件名称')" color="primary" hide-details inset density="compact" />
            <v-switch v-else-if="showContent" v-model="content.private" :label="privacyLabel" color="primary" hide-details inset density="compact" />
            <v-text-field v-if="pack.kind === 'agent-completion' || pack.kind === 'agent-delivery'" v-model.number="content.hold" type="number" min="1" max="60"
              :label="pack.kind === 'agent-delivery' ? t('正文停留时间') : t('通知停留时间')" :suffix="t('秒')" hide-details />
            <template v-if="builtin && !imported">
              <div v-if="behavior.clickAction">
                <h3>{{ t(pack.kind === 'agent-overlay' ? '点击任务时' : '点击通知时') }}</h3>
                <v-radio-group v-model="behavior.clickAction" density="compact" hide-details>
                  <v-radio value="open" :label="t('跳转到原会话')" />
                  <v-radio value="compose" :label="t('打开投递输入框')" />
                </v-radio-group>
              </div>
              <template v-if="pack.kind === 'agent-overlay'">
                <v-text-field v-model.number="behavior.completedRetentionSeconds" type="number" min="0" :label="t('完成后保留时间')"
                  :suffix="t('秒')" hide-details="auto" :error-messages="!validSeconds ? t('请输入非负整数') : ''" />
                <p class="ws-sub">{{ t("默认 180 秒（3 分钟）。设为 0 时，已完成的任务会一直保留，直到手动清除。") }}</p>
              </template>
              <p v-if="pack.kind === 'agent-questions'" class="ws-sub">{{ t("有新问题时自动弹出，直接在窗口选择或输入回答。") }}</p>
            </template>
            <p v-if="pack.author" class="ws-sub" data-no-i18n>{{ pack.author }} · v{{ pack.version }}</p>
          </div>
          <div v-else-if="tab === 'style'" class="ws-fields">
            <v-radio-group v-model="pack.style.theme" density="compact" hide-details>
              <v-radio value="follow" :label="t('跟随外观主题')" />
              <v-radio value="accent" :label="t('只固定强调色')" />
              <v-radio value="custom" :label="t('独立配色')" />
            </v-radio-group>
            <div class="ws-inline" v-if="pack.style.theme !== 'follow'">
              <label>{{ t("强调色") }} <input v-model="pack.style.accent" type="color" /></label>
              <label v-if="pack.style.theme === 'custom'">{{ t("背景色") }} <input v-model="pack.style.background" type="color" /></label>
            </div>
            <label class="ws-range">{{ t("背景不透明度") }}<input type="range" v-model.number="pack.style.opacity" min="50" max="100" /><span>{{ pack.style.opacity }}%</span></label>
            <label class="ws-range">{{ t("圆角") }}<input type="range" v-model.number="pack.style.radius" min="0" max="32" /><span>{{ pack.style.radius }} px</span></label>
            <template v-if="!builtin">
              <label class="ws-range">{{ t("宽度") }}<input type="range" v-model.number="content.width" min="168" max="460" /><span>{{ content.width }} px</span></label>
              <label class="ws-range" v-if="pack.kind !== 'photo'">{{ t("字号") }}<input type="range" v-model.number="content.size" min="12" max="48" /><span>{{ content.size }} px</span></label>
              <div class="ws-inline" v-if="pack.kind !== 'photo' || content.title">
                <span>{{ t("对齐方式") }}</span>
                <v-btn-toggle v-model="content.align" color="primary" mandatory divided density="compact">
                  <v-btn value="left" icon="mdi-format-align-left" :aria-label="t('左对齐')" />
                  <v-btn value="center" icon="mdi-format-align-center" :aria-label="t('居中')" />
                  <v-btn value="right" icon="mdi-format-align-right" :aria-label="t('右对齐')" />
                </v-btn-toggle>
              </div>
            </template>
            <p class="ws-sub">{{ t("关闭系统透明效果时，桌面会使用不透明底色。") }}</p>
            <v-btn variant="text" prepend-icon="mdi-restore" @click="ask = 'restore'">{{ t("恢复默认外观") }}</v-btn>
          </div>
          <div v-else-if="tab === 'position'" class="ws-fields">
            <h3>{{ t("桌面锚点") }}</h3>
            <div class="ws-anchors">
              <button type="button" v-for="(label, i) in anchors" :key="i" :aria-label="t(label)"
                :aria-pressed="(anchor ?? item?.anchor) === i" @click="anchor = i">
                <i></i>{{ t(label) }}
              </button>
            </div>
            <p class="ws-sub">{{ t("选择锚点并保存会重置拖动偏移。也可以直接在桌面拖动，系统会记住显示器和位置。") }}</p>
            <v-btn v-if="anchor !== undefined" variant="text" @click="anchor = undefined">{{ t("保留原位置") }}</v-btn>
          </div>
          <div v-else class="ws-fields">
            <v-text-field v-model="pack.author" maxlength="60" :label="t('作者（可选）')" hide-details density="compact" />
            <v-text-field v-model="pack.version" maxlength="24" :label="t('版本号')" placeholder="1.0.0" hide-details density="compact" />
            <p class="ws-sub">{{ t("导出包含名称、内容、图片和样式。请先移除私人内容。开关、设备、点击行为和位置不会导出。") }}</p>
            <v-btn variant="tonal" color="primary" prepend-icon="mdi-download-outline" @click="exportFile">{{ t("导出组件包") }}</v-btn>
            <code v-if="digest" data-no-i18n>SHA-256 · {{ digest }}</code>
            <h3>{{ t("通过 GitHub 分享") }}</h3>
            <p class="ws-sub">{{ t("将导出的原文件放到公开仓库，再粘贴文件链接。生成链接时附带当前设计的校验值。") }}</p>
            <v-text-field v-model="git" :label="t('GitHub 文件链接')" hide-details density="compact" @update:model-value="shareLink = ''" />
            <v-btn variant="outlined" :disabled="!git || !digest" @click="copyLink">{{ t("复制分享链接") }}</v-btn>
            <code v-if="shareLink && shareLink.endsWith(digest)" data-no-i18n>{{ shareLink }}</code>
            <p v-if="info" role="status">{{ info }}</p>
          </div>
        </section>
      </div>
      <v-alert v-if="error || warn" type="error" variant="tonal" role="alert" density="compact">
        {{ error || warn }} <v-btn v-if="error" size="small" variant="text" @click="emit('refresh')">{{ t("重新读取") }}</v-btn>
      </v-alert>
      <footer class="ws-bar">
        <div class="ws-tools">
          <v-switch v-model="enabled" inset color="primary" :label="t('在桌面显示')" density="compact" hide-details />
          <v-btn v-if="item && !builtin" variant="text" icon="mdi-content-copy" size="small" :aria-label="t('另存为新组件')" v-rr-tip="t('另存为新组件')" @click="emit('copy', pack)" />
          <v-btn v-if="item && !builtin" variant="text" icon="mdi-trash-can-outline" size="small" color="error" :aria-label="t('删除组件')" v-rr-tip="t('删除组件')" @click="ask = 'remove'" />
        </div>
        <div class="ws-tools">
          <v-btn variant="text" :disabled="busy || photoBusy" @click="close">{{ t("取消") }}</v-btn>
          <v-btn color="primary" :loading="busy" :disabled="photoBusy" @click="submit">{{ t(item ? '保存更改' : '添加组件') }}</v-btn>
        </div>
      </footer>
    </v-card>
  </v-dialog>
  <v-dialog :model-value="!!ask" max-width="410" @update:model-value="!$event && (ask = '')">
    <v-card class="ws-confirm">
      <h3>{{ t(ask === 'discard' ? '放弃未保存的更改？' : ask === 'restore' ? '恢复默认外观？' : '删除这个组件？') }}</h3>
      <p v-if="ask === 'remove'">{{ t("组件将从桌面和组件库中移除。") }} <strong data-no-i18n>{{ widgetName(pack, t) }}</strong></p>
      <div class="ws-tools"><v-btn variant="text" @click="ask = ''">{{ t("取消") }}</v-btn>
        <v-btn :color="ask === 'remove' ? 'error' : 'primary'" @click="confirm">{{ t("确认") }}</v-btn></div>
    </v-card>
  </v-dialog>
</template>
