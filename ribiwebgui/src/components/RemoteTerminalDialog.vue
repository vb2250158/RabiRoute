<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { RemoteTerminalClient, remoteShellLabel, supportsTerminalCommands, terminalStateLabel, type RemoteTerminal } from "../remoteTerminalClient";
import { userFacingError } from "../userFacingError";
import { useI18n } from "../i18n/index";
import { confirmDialog } from "./ui/confirmDialog";
import { browserUuid } from "../browserUuid";
import "@xterm/xterm/css/xterm.css";

const { t } = useI18n();
const props = defineProps<{ instanceId: string; name: string; token: string; ownerDeviceId?: string; version?: string; disabled?: boolean; selectActive?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const client = new RemoteTerminalClient(props.instanceId, props.token, undefined, props.ownerDeviceId);
const sessions = ref<RemoteTerminal[]>([]);
const shells = ref<string[]>([]);
const mode = ref<"interactive" | "background" | "resident">("interactive");
const command = ref("");
const supportsCommands = computed(() => supportsTerminalCommands(props.version));
const modes = computed(() => [
  { title: t("交互终端"), value: "interactive" },
  { title: t("后台命令"), value: "background" },
  { title: t("常驻服务"), value: "resident" }
]);
const shell = ref("cmd"); const cwd = ref("");
const current = ref<RemoteTerminal>(); const error = ref(""); const busy = ref(false); const blocked = ref(true);
const container = ref<HTMLElement>();
let terminal: Terminal | undefined; let fit: FitAddon | undefined; let observer: ResizeObserver | undefined;
let themeObserver: MutationObserver | undefined;
let stream: AbortController | undefined; let revision = 0; let disposed = false; let inputQueue = Promise.resolve(); let pendingBytes = 0;
const activeCount = computed(() => sessions.value.filter(item => ["starting", "running"].includes(item.state)).length);

function syncTerminalTheme() {
  if (!terminal || disposed) return;
  const style = getComputedStyle(document.documentElement);
  const background = style.getPropertyValue("--rr-canvas").trim() || "#101820";
  const foreground = style.getPropertyValue("--rr-text").trim() || "#dbe7ef";
  terminal.options.theme = {
    background, foreground, cursor: foreground, cursorAccent: background,
    selectionBackground: style.getPropertyValue("--rr-accent-strong").trim() || foreground,
    selectionForeground: style.getPropertyValue("--rr-on-accent-strong").trim() || background
  };
}

async function query() {
  const result = await client.request<{ shells: string[]; sessions: RemoteTerminal[] }>();
  if (disposed) return;
  shells.value = result.shells;
  sessions.value = result.sessions;
  if (!shells.value.includes(shell.value)) shell.value = shells.value[0] || "";
}
async function refresh() {
  busy.value = true; error.value = "";
  try {
    await inputQueue;
    await query();
    if (current.value) {
      const latest = sessions.value.find(item => item.terminalId === current.value?.terminalId);
      if (latest) await attach(latest);
      else {
        revision++;
        stream?.abort(); blocked.value = true; current.value = undefined;
        terminal?.reset(); error.value = t("原会话已不在列表中");
      }
    } else if (props.selectActive) {
      const active = sessions.value.filter(item => item.state === "running");
      if (active.length === 1) await attach(active[0]!);
    }
  } catch (reason) { error.value = userFacingError(reason); } finally { busy.value = false; }
}
async function initialize() {
  if (terminal) return;
  const [{ Terminal: NativeTerminal }, { FitAddon: NativeFit }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
  await nextTick(); if (disposed || !container.value) return;
  terminal = new NativeTerminal({ cursorBlink: true, scrollback: 2000, fontSize: 14 });
  syncTerminalTheme();
  fit = new NativeFit(); terminal.loadAddon(fit); terminal.open(container.value); fit.fit();
  terminal.onData(data => {
    const selected = current.value; const generation = revision;
    if (props.disabled || !selected || blocked.value || selected.state !== "running") return;
    if (pendingBytes + data.length > 65536) { blocked.value = true; error.value = "输入积压，已停止发送。请查询会话状态；未自动重放输入。"; return; }
    const codepoints = Array.from(data);
    for (let offset = 0; offset < codepoints.length; offset += 2048) {
      const part = codepoints.slice(offset, offset + 2048).join(""); pendingBytes += part.length;
      inputQueue = inputQueue.catch(() => undefined).then(async () => {
        if (props.disabled || blocked.value || generation !== revision || disposed) return;
        try {
          const receipt = await client.request<RemoteTerminal>({ action: "input", terminalId: selected.terminalId, sequence: selected.nextInputSequence, data: part });
          if (generation === revision) selected.nextInputSequence = receipt.nextInputSequence;
        } catch (reason) { if (generation === revision) { blocked.value = true; error.value = `${userFacingError(reason)}；请查询会话状态，输入未自动重发。`; } }
      }).finally(() => { pendingBytes -= part.length; });
    }
  });
  terminal.onResize(size => {
    if (props.disabled || !current.value || blocked.value) return;
    void client.request({ action: "resize", terminalId: current.value.terminalId, ...size }).catch(reason => { error.value = userFacingError(reason); });
  });
  observer = new ResizeObserver(() => fit?.fit()); observer.observe(container.value);
}
async function attach(session: RemoteTerminal) {
  const generation = ++revision;
  stream?.abort(); blocked.value = true; current.value = session; error.value = "";
  await initialize();
  if (generation !== revision || disposed || !terminal) return;
  terminal.reset(); terminal.focus();
  const controller = new AbortController(); stream = controller;
  blocked.value = session.state !== "running";
  void client.events(session.terminalId, controller.signal, event => {
    if (generation !== revision || disposed) return;
    if (event.type === "output") terminal?.write(event.data || "");
    if (event.type === "gap") terminal?.writeln("\r\n[较早输出已超出缓存范围]\r\n");
    if (["exit", "disconnected"].includes(event.type)) {
      blocked.value = true;
      session.state = event.type === "exit" ? "exited" : "unknown";
      if (event.type === "exit") session.exitCode = event.exitCode;
      terminal?.writeln(`\r\n[${event.type === "exit" ? `终端已退出：${event.exitCode ?? "—"}` : "远端连接已断开"}]`);
    }
  }).then(() => {
    if (!controller.signal.aborted && generation === revision && session.state === "running") {
      blocked.value = true; session.state = "unknown";
      error.value = t("输出连接已断开，请重新查询会话");
    }
  }).catch(reason => { if (!controller.signal.aborted && generation === revision) { blocked.value = true; if (session.state !== "exited") session.state = "unknown"; error.value = userFacingError(reason); } });
  if (!props.disabled && session.state === "running") await client.request({ action: "resize", terminalId: session.terminalId, cols: terminal.cols, rows: terminal.rows });
}
async function openTerminal() {
  const interactive = mode.value === "interactive";
  if (props.disabled || busy.value || !shell.value || (!interactive && (!supportsCommands.value || !command.value.trim()))) return;
  busy.value = true; error.value = "";
  const terminalId = browserUuid();
  try {
    const session = await client.request<RemoteTerminal>({
      action: "open", terminalId, shell: shell.value,
      ...(cwd.value.trim() ? { cwd: cwd.value.trim() } : {}),
      ...(!interactive ? { mode: mode.value, command: command.value } : {})
    });
    if (disposed) return;
    command.value = "";
    await query();
    if (!disposed) await attach(sessions.value.find(item => item.terminalId === terminalId) ?? session);
  } catch (reason) { error.value = `${userFacingError(reason)}。可查询终端列表核对结果；未自动重建会话。`; }
  finally { busy.value = false; }
}
async function exitTerminal(session: RemoteTerminal) {
  if (busy.value || !await confirmDialog({
    title: t("结束此终端？"),
    message: `${remoteShellLabel(session.shell)} · ${session.pid ?? "—"} · ${t("该会话及其中的子程序将结束。")}`,
    confirmText: t("结束终端")
  }) || disposed) return;
  busy.value = true; error.value = "";
  try { await client.request({ action: "close", terminalId: session.terminalId }); await query(); if (current.value?.terminalId === session.terminalId) blocked.value = true; }
  catch (reason) { error.value = userFacingError(reason); } finally { busy.value = false; }
}
onMounted(() => {
  themeObserver = new MutationObserver(syncTerminalTheme);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-rabiroute-theme", "data-rabiroute-theme-resource"] });
  void refresh();
});
onBeforeUnmount(() => { disposed = true; revision++; stream?.abort(); observer?.disconnect(); themeObserver?.disconnect(); terminal?.dispose(); });
</script>

<template>
  <v-dialog :model-value="true" max-width="1180" @update:model-value="value => { if (!value) emit('close'); }">
    <v-card>
      <v-card-title class="d-flex align-center justify-space-between"><span>{{ name }} · {{ t("终端命令") }}</span><v-btn icon="mdi-close" variant="text" aria-label="关闭终端窗口" @click="emit('close')" /></v-card-title>
      <v-card-text>
        <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}</v-alert>
        <v-alert v-if="disabled" type="info" variant="tonal" density="compact" class="mb-3">{{ t('终端已停用，仍可查询或结束已有会话。') }}</v-alert>
        <div class="d-flex flex-wrap ga-3 align-start mb-3">
          <v-autocomplete v-if="supportsCommands" :model-value="mode" :items="modes" :label="t('运行方式')" :disabled="busy || disabled"
            variant="outlined" density="compact" hide-details class="terminal-option" @update:model-value="mode = $event ?? mode" />
          <v-autocomplete :model-value="shell" :items="shells.map(value => ({ title: remoteShellLabel(value), value }))" :label="t('终端类型')"
            variant="outlined" density="compact" hide-details class="terminal-option" :disabled="busy || disabled" @update:model-value="shell = $event ?? shell" />
          <v-text-field v-model="cwd" :label="t('工作目录（可选）')" hide-details density="compact" class="terminal-directory" :disabled="busy || disabled" />
          <v-btn v-if="mode === 'interactive'" :loading="busy" :disabled="disabled || !shells.length" color="primary"
            prepend-icon="mdi-plus" @click="openTerminal">{{ t('新增终端') }}</v-btn>
          <v-btn :loading="busy" variant="tonal" prepend-icon="mdi-refresh" @click="refresh">查询终端</v-btn>
        </div>
        <div v-if="mode !== 'interactive' && supportsCommands" class="d-flex flex-wrap ga-3 align-start mb-3">
          <v-text-field v-model="command" :label="t('命令')" class="terminal-directory" :disabled="busy || disabled"
            :hint="mode === 'resident' ? t('服务由终端管理，结束会话将停止服务。') : t('命令完成后会话自动结束。')" persistent-hint
            density="compact" autocomplete="off" :spellcheck="false" />
          <v-btn color="primary" :loading="busy" :disabled="disabled || !shells.length || !command.trim()" prepend-icon="mdi-play"
            @click="openTerminal">{{ t(mode === 'resident' ? '启动服务' : '执行命令') }}</v-btn>
        </div>
        <div class="terminal-layout">
          <v-list class="terminal-sessions" density="compact" border rounded>
            <v-list-subheader>会话 · {{ activeCount }} 个运行中</v-list-subheader>
            <v-list-item v-for="session in sessions" :key="session.terminalId" :active="current?.terminalId === session.terminalId" @click="attach(session).catch(reason => { error = userFacingError(reason); })">
              <v-list-item-title>{{ remoteShellLabel(session.shell) }} · {{ session.pid || '—' }}</v-list-item-title>
              <v-list-item-subtitle>{{ t(terminalStateLabel(session.state)) }}<template v-if="session.state === 'exited' && session.exitCode != null"> ({{ session.exitCode }})</template> · {{ session.cwd }}</v-list-item-subtitle>
              <template #append><v-btn v-if="['starting','running'].includes(session.state)" icon="mdi-stop-circle-outline" :aria-label="t('结束终端') + ' · ' + (session.pid ?? session.shell)" variant="text" size="small" title="退出终端并结束子程序" :disabled="busy" @click.stop="exitTerminal(session)" /></template>
            </v-list-item>
            <p v-if="!sessions.length" class="text-body-2 pa-3">暂无终端，选择类型后新增。</p>
          </v-list>
          <div><div ref="container" class="remote-terminal" /><p class="text-caption mt-2">{{ t('关闭窗口会保留会话。结束终端会同时结束其中的子程序。') }}</p></div>
        </div>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>
<style scoped>
.terminal-option { flex: 1 1 140px; min-width: 0; }
.terminal-directory { flex: 3 1 220px; min-width: 0; }
.terminal-layout { display: grid; grid-template-columns: 260px minmax(0,1fr); gap: 16px; }
.terminal-sessions { max-height: 500px; overflow: auto; }
.remote-terminal { height: 460px; padding: 12px; background: var(--rr-canvas); border-radius: 8px; overflow: hidden; }
@media(max-width:800px) { .terminal-layout { grid-template-columns: minmax(0,1fr); } .terminal-sessions { max-height: 160px; } }
</style>
