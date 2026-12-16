import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../app/src/main/java/com/rabi/link/modules/rokid/RabiLiveRecordingController.kt', import.meta.url), 'utf8');

test('video controller does not own Android services, capture lock or notifications', () => {
  assert.match(source, /ContextWrapper\(context\.applicationContext\), AutoCloseable/);
  assert.doesNotMatch(source, /\b(?:startForeground|stopForeground|startService|stopService|stopSelf|NotificationManager|CaptureOwnership)\b/);
});

test('public controller API remains compatible with coordinator and preview UI', () => {
  for (const signature of ['fun start(auto: Boolean)', 'fun stop()', 'override fun close()', 'fun urls(): List<String>', 'fun listen(listener: () -> Unit)', 'fun unlisten(listener: () -> Unit)']) {
    assert.ok(source.includes(signature), signature);
  }
  for (const property of ['running', 'receiving', 'receivedAt', 'sessionId', 'status']) {
    assert.match(source, new RegExp(`var ${property} = [^\\n]+; private set`));
  }
  assert.match(source, /val streamKey: String/);
});

test('close fences delayed opening and completion retains durable save boundary', () => {
  assert.ok(source.includes('if (closed || active) return@onMain'));
  const ready = source.slice(source.indexOf('private fun receiverReady('), source.indexOf('controller.start()') + 'controller.start()'.length);
  assert.match(ready, /if \(process !== owned \|\| generation != epoch \|\| !active \|\| closed \|\| stopping \|\| !attempt\.ready\(\)\) return/);
  assert.match(ready, /if \(auto && videoController == null\)[^]*?videoController = controller\s*controller\.start\(\)/);
  assert.match(source, /main\.post \{ receiverReady\(epoch, owned, attempt, auto\) \}/);
  assert.equal(source.match(/controller\.start\(\)/g)?.length, 1);
  const startup = readFileSync(new URL('../app/src/main/java/com/rabi/link/recording/LocalMediaReceiverStartup.java', import.meta.url), 'utf8');
  assert.match(startup, /!retired && rtmpReady && previewReady && original != null && original\.isAlive\(\)/);
  assert.match(startup, /failed != current \|\| failed\.original != exited \|\| exited == null \|\| exited\.isAlive\(\)\) return null/);
  assert.ok(source.includes('main.removeCallbacks(it)'));
  const save = source.indexOf('RecordingStore(this).finish(id, result)');
  const complete = source.indexOf('onStopped()', save);
  const derive = source.indexOf('VideoAudioDerivation.enqueueFinalized(this, id)', save);
  assert.ok(save > 0 && derive > save && complete > derive);
  assert.match(source, /owned\.waitFor\(\)/);
  assert.equal((source.match(/onStopped\(\)/g) || []).length, 1, 'one terminal callback publication site');
});

test('existing recording and preview contracts are preserved', () => {
  assert.ok(source.includes('getSharedPreferences("rabi_live_recorder"'));
  for (const setting of ['recordFormat: fmp4', 'recordPartDuration: 1s', 'recordSegmentDuration: 1m', 'recordDeleteAfter: 0s', 'rtspAddress: 127.0.0.1:${attempt.previewPort}', 'overridePublisher: false']) {
    assert.ok(source.includes(setting), setting);
  }
  assert.match(source, /LocalMediaReceiverStartup\(mediaSettings\.rtmpPort, mediaSettings\.previewPort\)/);
  assert.match(source, /val previewUrl: String get\(\) = publishedAttempt\(\).*rtsp:\/\/127\.0\.0\.1:\$\{it\.previewPort\}\/rabi\/\$streamKey/);
  assert.match(source, /takeIf \{ active && running && !stopping && !closed && it\.ready\(\) \}/);
  assert.doesNotMatch(source, /deleteRecursively|\.delete\(/);
});
