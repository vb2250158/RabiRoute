import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { snapshotRecentSpeech } from '../../../../packages/assistant-runtime/src/speech-observation.js';

const assets = new URL('../app/src/main/assets/mobile-assistant/', import.meta.url);
const entry = await readFile(new URL('entry.js', assets), 'utf8');
const markup = await readFile(new URL('index.html', assets), 'utf8');
const { wakeContext } = await import('data:text/javascript;base64,' +
  (await readFile(new URL('wake-context.js', assets))).toString('base64'));
// Execute the actual WebView entry point with the Android bridge and browser audio replaced.
const app = new vm.Script(entry.replace(/^import\s.*;\r?\n/gm, '') + '\nglobalThis.testVoice = { tts, appendSpeechText, refreshBackground, sendSpeech };');

async function open(state, selectedModels = {}, initiallyEnabled = true, bridge = {}) {
  const requests = [];
  const playerEvents = [];
  const capturePolicies = [];
  const handlers = new Map();
  const style = () => ({ setProperty() {}, removeProperty() {} });
  const nodes = Object.fromEntries(Array.from(markup.matchAll(/\bid="([^"]+)"/g), ([, id]) => [id, {
    id, value: '', textContent: '', hidden: false, dataset: {}, style: style(), getAttribute(key) { return this[key] ?? null; }, appendChild: node => node,
    setAttribute(key, value) { this[key] = value; }, focus() {}, scrollIntoView() {},
    closest: () => null, querySelector: () => null, classList: { toggle() {}, add() {}, remove() {} },
    append() {},
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, callback) { handlers.set(id+':'+type, callback); },
  }]));
  nodes.backgroundDock.querySelector = selector => selector === '.writing-icon' ? {
    cloneNode: deep => ({ deep, remove() { if (nodes.status.icon === this) delete nodes.status.icon; } }),
  } : null;
  nodes.status.prepend = icon => { nodes.status.icon = icon; };
  nodes.start.click = () => handlers.get('start:click')();
  let player;
  let uuid = 0;
  const window = { addEventListener() {} };
  let capture;
  const context = {
    window, wakeContext, snapshotRecentSpeech,
    clearTimeout() {},
    setTimeout(callback, delay) { if (bridge.timer) bridge.timer(callback, delay); return 1; },
    setInterval: () => 1,
    clearInterval() {},
    document: { addEventListener() {}, documentElement: {dataset:{theme:'light'}}, querySelectorAll: () => Object.values(nodes), createElementNS: () => ({setAttribute() {}, append() {}}), createElement: () => ({
      dataset: {}, style: style(),
      setAttribute(key, value) { this[key] = value; }, append(child) { this.detail = child; },
      addEventListener(event, handler) { this[event] = handler; },
    }) },
    newRequestId: () => `test-${++uuid}`,
    Blob,
    URL: { createObjectURL: () => 'blob:fixture', revokeObjectURL: () => playerEvents.push('release') },
    atob, btoa,
    Audio: class {
      constructor() { player = this; this.duration = 2; this.currentTime = 0; }
      async play() { playerEvents.push('play'); }
      pause() { playerEvents.push('stop'); }
      load() {}
      removeAttribute() {}
    },
    createAiuiAssistantRuntime: value => value,
    createVoiceInteraction: () => ({
      getState: () => ({ playback: { active:false } }),
      activate: () => capturePolicies.push(capture.getPolicy().kind),
      suspend: () => capturePolicies.push('stopped'),
      setOutputEnabled() {},
    }),
    createVoiceIdleTimer: () => ({ renew() {}, clear() {} }),
    createPhoneCapture: options => {
      capture = options;
      return { beforePlayback: async () => playerEvents.push('prepare'), setPolicy: policy => capturePolicies.push(policy.kind) };
    },
    createStreamingRecognition: () => ({}),
    createLocalWakeRecognition: () => ({}),
    createLocalAsrAvailabilityRefresh: () => ({ stop() {}, sync() {} }),
    matchWakeWord() {},
    createPhoneAgent: () => bridge.agent,
    RabiMobile: {
      voiceEntry: bridge.voiceEntry || (bridge.agent ? () => '' : undefined),
      phoneSession: () => bridge.sessionId,
      close: bridge.close,
      openAsrSettings: bridge.openAsrSettings,
      assistantSegmentOpen: bridge.assistantSegmentOpen,
      openPhoneModels: bridge.openPhoneModels,
      wakeSupported: bridge.wakeSupported,
      selectModel: bridge.selectModel,
      voiceEnabled: () => initiallyEnabled,
      voiceSettings: bridge.voiceSettings,
      microphoneAvailable: () => true,
      setVoiceEnabled() {},
      selectedModel: kind => selectedModels[kind] ? JSON.stringify(selectedModels[kind]) : '',
      cachedAssistantState: () => bridge.cached && JSON.stringify(bridge.cached),
      backgroundTranscriptionPhase: () => bridge.phase || 'ready',
      send(id, operation, body) {
        if (operation === 'state') {
          bridge.onRead?.(nodes);
          if (bridge.failure) {
            queueMicrotask(() => window.mobileReply(id, false, bridge.failure));
            return;
          }
        }
        requests.push({ operation, body: JSON.parse(body) });
        if (['model-machines', 'model-machines-cached', 'models', 'phone-models'].includes(operation)) {
          const response = bridge[operation]?.(JSON.parse(body)) ?? [];
          Promise.resolve(response).then(
            result => window.mobileReply(id, true, JSON.stringify(result)),
            error => window.mobileReply(id, false, error.message));
          return;
        }
        const payload = operation === 'agent-select' ? JSON.stringify({active:bridge.selectedId ?? bridge.sessionId,direct:false})
          : operation === 'agent-state' ? JSON.stringify(state)
          : operation === 'agent-messages' ? JSON.stringify({sessionId:state.sessionId,messages:[]})
          : operation === 'agent-submit' ? JSON.stringify({ ...JSON.parse(body),accepted:true })
          : operation === 'model-asr' ? JSON.stringify({text:'模拟转写'})
          : operation === 'wake-transcripts' ? JSON.stringify(bridge.receipts ?? [])
          : operation === 'submit' ? JSON.stringify({ ...JSON.parse(body), accepted:true })
          : operation === 'state' ? JSON.stringify(state)
          : operation === 'messages' ? JSON.stringify({ sessionId: state.sessionId, messages: [] })
            : 'AA==';
        queueMicrotask(() => window.mobileReply(id, true, payload));
      },
    },
  };
  app.runInNewContext(context);
  await new Promise(resolve => setImmediate(resolve));
  return { nodes, requests, capture, ...context.testVoice, playerEvents, capturePolicies,
    click: id => handlers.get(id+':click')(),
    trigger: (id, event) => handlers.get(id+':'+event)(),
    setEnabled(value) { nodes.enabled.checked = value; handlers.get('enabled:change')(); },
    settingsChanged: value => window.mobileVoiceSettingsChanged(value),
    callActive: active => window.mobileTranscriptionChanged(true, '', '', !active),
    wake: (recent = [], before = Date.now()) => capture.onWake('测试角色', recent, before), get player() { return player; } };
}

const phoneCall = {
  sessionId:'phone-aaaabbbb-0000-4000-8000-111122223333', modelAvailable:true,
  capabilities:{mobileVoiceSubmit:true,mobileTextSubmit:true,messageHistory:true},
  hostSettings:{phoneAgent:true,personaId:'',personaLabel:'本机 Agent',mobileAudio:{}},
};
const callBridge = { voiceEntry: () => 'agentCall', sessionId:phoneCall.sessionId, selectModel() {}, openPhoneModels() {} };

test('an unbound Agent call starts on the exact selected session and closes on hangup', async () => {
  let closed = 0;
  const {nodes, requests, click, capturePolicies, sendSpeech} = await open(phoneCall, {
    asr:{machine:'@phone',model:'speech'},
  }, true, {...callBridge,close:()=>closed++});
  assert.deepEqual(capturePolicies, ['utterance']);
  for (const control of ['personaPicker','agentMenu','agentModes','modeSettings','directOptions','voiceSwitch'])
    assert.equal(nodes[control].hidden, true, control);
  for (const control of ['tryFile','tryGlasses']) assert.equal(nodes[control],undefined);
  await sendSpeech('继续刚才的话题');
  const actions = requests.filter(r=>r.operation.startsWith('agent-'));
  assert.equal(actions[0].operation,'agent-select');
  assert.ok(actions.some(r=>r.operation==='agent-messages'));
  assert.ok(actions.some(r=>r.operation==='agent-submit' && r.body.action==='mobile-voice-submit'));
  assert.ok(actions.every(r=>r.body.sessionId===phoneCall.sessionId));
  assert.ok(!requests.some(r=>['state','submit','messages','agent-info','agent-create','agent-duplex'].includes(r.operation)));
  click('endVoice');
  assert.equal(closed,1);
  assert.equal(capturePolicies.at(-1),'stopped');
});

test('an Agent call without recognition links to setup and starts upon saving an ASR model', async () => {
  const saved = {};
  const {nodes,click,trigger,capturePolicies} = await open(phoneCall, saved, true, {
    ...callBridge,
    'phone-models':()=>[{id:'asr-a',name:'本机识别',capability:'asr',available:true}],
    selectModel(kind,machine,model){saved[kind]={machine,model};return true;},
  });
  assert.equal(nodes.startLabel.textContent,'设置语音识别');
  assert.deepEqual(capturePolicies,[]);
  click('start');
  assert.equal(nodes.liveModels.open,true);
  assert.equal(nodes.modelSettings.open,true);
  trigger('modelSettings','toggle');
  await new Promise(resolve=>setImmediate(resolve));
  const phone = nodes.modelMachines.children.find(item=>item.textContent==='本机');
  phone.click();
  await new Promise(resolve=>setImmediate(resolve));
  nodes.modelChoices.children[0].click();
  click('applyModel');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(capturePolicies,['utterance']);
});

test('a different session receipt never falls through to the default voice assistant', async () => {
  const {requests,capturePolicies}=await open(phoneCall,{},true,{...callBridge,selectedId:'another-session'});
  assert.deepEqual(requests.map(item=>item.operation),['agent-select']);
  assert.deepEqual(capturePolicies,[]);
});

test('voice settings hide both mode controls and restore the session menu when typing', async () => {
  const state = { ...custom, capabilities: { ...custom.capabilities, mobileTextSubmit: true } };
  const { nodes, click, trigger } = await open(state, {}, true, {
    agent: { restore: async () => false }, selectModel() {},
  });
  assert.equal(nodes.agentMenu.hidden, true);
  click('keyboard');
  assert.equal(nodes.agentMenu.hidden, false);
  nodes.messageText.value = '保留我的草稿';
  click('settingsButton');
  trigger('liveModels','toggle');
  assert.equal(nodes.agentModes.hidden, true);
  assert.equal(nodes.agentMenu.hidden, true);
  click('settingsDone');
  trigger('liveModels','toggle');
  assert.equal(nodes.agentModes.hidden, false);
  assert.equal(nodes.agentMenu.hidden, false);
  assert.equal(nodes.messageText.value, '保留我的草稿');
});

test('background refresh preserves text nodes under a press and updates a changed wake limit once', async () => {
  const { nodes, refreshBackground, settingsChanged } = await open(custom, {}, true, {
    phase:'offline', openAsrSettings() {}, voiceSettings: () => '{"limit":0}',
  });
  const writes = [];
  for (const node of [nodes.contextAmount, nodes.contextSettingText, nodes.backgroundAction, nodes.background]) {
    let value = node.textContent;
    // Assigning textContent recreates the pressed text node and cancels WebKit's click.
    Object.defineProperty(node, 'textContent', {
      get: () => value,
      set(text) { writes.push(node.id); value = text; },
    });
  }
  assert.equal(nodes.contextAmount.textContent, '不带入');
  refreshBackground();
  settingsChanged({limit:0});
  assert.deepEqual(writes, []);
  settingsChanged({limit:12});
  refreshBackground();
  assert.deepEqual(writes, ['contextAmount', 'contextSettingText']);
  assert.equal(nodes.contextAmount.textContent, '12 条');
  assert.equal(nodes.contextSettingText.textContent, '唤醒前文 · 最多 12 条');
  assert.equal(nodes.contextButton.getAttribute('aria-label'), nodes.contextSettingText.textContent);
});

test('recording emphasis follows the current segment independently of transcription', async () => {
  let segment = false;
  const bridge = { phase:'ready', assistantSegmentOpen:()=>segment };
  const { nodes, refreshBackground } = await open(custom, {}, true, bridge);
  for (const open of [false, true, false]) {
    segment = open;
    refreshBackground();
    assert.equal(nodes.voiceState.dataset.recording, String(open));
    assert.equal(nodes.voiceState.textContent, open ? '正在录音' : '监听中，等待声音');
  }
});

test('capture and provider status stay independent, including cached directory failures', async () => {
  const bridge = {phase:'paused', openAsrSettings() {}, voiceSettings:()=>'{"shared":true,"global":true,"limit":6}'};
  const { nodes, refreshBackground, callActive } = await open(custom, {}, true, bridge);
  assert.equal(nodes.voiceState.textContent, '全局 · 等待收音');
  for (const [phase, detail] of [
    ['offline', /暂无在线的识别服务/],
    ['noOnline', /暂无在线的识别服务/],
    ['noProviders', /还没有共享的识别服务/],
    ['directory', /无法更新识别列表/],
    ['timeout', /连接识别电脑超时/],
    ['network', /网络已断开/],
  ]) {
    bridge.phase = phase;
    refreshBackground();
    assert.equal(nodes.voiceState.textContent, '全局 · 正在收音', phase);
    assert.match(nodes.backgroundIssue.textContent, detail, phase);
    assert.doesNotMatch(nodes.backgroundIssue.textContent, /电脑.*离线/);
    if (phase !== 'network') {
      assert.equal(nodes.backgroundAction.hidden, false);
      assert.equal(nodes.backgroundAction.dataset.target, 'computer');
    }
  }
  callActive(true);
  assert.doesNotMatch(nodes.voiceState.textContent, /正在收音/);
  bridge.phase = 'paused';
  refreshBackground();
  callActive(false);
  assert.doesNotMatch(nodes.voiceState.textContent, /正在收音/);
  bridge.phase = 'ready';
  refreshBackground();
  assert.equal(nodes.backgroundIssue.hidden, true);
  assert.equal(nodes.voiceState.dataset.state, 'ready');
});

test('a retry keeps the last failure visible until ASR confirms a saved result', async () => {
  const bridge = {phase:'processing', openAsrSettings(){}, voiceSettings:()=>'{"shared":true,"global":true,"limit":6}'};
  const { nodes, refreshBackground, requests } = await open(custom, {}, true, bridge);
  assert.equal(nodes.voiceState.textContent, '全局 · 等待转写结果');
  assert.equal(nodes.voiceState.dataset.state, 'waiting');
  const settings = nodes.contextButton.getAttribute('aria-label');
  const count = requests.length;
  for (bridge.phase of ['timeout','retryTimeout','timeout','retryTimeout']) {
    refreshBackground();
    assert.equal(nodes.voiceState.textContent, '全局 · 正在收音');
    assert.equal(nodes.voiceState.dataset.state, 'notice');
    assert.equal(nodes.backgroundIssue.hidden, false);
    assert.match(nodes.backgroundIssue.textContent, /^连接识别电脑超时\n/);
    assert.match(nodes.backgroundIssue.textContent,
      bridge.phase === 'retryTimeout' ? /录音已保留，正在重试/ : /继续收音，稍后重试/);
    assert.equal(nodes.backgroundAction.textContent, '转写设置');
    assert.equal(nodes.backgroundAction.dataset.target, 'computer');
    assert.equal(nodes.contextButton.getAttribute('aria-label'), settings);
  }
  bridge.phase = 'active';
  refreshBackground();
  assert.equal(nodes.backgroundIssue.hidden, true);
  assert.equal(nodes.backgroundIssue.textContent, '');
  assert.equal(nodes.backgroundAction.hidden, true);
  assert.equal(nodes.voiceState.textContent, '全局 · 常驻转写中');
  assert.equal(nodes.voiceState.dataset.state, 'active');
  assert.equal(requests.length, count, 'status updates never resubmit speech or reload a role');
});

test('only a confirmed selected computer can show offline, phone errors retain their own action', async () => {
  const bridge = {phase:'offline', selectModel:()=>assert.fail('status may not change the selected model')};
  const pc = await open(custom, {asr:{machine:'pc',model:'fixture'}}, true, bridge);
  assert.match(pc.nodes.backgroundIssue.textContent, /指定的识别电脑已离线/);
  assert.equal(pc.nodes.backgroundAction.dataset.target,'model');
  bridge.phase = 'timeout';
  pc.refreshBackground();
  assert.match(pc.nodes.backgroundIssue.textContent, /连接识别电脑超时/);
  assert.equal(pc.nodes.backgroundAction.dataset.target,'model');
  bridge.phase = 'retryTimeout';
  pc.refreshBackground();
  assert.match(pc.nodes.backgroundIssue.textContent, /正在重试/);
  assert.equal(pc.nodes.backgroundAction.dataset.target,'model');
  bridge.phase = 'offline';
  const local = await open(custom, {asr:{machine:'@phone',model:'local'}}, true, bridge);
  assert.doesNotMatch(local.nodes.backgroundIssue.textContent, /电脑离线|电脑已离线/);
  bridge.phase = 'retryTimeout';
  local.refreshBackground();
  assert.equal(local.nodes.backgroundIssue.hidden, true);
  assert.equal(local.nodes.backgroundDock.dataset.phase, 'starting');
  bridge.phase = 'phoneError';
  local.refreshBackground();
  assert.match(local.nodes.backgroundIssue.textContent,/本机识别/);
  assert.equal(local.nodes.backgroundAction.dataset.target,'model');
});

test('transcription status opens setup without expanding history and clears on recovery', async () => {
  let opened = 0;
  const bridge = { phase:'directory', openAsrSettings: () => opened++ };
  const { nodes, click, refreshBackground, setEnabled } = await open(custom, {}, true, bridge);
  assert.equal(nodes.backgroundAction.hidden, false);
  assert.equal(nodes.backgroundAction.textContent, '转写设置');
  assert.match(nodes.backgroundIssue.textContent, /配对电脑/);
  for (bridge.phase of ['directory', 'offline', 'unconfigured', 'handshake', 'service']) {
    refreshBackground();
    click('backgroundAction');
    assert.equal(nodes.backgroundDock.open, false);
  }
  assert.equal(opened, 5);
  bridge.phase = 'ready';
  refreshBackground();
  assert.equal(nodes.backgroundAction.hidden, true);
  assert.equal(nodes.backgroundIssue.hidden, true);
  setEnabled(false);
  assert.equal(nodes.backgroundPanel.hidden, false, 'saved history and context settings stay accessible when capture is off');
  assert.equal(nodes.backgroundDock.hidden, false);
  assert.equal(nodes.backgroundDock.dataset.phase, 'off');
});

test('model errors and a pinned offline PC lead directly to recognition, even after selecting TTS', async () => {
  for (const phase of ['offline', 'missing', 'denied', 'modelError', 'unavailable']) {
    const { nodes, click } = await open(custom, {asr:{machine:'pc', model:'a'}}, true, {
      phase, selectModel: () => assert.fail('navigation must not change settings')
    });
    click('ttsTab');
    assert.equal(nodes.backgroundAction.textContent, '更换模型');
    click('backgroundAction');
    assert.equal(nodes.liveModels.open, true);
    assert.equal(nodes.modelSettings.open, true);
    assert.equal(nodes.asrTab['aria-pressed'], 'true');
  }
});

test('all PCs are visible before pairing, with independent ASR, offline and retry states', async () => {
  const bridge = {
    failure: 'MOBILE_COMPUTER_REQUIRED',
    selectModel: () => assert.fail('no model changes during discovery'),
    'model-machines': () => [
      {id:'a', name:'Laptop', online:true, asr:false},
      {id:'b', name:'Desktop', online:false, asr:true},
      {id:'c', name:'Other', online:true},
    ],
  };
  const {nodes, trigger, click} = await open(custom, {}, false, bridge);
  assert.equal(nodes.computerCount.textContent, '2/3');
  assert.equal(nodes.computers.children.length, 3);
  nodes.modelSettings.open = true;
  trigger('modelSettings', 'toggle');
  await new Promise(resolve => setImmediate(resolve));
  const [, laptop, desktop, other] = nodes.modelMachines.children;
  assert.match(laptop['aria-label'], /在线 · 未提供 ASR 模型/);
  assert.match(desktop['aria-label'], /离线 · 提供 ASR 模型/);
  assert.equal(desktop.disabled, true);
  assert.match(other['aria-label'], /在线 · ASR 状态待确认/);
  bridge['model-machines'] = () => Promise.reject(new Error('timeout'));
  click('refresh');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.modelMachines.children.length, 4);
  assert.ok(nodes.modelMachines.children.every(node => node.disabled));
  assert.match(nodes.modelMachines.children[1]['aria-label'], /状态待确认/);
  bridge['model-machines'] = () => Promise.reject(new Error('MOBILE_COMPUTER_AUTHORIZATION_CHANGED'));
  click('modelRetry');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.modelMachines.children.length, 1);
  assert.match(nodes.modelStatus.textContent, /重新登录/);
});

test('an old response cannot replace a different PC selection or clear a working model', async () => {
  let late, saved;
  const bridge = {
    selectModel: (...args) => { saved = args; return true; },
    'model-machines': () => ['one', 'two'].map(id => ({id, name:id, online:true, asr:true})),
    models: ({machine}) => machine === 'one' ? new Promise(resolve => { late = resolve; })
      : {models:[null, {id:'model2', capability:'asr', available:true}]},
  };
  const {nodes, trigger, click} = await open(custom, {}, false, bridge);
  nodes.modelSettings.open = true;
  trigger('modelSettings', 'toggle');
  await new Promise(resolve => setImmediate(resolve));
  nodes.modelMachines.children[1].click();
  await nodes.modelMachines.children[2].click();
  late({models:[]});
  await new Promise(resolve => setImmediate(resolve));
  nodes.modelFilter.value = 'MODEL2';
  trigger('modelFilter', 'input');
  assert.equal(nodes.modelMachines.children.length, 1);
  assert.match(nodes.modelMachines.children[0]['aria-label'], /^two/);
  nodes.modelChoices.children[0].click();
  click('applyModel');
  assert.deepEqual(saved, ['asr','two','model2']);
});

const base = {
  sessionId: 'current-session', capabilities: { mobileVoiceSubmit: true }, settings: { voiceEnabled: true },
  hostSettings: {
    personaId: 'fixture-persona', personaLabel: '测试角色', asrModel: '',
    ttsSource: 'custom', ttsModel: '', voiceReady: false,
    mobileAudio: { recognition: 'streaming', sampleRate: 16000 },
  },
};
const custom = { ...base, capabilities: { ...base.capabilities, mobileCustomTts: true } };

test('phone choices stay usable without the PC directory and search by API name', async () => {
  let edited = 0;
  const saved = {};
  const options = [
    {id:'one',name:'hear',service:'甲服务',capability:'asr',available:true},
    {id:'two',name:'hear',service:'乙服务',capability:'asr',available:true},
    {id:'unsupported',name:'read',service:'丙服务',capability:'tts',available:false},
  ];
  const {nodes,trigger,click} = await open(custom, saved, true, {
    openPhoneModels:() => edited++, selectModel(kind,machine,model){ saved[kind] = {machine,model}; return true; },
    'model-machines': () => Promise.reject(new Error('MOBILE_COMPUTER_UNAVAILABLE')),
    'phone-models': () => options,
  });
  nodes.liveModels.open = nodes.modelSettings.open = true;
  trigger('modelSettings','toggle');
  await new Promise(resolve => setImmediate(resolve));
  const phone = nodes.modelMachines.children.find(row => row.textContent === '本机');
  assert.equal(phone.disabled, false);
  await phone.click();
  assert.equal(nodes.modelChoices.children.length,2);
  assert.match(nodes.modelStatus.textContent,/常驻转写/);
  nodes.modelFilter.value = '乙服务';
  trigger('modelFilter','input');
  assert.equal(nodes.modelChoices.children.length,1);
  nodes.modelChoices.children[0].click();
  click('applyModel');
  assert.deepEqual(saved.asr,{machine:'@phone', model:'two'});
  click('ttsTab');
  await new Promise(resolve => setImmediate(resolve));
  await nodes.modelMachines.children.find(row => row.textContent === '本机').click();
  assert.equal(nodes.modelChoices.children[0].disabled,true);
  assert.equal(nodes.applyModel.disabled,true);
  options.length = 0;
  await nodes.modelMachines.children.find(row => row.textContent === '本机').click();
  assert.match(nodes.modelStatus.textContent,/手机还没有语音合成/);
  click('phoneModels');
  assert.equal(edited,1);
  assert.equal(saved.tts,undefined);
});

test('the writing pen follows only active ASR requests and leaves on completion or cancellation', async () => {
  const bridge = { phase:'active' };
  const { nodes, capture, refreshBackground } = await open(custom, {asr:{machine:'@phone',model:'recognizer'}}, true, bridge);
  const css = await readFile(new URL('screen.css', assets), 'utf8');
  assert.match(css, /#backgroundDock\[data-phase="processing"\] \.writing-pen, #status \.writing-pen \{ animation:assistant-write 1\.5s ease-in-out infinite;/);
  assert.doesNotMatch(css, /\[data-phase="active"\][^{]*\.writing-pen/);
  for (bridge.phase of ['active', 'processing', 'ready']) {
    refreshBackground();
    assert.equal(nodes.backgroundDock.dataset.phase, bridge.phase);
  }
  const send = (kind, signal) => capture.transcribe(new Uint8Array([1,2,3]), signal, {kind});
  const wake = send('wake');
  assert.equal(nodes.status.icon, undefined);
  await wake;
  const spoken = send('utterance');
  assert.equal(nodes.status.icon.deep, true);
  assert.equal((await spoken).text, '模拟转写');
  assert.equal(nodes.status.icon, undefined);
  const controller = new AbortController();
  const cancelled = send('utterance', controller.signal);
  assert.ok(nodes.status.icon);
  controller.abort();
  await assert.rejects(cancelled, { name:'AbortError' });
  assert.equal(nodes.status.icon, undefined);
});

test('phone recognition and synthesis are independent of the host speech engines', async () => {
  const selected = { asr:{machine:'@phone',model:'recognizer'}, tts:{machine:'@phone',model:'reader'} };
  const state = {...base,hostSettings:{...base.hostSettings, asrIssue:'offline',ttsIssue:'offline',
    mobileAudio:{wakeAliases:['测试'],passiveModel:'pc-engine',kws:{model:'k',tokensSha256:'test',keywords:'test'}}}};
  const fixture = await open(state, selected, true, {wakeSupported:()=>true});
  assert.equal(fixture.nodes.start.disabled,false);
  assert.equal(fixture.capture.getPolicy().model,undefined);
  assert.equal(fixture.capture.getPolicy().kws.model,'k');
  await fixture.capture.transcribe(new Uint8Array([1,2,3]),null,{kind:'utterance'});
  assert.equal(fixture.requests.at(-1).operation,'model-asr');
  assert.equal(fixture.requests.at(-1).body.machine,'@phone');
  assert.equal(fixture.requests.at(-1).body.selectedModel,'recognizer');
  await fixture.tts.synthesize('播报测试');
  assert.equal(fixture.requests.at(-1).operation,'model-tts');
  assert.equal(fixture.requests.at(-1).body.selectedModel,'reader');
  const noWake = await open(state,selected);
  assert.equal(noWake.capture.getPolicy().model,'recognizer');
  await noWake.capture.transcribe(new Uint8Array([5]),null,{kind:'wake'});
  assert.equal(noWake.requests.at(-1).body.machine,'@phone');
});

test('standby shows a usable alternative during remote ASR failure and restores the same wake phrase on recovery', async () => {
  const state = { ...custom, capabilities:{...custom.capabilities,mobileTextSubmit:true}, hostSettings:{...custom.hostSettings, mobileAudio:{
    ...custom.hostSettings.mobileAudio, wakeAliases:['测试角色'], passiveModel:'fixture',
  }}};
  const bridge = {phase:'active'};
  const { nodes, refreshBackground, capturePolicies } = await open(state, {}, true, bridge);
  assert.equal(nodes.voiceState.dataset.state,'active');
  assert.match(nodes.wakeTitle.textContent,/测试角色/);
  const before = [...capturePolicies];
  bridge.phase = 'offline';
  refreshBackground();
  assert.equal(nodes.voiceState.dataset.state,'notice');
  assert.match(nodes.wakeTitle.textContent,/打字/);
  assert.equal(nodes.backgroundIssue.hidden,false);
  bridge.phase = 'ready';
  refreshBackground();
  assert.equal(nodes.voiceState.dataset.state,'ready');
  assert.match(nodes.wakeTitle.textContent,/测试角色/);
  assert.deepEqual(capturePolicies,before);
});

test('during recording recovery the lobby waits for the microphone before showing the wake phrase', async () => {
  const state = { ...custom, hostSettings:{...custom.hostSettings, mobileAudio:{
    ...custom.hostSettings.mobileAudio, wakeAliases:['测试角色'], passiveModel:'fixture',
  }}};
  const bridge = {phase:'paused'};
  const fixture = await open(state, {}, true, bridge);
  assert.equal(fixture.nodes.wakeTitle.textContent, '等待手机收音');
  assert.equal(fixture.nodes.start.disabled, true);
  bridge.phase = 'ready';
  fixture.refreshBackground();
  assert.equal(fixture.nodes.start.disabled, false);
  assert.match(fixture.nodes.wakeTitle.textContent, /测试角色/);
});

test('only the first spoken turn after keyword wake can carry the pre-wake recording receipts', async () => {
  const state = { ...custom, capabilities:{...custom.capabilities,sharedVoiceSettings:true},
    hostSettings:{...custom.hostSettings, mobileAudio:{
      ...custom.hostSettings.mobileAudio, wakeAliases:['测试角色'], passiveModel:'fixture',
    }}};
  const before=Date.now();
  for (const limit of [0, 2, 10]) {
    const receipts = Array.from({length:14}, (_,n)=>({capturedAt:before-1000*(n+1),text:'条目'+n}));
    const fixture = await open(state, {}, true, {receipts,voiceSettings:()=>JSON.stringify({limit,shared:true,global:true})});
    fixture.wake([{text:'条目0。',capturedAt:before-950}],before);
    await fixture.sendSpeech('接着说');
    await fixture.sendSpeech('再说一句');
    const submitted = fixture.requests.filter(r=>r.operation==='submit').map(r=>r.body);
    assert.equal(submitted.length,2);
    assert.equal(submitted[0].recentSpeech?.length ?? 0,limit);
    if (limit) assert.equal(submitted[0].recentSpeech.at(-1).text,'条目0。');
    assert.equal(submitted[1].recentSpeech,undefined);
    assert.deepEqual(fixture.requests.filter(r=>r.operation==='wake-transcripts').map(r=>r.body), limit?[{before}]:[]);
  }
  const manual = await open(state, {}, true, {voiceSettings:()=>JSON.stringify({limit:6,shared:true,global:true})});
  manual.click('start');
  await manual.sendSpeech('主动开始');
  assert.equal(manual.requests.some(r=>r.operation==='wake-transcripts'),false);
  assert.equal(manual.requests.find(r=>r.operation==='submit').body.recentSpeech,undefined);
});

test('the main switch arms wake, manual and spoken starts return to standby, and a call releases and restores wake', async () => {
  const state = { ...custom, hostSettings: { ...custom.hostSettings, mobileAudio: {
    ...custom.hostSettings.mobileAudio, wakeAliases:['测试角色'], passiveModel:'fixture',
  } } };
  const fixture = await open(state, {}, false);
  assert.equal(fixture.nodes.wake, undefined);
  assert.deepEqual(fixture.capturePolicies, []);
  fixture.setEnabled(true);
  assert.deepEqual(fixture.capturePolicies, ['wake']);
  assert.equal(fixture.wake().kind, 'streaming');
  assert.equal(fixture.nodes.voiceLobby.hidden, true);
  assert.equal(fixture.nodes.voiceActions.hidden, false);
  fixture.click('endVoice');
  fixture.click('start');
  fixture.click('endVoice');
  assert.deepEqual(fixture.capturePolicies, ['wake', 'wake', 'streaming', 'wake']);
  fixture.callActive(true);
  assert.equal(fixture.nodes.start.disabled, true);
  fixture.callActive(false);
  assert.equal(fixture.nodes.start.disabled, false);
  fixture.setEnabled(false);
  assert.deepEqual(fixture.capturePolicies, ['wake', 'wake', 'streaming', 'wake', 'stopped', 'wake', 'stopped']);
});

test('ready custom TTS plays the exact assistant passage with the paired session and row identity', async () => {
  const fixture = await open(custom);
  assert.equal(fixture.nodes.start.disabled, false);
  const response = await fixture.tts.synthesize('第一句。', {
    responseId: 'reply-transcript-id', textOffset: 7,
    expression: { instructions: '客户端不覆盖电脑的表达', speed: 2 },
  });
  assert.deepEqual(fixture.requests.at(-1), {
    operation: 'assistant-tts', body: { sessionId: 'current-session', responseId: 'reply-transcript-id', input: '第一句。' },
  });
  await response.player.play();
  response.player.stop();
  assert.deepEqual(fixture.playerEvents, ['prepare', 'play', 'stop', 'release']);
});

test('legacy host stays ready and uses its existing model, voice and expression request', async () => {
  const fixture = await open({ ...base, hostSettings: { ...base.hostSettings, ttsSource: 'host', ttsModel: 'legacy-model', voiceReady: true } });
  assert.equal(fixture.nodes.start.disabled, false);
  await fixture.tts.synthesize('仍然可播。', { responseId: 'reply-unused-by-legacy', expression: { instructions: '平静', speed: 1.25 } });
  assert.deepEqual(fixture.requests.at(-1), {
    operation: 'tts', body: { model: 'legacy-model', voice: 'fixture-persona', input: '仍然可播。',
      sessionId: 'mobile.test-3', instructions: '平静', speed: 1.25 },
  });
});

test('the phone can select a hosted TTS model without changing the paired PC settings', async () => {
  const fixture = await open({ ...base, settings:{ voiceEnabled:false },
    capabilities:{ ...base.capabilities, mobileIndependentVoice:true } }, { tts: {machine:'other-pc', model:'tts/other'} });
  assert.equal(fixture.nodes.start.disabled, false);
  const response = await fixture.tts.synthesize('在手机播报。');
  assert.equal(fixture.requests.at(-1).operation, 'model-tts');
  assert.equal(fixture.requests.at(-1).body.model, 'tts/other');
  await response.player.play();
  assert.deepEqual(fixture.playerEvents, ['prepare', 'play']);
});

test('native service audio follows the same recognizer and releases its lease at the end', async () => {
  const source = await readFile(new URL('capture.js', assets), 'utf8');
  const {createPhoneCapture} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  let pcm, closed = 0, browserMic = 0;
  const modes = [];
  const oldGetUserMedia = Object.getOwnPropertyDescriptor(navigator,'mediaDevices');
  Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{ async getUserMedia() { browserMic++; } }});
  try {
    const recognizer = createPhoneCapture({
      openPcm: callbacks => { pcm = callbacks; return { setUtterance: active => modes.push(active), close() { closed++; } }; },
      mayRecord: () => true, waveform() {}, phase() {},
      transcribe: async wav => ({text:'fixture', bytes:wav.length}),
    });
    const commands = [];
    const round = recognizer.createRound({onFinal:value=>commands.push(value)});
    await recognizer.start(round);
    pcm.receive(new Float32Array(1024).fill(0.2));
    for (let index=0; index<12; index++) pcm.receive(new Float32Array(1024));
    await round.queue;
    assert.equal(commands[0].text,'fixture');
    assert.equal(browserMic,0);
    recognizer.setPolicy({kind:'wake'});
    recognizer.setPolicy({kind:'utterance'});
    assert.deepEqual(modes, [true, false, true]);
    recognizer.stop(round);
    assert.equal(closed,1);
  } finally {
    if (oldGetUserMedia) Object.defineProperty(navigator,'mediaDevices',oldGetUserMedia);
    else delete navigator.mediaDevices;
  }
});

test('only a ready advertised custom provider enables the mobile realtime control', async () => {
  for (const state of [base, { ...custom, capabilities: { ...custom.capabilities, mobileCustomTts: false } },
    { ...custom, capabilities: { ...custom.capabilities, mobileVoiceSubmit: false } },
    { ...custom, hostSettings: { ...custom.hostSettings, asrIssue: '电脑识别不可用' } },
    { ...custom, settings: { voiceEnabled: false } }, { ...custom, sessionId: '' }]) {
    const fixture = await open(state);
    assert.equal(fixture.nodes.start.disabled, true);
  }
  assert.match((await open(base)).nodes.issue.textContent, /自定义播报暂不可用/);
});

test('interrupting a custom synthesis discards a late WAV without creating a player', async () => {
  const fixture = await open(custom);
  const controller = new AbortController();
  const loading = fixture.tts.synthesize('还没开始播。', { responseId: 'reply-transcript-id', signal: controller.signal });
  controller.abort();
  await assert.rejects(loading, { name: 'AbortError' });
  assert.equal(fixture.player, undefined);
});

test('an authoritative boundary still splits a full snapshot after a quick tool is missed', async () => {
  const { appendSpeechText } = await open(custom);
  const spoken = [];
  const turn = { spoken: '', token: {
    append: text => spoken.push(text), finishSpeechSegment: () => spoken.push('segment-end'),
  } };
  const opening = '𠮷，我查一下';
  appendSpeechText(turn, opening + '结果到了。', [opening.length]);
  assert.deepEqual(spoken, [opening, 'segment-end', '结果到了。']);
});

test('a boundary at the previously observed text flushes that tail only once', async () => {
  const { appendSpeechText } = await open(custom);
  const spoken = [];
  const turn = { spoken: '', token: {
    append: text => spoken.push(text), finishSpeechSegment: () => spoken.push('segment-end'),
  } };
  const opening = '我查一下';
  appendSpeechText(turn, opening, []);
  appendSpeechText(turn, opening, [opening.length]);
  appendSpeechText(turn, opening + '查到了。', [opening.length]);
  assert.deepEqual(spoken, [opening, 'segment-end', '查到了。']);
});

test('a returning assistant paints the resident state before reading the network', async () => {
  let initial;
  const fixture = await open(custom, {}, true, {
    cached: {state:custom}, phase:'service',
    onRead: nodes => { initial = [nodes.status.hidden, nodes.source.textContent, nodes.background.textContent]; },
  });
  assert.deepEqual(initial, [true, '测试角色', '转写服务异常']);
  assert.equal(fixture.requests[0].body.force, false);
});

test('first load distinguishes missing setup from an unavailable service and recovers without a tap', async () => {
  let reconnect;
  const bridge = {phase:'unconfigured', failure:'MOBILE_COMPUTER_UNAVAILABLE',
    timer: (fn, delay) => { if (delay === 2000) reconnect = fn; }};
  const fixture = await open(custom, {}, true, bridge);
  assert.equal(fixture.nodes.background.textContent, '还没设置转写电脑');
  assert.match(fixture.nodes.status.textContent, /离线/);
  bridge.failure = null;
  reconnect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.nodes.status.hidden, true);
  assert.equal(fixture.nodes.source.textContent, '测试角色');
  assert.deepEqual(fixture.requests.map(req => req.operation), ['state','messages']);
});
