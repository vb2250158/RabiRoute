<script setup lang="ts">
import { computed, ref } from "vue";
import { createDesktopPetClient, type DesktopPetDialogue } from "../../../../../ribiwebgui/src/desktopPetClient";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";

const props = defineProps<{ personaId: string }>();
const client = createDesktopPetClient(usePersonaService().fetch);
const groups = [
  { key: "work", title: "任务状态", cues: {
    thinking: "思考", working: "使用工具", editing: "修改文件", reading: "查资料",
    command: "运行命令", reviewing: "整理结果", waiting: "等待回复", completed: "任务完成", failed: "任务遇到问题"
  } },
  { key: "openers", title: "陪伴开场", cues: { watch: "一起看视频", play: "一起玩游戏", work: "一起工作" } },
  { key: "fallbacks", title: "操作提示", cues: {
    companionContextFailed: "陪伴资料读取失败", companionProcessingFailed: "陪伴处理暂未完成",
    companionFailed: "陪伴操作未完成", managerInterrupted: "连接暂时中断", actionUnavailable: "动作不可用",
    bubbleStyleSaved: "气泡样式已保存", bubbleStyleFailed: "气泡样式未保存", workBindingMissing: "找不到会话绑定",
    workSessionUnavailable: "无法打开原会话", workSettingsUnavailable: "无法打开消息连接器",
    speechDefaultFailed: "默认语音播报未保存"
  } }
] as const;
type Draft = { work: Record<string, string>; openers: Record<string, string>; fallbacks: Record<string, string>; idle: string };
const draft = ref<Draft>({ work: {}, openers: {}, fallbacks: {}, idle: "" });
const revision = ref<string | null>(null);
const baseline = ref("");
const dirty = computed(() => JSON.stringify(draft.value) !== baseline.value);
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const feedback = ref("");

function edit(dialogue: DesktopPetDialogue): Draft {
  const text = (value: DesktopPetDialogue["openers"] = {}) => Object.fromEntries(
    Object.entries(value).map(([key, line]) => [key, Array.isArray(line) ? line.join("\n") : line]));
  return { work: text(dialogue.work), openers: text(dialogue.openers), fallbacks: text(dialogue.fallbacks), idle: (dialogue.idle ?? []).join("\n") };
}

function pool(value: string): string[] {
  return [...new Set(value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean))];
}

function serialize(value: Draft): DesktopPetDialogue {
  const cues = (rows: Record<string, string>) => Object.fromEntries(
    Object.entries(rows).flatMap(([key, value]) => {
      const lines = pool(value);
      return lines.length ? [[key, lines.length === 1 ? lines[0]! : lines] as const] : [];
    }));
  return { openers: cues(value.openers), fallbacks: cues(value.fallbacks), work: cues(value.work), idle: pool(value.idle) };
}

function apply(dialogue: DesktopPetDialogue, currentRevision: string): void {
  draft.value = edit(dialogue);
  revision.value = currentRevision;
  baseline.value = JSON.stringify(draft.value);
}

async function load(): Promise<void> {
  if (loading.value || saving.value) return;
  loading.value = true;
  error.value = "";
  feedback.value = "";
  try {
    const result = await client.dialogue(props.personaId);
    if (!result.revision) throw new Error("当前桌宠服务暂时无法编辑台词。");
    apply(result.dialogue, result.revision);
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  if (!revision.value || !dirty.value || loading.value || saving.value) return;
  saving.value = true;
  error.value = "";
  feedback.value = "";
  try {
    const dialogue = serialize(draft.value);
    const pools = [
      ...Object.values(dialogue.openers), ...Object.values(dialogue.fallbacks),
      ...Object.values(dialogue.work ?? {}), dialogue.idle ?? []
    ].map(lines => typeof lines === "string" ? [lines] : lines);
    if (pools.some(lines => lines.length > 20 || lines.some(line => line.length > 1000))) {
      throw new Error("每种场景最多 20 句，每句最多 1000 字。");
    }
    const result = await client.dialogue(props.personaId, { revision: revision.value, dialogue });
    if (!result.revision) throw new Error("台词保存结果无法确认，请重新读取。");
    apply(result.dialogue, result.revision);
    feedback.value = "台词已保存";
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    saving.value = false;
  }
}

void load();
</script>

<template>
  <section aria-label="角色台词" class="pet-dialogue-editor">
    <h4>角色台词</h4>
    <v-progress-linear v-if="loading" indeterminate aria-label="正在读取台词" />
    <v-alert v-if="error" type="error" variant="tonal" density="compact">{{ error }}</v-alert>
    <template v-if="revision">
      <p class="text-body-2">每行一句，多句随机显示。状态提示留空时使用默认文字。</p>
      <v-expansion-panels variant="accordion">
        <v-expansion-panel title="闲时碎碎念">
          <v-expansion-panel-text>
            <v-textarea v-model="draft.idle" :disabled="saving || loading" label="闲时台词" rows="4" auto-grow
              hint="桌宠空闲时约每 4–6 分钟随机显示一次。清空后停止，碎碎念只显示气泡。" persistent-hint />
          </v-expansion-panel-text>
        </v-expansion-panel>
        <v-expansion-panel v-for="group in groups" :key="group.key" :title="group.title">
          <v-expansion-panel-text>
            <div class="pet-dialogue-fields">
              <v-textarea v-for="(label, cue) in group.cues" :key="cue"
                v-model="draft[group.key][cue]" :label="label" :disabled="saving || loading" rows="2"
                density="compact" auto-grow hide-details />
            </div>
          </v-expansion-panel-text>
        </v-expansion-panel>
      </v-expansion-panels>
      <div class="pet-dialogue-actions">
        <v-btn color="primary" :disabled="!dirty || loading" :loading="saving" @click="save">保存台词</v-btn>
        <v-btn v-if="error" variant="text" :disabled="saving || loading" @click="load">
          {{ dirty ? "放弃草稿并重新读取" : "重新读取" }}
        </v-btn>
        <span v-if="feedback && !dirty" role="status">{{ feedback }}</span>
      </div>
    </template>
    <v-btn v-else-if="error" variant="text" :disabled="loading" @click="load">重新读取</v-btn>
  </section>
</template>

<style scoped>
.pet-dialogue-editor, .pet-dialogue-fields { display: grid; gap: 12px; min-width: 0; }
.pet-dialogue-fields { grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); }
.pet-dialogue-actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
</style>
