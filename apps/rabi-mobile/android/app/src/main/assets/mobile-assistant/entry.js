import { createAiuiAssistantRuntime } from './sdk/aiui-runtime.js';
import { createVoiceIdleTimer, createVoiceInteraction } from './sdk/voice-interaction.js';
import { snapshotRecentSpeech } from './sdk/speech-observation.js';
import { transcriptTimeline } from './sdk/chat-time.js';
import { createPhoneAgent } from './phone-agent.js';
import { wakeContext } from './wake-context.js';
import { createPhoneCapture } from './capture.js';
import { createStreamingRecognition, matchWakeWord, newRequestId } from './asr-stream.js';
import { createLocalWakeRecognition } from './wake-stream.js';
import { createLocalAsrAvailabilityRefresh } from './local-asr-availability.js';
import { createCanvasCard, drawCanvas } from './canvas-card.js';

// Android supplies the selected app theme before the first paint. Standalone previews follow the browser.
if (!document.documentElement.dataset.theme && typeof matchMedia === 'function') {
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const sync = () => { document.documentElement.dataset.theme = scheme.matches ? 'dark' : 'light'; };
  sync();
  scheme.addEventListener?.('change',sync);
}

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(node => [node.id, node]));
const native = globalThis.RabiMobile;
const phoneMachine = '@phone';
const supportsPhoneModels = typeof native.openPhoneModels === 'function';
let enabled = native.voiceEnabled();
let typing = false;
let initialEntry = native.voiceEntry?.();
const agentCall = initialEntry === 'agentCall';
if (agentCall) ui.voiceHeading.textContent = '本机会话通话';
let voiceSettings = JSON.parse(native.voiceSettings?.() || '{"limit":6}');
let limit = voiceSettings.limit;
let waitingForGlobalEnable = false;
function contextLabel() { return '唤醒前文 · ' + (limit ? '最多 ' + limit + ' 条' : '不带入'); }
function renderPreferences() {
  // WebKit can drop a click if a background refresh replaces the pressed text node.
  const amount = limit ? limit + ' 条' : '不带入';
  const context = contextLabel();
  if (ui.contextAmount.textContent !== amount) ui.contextAmount.textContent = amount;
  if (ui.contextButton.getAttribute('aria-label') !== context) ui.contextButton.setAttribute('aria-label',context);
  if (ui.contextSettingText.textContent !== context) ui.contextSettingText.textContent = context;
  const notice = voiceSettings.notice || '';
  ui.syncNotice.hidden = !notice;
  if (ui.syncNotice.textContent !== notice) ui.syncNotice.textContent = notice;
  const current = ui.backgroundDock.dataset.phase;
  const state = !enabled ? 'off' : !canReceive ? 'notice'
    : current === 'active' ? 'active'
    : current === 'processing' ? 'waiting'
    : current === 'ready' ? 'ready'
    : current === 'starting' || !current ? 'starting' : 'notice';
  // The native bridge checks for fresh microphone frames before returning any service error.
  const status = !enabled ? (voiceSettings.shared && voiceSettings.global ? '已开启，本机未收音' : '已关闭')
    : !canReceive ? '麦克风占用中'
    : state === 'notice' && current !== 'paused' ? '正在收音' : ui.background.textContent || '等待收音';
  const segment = enabled && canReceive && current !== 'paused' && current !== 'starting'
    && typeof native.assistantSegmentOpen === 'function';
  const recording = segment && native.assistantSegmentOpen();
  if (ui.voiceState.dataset.recording !== String(recording)) ui.voiceState.dataset.recording = String(recording);
  const text = segment ? (recording ? '正在录音' : '监听中，等待声音') : (voiceSettings.shared ? '全局 · ' : '本机 · ') + (status === '转写中' ? '常驻转写中' : status);
  if (ui.voiceState.textContent !== text) ui.voiceState.textContent = text;
  if (ui.voiceState.dataset.state !== state) ui.voiceState.dataset.state = state;
}
window.mobileVoiceSettingsChanged = value => {
  const joined = waitingForGlobalEnable && value.shared && value.global && !value.notice;
  voiceSettings = value;
  limit = value.limit;
  if (joined) {
    waitingForGlobalEnable = false;
    if (visible) void refresh(true);
  }
  renderControls();
};
let muted = false;
let canReceive = true;
let transcriptionStatus = native.transcriptionStatus?.() ?? '';
let backgroundTimer;
let displayedBackground = '';
let pendingSwitch;
let capturing = false;
let wakeArmed = false;
let fallback = false;
let pendingWakeContext;
let visible = true;
let running = false;
let profile = null;
let connection = null;
let connected = false;
let capabilities = {};
let personaState;
let selectingPersona = false;
let historyLoaded = false;
let loadingHistory = false;
let hasMoreHistory = false;
let pendingText;
let sendingText = false;
let clearingContext = false;
let conversationBusy = false;
let generation = 0;
let refreshSerial = 0;
let sharedConversationPoll;
const submitted = new Map();
let messages = [];
let activeCanvas = null;
const pending = new Map();
const rows = new Map();
let playingCue = null;
const bars = Array.from({ length: 26 }, () => ui.waveform.appendChild(document.createElement('i')));
function svgPart(name, attributes) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}
function glyph(path, type) {
  const svg = svgPart('svg', {viewBox:'0 0 24 24', class:type, 'aria-hidden':'true'});
  svg.append(svgPart('path', {d:path}));
  return svg;
}
const label = {
  PHONE_DUPLEX_MODEL_MISSING:'请选择手机里已配置的双工语音模型。',
  PHONE_DUPLEX_NOT_READY:'请先接通双工语音，再发送消息。',
  PHONE_DUPLEX_UNAVAILABLE:'双工语音未接通。请检查所选模型和网络后重试。',
  MOBILE_COMPUTER_REQUIRED: '请返回消息页，选择一台已连接的电脑。',
  ASSISTANT_OTHER_PERSONA_ACTIVE: '另一场语音正在使用这个助手。结束后可切换角色。',
  MOBILE_COMPUTER_CHANGED: '已切换电脑。请重新打开语音助手。',
  MOBILE_COMPUTER_AUTHORIZATION_CHANGED: '当前连接已失效，请重新登录。',
  MOBILE_COMPUTER_UNAVAILABLE: '选中的电脑未在线。', MOBILE_COMPUTER_REQUEST_FAILED: '连接电脑失败，请检查 RabiLink 后重试。',
  MOBILE_MICROPHONE_IN_USE: '手机正在录音或通话。结束后再开始实时语音。',
  MOBILE_ASR_BACKLOG: '识别服务处理较慢，语音已暂停。',
  MOBILE_ASR_FAILED: '转写失败，请检查电脑端识别设置。',
  MOBILE_LOCAL_ASR_UNAVAILABLE: '电脑上的本机识别暂不可用。',
  MOBILE_STREAM_BACKLOG: '实时识别连接处理较慢，请重新开启。',
  MOBILE_STREAM_UNAVAILABLE: '当前电脑的实时识别连接不可用。',
  MOBILE_STREAM_SAMPLE_RATE_UNAVAILABLE: '此设备无法以 16 kHz 采集。',
  PHONE_AGENT_BUSY: '请先处理当前消息，或结束正在进行的语音，再切换会话。',
  PHONE_AGENT_CONFLICT: '这次操作与已保存的会话不一致，请重新打开。',
  PHONE_AGENT_MODEL_MISSING: '文本模型不可用。请打开会话与设置，重新选择对话模型。',
  PHONE_AGENT_ROLE_CHANGED: '角色列表有变，请重新选择。',
  PHONE_AGENT_ROLE_UNAVAILABLE: '暂时读不到这个角色的人格。请确认电脑在线，或选择内置的手机助手。',
  PHONE_AGENT_ACCOUNT_CHANGED: '登录或配对信息有变，请重新打开语音助手。',
  PHONE_AGENT_NOT_VISIBLE: '请回到本机 Agent 页面继续。',
  PHONE_AGENT_UNAVAILABLE: '未能读取本机 Agent 的数据，请重新打开。',
  PHONE_MODELS_UNAVAILABLE: '无法读取本机模型，请在手机的模型服务中检查配置。',
  PHONE_MODEL_MISSING: '本机模型已移除或地址有变，请重新选择。',
  PHONE_MODEL_UNSUPPORTED: '请检查本机模型的接口协议、地址和模型名称。',
  PHONE_MODEL_DENIED: '本机服务拒绝访问，请检查 API Key 和模型权限。',
  PHONE_MODEL_QUOTA: '本机服务请求受限，请检查额度或稍后重试。',
  PHONE_MODEL_RESPONSE: '本机服务返回的语音或转写格式有误。',
  PHONE_MODEL_REQUEST: '无法连接本机配置的服务，请检查网络和接口地址。',
  PHONE_MODEL_TIMEOUT: '本机配置的服务响应超时，请稍后重试。',
  PHONE_MODEL_CHANGED: '本机模型已切换，请重新开始。',
  MOBILE_MODEL_CHANGED: '模型选择已更改，请重新开始实时语音。',
  MOBILE_AUDIO_RESPONSE_INVALID: '电脑返回的播报音频无法播放。',
  MOBILE_WAKE_UNAVAILABLE: '关键词监听暂不可用。可手动开始实时语音，或刷新连接重试。',
  MOBILE_WAKE_ENGINE_FAILED: '手机唤醒模型启动失败。请刷新连接重试。',
  MOBILE_WAKE_BACKLOG: '手机唤醒识别延迟。请刷新连接重试。',
  ASSISTANT_VOICE_DISABLED: '所选电脑的语音助手已关闭。',
  ASSISTANT_CONTEXT_CHANGED: '电脑端已切换对话，请刷新连接。',
  ASSISTANT_CONTEXT_BUSY: '助手正在处理消息，稍后可以清除上下文。',
  ASSISTANT_CANVAS_CHANGED: '画布已更新，请查看当前图形。',
  MOBILE_REPLY_TIMEOUT: '这条消息仍在处理中。请稍后刷新查看结果。',
  NotAllowedError: '请允许麦克风权限，再点击开始实时语音。',
  NotReadableError: '系统暂时无法使用麦克风。' };

const abortReason = signal => signal.reason ?? new DOMException('Request aborted', 'AbortError');

function request(operation, body = {}, signal) {
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const id = newRequestId();
    const stop = () => {
      pending.delete(id);
      reject(abortReason(signal));
    };
    signal?.addEventListener('abort', stop, { once: true });
    pending.set(id, (ok, text) => {
      signal?.removeEventListener('abort', stop);
      try {
        if (!ok) throw new Error(text);
        resolve(['tts', 'model-tts', 'assistant-tts'].includes(operation) ? text : JSON.parse(text));
      } catch (error) { reject(error); }
    });
    if (agent?.active && !body.readDelivery && ['state','messages','history','submit'].includes(operation)) {
      if (body.sessionId && body.sessionId !== agent.active) {
        pending.delete(id);
        reject(new Error('ASSISTANT_CONTEXT_CHANGED'));
        return;
      }
      native.send(id, 'agent-' + operation, JSON.stringify({...body,sessionId:agent.active}));
    } else native.send(id, operation, JSON.stringify(body));
  });
}
window.mobileReply = (id, success, body) => {
  const deliver = pending.get(id);
  pending.delete(id);
  deliver?.(success, body);
};

const localAsrRefresh = createLocalAsrAvailabilityRefresh({
  read: signal => request('state', {force:true}, signal),
  onAvailable(sessionId, audio) {
    if (!visible || !enabled || sessionId !== connection || !profile?.mobileAudio) return;
    const { passiveAsrStatus, ...current } = profile.mobileAudio;
    profile = { ...profile, mobileAudio:{ ...current,
      ...(audio ?? {}) } };
    ensureWake();
    renderControls();
  },
});
function syncLocalAsrRefresh() {
  localAsrRefresh.sync(visible && enabled && profile?.asrOverride?.machine !== phoneMachine ? connection : null, profile?.mobileAudio?.passiveAsrStatus);
}

function report(error) {
  const code = error?.message || '';
  const friendly = label[code] || label[error?.name];
  ui.issue.textContent = friendly || '操作未完成，请刷新连接后查看。';
  ui.issue.hidden = false;
}
function phase(value) {
  ui.status.textContent = value;
  ui.status.hidden = ['可以开始实时语音', '实时语音已结束', '语音已关闭', '等待唤醒词'].includes(value);
}
function encode(bytes) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 4096) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 4096)));
  return btoa(chunks.join(''));
}

function observationOf(result) {
  const fields = result?.additions ?? result?.observation ?? result;
  const value = {};
  for (const key of ['emotion', 'gender', 'age', 'language', 'confidence']) {
    const entry = fields?.[key];
    if (key === 'age' || key === 'confidence') {
      const number = typeof entry === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(entry.trim()) ? Number(entry) : entry;
      if (typeof number === 'number' && Number.isFinite(number)) value[key] = number;
    } else if (typeof entry === 'string' && entry.trim() && entry.length <= 80) value[key] = entry;
  }
  if (agent?.active) {
    for (const field of ['emotion_score','emotion_degree','emotion_degree_score']) {
      if (Number.isFinite(fields?.[field])) value[field] = fields[field];
    }
    const vector = fields?.emotion_vector ?? fields?.emotionVector;
    if (Array.isArray(vector) && vector.length && vector.length <= 32 && vector.every(Number.isFinite)) value.emotion_vector = vector;
  }
  return Object.keys(value).length ? value : undefined;
}

const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
function confirmControl(control) {
  if (visible && !reducedMotion?.matches) control.classList.add('confirmed');
}
for (const type of ['animationend','animationcancel']) document.addEventListener(type, event => {
  if (event.animationName === 'assistant-bubble-in') event.target.classList.remove('is-new');
  if (event.animationName === 'assistant-sent') ui.sendText.classList.remove('confirmed');
  if (event.target === ui.personaChoice) ui.personaChoice.classList.remove('confirmed');
});

const levels = new Float32Array(bars.length);
function resetWaveform() {
  levels.fill(0);
  ui.ribbons.style.removeProperty('--energy');
  ui.waveform.style.removeProperty('--power');
  bars.forEach(bar => bar.style.removeProperty('--level'));
}
function waveform(value) {
  if (!capturing) return;
  if (ui.waveform.hidden) {
    if (!running && !reducedMotion?.matches) ui.ribbons.style.setProperty('--energy', Math.min(1, value * 8));
    return;
  }
  ui.waveform.style.setProperty('--power', Math.min(1, value * 8));
  levels.copyWithin(0, 1);
  levels[levels.length - 1] = value;
  bars.forEach((bar, index) => { bar.style.setProperty('--level', Math.min(1, levels[index] * 8)); });
}

const recognition = createStreamingRecognition(native);
window.mobileRecognitionEvent = recognition.receive;
const localWake = createLocalWakeRecognition(native);
window.mobileWakeEvent = localWake.receive;
function selectedModel(kind) {
  const raw = native.selectedModel?.(kind);
  return raw ? JSON.parse(raw) : null;
}
let pcmObservation;
function observePcm(handlers) {
  const id = newRequestId();
  if (!native.observePcm(id)) throw new Error('MOBILE_MICROPHONE_IN_USE');
  pcmObservation = { id, ...handlers };
  return {
    setUtterance(active) { native.utteranceMode?.(id, active); },
    close() {
      if (pcmObservation?.id === id) pcmObservation = undefined;
      native.releasePcm(id);
    },
  };
}
window.mobilePcmEvent = (id, encoded) => {
  if (pcmObservation?.id !== id) return;
  const bytes = atob(encoded);
  for (let start = 0; start + 1 < bytes.length && pcmObservation?.id === id; start += 2048) {
    const frame = new Float32Array(Math.min(1024, (bytes.length - start) >> 1));
    for (let index = 0; index < frame.length; index++) {
      const offset = start + index * 2;
      const sample = (bytes.charCodeAt(offset + 1) << 8) | bytes.charCodeAt(offset);
      frame[index] = ((sample << 16) >> 16) / 32768;
    }
    pcmObservation.receive(frame);
  }
};
window.mobilePcmEnded = id => { if (pcmObservation?.id === id) pcmObservation.end(); };
window.mobileFinalSpeech = (id, start, end, payload) => {
  if (!visible || !enabled || running || !wakeArmed || !capturing || pcmObservation?.id !== id) return;
  asr.acceptBackground(JSON.parse(payload), start, end);
};
const asr = createPhoneCapture({
  transcribe: (bytes, signal, policy) => {
    const local = policy.kind === 'wake' || policy.local;
    const choice = !local || profile?.asrOverride?.machine === phoneMachine ? profile?.asrOverride : null;
    const result = request(choice ? 'model-asr' : 'asr', { sessionId:connection, source:local ? 'local' : 'active', audio:encode(bytes),
      ...(choice ? {machine:choice.machine, selectedModel:choice.model} : {}) }, signal);
    if (policy.kind !== 'utterance' || signal?.aborted) return result;
    const icon = ui.backgroundDock.querySelector('.writing-icon').cloneNode(true);
    ui.status.prepend(icon);
    return result.finally(() => icon.remove());
  },
  waveform, phase, mayRecord: () => native.microphoneAvailable(),
  getPolicy: () => running ? activePolicy() : wakePolicy(),
  openPcm: typeof native.observePcm === 'function' ? observePcm : undefined,
  openStream: events => recognition.open(connection, events),
  openWake: (config, count, events) => localWake.open(config, count, events),
  matchWake: matchWakeWord,
  onWake: (_alias, recentSpeech, before = Date.now()) => {
    if (!capturing || running || !wakeArmed) return null;
    if (agent?.direct) {
      const epoch = generation;
      queueMicrotask(() => {
        if (epoch === generation && wakeArmed && !running) void startDirect({before,ambient:[...recentSpeech]});
      });
      return null;
    }
    enterRealtime();
    if (limit) {
      // Start the disk read during the first utterance, never broadcast a passive transcript to a persona.
      const saved = native.voiceSettings ? request('wake-transcripts',{before}).catch(() => []) : Promise.resolve([]);
      pendingWakeContext = {before, ambient:[...recentSpeech], limit, saved};
    }
    return activePolicy();
  },
  onFallback() {
    fallback = true;
    ui.transcript.hidden = true;
    ui.issue.textContent = '实时识别已断开，正在使用本机整句识别。';
    ui.issue.hidden = false;
    renderControls();
  },
  onWakeFallback() {
    ui.issue.textContent = profile?.asrOverride?.machine === phoneMachine ?
      '关键词检测暂不可用，改用常驻转写识别唤醒词。' : '手机唤醒遇到问题，正在使用已开启的电脑转写。';
    ui.issue.hidden = false;
  },
});
const tts = {
  adapterId: 'rabi-mobile-audio',
  supportsSynthesize: true,
  async synthesize(text, { signal, onCue, responseId, expression = {} } = {}) {
    const operation = profile.ttsOperation;
    const body = operation === 'assistant-tts'
      ? { sessionId: connection, responseId, input: text }
      : { model: profile.ttsModel, voice: profile.personaId, input: text, sessionId: 'mobile.' + newRequestId(),
        ...(profile.ttsDeviceId == null ? {} : {computeDeviceId:profile.ttsDeviceId}),
        ...(profile.ttsOverride ? {machine:profile.ttsOverride.machine, selectedModel:profile.ttsOverride.model} : {}),
        ...(typeof expression.instructions === 'string' ? { instructions: expression.instructions } : {}),
        ...(typeof expression.speed === 'number' ? { speed: expression.speed } : {}) };
    const audioBytes = await request(operation, body, signal);
    if (signal?.aborted) throw abortReason(signal);
    const decoded = atob(audioBytes);
    const type = profile?.ttsOverride?.machine === phoneMachine && !decoded.startsWith('RIFF') ? 'audio/mpeg' : 'audio/wav';
    const blob = new Blob([Uint8Array.from(decoded, char => char.charCodeAt(0))], { type });
    const source = URL.createObjectURL(blob);
    const audio = new Audio(source);
    let retired = false;
    let ended;
    let failed;
    const stop = () => {
      if (retired) return;
      retired = true;
      audio.onended = audio.onerror = audio.onplaying = audio.ontimeupdate = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(source);
    };
    const cue = () => {
      const progress = audio.duration > 0 ? Math.min(1, audio.currentTime / audio.duration) : 0;
      onCue?.({ charIndex: Math.min(text.length - 1, Math.floor(progress * text.length)) });
    };
    audio.onplaying = audio.ontimeupdate = cue;
    audio.onended = () => { stop(); ended?.(); };
    audio.onerror = () => { stop(); failed?.(new Error('MOBILE_TTS_PLAYBACK_FAILED')); };
    return { task: { abort: stop }, player: {
      audioPlayer: { onEnded: callback => { ended = callback; }, onError: callback => { failed = callback; } },
      async play() {
        await asr.beforePlayback();
        if (!retired) await audio.play();
      },
      stop, destroy: stop,
    } };
  },
};

const runtime = createAiuiAssistantRuntime({ asr, tts });
const voice = createVoiceInteraction({
  runtime, outputEnabled: false,
  onInput: ({ text, result }) => { void sendSpeech(text, result); },
  onEvent: event => {
    if (event.type === 'playback') {
      const status = event.event;
      if (status.type === 'cue') {
        playingCue = { responseId: status.responseId, segment: status.text, offset: status.textOffset, index: status.cue.charIndex };
        ui.playing.hidden = false;
        drawReply(status.responseId);
      } else if (['idle','ended','cancelled','error'].includes(status.type)) {
        const previous = playingCue?.responseId;
        playingCue = null;
        ui.playing.hidden = true;
        if (previous) drawReply(previous);
        if (status.type === 'error' && running) report(status.error);
      }
      renderPlaybackControl();
    }
    if (event.type === 'transcript') {
      ui.transcript.textContent = event.text;
      ui.transcript.hidden = !event.text;
      idle.renew();
    }
    if (event.type === 'input') {
      ui.transcript.hidden = true;
      phase('正在聆听');
      idle.renew();
    }
  },
  onError: error => {
    if (!capturing) return;
    if (error?.name === 'NotAllowedError' || error?.name === 'NotReadableError' || error?.message === 'MOBILE_MICROPHONE_IN_USE'
      || error?.message?.startsWith('MOBILE_WAKE_')) stopVoice();
    report(error);
  },
});

const streaming = host => !host?.asrOverride && host?.mobileAudio?.recognition === 'streaming' && host.mobileAudio.sampleRate === 16000;
function mobileVoiceProfile(state) {
  if (agent?.direct) {
    const host = state?.hostSettings;
    if (!state?.sessionId || (!host?.personaId && !host?.phoneAgent) || !agent.stream) return null;
    return {...host, asrOverride:selectedModel('asr'), ttsOperation:'direct'};
  }
  if (!state?.hostSettings || !state.sessionId || (state.settings?.voiceEnabled === false && !state.capabilities?.mobileIndependentVoice) ||
      state.capabilities?.mobileVoiceSubmit !== true) return null;
  const asr = selectedModel('asr'), tts = selectedModel('tts');
  const host = { ...state.hostSettings, asrOverride:asr,
    ...(asr ? { asrIssue:null, asrModel:asr.model } : {}) };
  if (host.asrIssue || !(streaming(host) || host.asrModel || state.settings?.asrModel)) return null;
  if (tts) return { ...host, ttsOverride:tts, ttsModel:tts.model, ttsOperation:'model-tts' };
  if (host.phoneAgent) return { ...host, ttsOperation:'silent' };
  if (host.ttsIssue) return null;
  if (host.ttsSource === 'custom' && state.capabilities.mobileCustomTts === true) return { ...host, ttsOperation: 'assistant-tts' };
  if (host.ttsSource === 'host' && host.ttsModel && (host.voiceReady || asr && state.hostSettings.asrIssue)) return { ...host, ttsOperation: 'tts' };
  return null;
}
function passiveModel(host) {
  if (host?.asrOverride?.machine === phoneMachine) return host.asrOverride.model;
  return typeof host?.mobileAudio?.passiveModel === 'string' && host.mobileAudio.passiveModel || undefined;
}
function edgeWakeConfig(host) {
  const config = host?.mobileAudio?.kws;
  if (typeof config?.model !== 'string' || typeof config.keywords !== 'string' || typeof config.tokensSha256 !== 'string') return;
  if (native.wakeSupported?.(config.model, config.tokensSha256)) return config;
}
const wakeAvailable = host => Array.isArray(host?.mobileAudio?.wakeAliases) && host.mobileAudio.wakeAliases.length > 0
  && Boolean(edgeWakeConfig(host) || passiveModel(host));

function activePolicy() {
  if (!streaming(profile)) return { kind:'utterance' };
  return { kind:'streaming', fallbackModel:passiveModel(profile),
    fallbackWhileChecking:profile.mobileAudio.passiveAsrStatus === 'checking' };
}

function wakePolicy() {
  const kws = edgeWakeConfig(profile);
  // Native keyword detection already has the durable transcript. Don't submit a second
  // copy of ambient sound to a metered phone API while the keyword engine is active.
  const phone = profile?.asrOverride?.machine === phoneMachine;
  const fromBackground = phone && native.phoneTranscriptWake?.() === true;
  const model = fromBackground || kws && phone ? undefined : passiveModel(profile);
  return { kind:'wake', model, fromBackground, wakeContextLimit:limit,
    aliases:profile?.mobileAudio?.wakeAliases ?? [], kws };
}

function renderPlaybackControl() {
  ui.interrupt.hidden = !running || !(directCall ? directCall.playing : voice.getState().playback.active);
}

function renderVoiceHint() {
  ui.empty.textContent = '说话或输入消息';
  const welcome = Boolean(typing && agent?.active && connected && rows.size === 0 && capabilities.mobileTextSubmit);
  ui.agentStart.hidden = !welcome;
  ui.addRecognition.hidden = !welcome || Boolean(selectedModel('asr'));
  ui.empty.hidden = welcome || !(running || typing) || rows.size > 0;
}

// Presentation only. A background outage can leave manual input or on-device wake available.
function needsCallAsr() {
  return agentCall && connected && capabilities.mobileVoiceSubmit === true && !profile;
}
function standbyPrompt() {
  if (!enabled) return voiceSettings.shared && voiceSettings.global
    ? ['本机还未收音', '常驻转写已开启，请检查手机的麦克风权限']
    : ['语音助手已关闭', '打开总开关后可实时对话，也会开启后台转写'];
  if (!canReceive) return ['麦克风正在使用中', '其他应用释放麦克风后会自动重试'];
  if (ui.backgroundDock.dataset.phase === 'paused') return ['等待手机收音', '麦克风就绪后即可开始对话'];
  const role = profile?.personaLabel || ui.source.textContent;
  const aliases = profile?.mobileAudio?.wakeAliases || [];
  const phase = ui.backgroundDock.dataset.phase;
  const unavailable = ui.voiceState.dataset.state === 'notice' && !edgeWakeConfig(profile) && profile?.asrOverride?.machine !== phoneMachine;
  if (agent?.direct) {
    if (!agent.stream) return ['先选择双工模型', '在双工设置里添加或重新选择服务'];
    if (!role) return ['请先选择对话角色', '点下方的角色图标，选择聊天对象'];
    return [wakeAvailable(profile) && !unavailable ? '说「'+aliases[0]+'」唤醒' : '和'+role+'实时交谈',
      agent.stream.name + ' · ' + agent.config.voice + ' · ' + (agent.config.interrupt ? '可随时插话' : '完整播放回复')];
  }
  if (!connected) return [agent?.active ? '正在打开本机会话' : '正在连接助手电脑',
    !ui.status.hidden && ui.status.textContent !== '首次连接助手电脑' ? ui.status.textContent : '连接后即可开始对话'];
  if (selectingPersona) return ['正在切换角色', '选好后就能继续对话'];
  if (!agent?.active && personaState?.roles.length && !personaState.id) return ['先选择对话角色', '点下方的角色图标，选择聊天对象'];
  if (needsCallAsr()) return ['先设置语音识别', '选好识别模型后，会自动开始通话。'];
  if (!profile) return agent?.active ? ['先设置语音识别', '也可以点键盘，先打字聊天'] : ['等待语音服务', '在语音设置里检查电脑和模型'];
  if (agentCall) return ['和本机 Agent 通话', '通话和文字使用同一份聊天记录。'];
  if (unavailable) {
    if (!ui.keyboard.disabled) return ['可以先打字聊天', '点右侧键盘，继续当前对话'];
    return ['等待语音识别', phase === 'network' ? '联网后会自动恢复转写' : '在语音设置里检查识别模型'];
  }
  if (!wakeAvailable(profile)) return ['点下方按钮开始对话', '可在电脑的角色设置里添加唤醒词'];
  return ['说「'+aliases[0]+'」唤醒', limit ? '唤醒后，首句会带上最近的前文' : '唤醒后不自动带入前文'];
}

function renderStandby() {
  if (ui.voiceLobby.hidden) return;
  const [title, hint] = standbyPrompt();
  if (ui.wakeTitle.textContent !== title) ui.wakeTitle.textContent = title;
  if (ui.wakeHint.textContent !== hint) ui.wakeHint.textContent = hint;
}

function renderAgentNavigation() {
  const hidden = agentCall || !agent || running || ui.liveModels.open;
  ui.agentModes.hidden = hidden;
  ui.agentMenu.hidden = hidden || !typing;
}

function renderControls() {
  ui.voiceSwitch.hidden = agentCall && enabled;
  ui.enabled.checked = pendingSwitch ?? enabled;
  ui.enabled.disabled = pendingSwitch !== undefined;
  ui.voiceLobby.hidden = running || typing;
  ui.voiceState.hidden = running || typing;
  ui.computerPanel.hidden = running || typeof native.selectModel !== 'function';
  ui.messages.hidden = !(running || typing);
  ui.voiceActions.hidden = !running;
  ui.source.hidden = !(running || typing) || !ui.source.textContent;
  const waiting = enabled && canReceive && ui.backgroundDock.dataset.phase === 'paused';
  const setupAsr = needsCallAsr();
  ui.startLabel.textContent = setupAsr ? '设置语音识别' : '开始对话';
  ui.start.setAttribute('aria-label',setupAsr ? '设置语音识别' : '开始语音');
  ui.start.disabled = !visible || !setupAsr && (!enabled || !profile || !canReceive || waiting) || selectingPersona
    || Boolean(!agent?.active && personaState?.roles.length && !personaState.id);
  ui.mute.disabled = !visible || !profile || profile.ttsOperation === 'silent';
  ui.speaker.disabled = ui.mute.disabled;
  renderAgentNavigation();
  ui.historyButton.hidden = agentCall || typing && Boolean(agent?.active);
  ui.settingsButton.disabled = Boolean(directCall);
  ui.modeSettings.hidden = agentCall || !agent;
  ui.mute.setAttribute('aria-pressed', String(muted));
  ui.mute.title = muted ? '恢复播报' : '播报静音';
  renderPlaybackControl();
  renderVoiceHint();
  ui.aliases.hidden = agentCall || !enabled || !profile || running;
  const aliases = Array.isArray(profile?.mobileAudio?.wakeAliases) ? profile.mobileAudio.wakeAliases : [];
  const local = edgeWakeConfig(profile);
  ui.aliases.textContent = profile?.mobileAudio?.passiveAsrStatus === 'checking' && !local && profile?.asrOverride?.machine !== phoneMachine
    ? '正在检查电脑的本机语音识别…' : aliases.length === 0 ? '请在电脑上的人格设置中添加唤醒词。' : wakeAvailable(profile)
    ? `唤醒词：${aliases.join('、')}`
    : '关键词识别暂不可用，可以手动开始实时语音。';
  ui.backgroundPanel.hidden = agentCall || running || typing;
  ui.backgroundDock.hidden = false;
  ui.keyboard.hidden = Boolean(agent?.direct);
  ui.keyboard.disabled = !connected || capabilities.mobileTextSubmit !== true;
  ui.directOptions.hidden = !agent?.direct;
  ui.speaker.setAttribute('aria-pressed',String(muted));
  ui.speaker.setAttribute('aria-label',muted?'恢复播报':'播报静音');
  renderPreferences();
  renderStandby();
  ui.waveform.hidden = !running || Boolean(directCall) || streaming(profile) && !fallback;

  if (!running) ui.playing.hidden = true;
  renderConversationControls();
}

const backgroundLabels = {
  starting: ['检查识别服务中'],
  phoneMissing: ['本机识别模型不可用', '本机识别模型不可用，请重新选择。', '更换模型', 'model'],
  phoneDenied: ['本机模型未授权', label.PHONE_MODEL_DENIED, '更换模型', 'model'],
  phoneQuota: ['本机服务请求受限', label.PHONE_MODEL_QUOTA, '更换模型', 'model'],
  phoneError: ['本机转写暂时中断', '本机识别服务暂时不可用，录音已保留。', '更换模型', 'model'],
  ready: ['转写已就绪'],
  active: ['转写中'],
  processing: ['等待转写结果'],
  paused: ['等待收音'],
  unconfigured: ['还没设置转写电脑', '选择一台提供语音识别的电脑，保存后自动转写。', '去设置'],
  noProviders: ['未共享识别服务', '还没有共享的识别服务，请在电脑上启用。', '转写设置'],
  noOnline: ['等待识别服务', '暂无在线的识别服务，录音已保留。', '转写设置'],
  offline: ['指定电脑离线', '指定的识别电脑已离线，上线后自动补转。', '更换模型', 'model'],
  timeout: ['连接超时', '连接识别电脑超时\n手机继续收音，稍后重试', '转写设置'],
  retryTimeout: ['连接超时，正在重试', '连接识别电脑超时\n录音已保留，正在重试', '转写设置'],
  network: ['网络已断开', '网络已断开，联网后自动补转。'],
  handshake: ['转写连接失败', '连接识别服务失败，请检查连接设置。', '转写设置'],
  directory: ['识别列表更新失败', '无法更新识别列表，请检查配对电脑的连接。', '转写设置'],
  directoryDenied: ['无法访问转写电脑', '无法读取识别列表，请检查电脑授权。', '转写设置'],
  reconnecting: ['正在重连转写电脑', '正在重连识别电脑，录音已保留。', '查看电脑'],
  service: ['转写服务异常', '电脑的识别服务暂时不可用，录音已保留。', '查看电脑'],
  missing: ['找不到识别模型', '请在原电脑上恢复模型，或选择其他模型。', '更换模型', 'model'],
  unavailable: ['识别模型不可用', '请在电脑上启用识别模型，或选择其他模型。', '更换模型', 'model'],
  modelError: ['识别请求被拒绝', '请检查电脑上的语音识别设置，或选择其他模型。', '更换模型', 'model'],
  denied: ['识别模型未授权', '请在电脑上允许共享该模型，或选择其他模型。', '更换模型', 'model'],
};
function refreshBackground() {
  if (!visible) return;
  if (!enabled) {
    ui.backgroundIssue.hidden = ui.backgroundAction.hidden = true;
    ui.backgroundDock.dataset.phase = 'off';
    if (ui.backgroundDock.open) native.readBackgroundTranscripts?.();
    renderPreferences();
    return;
  }
  let phase = native.backgroundTranscriptionPhase?.() ?? 'starting';
  const machine = ['offline', 'timeout', 'retryTimeout'].includes(phase) ? selectedModel('asr')?.machine : null;
  // A model selection can change while the previous computer's check is in flight.
  if (machine === phoneMachine) phase = 'starting';
  else if (phase === 'offline' && !machine) phase = 'noOnline';
  const [status, detail, action, target] = backgroundLabels[phase] ?? backgroundLabels.reconnecting;
  const useModel = (machine || target === 'model') && typeof native.selectModel === 'function';
  if (ui.background.textContent !== status) ui.background.textContent = status;
  const previous = ui.backgroundDock.dataset.phase;
  ui.backgroundDock.dataset.phase = phase;
  if ((previous === 'paused') !== (phase === 'paused')) renderControls();
  else {
    renderPreferences();
    if (previous !== phase) renderStandby();
  }
  const issue = phase === 'paused' ? transcriptionStatus : detail || '';
  ui.backgroundIssue.hidden = !issue;
  if (ui.backgroundIssue.textContent !== issue) ui.backgroundIssue.textContent = issue;
  const button = ui.backgroundAction;
  button.hidden = !action || (!useModel && typeof native.openAsrSettings !== 'function');
  button.dataset.target = useModel ? 'model' : 'computer';
  const title = useModel ? '更换模型' : action || '';
  if (button.textContent !== title) button.textContent = title;
  if (ui.backgroundDock.open) native.readBackgroundTranscripts?.();
}

function syncBackground() {
  clearInterval(backgroundTimer);
  backgroundTimer = undefined;
  if (!visible) return;
  refreshBackground();
  if (!enabled) return;
  backgroundTimer = setInterval(refreshBackground, 2000);
}

const backgroundSheet = ui.backgroundRows.closest('.background-sheet');
window.mobileBackgroundTranscripts = rows => {
  if (!visible || !ui.backgroundDock.open || !Array.isArray(rows)) return;
  const now = new Date();
  const signature = now.toDateString() + JSON.stringify(rows);
  if (signature === displayedBackground) return;
  displayedBackground = signature;
  const followsLatest = backgroundSheet.scrollHeight - backgroundSheet.scrollTop - backgroundSheet.clientHeight < 40;
  const timeline = transcriptTimeline(rows, row => row.time / 1000, now, document.documentElement.lang);
  ui.backgroundRows.replaceChildren(...timeline.map(({entry, divider}, index) => {
    const line = document.createElement('li');
    if (index === timeline.length - 1 && ui.backgroundRows.childElementCount && !reducedMotion?.matches) line.className = 'is-new';
    if (divider) {
      const time = document.createElement('time');
      time.dateTime = divider.dateTime;
      time.textContent = divider.label;
      line.append(time);
    }
    const text = document.createElement('span');
    text.textContent = entry.text;
    line.append(text);
    return line;
  }));
  ui.backgroundEmpty.hidden = rows.length > 0;
  if (followsLatest) backgroundSheet.scrollTop = backgroundSheet.scrollHeight;
};
ui.backgroundDock.addEventListener('toggle', () => {
  if (ui.backgroundDock.open) backgroundSheet.scrollTop = backgroundSheet.scrollHeight;
  refreshBackground();
});

function renderConversationControls() {
  ui.composer.hidden = directCall ? !directCall.ready : !(running || typing) || capabilities.mobileTextSubmit !== true;
  ui.messageText.disabled = sendingText || clearingContext || Boolean(pendingText);
  const phoneBusy = Boolean(agent?.active && (conversationBusy || submitted.size > 0 && !pendingText));
  ui.agentProgress.hidden = !phoneBusy || !typing && !running;
  ui.voiceReturn.hidden = !typing;
  ui.sendText.disabled = !connected || phoneBusy || sendingText || clearingContext || (!pendingText && !ui.messageText.value.trim());
  const retry = pendingText && !sendingText;
  const sendLabel = retry ? '核对并重试' : sendingText ? '发送中' : '发送';
  // Preserve the pending indicator across message polling and input events.
  if (ui.sendText.getAttribute('aria-label') !== sendLabel) {
    ui.sendText.setAttribute('aria-label', sendLabel);
    ui.sendText.classList.toggle('refreshing', sendingText);
    ui.sendText.setAttribute('aria-busy', String(sendingText));
    if (retry) ui.sendText.textContent = sendLabel;
    else ui.sendText.replaceChildren(glyph(sendingText ? 'M21 12a9 9 0 1 1-9-9' : 'M12 20V4m-7 7 7-7 7 7', 'send-icon'));
  }
  ui.clearContext.hidden = !(running || typing) || capabilities.contextManagement !== true;
  ui.clearContext.disabled = !connected || clearingContext || conversationBusy || submitted.size > 0 || sendingText;
  ui.confirmClear.disabled = ui.clearContext.disabled;
  ui.older.hidden = Boolean(agent?.direct) || capabilities.messageHistory !== true || !hasMoreHistory || !messages.length;
  ui.older.disabled = !connected || loadingHistory;
}

function renderPersonaOptions() {
  ui.personaPicker.hidden = agentCall || !personaState;
  ui.personaPicker.setAttribute('aria-busy',String(selectingPersona));
  if (agentCall || !personaState) return;
  const {id, label, roles} = personaState;
  ui.personaChoice.textContent = label || '选择角色';
  ui.personaSelected.setAttribute('aria-label','对话角色，' + (label || '选择角色'));
  const query = ui.personaFilter.value.trim().toLocaleLowerCase();
  const matches = roles.filter(role => role.label.toLocaleLowerCase().includes(query));
  ui.personaOptions.replaceChildren(...matches.map(role => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = role.label;
    button.setAttribute('aria-pressed', String(role.id === id));
    button.disabled = selectingPersona || (!agent?.active && capabilities.mobilePersonaSelection !== true) || conversationBusy
      || Boolean(pendingText || sendingText || submitted.size || ui.messageText.value.trim());
    button.addEventListener('click', () => void selectPersona(role.id));
    return button;
  }));
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.textContent = roles.length ? '没有匹配的角色' : '暂无可选角色';
    ui.personaOptions.append(empty);
  }
}

async function selectPersona(personaId) {
  if (agentCall || !connected || running || selectingPersona || conversationBusy || pendingText || sendingText ||
      submitted.size || ui.messageText.value.trim() || !agent?.active && capabilities.mobilePersonaSelection !== true) return;
  if (personaState?.id === personaId) {
    ui.personaPicker.open = false;
    return;
  }
  if (agent?.active) {
    ui.personaPicker.open = false;
    ui.personaFilter.value = '';
    await agent.choosePhoneRole(personaId);
    return;
  }
  selectingPersona = true;
  const sessionId = connection;
  if (capturing) stopVoice();
  renderPersonaOptions();
  renderControls();
  let failure;
  try {
    await request('select-persona', {sessionId,personaId});
    ui.personaPicker.open = false;
    ui.personaFilter.value = '';
  } catch (error) {
    failure = error;
  } finally {
    if (visible) await refresh();
    selectingPersona = false;
    renderPersonaOptions();
    renderControls();
    ensureWake();
    if (failure && visible) report(failure);
  }
}

const idle = createVoiceIdleTimer({
  isEligible: () => running,
  isBusy() {
    const { inputPending, playback } = voice.getState();
    return submitted.size > 0 || inputPending || playback.active;
  },
  onIdle: returnToWake,
});

function enterRealtime() {
  typing = false;
  ui.liveModels.open = false;
  ui.backgroundDock.open = false;
  ui.personaPicker.open = false;
  if (ui.contextDialog.open) ui.contextDialog.close();
  generation++;
  pendingWakeContext = undefined;
  running = true;
  fallback = false;
  voice.setOutputEnabled(!muted && profile?.ttsOperation !== 'silent');
  idle.renew();
  renderControls();
}

function returnToWake() {
  if (agentCall) {
    stopVoice();
    native.close();
    return;
  }
  if (directCall) { stopDirect(); return; }
  if (!wakeAvailable(profile) || !enabled || !visible || !canReceive || !native.microphoneAvailable()) {
    stopVoice();
    return;
  }
  wakeArmed = true;
  idle.clear();
  running = false;
  generation++;
  pendingWakeContext = undefined;
  voice.setOutputEnabled(false);
  resetWaveform();
  asr.setPolicy(wakePolicy());
  ui.transcript.hidden = true;
  ui.tool.hidden = true;
  renderControls();
}

function stopVoice() {
  closeDirect();
  idle.clear();
  pendingWakeContext = undefined;
  capturing = false;
  wakeArmed = false;
  fallback = false;
  running = false;
  generation++;
  submitted.forEach(turn => turn.token?.finish({ speak: false }));
  voice.setOutputEnabled(false);
  voice.suspend();
  resetWaveform();
  delete ui.status.dataset.speech;
  ui.tool.hidden = true;
  ui.transcript.hidden = true;
  phase(enabled ? '实时语音已结束' : '语音已关闭');
  renderControls();
}

// Direct voice uses one native microphone subscription and one streaming player. No ordinary turn is submitted.
let directCall;
function directCommand(action, args = {}) {
  if (!directCall) return Promise.reject(new Error('PHONE_DUPLEX_NOT_READY'));
  return request('direct-' + action,{callId:directCall.id,...args});
}
function closeDirect() {
  if (!directCall) return;
  directCall = undefined;
  native.stopDirect?.();
  ui.playing.hidden = true;
}
function stopDirect(error) {
  stopVoice();
  if (error) {
    ui.issue.textContent = error;
    ui.issue.hidden = false;
  } else ensureWake();
}
async function startDirect(wake) {
  if (directCall || !visible || !enabled || !agent?.direct || !native.microphoneAvailable()) return;
  if (!agent.stream) return agent.openSettings();
  if ((!profile?.personaId && !profile?.phoneAgent) || !connection) return report(new Error('PHONE_AGENT_ROLE_UNAVAILABLE'));
  if (capturing) stopVoice();
  const session = directCall = {id:newRequestId(),ready:false,playing:false,log:new Map()};
  ++generation;
  ++refreshSerial;
  clearTimeout(reconnectTimer);
  clearTimeout(sharedConversationPoll);
  localAsrRefresh.stop();
  historyLoaded = false;
  typing = false;
  running = true;
  ui.liveModels.open = ui.backgroundDock.open = ui.personaPicker.open = false;
  ui.issue.hidden = true;
  renderMessages({messages:[]});
  renderControls();
  phase('正在连接双工模型');
  try {
    let recentSpeech;
    if (wake && limit) {
      const {before,ambient} = wake;
      const saved = await Promise.race([request('wake-transcripts',{before}).catch(()=>[]),
        new Promise(resolve=>setTimeout(()=>resolve([]),600))]);
      if (session !== directCall) return;
      recentSpeech = snapshotRecentSpeech(wakeContext(ambient, Array.isArray(saved)?saved:[],before,limit,''));
    }
    if (session !== directCall || !visible || !enabled) return;
    await directCommand('start',{sessionId:connection,personaId:profile.personaId,
      model:agent.config.model,agentSession:agent.active || '',muted,recentSpeech});
  } catch (error) {
    if (session === directCall) stopDirect(label[error.message] || label.PHONE_DUPLEX_UNAVAILABLE);
  }
}
window.mobileDuplexEvent = (id,event) => {
  const call = directCall;
  if (!visible || !enabled || !running || !call || call.id !== id) return;
  if (event.type === 'closed' || event.type === 'error') {
    stopDirect(event.type === 'error' ? event.message || label.PHONE_DUPLEX_UNAVAILABLE : '');
    return;
  }
  if (event.type === 'message' && event.id && ['user','assistant'].includes(event.role)) {
    const key = event.role + '-' + event.id;
    call.log.set(key,{...event,id:key});
    while (call.log.size > 160) call.log.delete(call.log.keys().next().value);
    renderMessages({messages:[...call.log.values()]});
    return;
  }
  if (event.type === 'caption-unavailable') { phase('本次未生成字幕，可以继续说话'); return; }
  if (event.type === 'ready') call.ready = true;
  if (event.type === 'playing') call.playing = true;
  if (event.type === 'listening' || event.type === 'speaking' && agent.config.interrupt) call.playing = false;
  const description = {connecting:'正在连接双工模型',ready:'已接通，可以说话了',speaking:'正在听你说',listening:'正在聆听',playing:'角色正在说话'};
  if (description[event.type]) {
    ui.status.dataset.speech = event.type;
    phase(description[event.type]);
  }
  renderControls();
};

function drawReply(id) {
  const node = rows.get(id)?.children[1];
  if (!node) return;
  const text = messages.find(message => message.id === id)?.text || '';
  if (playingCue?.responseId !== id || !playingCue.segment) {
    if (node.querySelector('mark') || node.textContent !== text) node.textContent = text;
    return;
  }
  const start = text.indexOf(playingCue.segment, Math.max(0, playingCue.offset - 2));
  if (start < 0) { node.textContent = text; return; }
  const until = start + Math.min(playingCue.segment.length, Math.max(1, playingCue.index - playingCue.offset + 1));
  const highlighted = document.createElement('mark');
  highlighted.textContent = text.slice(start, until);
  node.replaceChildren(text.slice(0, start), highlighted, text.slice(until));
}

function enlargeCanvas(drawing) {
  ui.canvasZoomTitle.textContent = drawing.title || '图形';
  drawCanvas(ui.canvasZoomDrawing, drawing);
  if (!ui.canvasZoom.open) ui.canvasZoom.showModal();
}

async function closeActiveCanvas(button, sessionId, revision) {
  button.disabled = true;
  try {
    const canvas = await request('close-canvas', { sessionId, revision });
    if (visible && connection === sessionId) renderMessages({ messages, canvas });
  } catch (error) {
    if (!visible || connection !== sessionId) return;
    if (error?.message === 'ASSISTANT_CANVAS_CHANGED') {
      try {
        const latest = await request('messages');
        if (visible && connection === sessionId && latest.sessionId === sessionId) renderMessages(latest);
      } catch (refreshError) {
        if (visible && connection === sessionId) report(refreshError);
      }
    } else {
      report(error);
    }
  } finally {
    button.disabled = false;
  }
}

function renderActiveCanvas(canvas) {
  if (canvas === undefined || (canvas && canvas.revision < (activeCanvas?.revision ?? -1))) return;
  activeCanvas = canvas;
  const show = canvas?.visible && canvas.persistent && canvas.document;
  ui.activeCanvas.hidden = !show;
  if (!show) {
    if (ui.activeCanvas.firstElementChild) ui.activeCanvas.replaceChildren();
  } else if (ui.activeCanvas.firstElementChild?.dataset.revision !== String(canvas.revision)) {
    const sessionId = connection;
    ui.activeCanvas.replaceChildren(createCanvasCard(canvas, {
      enlarge: enlargeCanvas, close: button => closeActiveCanvas(button, sessionId, canvas.revision),
    }));
  }
}

function renderMessages(payload, bulk = false) {
  const latest = Array.isArray(payload) ? payload : payload?.messages ?? [];
  if (historyLoaded && latest.length) {
    messages = [...new Map([...messages, ...latest].map(message => [message.id, message])).values()];
  } else {
    messages = latest;
  }
  if (!historyLoaded && typeof payload?.hasMore === 'boolean') hasMoreHistory = payload.hasMore;
  if (payload?.activity) {
    conversationBusy = ['thinking', 'responding', 'searching', 'executing-tool', 'finishing'].includes(payload.activity.status);
  }
  const scrollToLatest = ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 90;
  renderActiveCanvas(payload?.canvas);
  const seen = new Set();
  for (const message of messages) {
    if (!message.id || (!message.text && !message.canvas?.document) || message.notice) continue;
    seen.add(message.id);
    let item = rows.get(message.id);
    if (!item) {
      item = document.createElement('li');
      // A bulk page settles at once; a live reply grows in.
      item.className = [message.role === 'user' && message.source !== 'callAgent' ? 'user' : 'assistant', bulk || ui.messages.hidden || reducedMotion?.matches ? '' : 'is-new'].filter(Boolean).join(' ');
      item.append(document.createElement('strong'), document.createElement('p'));
      rows.set(message.id, item);
      ui.history.append(item);
    }
    item.firstChild.textContent = message.source === 'callAgent' ? (message.role === 'user' ? '通话 Agent 转达' : '通话 Agent') :
      message.role === 'user' ? '我' : profile?.personaLabel || personaState?.label || ui.source.textContent || '语音助手';
    drawReply(message.id);
    item.children[1].hidden = !message.text;
    const pinnedHere = !ui.activeCanvas.hidden && activeCanvas?.responseId === message.id;
    const showCanvas = message.role === 'assistant' && message.canvas?.document && !pinnedHere;
    const card = item.children[2];
    if (showCanvas && card?.dataset.revision !== String(message.canvas.revision)) {
      card?.remove();
      item.append(createCanvasCard(message.canvas, { enlarge: enlargeCanvas }));
    } else if (!showCanvas) card?.remove();
    item.classList.toggle('has-canvas', Boolean(showCanvas));
  }
  for (const [id, row] of rows) if (!seen.has(id)) { row.remove(); rows.delete(id); }
  if (scrollToLatest) ui.messages.scrollTop = ui.messages.scrollHeight;
  renderVoiceHint();
  renderConversationControls();
}

async function loadEarlierMessages() {
  const session = connection;
  const before = messages[0]?.id;
  if (!session || !before || loadingHistory) return;
  loadingHistory = true;
  renderConversationControls();
  try {
    const page = await request('history', { before, sessionId:session });
    if (!visible || connection !== session || page.sessionId !== session) return;
    const ids = new Set(messages.map(message => message.id));
    const top = ui.messages.scrollTop, height = ui.messages.scrollHeight;
    historyLoaded = true;
    hasMoreHistory = page.hasMore;
    messages = [...page.messages.filter(message => !ids.has(message.id)), ...messages];
    renderMessages(messages, true);
    ui.messages.scrollTop = top + ui.messages.scrollHeight - height;
  } catch (error) {
    if (visible && connection === session) report(error);
  } finally {
    loadingHistory = false;
    renderConversationControls();
  }
}

let reconnectTimer;
let retryDelay = 2000;
function applyAssistantState(state) {
  const changedSession = connection !== state.sessionId;
  connection = state.sessionId;
  connected = Boolean(connection);
  capabilities = state.capabilities ?? {};
  conversationBusy = state.context?.busy === true;
  const host = state.hostSettings;
  if (personaState?.id && host?.personaId && personaState.id !== host.personaId && !ui.voiceLobby.hidden) {
    confirmControl(ui.personaChoice);
  }
  personaState = host ? {id:host.personaId,label:host.personaLabel,
    roles:host.phoneAgent ? agent.roles : Array.isArray(host.personas) ? host.personas : []} : undefined;
  renderPersonaOptions();
  profile = mobileVoiceProfile(state);
  ui.source.textContent = state.hostSettings?.personaLabel || '';
  ui.source.hidden = !ui.source.textContent;
  return changedSession;
}

function connectionPhase(code) {
  if (code === 'MOBILE_COMPUTER_UNAVAILABLE') return '助手电脑离线，自动重试中';
  if (code === 'MOBILE_ASSISTANT_TIMEOUT' || /^MOBILE_ASSISTANT_HTTP_(408|504)$/.test(code)) return '电脑响应超时，自动重试中';
  return '助手连接中断，自动重试中';
}

function restoreAssistant() {
  const cached = native.cachedAssistantState?.();
  if (!cached) return;
  const { state, error } = JSON.parse(cached);
  applyAssistantState(state);
  ui.status.hidden = true;
  if (error) {
    connected = false;
    profile = null;
    phase(connectionPhase(error));
  }
}

async function refresh(force = true) {
  if (directCall) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const serial = ++refreshSerial;
  localAsrRefresh.stop();
  ui.refresh.disabled = true;
  if (!connection && retryDelay === 2000) phase(agent?.active ? '正在打开本机会话' : '首次连接助手电脑');
  try {
    const state = await request('state', {force});
    if (serial !== refreshSerial || !visible) return;
    ui.issue.hidden = true;
    retryDelay = 2000;
    const changedSession = applyAssistantState(state);
    if (changedSession) {
      if (capturing) stopVoice();
      if (ui.canvasZoom.open) ui.canvasZoom.close();
      if (ui.clearDialog.open) ui.clearDialog.close();
      pendingText = undefined;
      ui.messageText.value = '';
      historyLoaded = false;
      hasMoreHistory = false;
      renderMessages({ messages: [], canvas: null });
    }
    syncLocalAsrRefresh();
    renderControls();
    if (agent?.direct) {
      if (agent.stream && !state.hostSettings?.phoneAgent && !state.hostSettings?.personaId) report(new Error('PHONE_AGENT_ROLE_UNAVAILABLE'));
    } else if (agent?.active && !state.modelAvailable) {
      report(new Error('PHONE_AGENT_MODEL_MISSING'));
    } else if (agent?.active && enabled && !typing && !profile) {
      ui.issue.textContent = '打开语音设置，在「语音模型」里选择识别服务。';
      ui.issue.hidden = false;
    } else if (!agent?.active && enabled && !profile) {
      ui.issue.textContent = state.settings?.voiceEnabled === false && !state.capabilities?.mobileIndependentVoice ? label.ASSISTANT_VOICE_DISABLED
        : state.capabilities?.mobileVoiceSubmit !== true ? '请更新所选电脑的语音助手插件。'
        : state.hostSettings?.ttsSource === 'custom' && state.capabilities.mobileCustomTts !== true
          ? '自定义播报暂不可用，请检查所选电脑的播报设置和语音助手版本。'
          : '请在所选电脑的语音助手中选择人格，并检查语音识别和播报设置。';
      ui.issue.hidden = false;
    }
    phase(agent?.active ? '可以开始实时语音' : enabled ? profile ? '可以开始实时语音' : '等待电脑配置' : '语音已关闭');
    if ((initialEntry === 'voiceTask' || initialEntry === 'agentCall') && profile && enabled && !ui.start.disabled) {
      initialEntry = undefined;
      ui.start.click();
    } else {
      if (!agentCall) initialEntry = undefined;
      ensureWake();
    }
    if (agent?.direct) return;
    try {
      const result = await request('messages');
      if (serial === refreshSerial && visible) {
        if (result.sessionId && result.sessionId !== connection) throw new Error('ASSISTANT_CONTEXT_CHANGED');
        // The initial conversation is a bulk read; it settles at once instead of animating every bubble.
        renderMessages(Array.isArray(result) ? { messages: result, canvas: state.canvas }
          : { ...result, canvas: result.canvas ?? state.canvas }, true);
        scheduleSharedConversationPoll();
      }
    } catch (error) {
      if (serial === refreshSerial && visible) report(error);
    }
  } catch (error) {
    if (serial !== refreshSerial || !visible) return;
    profile = null;
    connected = false;
    localAsrRefresh.stop();
    if (capturing) stopVoice();
    if (recoverableMessageRead(error.message)) {
      phase(connectionPhase(error.message));
      reconnectTimer = setTimeout(() => { if (visible) void refresh(false); }, retryDelay);
      retryDelay = Math.min(30000, retryDelay * 2);
    } else {
      phase('助手未连接');
      report(error);
    }
  } finally {
    if (serial === refreshSerial) { ui.refresh.disabled = false; renderControls(); }
  }
}

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const replyTimeoutMs = 120_000;
const recoverableMessageRead = code => code === 'MOBILE_COMPUTER_REQUEST_FAILED' || code === 'MOBILE_COMPUTER_UNAVAILABLE'
  || code === 'MOBILE_ASSISTANT_TIMEOUT'
  || /^MOBILE_ASSISTANT_HTTP_(408|429|500|502|503|504)$/.test(code);

function appendSpeechText(turn, text, boundaries) {
  if (!text?.startsWith(turn.spoken)) return;
  let offset = turn.spoken.length;
  for (const end of boundaries ?? []) {
    if (!Number.isSafeInteger(end) || end <= (turn.speechBoundary ?? 0) || end < offset || end > text.length) continue;
    if (end > offset) turn.token.append(text.slice(offset, end));
    turn.token.finishSpeechSegment?.();
    turn.speechBoundary = end;
    offset = end;
  }
  if (offset < text.length) turn.token.append(text.slice(offset));
  turn.spoken = text;
}

let reading = false;
function scheduleSharedConversationPoll() {
  if (!visible || !connected || capabilities.mobileTextSubmit !== true || sharedConversationPoll) return;
  sharedConversationPoll = setTimeout(async () => {
    sharedConversationPoll = undefined;
    const session = connection, serial = refreshSerial;
    if (!visible || !session) return;
    try {
      if (reading || ui.refresh.disabled || clearingContext) return;
      const payload = await request('messages');
      if (!visible || connection !== session || refreshSerial !== serial || reading || clearingContext) return;
      if (payload.sessionId && payload.sessionId !== session) await refresh();
      else renderMessages(payload);
    } catch {
      // Keep the last shared history visible while the paired computer reconnects.
    } finally {
      scheduleSharedConversationPoll();
    }
  }, 3000);
}

// Locally submitted work is read more frequently to keep subtitles and playback in sync.
async function readOutstandingTurns() {
  if (reading || !visible) return;
  reading = true;
  let interval = 450;
  let recoveryInterval = 450;
  try {
    while (submitted.size && visible) {
      const session = connection;
      for (const [id, turn] of submitted) {
        if (turn.session === session) continue;
        submitted.delete(id);
        turn.token?.finish({ speak: false });
      }
      if (!submitted.size) break;
      let payload;
      try {
        payload = await request('messages');
      } catch (error) {
        if (!visible) break;
        if (session !== connection) continue;
        if (!recoverableMessageRead(error?.message)) throw error;
        // A failed read does not change whether the Manager accepted the turn.
        for (const [id, turn] of submitted) {
          if (Date.now() - turn.at < replyTimeoutMs) continue;
          submitted.delete(id);
          turn.token?.finish({ speak: false });
          report(new Error('MOBILE_REPLY_TIMEOUT'));
        }
        if (submitted.size) {
          recoveryInterval = Math.min(recoveryInterval * 2, 5000);
          await wait(recoveryInterval);
        }
        continue;
      }
      if (!visible) break;
      if (session !== connection) continue;
      if (payload.sessionId && payload.sessionId !== session) throw new Error('ASSISTANT_CONTEXT_CHANGED');
      recoveryInterval = 450;
      renderMessages(payload);
      let activeTool;
      for (const [id, turn] of submitted) {
        const row = messages.find(item => item.id === 'reply-' + id);
        const input = messages.find(item => item.id === id);
        if ((row || input) && pendingText?.requestId === id) {
          pendingText = undefined;
          ui.messageText.value = '';
          renderConversationControls();
        }
        if (!row && !input && turn.uncertain) {
          if (Date.now() - turn.at > 12000) submitted.delete(id);
          continue;
        }
        if (row && running && turn.generation === generation) {
          turn.token ??= voice.beginResponse({ id: row.id });
          if (row.expression) turn.token.setSpeech({ expression: row.expression });
          const boundaries = profile?.ttsOperation === 'assistant-tts' && Array.isArray(row.speechSegmentEnds)
            ? row.speechSegmentEnds : null;
          appendSpeechText(turn, row.text, boundaries);
          const activity = payload.activity;
          if (row.status === 'generating' && activity?.requestId === id &&
              ['executing-tool','searching'].includes(activity.status)) {
            activeTool = activity.status === 'searching' ? '联网搜索' : activity.tool?.operation || activity.tool?.name || '助手工具';
            const callKey = activity.tool?.callId ?? activeTool;
            if (turn.tool !== callKey) {
              turn.tool = callKey;
              if (!boundaries) turn.token.finishSpeechSegment?.();
            }
          } else turn.tool = null;
        }
        const terminal = row?.status ?? input?.status;
        if (['completed','failed','interrupted'].includes(terminal) && (row || terminal !== 'completed')) {
          submitted.delete(id);
          turn.token?.finish({ speak: terminal === 'completed' });
          if (terminal === 'failed' && !agent?.active) report(new Error('MOBILE_ASSISTANT_TURN_FAILED'));
        } else if (Date.now() - turn.at >= replyTimeoutMs) {
          submitted.delete(id);
          turn.token?.finish({ speak: false });
          report(new Error('MOBILE_REPLY_TIMEOUT'));
        }
      }
      ui.tool.textContent = activeTool ? '正在使用 · ' + activeTool : '';
      ui.tool.hidden = !activeTool;
      if (submitted.size) await wait(interval);
      interval = Math.min(interval + 100, 1000);
    }
  } catch (error) {
    report(error);
    for (const turn of submitted.values()) turn.token?.finish({ speak: false });
    submitted.clear();
  } finally {
    reading = false;
    ui.tool.hidden = true;
    renderConversationControls();
  }
}

async function submitTurn(command) {
  const { sessionId:session, requestId } = command;
  const turn = submitted.get(requestId) ?? { generation, session, spoken: '', at: Date.now() };
  submitted.set(requestId, turn);
  renderConversationControls();
  try {
    const response = await request('submit', command);
    if (!response?.accepted || response.sessionId !== session || response.requestId !== requestId) {
      throw new Error('MOBILE_ASSISTANT_RECEIPT_UNCONFIRMED');
    }
  } catch (error) {
    turn.uncertain = true;
    if (visible && connection === session) report(error);
    throw error;
  } finally {
    void readOutstandingTurns();
  }
}

async function sendSpeech(text, result) {
  if (!profile || !running || !visible) return;
  const context = pendingWakeContext;
  pendingWakeContext = undefined;
  const turn = generation;
  let recentSpeech;
  if (context && limit) {
    const saved = await Promise.race([context.saved, new Promise(resolve => setTimeout(() => resolve([]), 600))]);
    if (!running || !visible || !enabled || turn !== generation) return;
    const count = Math.min(context.limit, limit, capabilities.sharedVoiceSettings ? 32 : 6);
    recentSpeech = snapshotRecentSpeech(wakeContext(context.ambient, Array.isArray(saved) ? saved : [], context.before, count, text));
  }
  try {
    await submitTurn({ action: 'mobile-voice-submit', text, requestId:newRequestId(),
      sessionId:connection, observation:observationOf(result), recentSpeech });
  } catch { /* submitTurn keeps the original receipt available for reconciliation. */ }
}

async function sendText() {
  if (ui.sendText.disabled || !visible) return;
  if (agent?.direct) {
    if (!directCall?.ready) return;
    const command = directCall;
    sendingText = true;
    renderConversationControls();
    try {
      await directCommand('text',{text:ui.messageText.value.trim()});
      if (directCall === command) {
        ui.messageText.value = '';
        confirmControl(ui.sendText);
      }
    } catch (error) { if (directCall === command) report(error); }
    finally { sendingText = false; renderConversationControls(); }
    return;
  }
  if (capabilities.mobileTextSubmit !== true) return;
  const command = pendingText ?? { action:'mobile-text-submit', text:ui.messageText.value.trim(),
    requestId:newRequestId(), sessionId:connection };
  pendingText = command;
  sendingText = true;
  ui.issue.hidden = true;
  try {
    await submitTurn(command);
    if (pendingText === command) {
      ui.messageText.value = '';
      confirmControl(ui.sendText);
      pendingText = undefined;
    }
  } catch {
    // Another click retries the same request ID.
  } finally {
    sendingText = false;
    renderConversationControls();
  }
}

async function clearConversation() {
  if (ui.confirmClear.disabled || !ui.clearDialog.open || !visible) return;
  const sessionId = connection;
  clearingContext = true;
  renderConversationControls();
  try {
    await request('clear-context', { sessionId, confirm:true });
    if (!visible || connection !== sessionId) return;
    if (capturing) stopVoice();
    ui.clearDialog.close();
    ui.messageText.value = '';
    await refresh();
  } catch (error) {
    if (visible && connection === sessionId) {
      ui.clearDialog.close();
      report(error);
    }
  } finally {
    clearingContext = false;
    renderConversationControls();
  }
}

ui.enabled.addEventListener('change', () => {
  const next = ui.enabled.checked;
  if (typeof native.observePcm === 'function') pendingSwitch = next;
  waitingForGlobalEnable = next;
  native.setVoiceEnabled(next);
  if (!next && directCall) stopVoice();
  if (pendingSwitch === undefined) window.mobileTranscriptionChanged(next);
  renderControls();
});
window.mobileTranscriptionChanged = (next, status, error, microphoneAvailable = true) => {
  const changed = enabled !== next;
  const canResume = next && microphoneAvailable && (!enabled || !canReceive);
  enabled = next;
  canReceive = microphoneAvailable;
  pendingSwitch = undefined;
  transcriptionStatus = status || '';
  syncLocalAsrRefresh();
  if (!enabled || !canReceive) {
    if (capturing || directCall) stopVoice();
    phase(enabled ? '麦克风被占用' : '语音已关闭');
  } else if (canResume && !capturing) {
    phase(profile ? '可以开始实时语音' : '等待电脑配置');
    ensureWake();
  }
  if (error) {
    ui.issue.textContent = error;
    ui.issue.hidden = false;
  }
  renderControls();
  if (initialEntry === 'agentCall' && changed && enabled && profile && !ui.start.disabled) {
    initialEntry = undefined;
    ui.start.click();
  }
  if (changed || !backgroundTimer) syncBackground();
};
function canCapture() {
  if (!profile || !enabled || !visible) return false;
  if (native.microphoneAvailable()) return true;
  report(new Error('MOBILE_MICROPHONE_IN_USE'));
  return false;
}

function startCapture() {
  capturing = true;
  phase('正在打开麦克风');
  voice.activate({ continuous: true, interimResults: streaming(profile) });
  renderControls();
}

function ensureWake() {
  if (agentCall || agent?.open || directCall || running || typing || capturing || selectingPersona || !enabled || !visible || !canReceive || !wakeAvailable(profile) || !native.microphoneAvailable()) return;
  wakeArmed = true;
  ui.issue.hidden = true;
  startCapture();
}

window.mobileOpenAsrModel = () => {
  ui.backgroundDock.open = false;
  ui.liveModels.open = true;
  setModelKind('asr');
  ui.modelSettings.open = true;
  ui.asrTab.focus();
  ui.modelSettings.scrollIntoView({ block:'start' });
};
function openAsrSettings() {
  ui.backgroundDock.open = false;
  native.openAsrSettings?.();
}
ui.backgroundAction.addEventListener('click', () => {
  if (ui.backgroundAction.dataset.target === 'model') window.mobileOpenAsrModel();
  else openAsrSettings();
});
ui.asrSettings.addEventListener('click', openAsrSettings);
ui.orderSettings.addEventListener('click', openAsrSettings);
function limitPreview() {
  const value = ui.limitInput.valueAsNumber;
  ui.limitSave.disabled = !Number.isInteger(value) || value < 0 || value > 32;
  for (const button of ui.limitChoices.querySelectorAll('button'))
    button.setAttribute('aria-pressed', String(Number(button.dataset.limit) === value));
  ui.limitHint.textContent = ui.limitSave.disabled ? '请填 0 至 32 之间的整数。'
    : '可填 0 至 32。设为 0 后，不会自动带入转写。';
}
function openLimit() {
  ui.backgroundDock.open = false;
  ui.limitInput.value = String(limit);
  limitPreview();
  ui.contextDialog.showModal();
}
ui.limitChoices.addEventListener('click', event => {
  const choice = event.target.closest('[data-limit]');
  if (!choice) return;
  ui.limitInput.value = choice.dataset.limit;
  limitPreview();
});
ui.contextButton.addEventListener('click',openLimit);
ui.recordingSetting.addEventListener('click', () => native.openRecordingSettings());
ui.quickSensitivity.addEventListener('click', () => native.openRecordingSettings());
ui.contextSetting.addEventListener('click',openLimit);
ui.limitInput.addEventListener('input',limitPreview);
ui.limitCancel.addEventListener('click',()=>ui.contextDialog.close());
ui.limitSave.addEventListener('click',()=>{
  if (ui.limitSave.disabled) return;
  limit = ui.limitInput.valueAsNumber;
  native.setWakeContextLimit(limit);
  if (!limit) pendingWakeContext = undefined;
  if (capturing && wakeArmed && !running) asr.setPolicy(wakePolicy());
  renderControls();
  ui.contextDialog.close();
});
ui.historyButton.addEventListener('click',()=>native.openRecordingHistory?.());
ui.speaker.addEventListener('click',()=>ui.mute.click());
ui.keyboard.addEventListener('click',()=>{
  if (ui.keyboard.disabled) return;
  if (capturing) stopVoice();
  typing = true;
  ui.backgroundDock.open = false;
  ui.personaPicker.open = false;
  renderControls();
  ui.messageText.focus();
});
ui.voiceReturn.addEventListener('click', () => {
  if (!typing) return;
  typing = false;
  ui.messageText.blur();
  renderControls();
  ensureWake();
});
ui.addRecognition.addEventListener('click', () => {
  ui.liveModels.open = true;
  setModelKind('asr',phoneMachine);
  ui.modelSettings.open = true;
  ui.modelSettings.scrollIntoView({block:'start'});
});
ui.settingsDone.addEventListener('click',()=>{ ui.liveModels.open = false; });
ui.settingsButton.addEventListener('click', () => {
  ui.backgroundDock.open = false;
  ui.liveModels.open = !ui.liveModels.open;
});
ui.liveModels.addEventListener('toggle', () => {
  ui.settingsButton.setAttribute('aria-expanded', String(ui.liveModels.open));
  renderAgentNavigation();
  if (ui.liveModels.open) ui.personaPicker.open = false;
  else ui.modelSettings.open = false;
});
ui.recordings.addEventListener('click', () => native.openRecordingHistory?.());
ui.modelSettings.hidden = typeof native.selectModel !== 'function';

let modelKind = 'asr', machine = '', choice = '';
let machines = [], models = [], directoryReady = false;
let directoryVersion = 0, modelVersion = 0;
let directoryTimer;
function scheduleDirectoryUpdate() {
  clearTimeout(directoryTimer);
  if (!visible || ui.modelSettings.hidden) return;
  directoryTimer = setTimeout(async () => {
    if (!visible) return;
    if (running || ui.liveModels.open || ui.personaPicker.open) return scheduleDirectoryUpdate();
    const version = directoryVersion;
    try {
      const next = await request('model-machines');
      if (version !== directoryVersion || !visible || running || ui.liveModels.open) return;
      if (directoryReady && JSON.stringify(next) === JSON.stringify(machines)) return;
      machines = next;
      directoryReady = true;
      renderDirectory(machines.length ? '' : '当前应用还没有连接电脑。', !machines.length);
    } catch (error) {
      if (version === directoryVersion && visible && (authChanged(error) || !ui.liveModels.open)) directoryFailure(error);
    } finally { scheduleDirectoryUpdate(); }
  }, 30_000);
}
const authChanged = error => ['MOBILE_COMPUTER_CHANGED', 'MOBILE_COMPUTER_AUTHORIZATION_CHANGED'].includes(error.message);
const connectionLabel = pc => pc.online == null ? '状态待确认' : pc.online ? '在线' : '离线';
const asrLabel = pc => pc.asr == null ? 'ASR 状态待确认' : pc.asr ? '提供 ASR 模型' : '未提供 ASR 模型';
function asrGlyph(pc) {
  const path = pc.asr == null ? 'M4 12h1m6 0h1m6 0h1' :
    pc.asr ? 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4' :
      'M3 10v4m4-4v8m5-15v5m0 6v7m5-14v6m4-3v4M3 3l18 18';
  return glyph(path, pc.asr ? 'asr yes' : 'asr');
}
function pcGlyph(pc) {
  const wrap = document.createElement('span');
  wrap.className = pc.online == null ? 'pc unknown' : pc.online ? 'pc online' : 'pc';
  wrap.append(glyph('M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 18v3m-4 0h8', 'monitor'));
  return wrap;
}

function renderDirectory(notice = '', retry = false) {
  const online = machines.filter(pc => pc.online === true).length;
  ui.computerCount.textContent = directoryReady ? `${online}/${machines.length}` : machines.length || '';
  ui.computerCount.setAttribute('aria-label', directoryReady ? `${machines.length} 台电脑，${online} 台在线` : '正在确认状态');
  ui.refresh.classList.toggle('refreshing', !directoryReady && !retry);
  ui.computerNotice.textContent = notice;
  ui.computerRetry.hidden = !retry;
  const expanded = ui.computers.querySelector('details[open]')?.dataset.pc;
  ui.computers.classList.toggle('appear', !ui.computers.childElementCount);
  ui.computers.replaceChildren(...machines.map(pc => {
    const row = document.createElement('li');
    const detail = document.createElement('details');
    detail.dataset.pc = pc.id;
    detail.open = pc.id === expanded;
    const summary = document.createElement('summary');
    const name = document.createElement('strong');
    name.textContent = pc.name;
    const description = connectionLabel(pc) + ' · ' + asrLabel(pc);
    summary.setAttribute('aria-label', pc.name + '，' + description);
    summary.append(pcGlyph(pc), name, asrGlyph(pc), glyph('M6 9l6 6 6-6', 'chevron'));
    const line = document.createElement('div');
    line.textContent = description;
    if (directoryReady && pc.online) {
      const edit = document.createElement('button');
      edit.setAttribute('aria-label', '查看' + pc.name + '的识别模型');
      edit.append(glyph('M4 12h15m-6-6 6 6-6 6', 'arrow'));
      edit.addEventListener('click', () => {
        ui.liveModels.open = true;
        setModelKind('asr', pc.id);
        ui.modelSettings.open = true;
        ui.modelSettings.scrollIntoView({block:'start'});
      });
      line.append(edit);
    }
    detail.append(summary, line);
    row.append(detail);
    return row;
  }));
  renderMachines();
}

function renderMachines() {
  if (!ui.modelSettings.open) return;
  const query = ui.modelFilter.value.trim().toLowerCase();
  const matches = name => name.toLowerCase().includes(query);
  const phone = machine === phoneMachine;
  const deviceMatches = phone ? matches('本机 手机模型服务') : machines.some(pc => pc.id === machine && matches(pc.name));
  const matchingModels = models.filter(row => deviceMatches || matches(row.name || row.id) || (phone && matches(row.service || '')));
  ui.phoneModels.hidden = !supportsPhoneModels || !phone;
  ui.phoneModels.textContent = !models.length && phone ? '去添加本机模型' : '管理本机模型';
  function option(name, details, selected, disabled, select, pc) {
    const button = document.createElement('button');
    if (pc) {
      button.setAttribute('aria-label', name + '，' + details);
      const title = document.createElement('span');
      title.textContent = name;
      button.append(pcGlyph(pc), title, asrGlyph(pc));
    } else button.textContent = name;
    button.disabled = disabled;
    button.setAttribute('aria-pressed', String(selected));
    if (details && !pc) {
      const small = document.createElement('small');
      small.textContent = details;
      button.append(small);
    }
    button.addEventListener('click', select);
    return button;
  }
  const computers = [];
  const follow = '跟随配对电脑设置';
  if (matches(follow)) computers.push(option(follow, '', !machine, !directoryReady, () => listMachineModels('')));
  if (supportsPhoneModels && (matches('本机 手机模型服务') || phone && matchingModels.length)) {
    computers.push(option('本机', '手机模型服务', phone, false, () => listMachineModels(phoneMachine)));
  }
  for (const pc of machines) {
    if (!matches(pc.name) && !(pc.id === machine && matchingModels.length)) continue;
    const status = connectionLabel(pc), asr = asrLabel(pc);
    computers.push(option(pc.name, status + ' · ' + asr, pc.id === machine, !directoryReady || !pc.online,
      () => listMachineModels(pc.id), pc));
  }
  ui.modelMachines.replaceChildren(...computers);
  if (!computers.length && query) ui.modelMachines.textContent = '没有匹配的设备或模型';
  ui.modelChoices.replaceChildren(...matchingModels.map(row =>
    option(row.name || row.id, phone ? [row.service, row.available ? '' : '暂不支持此协议'].filter(Boolean).join(' · ')
      : row.available ? '' : '暂不可用', row.id === choice, !row.available, () => {
      choice = row.id;
      ui.applyModel.disabled = false;
      renderMachines();
    })));
}

function directoryFailure(error) {
  directoryReady = false;
  if (machine === phoneMachine && !authChanged(error)) {
    machines = machines.map(({id, name}) => ({id, name}));
    renderDirectory('暂时无法更新电脑列表。', true);
    return;
  }
  ui.modelChoices.setAttribute('aria-busy', 'false');
  ++modelVersion;
  models = [];
  machines = authChanged(error) ? [] : machines.map(({id, name}) => ({id, name}));
  ui.applyModel.disabled = true;
  ui.modelStatus.textContent = authChanged(error) ? label[error.message] :
    machines.length ? '暂时无法更新，已保留上次读取的电脑。' : '暂时无法连接 RabiLink，请检查网络后重试。';
  renderDirectory(ui.modelStatus.textContent, true);
  ui.modelRetry.dataset.list = 'machines';
  ui.modelRetry.hidden = false;
}

async function listMachineModels(id) {
  const version = ++modelVersion;
  ui.modelChoices.setAttribute('aria-busy', 'false');
  const selected = selectedModel(modelKind);
  machine = id;
  ui.applyModel.hidden = false;
  models = [];
  choice = '';
  ui.modelFilter.value = '';
  ui.modelRetry.hidden = true;
  ui.applyModel.disabled = true;
  renderMachines();
  if (!machine) {
    ui.modelStatus.textContent = machines.length ? '' : '当前应用还没有连接电脑。';
    ui.applyModel.disabled = !directoryReady || !selected;
    return;
  }
  const phone = machine === phoneMachine;
  if (!phone && !machines.some(pc => pc.id === machine && pc.online)) {
    ui.modelStatus.textContent = '已选电脑离线或不在列表中，可改用其他电脑。';
    return;
  }
  ui.modelStatus.textContent = '';
  ui.modelChoices.setAttribute('aria-busy', 'true');
  try {
    const result = phone ? await request('phone-models') : (await request('models', {machine})).models;
    if (version !== modelVersion) return;
    models = result.filter(row => typeof row?.id === 'string' && row.id && row.capability === modelKind && row.enabled !== false)
      .map(row => ({...row, name: typeof row.name === 'string' ? row.name : row.id}));
    if (selected?.machine === machine && models.some(row => row.id === selected.model && row.available)) choice = selected.model;
    const kind = modelKind === 'asr' ? '语音识别' : '语音合成';
    ui.modelStatus.textContent = !phone ? models.length ? '' : '这台电脑暂未提供此类模型。'
      : !models.length ? '手机还没有' + kind + '模型。添加服务后，请将模型分类设为「' + kind + '」。'
      : !models.some(row => row.available) ? '当前接口不支持' + kind + '，请检查本机服务的协议和地址。'
      : modelKind === 'asr' ? '常驻转写和实时语音会将新录音片段发给所选服务，可能产生费用。'
      : '手机会把需要朗读的回复发给所选服务，可能产生费用。';
    ui.applyModel.disabled = !choice;
    ui.applyModel.hidden = phone && !models.some(row => row.available);
    renderMachines();
  } catch (error) {
    if (version !== modelVersion) return;
    if (authChanged(error)) return directoryFailure(error);
    ui.modelStatus.textContent = phone ? label.PHONE_MODELS_UNAVAILABLE : '暂时无法读取这台电脑的模型，可重试或选择其他电脑。';
    ui.modelRetry.dataset.list = 'models';
    ui.modelRetry.hidden = false;
  } finally {
    if (version === modelVersion) ui.modelChoices.setAttribute('aria-busy', 'false');
  }
}

async function listModelMachines(keepPhone = false) {
  if (ui.modelSettings.hidden) return;
  clearTimeout(directoryTimer);
  ui.modelChoices.setAttribute('aria-busy', 'false');
  const version = ++directoryVersion;
  ++modelVersion;
  directoryReady = false;
  models = [];
  machine = keepPhone === true && machine === phoneMachine ? phoneMachine : selectedModel(modelKind)?.machine || '';
  ui.modelFilter.value = '';
  ui.applyModel.disabled = true;
  ui.modelRetry.hidden = true;
  ui.modelStatus.textContent = '';
  renderDirectory(ui.modelStatus.textContent);
  if (ui.modelSettings.open && machine === phoneMachine) void listMachineModels(machine);
  // The local preview is independent of speech, the paired PC and the assistant session.
  try {
    const preview = await request('model-machines-cached');
    if (version !== directoryVersion) return;
    if (Array.isArray(preview) && preview.length) {
      machines = preview;
      renderDirectory(ui.modelStatus.textContent);
    }
  } catch (error) {
    if (version !== directoryVersion) return;
    if (authChanged(error)) return directoryFailure(error);
  }
  try {
    const workers = await request('model-machines');
    if (version !== directoryVersion) return;
    machines = workers;
    directoryReady = true;
    renderDirectory(machines.length ? '' : '当前应用还没有连接电脑。', !machines.length);
    if (ui.liveModels.open && ui.modelSettings.open && machine !== phoneMachine) await listMachineModels(machine);
  } catch (error) {
    if (version === directoryVersion) directoryFailure(error);
  } finally {
    if (version === directoryVersion) scheduleDirectoryUpdate();
  }
}
function setModelKind(kind, target) {
  modelKind = kind;
  ui.asrTab.setAttribute('aria-pressed', String(kind === 'asr'));
  ui.ttsTab.setAttribute('aria-pressed', String(kind === 'tts'));
  machine = target || selectedModel(kind)?.machine || '';
  models = [];
  if (ui.modelSettings.open) {
    if (directoryReady || machine === phoneMachine) void listMachineModels(machine);
    else void listModelMachines();
  }
}
ui.asrTab.addEventListener('click', () => setModelKind('asr'));
ui.ttsTab.addEventListener('click', () => setModelKind('tts'));
ui.modelFilter.addEventListener('input', renderMachines);
ui.phoneModels.addEventListener('click', () => {
  if (machine === phoneMachine && !models.length && native.addSpeechModel) native.addSpeechModel(modelKind);
  else native.openPhoneModels?.();
});
ui.computerRetry.addEventListener('click', listModelMachines);
ui.modelRetry.addEventListener('click', () => {
  if (ui.modelRetry.dataset.list === 'models') void listMachineModels(machine);
  else void listModelMachines();
});
ui.modelSettings.addEventListener('toggle', () => {
  if (!ui.modelSettings.open) return;
  if (!directoryReady && machine !== phoneMachine) void listModelMachines();
  else void listMachineModels(machine);
});
ui.applyModel.addEventListener('click', () => {
  if ((!directoryReady && machine !== phoneMachine) || ui.applyModel.disabled) return;
  if (!native.selectModel(modelKind, machine, choice)) {
    ui.modelStatus.textContent = machine === phoneMachine ? '本机模型有变，请重新读取。' : '无法保存模型选择，请确认已选择配对电脑。';
    return;
  }
  if (capturing) stopVoice();
  if (needsCallAsr() && modelKind === 'asr') {
    ui.liveModels.open = false;
    initialEntry = 'agentCall';
  }
  ui.modelStatus.textContent = '';
  ui.applyModel.disabled = true;
  ui.applyModel.classList.add('saved');
  ui.applyModel.setAttribute('aria-label', '模型选择已保存');
  setTimeout(() => {
    ui.applyModel.classList.remove('saved');
    ui.applyModel.removeAttribute('aria-label');
  }, 1600);
  void refresh();
});

ui.personaFilter.addEventListener('input', renderPersonaOptions);
ui.personaPicker.addEventListener('toggle', () => { if (ui.personaPicker.open) renderPersonaOptions(); });
ui.endVoice.addEventListener('click', returnToWake);
ui.start.addEventListener('click', () => {
  if (running || selectingPersona) return;
  if (needsCallAsr()) return window.mobileOpenAsrModel();
  if (!canCapture()) return;
  if (agent?.direct) { void startDirect(); return; }
  ui.liveModels.open = false;
  ui.personaPicker.open = false;
  ui.issue.hidden = true;
  enterRealtime();
  if (capturing) asr.setPolicy(activePolicy());
  else startCapture();
});
ui.mute.addEventListener('click', () => {
  muted = !muted;
  if (directCall) directCommand('mute',{muted}).catch(report);
  else voice.setOutputEnabled(running && !muted && profile?.ttsOperation !== 'silent');
  renderControls();
});
ui.interrupt.addEventListener('click', () => directCall ? directCommand('interrupt').catch(report) : voice.interruptSpeech());
ui.directOptions.addEventListener('click',()=>agent?.openTones());
ui.older.addEventListener('click', () => void loadEarlierMessages());
ui.clearContext.addEventListener('click', () => ui.clearDialog.showModal());
ui.keepContext.addEventListener('click', () => ui.clearDialog.close());
ui.confirmClear.addEventListener('click', () => void clearConversation());
ui.messageText.addEventListener('input', renderConversationControls);
ui.messageText.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  void sendText();
});
ui.sendText.addEventListener('click', () => void sendText());
ui.refresh.addEventListener('click', () => {
  if (capturing) stopVoice();
  void listModelMachines();
  void refresh();
});
window.mobileBack = () => {
  if (agent?.back()) return true;
  for (const dialog of [ui.contextDialog,ui.clearDialog,ui.canvasZoom]) if (dialog.open) { dialog.close(); return true; }
  for (const details of [ui.backgroundDock,ui.personaPicker,ui.modelSettings,ui.liveModels]) {
    if (details === ui.modelSettings && !ui.liveModels.open) continue;
    if (details.open) { details.open=false; return true; }
  }
  if (typing) { typing=false; ui.messageText.blur(); renderControls(); ensureWake(); return true; }
  if (running) { returnToWake(); return true; }
  return false;
};
ui.back.addEventListener('click', () => {
  if (window.mobileBack()) return;
  localAsrRefresh.stop(); stopVoice(); native.close();
});
ui.canvasZoomClose.addEventListener('click', () => ui.canvasZoom.close());
window.mobileHidden = () => {
  visible = false;
  clearTimeout(directoryTimer);
  clearTimeout(reconnectTimer);
  syncBackground();
  if (sharedConversationPoll) clearTimeout(sharedConversationPoll);
  sharedConversationPoll = undefined;
  if (ui.canvasZoom.open) ui.canvasZoom.close();
  if (ui.clearDialog.open) ui.clearDialog.close();
  localAsrRefresh.stop();
  stopVoice();
};
window.mobileVisible = () => {
  if (visible) return;
  visible = true;
  renderControls();
  syncBackground();
  void listModelMachines(ui.modelSettings.open);
  void Promise.resolve(agent?.resume()).then(() => refresh(false)).then(readOutstandingTurns);
};
window.addEventListener('pagehide', () => { clearTimeout(directoryTimer); clearTimeout(reconnectTimer); clearInterval(backgroundTimer); localAsrRefresh.stop(); voice.dispose(); runtime.dispose(); });
// A call is pinned to the originating thread. Do not load the usual mode picker or its previous target.
const agent = agentCall ? {
  active: native.phoneSession(), direct: false, roles: [],
  async restore() {
    if (!this.active) throw new Error('ASSISTANT_CONTEXT_CHANGED');
    const result = await request('agent-select', {sessionId:this.active});
    if (result.active !== this.active || result.direct) throw new Error('ASSISTANT_CONTEXT_CHANGED');
  },
  back: () => false,
  resume() {},
} : typeof native.voiceEntry === 'function' ? createPhoneAgent({
  ui, native, request, selectedModel, newRequestId, label,
  canSwitch() {
    return !running && !sendingText && !pendingText && !submitted.size && !ui.messageText.value.trim();
  },
  pause() {
    ui.backgroundDock.open = ui.liveModels.open = ui.personaPicker.open = false;
    if (wakeArmed && !running && capturing) stopVoice();
  },
  resume() { if (visible) ensureWake(); },
  setVoiceModel(kind) {
    ui.liveModels.open = true;
    setModelKind(kind, selectedModel(kind)?.machine || phoneMachine);
    ui.modelSettings.open = true;
    ui.modelSettings.scrollIntoView({block:'start'});
  },
  async enter(active, text) {
    if (capturing || running) stopVoice();
    ++refreshSerial;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (sharedConversationPoll) clearTimeout(sharedConversationPoll);
    sharedConversationPoll = undefined;
    connection = undefined;
    connected = false;
    profile = personaState = null;
    renderPersonaOptions();
    capabilities = {};
    typing = Boolean(active && text);
    ui.issue.hidden = true;
    ui.liveModels.open = ui.personaPicker.open = false;
    renderMessages({messages:[],canvas:null});
    if (!active) restoreAssistant();
    renderControls();
    await refresh(false);
  },
}) : null;

function boot() {
  if (initialEntry === 'voiceSettings') ui.liveModels.open = true;
  if (!agent?.active) restoreAssistant();
  else if (!agentCall && !selectedModel('asr') && !agent.direct) typing = true;
  renderControls();
  syncBackground();
  void listModelMachines();
  void refresh(false);
}
if (agent) void agent.restore().then(boot,report);
else boot();
