import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const base = new URL('../app/src/main/java/com/rabi/link/', import.meta.url);
const read = file => readFileSync(new URL(file, base), 'utf8');
const hub = read('recording/RabiRecordingHubActivity.kt');
const main = read('MainActivity.kt');
const store = read('recording/RecordingStore.kt');
const identity = read('recording/TargetWorkerIdentity.java');
const service = read('RabiConversationService.java');
const settings = read('recording/AllDayRecordingSettings.java');
const review = read('recording/RecordingReviewPanel.kt');
const signal = read('recording/RecordingStatusPresentation.kt');
const audio = read('recording/RabiAudioRecordRepository.java');

test('recording UI delegates capture to the sole owner, never binds retired services', () => {
  for (const action of ['startRecording', 'pauseRecording', 'currentVideo'])
    assert.ok(hub.includes('RabiConversationService.' + action + '('), action);
  const health = read('modules/wearable/WearableHealthSettingsActivity.kt');
  assert.match(health, /RabiConversationService\.syncHealth\(this\)/);
  assert.match(service, /syncHealth\(Context context\)[^}]*setAction\(ACTION_HEALTH\)/);
  assert.match(service, /if \(ACTION_HEALTH\.equals\(action\)\)[^}]*healthController\.syncNow\(\)/);
  assert.match(service, /new Intent\(this, RabiConversationService\.class\)\.setAction\(ACTION_MARK\)/);
  assert.match(service, /s\.running\) builder\.[^\n]+addAction\(0, "标记", mark\)/);
  assert.match(service, /if \(ACTION_MARK\.equals\(action\)\) \{\s*if \(!AllDayRecordingSettings\.load\(this\)\.running \|\| captureTransition\)[^}]*return START_STICKY;\s*\}\s*try \{\s*[\w.]+RecordingMarkerStore\.add\(this, captureRecordId, System\.currentTimeMillis\(\)\)/);
  assert.doesNotMatch(hub + main + health, /RabiLocalAudioService|RabiLiveRecordingService|bindService\(/);
  assert.match(hub, /live\?\.unlisten\(videoChanged\)/);
  assert.match(hub, /RECEIVER_NOT_EXPORTED/);
});

test('recording intent is explicit and independent of chat target and running', () => {
  assert.match(settings, /this\.mode = "location".*"video".*"health".*"audio";/);
  assert.match(settings, /this\.source = "video"\.equals\(this\.mode\) \? "glasses" : "auto"/);
  const source = read('recording/AutomaticAudioSource.java');
  assert.match(source, /STALE_MS = 5000;/);
  assert.match(source, /lastGlassesPcm >= 0 && elapsedMs - lastGlassesPcm < STALE_MS \? "glasses" : "mobile"/);
  assert.match(settings, /this\.processingPolicy = "agent".*"local_only".*"transcribe";/);
  assert.match(settings, /p\.getBoolean\("running", false\)/);
  assert.match(settings, /withEnabled\([^}]*healthEnabled, uploadEnabled, value, value && !running \? now : windowStartedAt/);
  assert.match(settings, /withRunning\([^}]*healthEnabled, uploadEnabled, autoResume, value && !running \? now : windowStartedAt/);
  assert.match(settings, /putBoolean\("healthEnabled", healthEnabled\).*putBoolean\("uploadEnabled", uploadEnabled\)/);
  assert.match(service, /if \(!saved\.isAssistantAudioTranscription\(\)\) \{\s*new AllDayRecordingSettings\(false, "audio", saved.source, "transcribe", saved\.routeProfileId,\s*saved\.healthEnabled, true, false, saved\.windowStartedAt\)/);
  assert.match(hub, /if \(useAssistant\) View\.GONE else View\.VISIBLE\s*assistantEntry\?\.visibility = if \(useAssistant\) View\.VISIBLE else View\.GONE/);
  assert.doesNotMatch(hub + settings, /RabiConversationTarget/);
});

test('unbound capture is allowed, source permissions are scoped and terminal errors remain visible', () => {
  assert.doesNotMatch(hub, /请选择固定处理目标，或改为仅本地保存|请先设置固定处理目标/);
  assert.match(service, /isAssistantAudioTranscription\(\)\) \{\s*captureRecordId = backend\.beginCapture\(source, "", "transcribe", [\w.]+AssistantSpeech\.newCaptureId\(\)\)/);
  assert.match(settings, /void enableAsr\(Context context\)[^}]*"rabi_asr_enrollment"[^}]*"requestedAt"[^}]*"scope", [\w.]+AsrDirectory\.accountIdentity\(relay.getBaseUrl\(\), relay.getToken\(\)\)/);
  const archive = read('recording/RecordingArchiveSession.kt');
  assert.match(archive, /fun authorizeExisting\([^}]*uploadAllowed == true[^]*?putBoolean\("historyAuthorized",true\)/);
  assert.doesNotMatch(hub, /authorizeExisting\(|enableAsr\(/);
  assert.match(hub, /if\(value\.mode == "audio"\) required\.add\(Manifest\.permission\.RECORD_AUDIO\)/);
  assert.match(hub, /if\(value\.mode == "audio" \|\| value\.mode == "video"\) \{[^}]*BLUETOOTH_CONNECT[^}]*BLUETOOTH_SCAN/);
  assert.match(hub, /LocationController\.requested\(this\) && ![\w.]+LocationController\.permitted\(this\)\) \{[^}]*ACCESS_FINE_LOCATION[^}]*ACCESS_COARSE_LOCATION/);
  assert.equal(hub.match(/\bACCESS_(FINE|COARSE)_LOCATION\b/g)?.length, 2, 'location requests only in the opt-in block');
  assert.match(hub, /requestPermissions\(arrayOf\(Manifest\.permission\.POST_NOTIFICATIONS\), 9045\)/);
  assert.match(hub, /RecordingStatusPresentation\.from\(value\.running,value\.autoResume,receiving,actualStatus/);
  assert.match(hub, /status\?\.apply \{ text = presentation\.detail/);
  assert.match(signal, /"保存失败".*saveError,true/);
  assert.match(signal, /"采集失败", status, true/);
  assert.match(hub, /if \(healthAt > 0\) "最近同步 .*else "尚未收到健康数据"/);
});

test('opening chat cannot restore legacy microphone or automatic video flags', () => {
  assert.doesNotMatch(main, /restoreAfterBoot|RabiConversationStartupPolicy|auto_start_video|startRecording\(|requestPhoneAudio|autoStartVoiceService/);
  assert.doesNotMatch(main, /RokidDeviceStatusSyncService\.start/);
  assert.match(main, /RabiConversationService\.start\(this\)/);
  assert.match(main, /恢复消息连接（不开启采集）.*RabiConversationService\.start\(this@MainActivity\)/);
  assert.match(service, /new Intent\(context, RabiConversationService\.class\)\.setAction\(ACTION_START\)/);
  assert.match(service, /if \(ACTION_RECORD\.equals\(action\)\)/);
  assert.doesNotMatch(hub.slice(hub.indexOf('override fun onCreate'), hub.indexOf('override fun onStart')), /startRecording\(/);
});

test('target worker identity is scoped by credential digest and saved after server verification', () => {
  assert.match(identity, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(identity, /edit\.putString\(key, id\)/);
  assert.doesNotMatch(identity, /putString\([^\n]*token/);
  assert.match(main, /check\(initial\.ownerAccountId == accountId\)[^]*?val verified = sdk\.selectMobileRabiPc\(url,token,requested\.workerId\)\s*check\(verified\.selectedWorker\?\.id == requested\.workerId\).*?\s*return@runAsync verified[^]*?TargetWorkerIdentity\.save\(this, url, token, state\.selectedWorker\?\.id\.orEmpty\(\)\)/);
  assert.match(main, /check\(it\.appId == app\.id && it\.ownerAccountId == accountId\)[^]*?TargetWorkerIdentity\.save\(this, url, app\.token, it\.id\)/);
});

test('navigation, evidence and archival provenance remain explicit', () => {
  assert.match(main, /"recordDevices" -> openRecordingPage\("devices"\)/);
  assert.match(main, /"records" -> openRecordingPage\("records"\)/);
  assert.match(hub, /"设备" -> \{ page = "devices"; render\(\) \}/);
  assert.match(hub, /override fun onBackPressed\(\)[^]*?page = "records"\s*render\(\)\s*return[^]*?MainActivity::class\.java\)\.putExtra\("open_messages", true\)/);
  assert.match(hub, /captureLastReceivedAt/);
  assert.match(hub, /healthLastReceivedAt/);
  assert.match(signal, /尚未收到采集数据/);
  assert.match(review, /RabiAudioRecordRepository\.page\(context,boundaryTime,/);
  assert.match(review, /recordingTranscriptStatus\(item\.policy,item\.asrState,item\.eventTranscript != null,/);
  assert.match(review, /pinLocalEvents\(listOf\(item\.entry\.id\)\)\.use.*exportCaptureWave\(context,item\.entry\.id\)/);
  assert.match(audio, /count != row\.getLong\("bytes"\) \|\| !hash\.toString\(\)\.equalsIgnoreCase\(row\.getString\("sha256"\)\)/);
  assert.match(review, /store\.listMarkers\(\)/);
  assert.match(store, /fun listMarkers\(\)/);
  assert.doesNotMatch(store, /\.delete\(|deleteRecursively/);
});

test('the hub, live preview and assistant share the current frame window and refresh in place', () => {
  const assistant = read('assistant/MobileAssistantActivity.kt');
  const runtime = hub.slice(hub.indexOf('private fun refreshRuntime()'), hub.indexOf('private fun showStreamGuide()'));
  assert.match(runtime, /RecordingSignal\.read\(value\.running && ownerAvailable, value\.mode, value\.windowStartedAt/);
  assert.match(review, /RecordingSignal\.read\(recording\.running && RabiConversationService\.recordingOwnerAvailable\(\),\s*recording\.mode, recording\.windowStartedAt/);
  assert.match(review, /liveWaveform\?\.state = signal\.audioState/);
  assert.match(assistant, /backgroundTranscriptionPhase\(\)[^}]*callActive[^}]*!settings\.running[^}]*!settings\.isAssistantAudioTranscription\(\)[^}]*RecordingSignal\.freshFrameAge\(settings\.windowStartedAt,[^}]*maxAgeMs = 3500L\) == null\) return "paused"/);
  assert.match(runtime, /deviceCards\["phone"\]\?\.update\(signal\.phoneSubtitle\)/);
  assert.match(runtime, /deviceCards\["glasses"\]\?\.update\(signal\.glassesSubtitle\(glassesAuthorized\)\)/);
  assert.match(hub, /if \(subtitle\.text == next\) return\s*subtitle\.text = next\s*root\.contentDescription = /);
  assert.doesNotMatch(runtime, /setContentView\(|render\(|renderDevices\(|removeAllViews\(/);
  assert.match(runtime, /if \(deadline != signalDeadline\) \{\s*main\.removeCallbacks\(signalExpired\)/);
  assert.equal(hub.match(/postDelayed\(signalExpired,/g)?.length, 1);
  assert.match(hub, /override fun onStop\(\)[^}]*main\.removeCallbacks\(signalExpired\)[^}]*main\.removeCallbacks\(durationTick\)/);
});
