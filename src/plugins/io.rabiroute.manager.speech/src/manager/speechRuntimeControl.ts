import { getTimeoutMs, readTimeoutOverrides } from "@rabiroute/host-api/shared/timeoutSettings";
import { SpeechRuntimeControlError } from "@rabiroute/host-api/shared/speechErrors";
export { SpeechRuntimeControlError } from "@rabiroute/host-api/shared/speechErrors";
import { stickySpeechAuthority, awaitSpeechAuthority, type SpeechAuthorityGuard } from "@rabiroute/host-api/shared/speechRequestAuthority";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { request as requestDirect, type IncomingMessage } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import type {
  SpeechRuntimeControlResult,
  SpeechRuntimeStatus
} from "@rabiroute/host-api/shared/speechControlContract";
import { localSpeechEndpoint, normalizeLocalSpeechServiceUrl } from "@rabiroute/host-api/speech/localSpeechClient";
import { inspectLocalSpeechService } from "./speechServiceStatus.js";
import { prepareStableSpeechExecutable } from "./speechStableExecutable.js";
import { packagedSpeechPython, speechPackageRoot, speechCoreDependencyFiles } from "./speechDependencies.js";

const execFileAsync = promisify(execFile);
const assistantLocalProvider = "fireredasr2";
const assistantLocalModel = "fireredasr2-aed";
const assistantTranscribePath = "/v1/internal/assistant-transcribe";

async function readAssistantAudioJson(response: IncomingMessage, status: number, maximum: number): Promise<unknown> {
  try {
    if (response.statusCode !== status || response.headers["content-type"] !== "application/json") return undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > maximum) return undefined;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { response.destroy(); }
}

// pip creates its --target directory before installing packages. Check the core
// API and microphone modules before using that directory; startup health still
// verifies the actual imports and runtime, including their transitive dependencies.

type RuntimeChild = Pick<ChildProcess, "exitCode" | "pid" | "unref"> &
  Partial<Pick<ChildProcess, "stdout" | "stderr" | "signalCode">>;

type RuntimeOwner = {
  pid: number;
  owned: boolean;
};

export type SpeechRuntimeControlOptions = {
  rootDir: string;
  packageRoot?: string;
  serviceUrl(): string;
  /** The configuration owner chooses managed allocation; configured URLs remain explicit. */
  managedEndpoint?(): boolean;
  ensureDependencies?: (allowFirstInstall: boolean) => Promise<void>;
  platform?: NodeJS.Platform;
  existsSync?: typeof fs.existsSync;
  inspect?: (serviceUrl: string) => Promise<SpeechRuntimeStatus>;
  spawnRuntime?: (command: string, args: string[], options: Parameters<typeof spawn>[2]) => RuntimeChild;
  inspectOwner?: (port: number, expectedExecutable: string, expectedHostScript: string) => Promise<RuntimeOwner | null>;
  killProcessTree?: (pid: number) => Promise<void>;
  wait?: (milliseconds: number) => Promise<void>;
  now?: () => number;
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
};

function wait(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function isLocalSpeechHost(value: string): boolean {
  const hostname = value.replace(/^\[|\]$/g, "").toLowerCase();
  const localAddresses = Object.values(os.networkInterfaces()).flatMap(items => (items ?? []).map(item => item.address.toLowerCase()));
  return ["localhost", "::1", os.hostname().toLowerCase(), ...localAddresses].includes(hostname) || /^127\./.test(hostname);
}

function servicePort(serviceUrl: string): number {
  const parsed = new URL(normalizeLocalSpeechServiceUrl(serviceUrl));
  if (!isLocalSpeechHost(parsed.hostname)) {
    throw new SpeechRuntimeControlError("该语音地址属于远端服务，本机无法管理其进程；请通过来源电脑的 Manager 启动或停止。语音 HTTP 调用仍可使用此地址。", 409);
  }

  if (parsed.protocol !== "http:") {
    throw new SpeechRuntimeControlError("WebGUI 只能启动本机 HTTP RabiSpeech 服务。", 409);
  }
  const port = Number(parsed.port || "80");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new SpeechRuntimeControlError("RabiSpeech 服务端口无效。", 409);
  }
  return port;
}

async function inspectWindowsRuntimeOwner(
  port: number,
  expectedExecutable: string,
  expectedHostScript: string
): Promise<RuntimeOwner | null> {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$port = [int]$env:RABIROUTE_SPEECH_PORT",
    "$expectedExe = [System.IO.Path]::GetFullPath($env:RABIROUTE_SPEECH_EXE)",
    "$expectedHost = [System.IO.Path]::GetFullPath($env:RABIROUTE_SPEECH_HOST_SCRIPT)",
    // NetTCPIP's cold module/CIM initialization can exceed the plugin's entire
    // retirement deadline. The OS TCP table gives PIDs without that module;
    // the process identity check below still decides whether stopping is allowed.
    "$netstatPath = [System.IO.Path]::Combine($env:SystemRoot, 'System32', 'netstat.exe')",
    "if (-not [System.IO.Path]::IsPathRooted($netstatPath)) { throw 'Windows system directory is unavailable.' }",
    "$ownerPids = @()",
    "$knownStates = @('BOUND', 'CLOSED', 'CLOSE_WAIT', 'CLOSING', 'DELETE_TCB', 'ESTABLISHED', 'FIN_WAIT_1', 'FIN_WAIT_2', 'LAST_ACK', 'LISTENING', 'SYN_RECEIVED', 'SYN_SENT', 'TIME_WAIT')",
    // Windows exposes IPv4 and IPv6 in separate netstat protocol tables.
    // Both must be valid before the absence of a listener can be confirmed.
    "foreach ($protocol in @('tcp', 'tcpv6')) {",
    "$netstatLines = @(& $netstatPath -ano -p $protocol)",
    "if ($LASTEXITCODE -ne 0) { throw 'Windows TCP table query failed.' }",
    "$hasHeader = $false",
    "foreach ($line in $netstatLines) {",
    "  if ($line -match '^\\s*\\S+\\s+.+\\s+PID\\s*$' -and $line -notmatch '^\\s*TCP\\s') { $hasHeader = $true; continue }",
    "  if ($line -notmatch '^\\s*TCP(?:\\s|$)') { if ($hasHeader -and $line.Trim()) { throw 'Unknown Windows TCP table record.' }; continue }",
    "  $columns = @($line.Trim() -split '\\s+')",
    "  if ($columns.Count -ne 5) { throw 'Malformed Windows TCP table record.' }",
    "  if ($columns[1] -notmatch '^(?:\\[[^\\]]+\\]|[^:]+):([0-9]+)$') { throw 'Malformed Windows TCP local endpoint.' }",
    "  $localPort = 0; if (-not [int]::TryParse($Matches[1], [ref]$localPort) -or $localPort -lt 1 -or $localPort -gt 65535) { throw 'Invalid Windows TCP local port.' }",
    "  $localHost = $columns[1].Substring(0, $columns[1].LastIndexOf(':')).Trim('[', ']'); $localAddress = $null",
    "  if (-not [System.Net.IPAddress]::TryParse($localHost, [ref]$localAddress)) { throw 'Invalid Windows TCP local address.' }",
    "  if ($localPort -ne $port) { continue }",
    "  if ($knownStates -cnotcontains $columns[3]) { throw 'Unknown Windows TCP state.' }",
    "  if ($columns[3] -cne 'LISTENING') { continue }",
    "  $listenerPid = 0; if (-not [int]::TryParse($columns[4], [ref]$listenerPid) -or $listenerPid -le 0) { throw 'Invalid Windows TCP listener PID.' }",
    "  $ownerPids += $listenerPid",
    "}",
    // Headers are localized; PID and TCP are fixed OS field/protocol names.
    // An empty or unrecognized response must not become an offline confirmation.
    "if (-not $hasHeader) { throw 'Windows TCP table header is missing.' }",
    "}",
    "$pids = @($ownerPids | Select-Object -Unique)",
    "if ($pids.Count -eq 0) { Write-Output 'null'; exit 0 }",
    "if ($pids.Count -ne 1) { throw \"RabiSpeech port has multiple owners.\" }",
    "$targetPid = [int]$pids[0]",
    // A verified executable already satisfies the existing OR ownership rule.
    // Avoid loading CIM and reading the command line for that sufficient fact.
    "$nativeProcess = $null; try { $nativeProcess = [System.Diagnostics.Process]::GetProcessById($targetPid) } catch { throw 'RabiSpeech port owner disappeared.' }",
    "try {",
    "  $exitState = $null; try { $exitState = $nativeProcess.HasExited } catch { }; if ($exitState -is [bool] -and $exitState) { throw 'RabiSpeech port owner disappeared.' }; $nativeStateKnown = $exitState -is [bool]",
    "  $canReuseExecutable = $false; try { $heldHandle = $nativeProcess.Handle; $canReuseExecutable = [bool]$heldHandle -and $heldHandle -ne [System.IntPtr]::Zero } catch { }",
    "  $actualExe = ''; try { $module = $nativeProcess.MainModule; if ($module -and $module.FileName) { $actualExe = [System.IO.Path]::GetFullPath([string]$module.FileName) } } catch { }",
    "  $exitState = $null; try { $exitState = $nativeProcess.HasExited } catch { }; if ($exitState -is [bool] -and $exitState) { throw 'RabiSpeech port owner disappeared.' }; $nativeStateKnown = $exitState -is [bool]",
    "  if ($nativeStateKnown -and [System.StringComparer]::OrdinalIgnoreCase.Equals($actualExe, $expectedExe)) { [pscustomobject]@{ pid = $targetPid; owned = $true } | ConvertTo-Json -Compress; return }",
    // Native WMI exposes the same authoritative Win32_Process properties without
    // the CIM cmdlet's cold module load. Access/architecture failures above keep
    // the original executable-or-host-script fallback available.
    "$identityFields = if ($nativeStateKnown -and $canReuseExecutable -and $actualExe) { 'CommandLine' } else { 'ExecutablePath,CommandLine' }",
    "$searcher = [System.Management.ManagementObjectSearcher]::new(\"SELECT $identityFields FROM Win32_Process WHERE ProcessId=$targetPid\")",
    "try {",
    "$processes = $searcher.Get()",
    "try {",
    "$found = $false; $result = $null",
    "foreach ($process in $processes) { try {",
    "if ($found) { throw 'Windows process identity query returned multiple owners.' }; $found = $true",
    "if ($identityFields -ne 'CommandLine') { $actualExe = if ($process.ExecutablePath) { [System.IO.Path]::GetFullPath([string]$process.ExecutablePath) } else { '' } }",
    "$commandLine = [string]$process.CommandLine",
    "$ownedByExe = [System.StringComparer]::OrdinalIgnoreCase.Equals($actualExe, $expectedExe)",
    "$ownedByHost = $commandLine.IndexOf($expectedHost, [System.StringComparison]::OrdinalIgnoreCase) -ge 0",
    "$result = [pscustomobject]@{ pid = $targetPid; owned = [bool]($ownedByExe -or $ownedByHost) }",
    "} finally { $process.Dispose() } }",
    "if (-not $found) { throw 'RabiSpeech port owner disappeared.' }",
    "$exitState = $null; try { $exitState = $nativeProcess.HasExited } catch { }; if ($exitState -is [bool] -and $exitState) { throw 'RabiSpeech port owner disappeared.' }",
    "$result | ConvertTo-Json -Compress",
    "} finally { $processes.Dispose() }",
    "} finally { $searcher.Dispose() }",
    "} finally { $nativeProcess.Dispose() }"
  ].join("\n");
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    timeout: getTimeoutMs("backend.manager.speechRuntimeControl.inspectWindowsRuntimeOwner.execFileAsync.timeout", 8_000),
    windowsHide: true,
    env: {
              RABIROUTE_TIMEOUT_OVERRIDES: JSON.stringify(readTimeoutOverrides()),
      ...process.env,
      RABIROUTE_SPEECH_PORT: String(port),
      RABIROUTE_SPEECH_EXE: expectedExecutable,
      RABIROUTE_SPEECH_HOST_SCRIPT: expectedHostScript
    }
  });
  const text = String(stdout || "").trim();
  if (text === "null") return null;
  if (!text) throw new SpeechRuntimeControlError("无法确认 RabiSpeech 端口所有者：系统查询没有返回结果。", 409);
  const value = JSON.parse(text) as Partial<RuntimeOwner>;
  const pid = Number(value.pid);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new SpeechRuntimeControlError("无法确认 RabiSpeech 端口所有者。", 409);
  }
  return { pid, owned: value.owned === true };
}

async function killWindowsProcessTree(pid: number): Promise<void> {
  await execFileAsync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
    timeout: getTimeoutMs("backend.manager.speechRuntimeControl.killWindowsProcessTree.execFileAsync.timeout", 8_000),
    windowsHide: true
  });
}

export class SpeechRuntimeControl {
  private readonly platform: NodeJS.Platform;
  private readonly existsSync: typeof fs.existsSync;
  private readonly inspect: (serviceUrl: string) => Promise<SpeechRuntimeStatus>;
  private readonly spawnRuntime: NonNullable<SpeechRuntimeControlOptions["spawnRuntime"]>;
  private readonly inspectOwner: NonNullable<SpeechRuntimeControlOptions["inspectOwner"]>;
  private readonly killProcessTree: NonNullable<SpeechRuntimeControlOptions["killProcessTree"]>;
  private readonly wait: (milliseconds: number) => Promise<void>;
  private readonly now: () => number;
  private readonly startTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private transition: Promise<void> = Promise.resolve();
  private launchChild: RuntimeChild | null = null;
  private launchServiceUrl: string | null = null;
  private launchOutput = "";
  private assistantAudioToken: string | null = null;
  private assistantLocalAsrCheck?: { token: string; configurationEpoch: number; expiresAt: number; result: Promise<boolean> };
  private managedNonce: string | null = null;
  private managedCandidate: { pid: number; host: string; port: number } | null = null;
  private managedPublished = false;
  private managedEpoch = 0;
  private configurationEpoch = 0;
  private managedOutput = "";

  private publishedAddress(): string | undefined {
    if (!this.managedPublished || !this.launchChild || this.launchChild.exitCode !== null || this.launchChild.signalCode) return;
    return this.launchServiceUrl || undefined;
  }

  /** Status reads must not launch a managed service or probe a fallback port. */
  async inspectStatus(): Promise<SpeechRuntimeStatus> {
    if (!this.options.managedEndpoint?.()) return inspectLocalSpeechService(this.serviceUrl());
    const address = this.publishedAddress();
    return address ? inspectLocalSpeechService(address) : this.managedOfflineStatus();
  }

  /** Effective transport address. An unavailable managed runtime never falls back to a fixed port. */
  serviceUrl(): string {
    if (!this.options.managedEndpoint?.()) return normalizeLocalSpeechServiceUrl(this.options.serviceUrl());
    const address = this.publishedAddress();
    if (!address) throw new SpeechRuntimeControlError("RabiSpeech 托管服务尚未发布就绪地址。", 409);
    return address;
  }

  async ensureReady(guard?: SpeechAuthorityGuard): Promise<void> {
    guard?.();
    if (!this.options.managedEndpoint?.()) return;
    try { this.serviceUrl(); }
    catch (error) {
      if (!(error instanceof SpeechRuntimeControlError)) throw error;
      await this.start(guard, false);
    }
    guard?.();
  }

  async setAssistantResident(
    settings: Readonly<{ enabled: boolean; model?: string; computeDeviceId?: string; ownerId: string; release?: boolean }>,
    signal: AbortSignal,
    guard?: SpeechAuthorityGuard
  ): Promise<void> {
    signal.throwIfAborted();
    guard?.();
    if (settings.enabled) await this.ensureReady(guard);
    if (!settings.enabled && !this.managedPublished) return;
    const response = await this.requestAssistantAudio("/v1/internal/assistant-resident", signal, "", JSON.stringify(settings));
    const statusCode = response.statusCode;
    const result = await readAssistantAudioJson(response, statusCode === 200 ? 200 : 409, 4096) as {running?: boolean; detail?: string} | undefined;
    if (statusCode !== 200 || !result || (!settings.release && result.running !== settings.enabled)) {
      throw new SpeechRuntimeControlError(result?.detail || "未确认语音助手麦克风状态。", statusCode && statusCode >= 400 ? statusCode : 502);
    }
    guard?.();
  }

  /** Only the owning Manager can borrow the running local microphone. */
  openAssistantCapture(signal: AbortSignal, cursor?: Readonly<{ captureId: string; sample: number }>): Promise<IncomingMessage> {
    const query = cursor ? "?" + new URLSearchParams({ capture_id: cursor.captureId, from_sample: String(cursor.sample) }) : "";
    return this.requestAssistantAudio("/v1/internal/assistant-capture", signal, query);
  }

  openAssistantWake(aliases: readonly string[], signal: AbortSignal): Promise<IncomingMessage> {
    return this.requestAssistantAudio("/v1/internal/assistant-wake", signal, "", JSON.stringify({ aliases }));
  }

  async assistantKeywordProfile(aliases: readonly string[], signal: AbortSignal): Promise<{
    model: string; keywords: string; tokensSha256: string;
  }> {
    const response = await this.requestAssistantAudio("/v1/internal/assistant-keywords", signal, "", JSON.stringify({ aliases }));
    try {
      if (response.statusCode !== 200 || response.headers["content-type"] !== "application/json") {
        throw new SpeechRuntimeControlError("本机唤醒词表不可用。", response.statusCode || 503);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > 128 * 1024) throw new SpeechRuntimeControlError("本机唤醒词表过长。", 502);
        chunks.push(chunk);
      }
      const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const value = data && typeof data === "object" ? data as Record<string, unknown> : {};
      const { model, keywords, tokensSha256 } = value;
      if (typeof model !== "string" || !/^[a-z0-9][a-z0-9._-]{1,127}$/i.test(model)
          || typeof tokensSha256 !== "string" || !/^[a-f0-9]{64}$/.test(tokensSha256)
          || typeof keywords !== "string" || /[\x00-\x1f\x7f]/.test(keywords)) {
        throw new SpeechRuntimeControlError("本机唤醒词表格式无效。", 502);
      }
      const entries = keywords.split("/");
      if (entries.length !== aliases.length || !entries.every((entry, index) => entry.endsWith(" @rabi-" + index))) {
        throw new SpeechRuntimeControlError("本机唤醒词位置不匹配。", 502);
      }
      return { model, keywords, tokensSha256 };
    } finally { response.destroy(); }
  }

  async setAssistantRealtime(captureId: string, enabled: boolean, signal: AbortSignal): Promise<void> {
    const body = JSON.stringify({ captureId, enabled });
    const response = await this.requestAssistantAudio("/v1/internal/assistant-realtime", signal, "", body);
    try {
      if (response.statusCode !== 200 && !(response.statusCode === 409 && !enabled)) {
        throw new SpeechRuntimeControlError("被动转写状态切换未确认。", response.statusCode || 503);
      }
    } finally { response.destroy(); }
  }

  /** Read the exact worker and private contract from the owning RabiSpeech launch. */
  async assistantLocalAsrModel(signal: AbortSignal): Promise<string | undefined> {
    signal.throwIfAborted();
    const token = this.assistantAudioToken, child = this.launchChild;
    if (!token || !this.managedPublished || !child || child.exitCode !== null || child.signalCode) return undefined;
    const configurationEpoch = this.configurationEpoch;
    let check = this.assistantLocalAsrCheck;
    if (!check || check.token !== token || check.configurationEpoch !== configurationEpoch || check.expiresAt <= this.now()) {
      const pending = { token, configurationEpoch, expiresAt: Infinity,
        result: this.probeAssistantLocalAsr(AbortSignal.timeout(15_000), token).catch(() => false) };
      // A short state read can stop waiting without cancelling the shared no-audio proof.
      void pending.result.then(available => { pending.expiresAt = this.now() + (available ? 60_000 : 2_500); });
      this.assistantLocalAsrCheck = pending;
      check = pending;
    }
    const result = check.result;
    const available = await new Promise<boolean>((resolve, reject) => {
      const aborted = () => reject(signal.reason);
      signal.addEventListener("abort", aborted, { once: true });
      void result.then(value => { signal.removeEventListener("abort", aborted); resolve(value); });
    });
    signal.throwIfAborted();
    if (!available || !this.managedPublished || child !== this.launchChild || child.exitCode !== null || child.signalCode
        || token !== this.assistantAudioToken || configurationEpoch !== this.configurationEpoch) return undefined;
    return `${assistantLocalProvider}/${assistantLocalModel}`;
  }

  private async probeAssistantLocalAsr(signal: AbortSignal, token: string): Promise<boolean> {
    const data = await readAssistantAudioJson(await this.requestAssistantAudio("/v1/capabilities", signal, ""), 200, 512 * 1024) as {
      providers?: { asr?: Record<string, { transport?: unknown; enabled?: unknown; models?: unknown }> };
    } | undefined;
    const provider = data?.providers?.asr?.[assistantLocalProvider];
    if (provider?.transport !== "loopback-http" || provider.enabled !== true || !Array.isArray(provider.models)
        || !provider.models.some(item => item?.id === assistantLocalModel && item.installed === true && item.enabled !== false)
        || token !== this.assistantAudioToken) return false;
    // Negative probe checks the deployed private route without loading a model or writing audio.
    const probe = await readAssistantAudioJson(await this.requestAssistantAudio(assistantTranscribePath, signal, "", Buffer.alloc(0)), 422, 1024);
    return !!probe && typeof probe === "object" && "detail" in probe && probe.detail === "ASSISTANT_LOCAL_AUDIO_EMPTY";
  }

  async transcribeMobileAssistantAudio(audio: Uint8Array, signal: AbortSignal): Promise<{ text: string; [key: string]: unknown }> {
    const token = this.assistantAudioToken;
    if (!await this.assistantLocalAsrModel(signal) || token !== this.assistantAudioToken) {
      throw new SpeechRuntimeControlError("MOBILE_LOCAL_ASR_UNAVAILABLE", 503);
    }
    return this.transcribeAssistantAudio(audio, signal);
  }

  async transcribeAssistantAudio(audio: Uint8Array, signal: AbortSignal): Promise<{ text: string; [key: string]: unknown }> {
    if (!(audio instanceof Uint8Array) || audio.byteLength <= 44 || audio.byteLength > 44 + 35 * 16000 * 2) {
      throw new SpeechRuntimeControlError("本机回退音频长度无效。", 422);
    }
    const response = await this.requestAssistantAudio(assistantTranscribePath, signal, "", Buffer.from(audio));
    try {
      if (response.statusCode !== 200 || response.headers["content-type"] !== "application/json") {
        throw new SpeechRuntimeControlError("本机识别未完成。", response.statusCode || 503);
      }
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of response) {
        size += chunk.length;
        if (size > 256 * 1024) throw new SpeechRuntimeControlError("本机识别结果过长。", 502);
        chunks.push(chunk);
      }
      const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string") {
        throw new SpeechRuntimeControlError("本机识别结果格式无效。", 502);
      }
      return result as { text: string; [key: string]: unknown };
    } finally {
      response.destroy();
    }
  }

  private requestAssistantAudio(pathname: string, signal: AbortSignal, query: string, body?: string | Buffer): Promise<IncomingMessage> {
    signal.throwIfAborted();
    const address = this.serviceUrl(), child = this.launchChild, token = this.assistantAudioToken;
    if (!child || child.exitCode !== null || child.signalCode || !token || this.launchServiceUrl !== address) {
      throw new SpeechRuntimeControlError("语音助手需要由当前 Manager 启动的本机语音服务。", 409);
    }
    const url = new URL(localSpeechEndpoint(address, pathname) + query);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") {
      throw new SpeechRuntimeControlError("语音助手的麦克风通道仅支持本机连接。", 409);
    }
    return new Promise((resolve, reject) => {
      // A per-request direct connection ignores proxy settings and never follows redirects.
      const headers = {
        "x-rabispeech-assistant-token": token,
        ...(body === undefined ? {} : { "content-type": Buffer.isBuffer(body) ? "audio/wav" : "application/json", "content-length": Buffer.byteLength(body) })
      };
      const request = requestDirect(url, { signal, agent: false, headers, method: body === undefined ? "GET" : "POST" }, resolve);
      request.once("error", reject);
      request.end(body);
    });
  }

  constructor(private readonly options: SpeechRuntimeControlOptions) {
    this.platform = options.platform ?? process.platform;
    this.existsSync = options.existsSync ?? fs.existsSync;
    this.inspect = options.inspect ?? (serviceUrl => inspectLocalSpeechService(serviceUrl, {
      includeCapabilities: false
    }));
    this.spawnRuntime = options.spawnRuntime ?? ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
    this.inspectOwner = options.inspectOwner ?? inspectWindowsRuntimeOwner;
    this.killProcessTree = options.killProcessTree ?? killWindowsProcessTree;
    this.wait = options.wait ?? wait;
    this.now = options.now ?? Date.now;
    this.startTimeoutMs = options.startTimeoutMs ?? getTimeoutMs("backend.manager.speechRuntimeControl.owner.startTimeoutMs", 120_000);
    this.stopTimeoutMs = options.stopTimeoutMs ?? getTimeoutMs("backend.manager.speechRuntimeControl.owner.stopTimeoutMs", 15_000);
  }

  start(guard?: SpeechAuthorityGuard, allowFirstInstall = true): Promise<SpeechRuntimeControlResult> {
    const authority = stickySpeechAuthority(guard);
    authority();
    const epoch = this.managedEpoch;
    const configurationEpoch = this.configurationEpoch;
    const managed = this.options.managedEndpoint?.() === true;
    const configuredUrl = managed ? "" : normalizeLocalSpeechServiceUrl(this.options.serviceUrl());
    const launchAuthority = () => {
      authority();
      if (configurationEpoch !== this.configurationEpoch ||
          (managed && epoch !== this.managedEpoch)) throw new SpeechRuntimeControlError("RabiSpeech 启动已取消或配置已变化。", 409);
    };
    return this.runExclusive(() => awaitSpeechAuthority(launchAuthority, () => this.startUnlocked(launchAuthority, allowFirstInstall, managed, configuredUrl)));
  }

  /** Apply a saved connection change through the original resource owner. */
  reconfigure(guard?: SpeechAuthorityGuard): Promise<SpeechRuntimeControlResult> {
    const authority = stickySpeechAuthority(guard);
    authority();
    const epoch = ++this.managedEpoch;
    this.configurationEpoch += 1;
    this.managedPublished = false;
    const managed = this.options.managedEndpoint?.() === true;
    const configuredUrl = managed ? "" : normalizeLocalSpeechServiceUrl(this.options.serviceUrl());
    const current = () => {
      authority();
      if (epoch !== this.managedEpoch || (this.options.managedEndpoint?.() === true) !== managed ||
          (!managed && normalizeLocalSpeechServiceUrl(this.options.serviceUrl()) !== configuredUrl)) {
        throw new SpeechRuntimeControlError("RabiSpeech 配置已再次变化。", 409);
      }
    };
    return this.runExclusive(async () => {
      // Retire the original child/URL before the new configuration may launch.
      await this.releaseOwnedRuntimeUnlocked();
      current();
      if (!managed) {
        const target = new URL(configuredUrl);
        if (target.protocol !== "http:" || !isLocalSpeechHost(target.hostname)) {
          const status = await awaitSpeechAuthority(current, () => this.inspect(configuredUrl));
          return { action: status.state === "online" ? "already_online" : "already_offline", status };
        }
      }
      return this.startUnlocked(current, false, managed, configuredUrl);
    });
  }

  stop(guard?: SpeechAuthorityGuard): Promise<SpeechRuntimeControlResult> {
    const authority = stickySpeechAuthority(guard);
    authority();
    this.managedEpoch += 1;
    this.managedPublished = false;
    return this.runExclusive(() => awaitSpeechAuthority(authority, () => this.stopUnlocked(authority)));
  }

  /** Release this workspace's native resources without asserting that an external service is offline. */
  releaseOwnedRuntime(): Promise<void> {
    this.managedEpoch += 1;
    this.managedPublished = false;
    return this.runExclusive(() => this.releaseOwnedRuntimeUnlocked());
  }

  private async releaseOwnedRuntimeUnlocked(): Promise<void> {
      if (this.managedNonce) { await this.releaseManagedRuntime(); return; }
      if (this.platform !== "win32") return;
      // A scope that acquired no runtime owns no current external port to inspect or stop.
      if (!this.launchChild && !this.launchServiceUrl) return;
      // A launch keeps its original address even if the user subsequently edits the service URL.
      const serviceUrl = this.launchServiceUrl ?? normalizeLocalSpeechServiceUrl(this.options.serviceUrl());
      const parsed = new URL(serviceUrl);
      if (parsed.protocol !== "http:" || !isLocalSpeechHost(parsed.hostname)) return;
      const port = servicePort(serviceUrl), paths = this.runtimePaths();
      const child = this.launchChild;
      const childAlive = () => Boolean(child && child.exitCode === null && !child.signalCode);
      // The launcher and its native port worker may be different processes.
      const initialOwner = await this.inspectOwner(port, paths.runtimeExecutable, paths.hostScript);
      const portOwnerPid = initialOwner?.owned ? initialOwner.pid : undefined;
      const targetPid = childAlive() ? child!.pid : portOwnerPid;
      if (!targetPid) {
        this.launchChild = null;
        this.launchServiceUrl = null;
        return;
      }
      await this.killProcessTree(targetPid);
      const deadline = this.now() + getTimeoutMs("speech.stop", this.stopTimeoutMs);
      for (;;) {
        const owner = await this.inspectOwner(port, paths.runtimeExecutable, paths.hostScript);
        // A new foreign listener is not a resource retained by this activation.
        const originalWorkerAlive = owner?.owned && (owner.pid === portOwnerPid || owner.pid === targetPid);
        if (!childAlive() && !originalWorkerAlive) break;
        if (this.now() >= deadline) throw new SpeechRuntimeControlError("RabiSpeech 自有进程停止超时，无法确认资源已释放。", 502);
        await this.wait(500);
      }
      this.launchChild = null;
      this.launchServiceUrl = null;
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transition.then(operation, operation);
    this.transition = next.then(() => undefined, () => undefined);
    return next;
  }

  private runtimePaths(): {
    serviceRoot: string;
    dependenciesRoot: string;
    runtimeExecutable: string;
    bundledExecutable: string;
    hostScript: string;
    startScript: string;
  } {
    const serviceRoot = speechPackageRoot(this.options.packageRoot ?? this.options.rootDir);
    const stableDependencies = path.join(this.options.rootDir, "plugin-adapters", "rabi-speech", ".deps");
    const bundledDependencies = path.join(serviceRoot, ".deps");
    const bundledExecutable = path.join(serviceRoot, "runtime", "RabiSpeech.exe");
    return {
      serviceRoot,
      // Existing packaged installers write beside their scripts. Retain that
      // current-release result until installation writes the stable state root;
      // a complete stable installation always takes precedence across releases.
      dependenciesRoot: this.dependenciesPresent(stableDependencies) ? stableDependencies : bundledDependencies,
      bundledExecutable,
      runtimeExecutable: this.options.packageRoot && path.resolve(this.options.packageRoot) !== path.resolve(this.options.rootDir)
        || !this.existsSync(bundledExecutable) && !!packagedSpeechPython(this.options.packageRoot ?? this.options.rootDir)
        ? path.join(this.options.rootDir, "runtime", "speech", "RabiSpeech.exe")
        : path.join(serviceRoot, "runtime", "RabiSpeech.exe"),
      hostScript: path.join(serviceRoot, "scripts", "windows_host.py"),
      startScript: path.join(serviceRoot, "scripts", "start.ps1")
    };
  }

  private dependenciesPresent(root: string): boolean {
    return speechCoreDependencyFiles.every(relative => this.existsSync(path.join(root, relative)));
  }

  /**
   * TTS workers and model paths belong to the Windows user, not the NAS source
   * tree or the replaceable program bundle.  The bundled adapter still provides
   * code and dependencies; its host reads this user-local configuration.
   */
  private userSpeechConfigPath(paths: ReturnType<SpeechRuntimeControl["runtimePaths"]>): string {
    const localAppData = process.env.LOCALAPPDATA;
    return localAppData
      ? path.join(localAppData, "RabiPC", "RabiSpeech", "config.json")
      : path.join(paths.serviceRoot, "config.json");
  }

  private assertWindowsRuntimePlatform(): void {
    if (this.platform !== "win32") {
      throw new SpeechRuntimeControlError("WebGUI 启停 RabiSpeech 当前只支持 Windows 主机。", 409);
    }
  }

  private assertWindowsRuntimeInstalled(paths: ReturnType<SpeechRuntimeControl["runtimePaths"]>): void {
    this.assertWindowsRuntimePlatform();
    if (!this.dependenciesPresent(paths.dependenciesRoot)) {
      throw new SpeechRuntimeControlError("RabiSpeech 尚未安装依赖，请先运行 scripts\\install.ps1。", 409);
    }
    if (!this.existsSync(paths.bundledExecutable) && !packagedSpeechPython(this.options.packageRoot ?? this.options.rootDir)) {
      throw new SpeechRuntimeControlError("RabiSpeech Windows 运行时不存在，请先完成安装。", 409);
    }
    if (!this.existsSync(paths.hostScript)) {
      throw new SpeechRuntimeControlError("RabiSpeech Windows host 脚本不存在。", 409);
    }
    if (!packagedSpeechPython(this.options.packageRoot ?? this.options.rootDir) && !this.existsSync(paths.startScript)) {
      throw new SpeechRuntimeControlError("RabiSpeech 启动脚本不存在，请重新安装语音运行环境。", 409);
    }
  }

  private async startUnlocked(guard?: SpeechAuthorityGuard, allowFirstInstall = true, managed = false, configuredUrl?: string): Promise<SpeechRuntimeControlResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    if (managed) return this.startManagedRuntime(guard, allowFirstInstall);
    if (this.managedNonce) await this.releaseManagedRuntime();
    const serviceUrl = configuredUrl ?? normalizeLocalSpeechServiceUrl(this.options.serviceUrl());
    if (this.launchServiceUrl && this.launchServiceUrl !== serviceUrl) await this.releaseOwnedRuntimeUnlocked();
    servicePort(serviceUrl);
    const current = await awaitSpeechAuthority(guard, () => this.inspect(serviceUrl));
    if (current.state === "online") {
      return { action: "already_online", status: current };
    }
    if (current.state === "invalid") {
      throw new SpeechRuntimeControlError(current.error || "RabiSpeech 服务地址无效。", 409);
    }

    await awaitSpeechAuthority(guard, async () => { await this.options.ensureDependencies?.(allowFirstInstall); });
    const paths = this.runtimePaths();
    this.assertWindowsRuntimeInstalled(paths);
    const bundledHost = this.existsSync(paths.bundledExecutable);
    const python = packagedSpeechPython(this.options.packageRoot ?? this.options.rootDir);
    const executableSource = bundledHost ? paths.bundledExecutable : python!;
    if (paths.runtimeExecutable !== executableSource) await awaitSpeechAuthority(guard, () => prepareStableSpeechExecutable(executableSource, this.options.rootDir, guard));
    let recoveredOwnedBindConflict = false;
    while (true) {
      if (!this.launchChild || this.launchChild.exitCode !== null) {
        guard();
        this.launchOutput = "";
        const target = new URL(serviceUrl);
        this.launchWindowsRuntime(paths, { RABISPEECH_HOST: target.hostname.replace(/^\[|\]$/g, ""), RABISPEECH_PORT: String(servicePort(serviceUrl)) });
        this.launchServiceUrl = serviceUrl;
      }

      try {
        const status = await awaitSpeechAuthority(guard, () => this.waitForState(serviceUrl, "online", getTimeoutMs("speech.start", this.startTimeoutMs), () => {
          if (this.launchChild?.exitCode != null) {
            throw new SpeechRuntimeControlError(
              `RabiSpeech 启动进程提前退出（code ${this.launchChild.exitCode}）。`,
              502,
              this.launchDetail(),
              this.launchResolution()
            );
          }
        }, guard));
        return { action: "started", status };
      } catch (error) {
        guard();
        const latest = await awaitSpeechAuthority(guard, () => this.inspect(serviceUrl));
        if (latest.state === "online") {
          return { action: "already_online", status: latest };
        }
        if (
          !recoveredOwnedBindConflict
          && error instanceof SpeechRuntimeControlError
          && await awaitSpeechAuthority(guard, () => this.recoverOwnedBindConflict(paths, guard))
        ) {
          recoveredOwnedBindConflict = true;
          continue;
        }
        throw error;
      }
    }
  }

  private async stopUnlocked(guard?: SpeechAuthorityGuard): Promise<SpeechRuntimeControlResult> {
    guard = stickySpeechAuthority(guard);
    guard();
    if (this.managedNonce || this.options.managedEndpoint?.()) {
      const existed = Boolean(this.managedNonce);
      await this.releaseManagedRuntime();
      return { action: existed ? "stopped" : "already_offline", status: this.managedOfflineStatus() };
    }
    const serviceUrl = this.launchServiceUrl ?? normalizeLocalSpeechServiceUrl(this.options.serviceUrl());
    const port = servicePort(serviceUrl);
    const paths = this.runtimePaths();
    // Shutdown needs process ownership, not the dependencies required to start it.
    // An optional runtime may never have been installed, or its files may be gone.
    this.assertWindowsRuntimePlatform();

    let targetPid: number | null = null;
    if (this.launchChild?.pid && this.launchChild.exitCode === null) {
      targetPid = this.launchChild.pid;
    } else {
      const owner = await awaitSpeechAuthority(guard, () => this.inspectOwner(port, paths.runtimeExecutable, paths.hostScript));
      if (!owner) {
        const status = await awaitSpeechAuthority(guard, () => this.inspect(serviceUrl));
        if (status.state !== "offline") {
          throw new SpeechRuntimeControlError("无法确认 RabiSpeech 已停止：服务仍在线，但没有可验证的进程拥有者。", 502);
        }
        return { action: "already_offline", status };
      }
      if (!owner.owned) {
        throw new SpeechRuntimeControlError("拒绝停止：语音端口不是由当前工作区的 RabiSpeech 运行时占用。", 409);
      }
      targetPid = owner.pid;
    }

    await awaitSpeechAuthority(guard, () => this.killProcessTree(targetPid));
    this.launchChild = null;
    this.launchServiceUrl = null;
    const status = await awaitSpeechAuthority(guard, () => this.waitForState(serviceUrl, "offline", getTimeoutMs("speech.stop", this.stopTimeoutMs), undefined, guard));
    return { action: "stopped", status };
  }

  private async waitForState(
    serviceUrl: string,
    expected: SpeechRuntimeStatus["state"],
    timeoutMs: number,
    beforeInspect?: () => void, guard?: SpeechAuthorityGuard
  ): Promise<SpeechRuntimeStatus> {
    guard = stickySpeechAuthority(guard);
    guard();
    const deadline = this.now() + timeoutMs;
    let latest = await awaitSpeechAuthority(guard, () => this.inspect(serviceUrl));
    while (latest.state !== expected && this.now() < deadline) {
      beforeInspect?.();
      await awaitSpeechAuthority(guard, () => this.wait(500));
      latest = await awaitSpeechAuthority(guard, () => this.inspect(serviceUrl));
    }
    if (latest.state === expected) return latest;
    if (expected === "online") {
      throw new SpeechRuntimeControlError(
        "RabiSpeech 启动超时。",
        502,
        this.launchDetail(latest.error),
        this.launchResolution()
      );
    }
    throw new SpeechRuntimeControlError(
      "RabiSpeech 停止超时。",
      502,
      latest.error || "语音端口仍未释放。",
      "等待几秒后重新关闭；仍失败时检查当前语音服务的端口占用。"
    );
  }

  private captureLaunchOutput(child: RuntimeChild): void {
    const capture = (chunk: unknown) => {
      if (this.launchChild !== child) return;
      const text = String(chunk || "");
      if (!text) return;
      this.launchOutput = `${this.launchOutput}${text}`.slice(-8_000);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
  }

  private managedOfflineStatus(): SpeechRuntimeStatus {
    return { state: "offline", checkedAt: new Date().toISOString(), configuredUrl: "", defaults: {}, providers: { tts: [], asr: [] } };
  }

  private launchWindowsRuntime(paths: ReturnType<SpeechRuntimeControl["runtimePaths"]>, overrides: NodeJS.ProcessEnv = {}): RuntimeChild {
    const python = packagedSpeechPython(this.options.packageRoot ?? this.options.rootDir);
    const assistantAudioToken = overrides.RABISPEECH_ENDPOINT_NONCE ? randomUUID() : null;
    const environment: NodeJS.ProcessEnv = { ...process.env,
      RABIROUTE_TIMEOUT_OVERRIDES: JSON.stringify(readTimeoutOverrides()),
      PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1",
      RABISPEECH_DEPS_ROOT: paths.dependenciesRoot, RABISPEECH_ROOT: paths.serviceRoot,
      RABISPEECH_HOST_EXECUTABLE: paths.runtimeExecutable,
      RABISPEECH_CONFIG: process.env.RABISPEECH_CONFIG?.trim() || this.userSpeechConfigPath(paths), ...overrides };
    if (!overrides.RABISPEECH_ENDPOINT_NONCE) delete environment.RABISPEECH_ENDPOINT_NONCE;
    if (assistantAudioToken) environment.RABISPEECH_ASSISTANT_AUDIO_TOKEN = assistantAudioToken;
    else delete environment.RABISPEECH_ASSISTANT_AUDIO_TOKEN;
    if (python) {
      const pythonHome = path.dirname(python), previousPath = process.env.PATH || "";
      for (const key of Object.keys(environment)) if (key.toUpperCase() === "PATH") delete environment[key];
      environment.PYTHONHOME = pythonHome; environment.PATH = `${pythonHome}${path.delimiter}${previousPath}`;
    }
    const child = this.spawnRuntime(python ? paths.runtimeExecutable : "powershell.exe",
      python ? [paths.hostScript] : ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", paths.startScript],
      { cwd: paths.serviceRoot, detached: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: environment });
    this.launchChild = child;
    this.assistantAudioToken = assistantAudioToken;
    this.captureLaunchOutput(child);
    child.unref();
    return child;
  }

  private readManagedReceipt(): { pid: number; host: string; port: number } | null {
    // Stream callbacks may publish a receipt while the startup loop awaits.
    return this.managedCandidate;
  }

  private async startManagedRuntime(guard: SpeechAuthorityGuard, allowFirstInstall: boolean): Promise<SpeechRuntimeControlResult> {
    if (this.managedPublished && this.managedCandidate && this.launchServiceUrl && this.launchChild?.exitCode === null && !this.launchChild.signalCode) {
      const candidate = this.managedCandidate, paths = this.runtimePaths();
      const owner = await awaitSpeechAuthority(guard, () => this.inspectOwner(candidate.port, paths.runtimeExecutable, paths.hostScript));
      if (owner?.owned && owner.pid === candidate.pid) {
        const status = await awaitSpeechAuthority(guard, () => this.inspect(this.launchServiceUrl!));
        const checked = await awaitSpeechAuthority(guard, () => this.inspectOwner(candidate.port, paths.runtimeExecutable, paths.hostScript));
        if (status.state === "online" && checked?.owned && checked.pid === candidate.pid) return { action: "already_online", status };
      }
      this.managedPublished = false;
    }
    if (this.launchChild || this.launchServiceUrl) await this.releaseOwnedRuntimeUnlocked();
    await awaitSpeechAuthority(guard, async () => { await this.options.ensureDependencies?.(allowFirstInstall); });
    const paths = this.runtimePaths();
    this.assertWindowsRuntimeInstalled(paths);
    const python = packagedSpeechPython(this.options.packageRoot ?? this.options.rootDir);
    const executableSource = this.existsSync(paths.bundledExecutable) ? paths.bundledExecutable : python!;
    if (paths.runtimeExecutable !== executableSource) await awaitSpeechAuthority(guard, () => prepareStableSpeechExecutable(executableSource, this.options.rootDir, guard));
    const nonce = randomUUID();
    guard();
    this.managedNonce = nonce; this.managedCandidate = null; this.managedOutput = ""; this.managedPublished = false;
    try {
      const child = this.launchWindowsRuntime(paths, { RABISPEECH_HOST: "127.0.0.1", RABISPEECH_PORT: "0", RABISPEECH_ENDPOINT_NONCE: nonce });
      child.stdout?.on("data", chunk => {
        if (this.launchChild !== child || this.managedNonce !== nonce) return;
        this.managedOutput += String(chunk);
        if (this.managedOutput.length > 65536) { this.managedOutput = this.managedOutput.slice(-65536); }
        let newline;
        while ((newline = this.managedOutput.indexOf("\n")) >= 0) {
          const line = this.managedOutput.slice(0, newline).trim(); this.managedOutput = this.managedOutput.slice(newline + 1);
          if (!line.startsWith("RABISPEECH_READY:")) continue;
          try {
            const ready = JSON.parse(line.slice("RABISPEECH_READY:".length));
            if (ready.schemaVersion !== 1 || ready.nonce !== nonce || !Number.isInteger(ready.pid) || ready.pid <= 0 || ready.host !== "127.0.0.1" || !Number.isInteger(ready.port) || ready.port < 1 || ready.port > 65535) continue;
            this.managedCandidate = { pid: ready.pid, host: ready.host, port: ready.port };
          } catch { /* Other output cannot publish a transport endpoint. */ }
        }
      });
      const deadline = this.now() + getTimeoutMs("speech.start", this.startTimeoutMs);
      for (;;) {
        guard();
        if (child.exitCode !== null || child.signalCode) throw new SpeechRuntimeControlError("RabiSpeech 托管启动进程已退出。", 502);
        const candidate = this.readManagedReceipt();
        if (candidate) {
          const owner = await awaitSpeechAuthority(guard, () => this.inspectOwner(candidate.port, paths.runtimeExecutable, paths.hostScript));
          if (!owner?.owned || owner.pid !== candidate.pid) throw new SpeechRuntimeControlError("RabiSpeech 就绪地址的进程归属不匹配。", 409);
          const address = `http://${candidate.host}:${candidate.port}`;
          const status = await awaitSpeechAuthority(guard, () => this.inspect(address));
          if (status.state === "online") {
            const verified = await awaitSpeechAuthority(guard, () => this.inspectOwner(candidate.port, paths.runtimeExecutable, paths.hostScript));
            if (!verified?.owned || verified.pid !== candidate.pid) throw new SpeechRuntimeControlError("RabiSpeech 就绪地址已变化。", 409);
            guard(); this.launchServiceUrl = address; this.managedPublished = true;
            return { action: "started", status };
          }
        }
        if (this.now() >= deadline) throw new SpeechRuntimeControlError("RabiSpeech 未在期限内发布可验证的就绪地址。", 502);
        await awaitSpeechAuthority(guard, () => this.wait(100));
      }
    } catch (error) {
      this.managedPublished = false;
      await this.releaseManagedRuntime();
      throw error;
    }
  }

  private async releaseManagedRuntime(): Promise<void> {
    this.managedPublished = false;
    const child = this.launchChild, candidate = this.managedCandidate, paths = this.runtimePaths();
    const original = candidate ? await this.inspectOwner(candidate.port, paths.runtimeExecutable, paths.hostScript) : null;
    const targetPid = child?.pid && child.exitCode === null && !child.signalCode ? child.pid
      : original?.owned && original.pid === candidate?.pid ? original.pid : undefined;
    if (targetPid) await this.killProcessTree(targetPid);
    const deadline = this.now() + getTimeoutMs("speech.stop", this.stopTimeoutMs);
    for (;;) {
      const owner = candidate ? await this.inspectOwner(candidate.port, paths.runtimeExecutable, paths.hostScript) : null;
      const childAlive = child && child.exitCode === null && !child.signalCode;
      if (!childAlive && !(owner?.owned && owner.pid === candidate?.pid)) break;
      if (this.now() >= deadline) throw new SpeechRuntimeControlError("无法确认自有 RabiSpeech 进程与监听已释放。", 502);
      await this.wait(100);
    }
    this.launchChild = null; this.launchServiceUrl = null; this.managedNonce = null; this.managedCandidate = null; this.managedOutput = "";
  }

  private launchDetail(latestError = ""): string {
    const output = this.redactLaunchOutput(this.launchOutput).trim();
    const health = latestError.trim();
    if (output && health) return `${health}\n启动日志：${output}`;
    if (output) return `启动日志：${output}`;
    return health || "启动进程仍在运行，但语音服务没有完成健康检查。";
  }

  private launchResolution(): string {
    const output = this.launchOutput;
    if (/ModuleNotFoundError|dependencies are missing|No module named/i.test(output)) {
      return "在“模型管理”中重新安装语音运行环境，或运行 src\\plugins\\rabi-speech\\scripts\\install.ps1，然后重新启动。";
    }
    if (/address already in use|WinError 10048|only one usage of each socket/i.test(output)) {
      const port = this.launchBindPort();
      return `关闭占用 ${port ?? servicePort(this.options.serviceUrl())} 端口的旧进程，再重新启动语音服务。`;
    }
    if (/config(?:uration)? .*missing|JSONDecodeError|invalid.*config/i.test(output)) {
      return "检查当前用户 RabiSpeech 运行目录中的 config.json，修正配置后重新启动。";
    }
    return "关闭语音服务后重新启动；仍失败时运行 src\\plugins\\rabi-speech\\scripts\\start.ps1 查看启动日志。";
  }

  private launchBindPort(): number | null {
    const matches = [
      /bind on address\s*\([^)]*?,\s*(\d{1,5})\s*\)/i,
      /(?:0\.0\.0\.0|127\.0\.0\.1|localhost|\[::\])[:'",\s]+(\d{1,5})\b/i
    ];
    for (const pattern of matches) {
      const value = Number(this.launchOutput.match(pattern)?.[1]);
      if (Number.isInteger(value) && value > 0 && value <= 65_535) return value;
    }
    return null;
  }

  private async recoverOwnedBindConflict(paths: ReturnType<SpeechRuntimeControl["runtimePaths"]>, guard?: SpeechAuthorityGuard): Promise<boolean> {
    guard = stickySpeechAuthority(guard);
    guard();
    if (!/address already in use|WinError 10048|only one usage of each socket/i.test(this.launchOutput)) {
      return false;
    }
    const port = this.launchBindPort();
    if (!port) return false;
    const owner = await awaitSpeechAuthority(guard, () => this.inspectOwner(port, paths.runtimeExecutable, paths.hostScript));
    if (!owner?.owned || owner.pid === this.launchChild?.pid) return false;
    await awaitSpeechAuthority(guard, () => this.killProcessTree(owner.pid));
    this.launchChild = null;
    this.launchOutput = "";
    await awaitSpeechAuthority(guard, () => this.wait(500));
    return true;
  }

  private redactLaunchOutput(value: string): string {
    let result = value.replaceAll(this.options.rootDir, "<RabiRoute>");
    result = result.replace(/[A-Z]:\\Users\\[^\\\r\n]+/gi, "<user>");
    return result.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("RABISPEECH_READY:")).slice(-8).join("\n");
  }
}
