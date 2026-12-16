import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {defaultWakeContextEntries, maxWakeContextEntries, snapshotRecentSpeech}
  from '../../../../packages/assistant-runtime/src/speech-observation.js';

const file = new URL('../app/src/main/assets/mobile-assistant/wake-context.js', import.meta.url);
const {wakeContext} = await import('data:text/javascript;base64,' + (await readFile(file)).toString('base64'));
const before = 200_000;
const at = (text, age) => ({text, capturedAt:before - age});
const context = (mic, saved, limit=defaultWakeContextEntries) =>
  snapshotRecentSpeech(wakeContext(mic, saved, before, limit, '继续刚才的事。'));

test('keyword wake merges saved and live speech once, honoring the user and the server caps', () => {
  const saved = Array.from({length:36}, (_, n) => at('前文' + n, (n+1)*1000));
  assert.equal(defaultWakeContextEntries, 6);
  assert.equal(maxWakeContextEntries, 32);
  assert.equal(context([], saved).length, 6);
  assert.equal(context([], saved, 0), undefined);
  for (const n of [1,3,6,12,32]) {
    const rows = context([], saved, n);
    assert.equal(rows.length, n);
    assert.equal(rows[0].text, '前文' + (n-1));
    assert.equal(rows.at(-1).ageMs, 1000);
    assert.deepEqual(snapshotRecentSpeech(rows, 1), [rows.at(-1)]);
    assert.equal(snapshotRecentSpeech(rows, 0), undefined);
  }
  assert.equal(context([], saved, 33), undefined);
  assert.throws(() => snapshotRecentSpeech(Array(33).fill({text:'more',ageMs:100})), /INVALID/);
});

test('wake excludes late, duplicate, invalid, current and stale fragments', () => {
  assert.deepEqual(context([at('天晴了。',2000), at('继续刚才的事',300)], [
    at('天晴了',1900), at('天晴了',8000), at('边界',90_000), at('过期',90_001),
    at('唤醒后',-1), at('  ',20), null, {text:'bad time',capturedAt:'198000'},
  ]), [{text:'边界',ageMs:90_000}, {text:'天晴了',ageMs:8000}, {text:'天晴了。',ageMs:2000}]);
  assert.equal(context([], []), undefined);
  assert.equal(Array.from(context([at('🌙'.repeat(280), 300)], [])[0].text).length, 256);
});

test('a phone API uses the background result for wake without re-uploading ambient audio', async () => {
  const source = new URL('./capture.js', file);
  const {createPhoneCapture} = await import('data:text/javascript;base64,' + (await readFile(source)).toString('base64'));
  let uploadCount = 0, wakeCount = 0, received;
  const driver = createPhoneCapture({
    transcribe:async () => { ++uploadCount; return {text:'duplicate'}; },
    phase(){}, waveform(){}, mayRecord:()=>true,
    getPolicy:()=>({kind:'wake',fromBackground:true,aliases:['小林']}),
    openPcm() { return {close(){}}; },
    matchWake:text=>text.startsWith('小林')?{alias:'小林',text:text.slice(2)}:null,
    onWake:(_alias,recent) => { wakeCount++; assert.equal(recent.length,1); return {kind:'utterance'}; },
  });
  const round = driver.createRound({onFinal: value => {received = value;}});
  await driver.start(round);
  const now = Date.now();
  round.armedAt = now - 2000;
  driver.acceptBackground({text:'小林旧指令'},now-9000,now-4000);
  driver.acceptBackground({text:'整理清单'},now-1900,now-1500);
  const line = {text:'小林接着说',additions:{emotion_score:.76}};
  driver.acceptBackground(line,now-1300,now-100);
  driver.acceptBackground(line,now-1300,now-100);
  assert.equal(uploadCount,0);
  assert.equal(wakeCount,1);
  assert.deepEqual(received,{...line,text:'接着说'});
  driver.stop(round);
});
