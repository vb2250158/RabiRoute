import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const root = new URL('../app/src/main/java/com/rabi/link/', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const session = read('recording/RecordingArchiveSession.kt');
const transport = read('recording/RecordingArchiveTransport.kt');
const adapter = read('recording/RecordingArchiveRepositoryAdapter.kt');
const repository = read('recording/RecordingArchiveRepository.java');
const audio = read('recording/RabiAudioRecordRepository.java');
const panel = read('recording/RecordingReviewPanel.kt');

test('archive reads verify a stable device and the frozen worker, namespace and revision before querying', () => {
  assert.match(session, /require\(t\.owner == RabiMobileDeviceIdentity\.load\(context\) && t\.bindingRevision > 0\)/);
  assert.match(session, /require\(worker\.getString\("id"\) == t\.workerId\)/);
  assert.doesNotMatch(session + adapter, /\.put(?:String)?\("(?:token|password|secret|authorization)"/i);
  assert.match(transport, /RabiSpeechTunnel\(context, relay\.copy\(\), frozen, "resources"\)/);
  assert.match(transport, /require\(frozen\.id == worker\.id\)\s*val r = tunnel\.request/);
  assert.doesNotMatch(transport, /HttpURLConnection|openConnection\(|followRedirects\s*=\s*true/i);
  assert.match(transport, /t\.workerId == workerId && t\.owner == ownerId && t\.bindingRevision > 0/);
  assert.match(transport, /c\.request\("GET", "\/archive-capabilities"[^]*?"record-archive-v1" && it\.getString\("workerId"\) == workerId/);
  assert.match(transport, /it\.getString\("storageNamespaceId"\) == t\.namespace && it\.getLong\("bindingRevision"\) == t\.bindingRevision/);
  assert.match(transport, /private fun read\([^{]*\{\s*target\(t\)\s*return channels\(\)\.use \{ c ->\s*capabilities\(c, t\)\s*val r = c\.request\("GET", path, "application\/json", byteArrayOf\(\)\)/);
  assert.match(adapter, /Identity\(target\.owner, target\.workerId, target\.namespace\)/);
  assert.match(adapter, /require\(identity == this@RecordingArchiveRepositoryAdapter\.identity\)\s*try \{\s*return decodePage\(transport\.readCatalog\(target, cursor, query\.limit, query\.from, query\.to, query\.source\), identity\)/);
  assert.match(adapter, /require\(json\.getString\("storageNamespaceId"\) == identity\.namespace\)/);
  assert.match(adapter, /require\(r\.getString\("deviceId"\) == identity\.owner\)/);
  assert.match(panel, /if\(version != revision\)[^\n]*return@post[^\n]*\n\s*result\.onSuccess \{ \(access,page\) ->\s*if\(requestedSource != sourceFilter \|\| requestedType != typeFilter\)[^\n]*return@onSuccess/);
  assert.match(repository, /!identity\.equals\(p\.identity\)\)throw new SecurityException/);
});

test('event and capture must both match; the current writer stores processedAt in milliseconds', () => {
  const writer = read('modules/rokid/RabiEventAsrUploader.java');
  assert.match(audio, /!row\.optString\("captureId"\)\.isEmpty\(\) && !row\.optString\("sha256"\)\.isEmpty\(\)/);
  assert.match(audio, /id\.equals\(receipt\.optString\("eventId"\)\) && captureId\.equals\(receipt\.optString\("captureId"\)\) \? receipt : null/);
  assert.match(audio, /JSONObject receipt = transcript\(context,id,captureId\);\s*if \(receipt != null\) record\.put\("transcript",receipt\)/);
  assert.match(audio, /!AssistantSpeech\.matchesAccount\(scope, receipt\.optString\("timelineScope"\)\)/);
  assert.match(writer, /\.put\("processedAt", System\.currentTimeMillis\(\)\)/);
  assert.match(audio, /item\.put\("time", end > 0 \? end : receipt\.optLong\("processedAt"\)\)/);
  assert.doesNotMatch(audio, /receipt\.opt(?:Long|Double)\("time"|optLong\("processedAt"\)\s*\*\s*1000/);
  assert.match(panel, /val id = row\.getString\("captureId"\)[^]*?eventTranscript=row\.optJSONObject\("transcript"\)/);
  assert.match(panel, /eventTranscript=if\(row\.asrState == "completed" \|\| row\.text\.isNotEmpty\(\)\)/);
  assert.match(panel, /item\.eventTranscript\?\.optString\("text"\)/);
  assert.match(panel, /recordingTranscriptStatus\(item\.policy,item\.asrState,item\.eventTranscript != null,/);
});

test('archive cache is bounded and explicit; live ticks observe local revisions instead of polling remote history', () => {
  assert.match(panel, /"刷新记录和转写"\) \{ load\(\) \}/);
  assert.match(panel, /Status\.OFFLINE_CACHED -> "离线目录 · 上次同步 .*page\.lastSyncedAt/);
  assert.match(panel, /Status\.UNKNOWN_OFFLINE -> "电脑不可达 · 此页历史未知/);
  assert.match(panel, /if\(closed \|\| loading \|\| next && archiveCursor == null\) return/);
  assert.match(panel, /private fun load\(older: Boolean\? = null\) \{\s*if \(closed \|\| loading\) return/);
  assert.doesNotMatch(panel, /reloadPending|postDelayed\(\{ if\(!closed\) load\(\)/);
  const live = panel.slice(panel.indexOf('fun refreshLive()'), panel.indexOf('private fun matchesFilter('));
  assert.match(live, /if \(!listDriving && signal != lastDataSignal && now - lastLoad >= 1000L\) load\(\)/);
  assert.match(live, /if \(loading\) \{[^]*?return\s*\}[^]*?if \(queryFailed\) return\s*val signal = dataSignal\(\)/);
  assert.match(panel, /lastDataSignal = dataSignal\(\)\s*lastLoad = SystemClock\.elapsedRealtime\(\)/);
  assert.match(live, /private fun dataSignal\(\) = if\(archiveView\).*getLong\("catalogUpdatedAt",0\)[^\n]*\n\s*else .*RabiAudioRecordRepository\.revision\(context\)/);
  assert.doesNotMatch(live, /readCatalog\(|loadArchive\(|transport\.request\(/);
  assert.doesNotMatch(transport + adapter + repository, /postDelayed|scheduleAtFixedRate|scheduleWithFixedDelay/);
  assert.match(repository, /catch\(Unavailable offline\)\{result=cache\.load\(key\);if\(result!=null\)result=validate\(result,query\)/);
  assert.match(adapter, /keyJson\(k: Key\) = JSONObject\(\)\.put\("owner",k\.identity\.owner\)\.put\("worker",k\.identity\.worker\)\.put\("namespace",k\.identity\.namespace\)/);
  assert.match(adapter, /MessageDigest\.getInstance\("SHA-256"\)\.digest\(keyJson\(key\)/);
  assert.match(adapter, /if\(value\.getString\("key"\) != keyJson\(key\)\) return null/);
  assert.match(adapter, /AtomicFile\(file\); val stream = atomic\.startWrite\(\)/);
  assert.match(adapter, /size > 8L \* 1024 \* 1024 \|\| count > 128/);
});

test('history can cancel its own page read without interrupting archive, capture or playback work', () => {
  const local = panel.slice(panel.indexOf('private fun load(older:'), panel.indexOf('private fun loadArchive('));
  assert.match(local, /val read = RecordingHistoryRead\(\)\s*localRead = read/);
  assert.match(local, /read\.audio \{\s*RabiAudioRecordRepository\.page\(context,boundaryTime,boundaryId,older != false,requestedFilter,bounds.start,bounds.until\)\s*\}/);
  assert.match(local, /if\(version != revision\) \{ load\(\); return@post \}\s*result\.onSuccess/);
  assert.match(panel, /private fun applyFilters\(\) \{[^]*?localRead\?\.cancel\(\)[^]*?revision\+\+/);
  assert.match(panel, /fun close\(\) \{\s*results\.close\(\)\s*localRead\?\.cancel\(\)[^]*?main\.removeCallbacksAndMessages\(null\)/);
  assert.doesNotMatch(panel, /shutdownNow\(|\.interrupt\(\)/);
  for (const start of ['fun refreshLive()', 'private fun load(older:', 'private fun loadArchive(', 'private fun open(item:', 'private fun openArchive(']) {
    const index = panel.indexOf(start);
    assert.ok(index > 0, start);
    const worker = panel.slice(index, panel.indexOf('\n    private fun ', index + start.length));
    assert.match(worker, /results\.post \{/, start);
    assert.doesNotMatch(worker, /main\.post \{/, start);
  }
  assert.match(local, /queryFailed = true[^]*?点击重试/);
  assert.match(panel, /queryFailed -> if\(archiveView\) loadArchive\(failedArchiveNext\) else load\(failedOlder\)/);
});

test('reopening history loads once, selecting an event uses its own playback path, and closing releases the list', () => {
  const hub = read('recording/RabiRecordingHubActivity.kt');
  assert.match(hub, /if \(page == "records" && reviewPanel == null\) render\(\) else refreshRuntime\(\)/);
  assert.match(hub, /override fun onStop\(\)[^]*?reviewPanel\?\.close\(\); reviewPanel = null/);
  const init = panel.slice(panel.indexOf('lastDataSignal = dataSignal()'), panel.indexOf('private fun showFilters('));
  assert.equal(init.match(/\bload\(\)/g)?.length, 1);
  assert.match(init, /main\.post \{ if\(!closed\) load\(\) \}/);
  assert.match(panel, /if\(programmaticScroll \|\| !listDriving \|\| archiveView \|\| queryFailed/);
  assert.match(panel, /if \(!locationPending && key != liveLocationKey\)/);
  assert.match(panel, /if \(localRead != null && items\.isEmpty\(\) && now - lastLoad >= 2_000L\)/);
  const selection = panel.slice(panel.indexOf('private fun bindCard('), panel.indexOf('private fun locationDescription('));
  assert.match(selection, /selected\?\.entry\?\.id == item\.entry\.id && loadingSelection\) return/);
  assert.match(selection, /pinLocalEvents\(listOf\(item\.entry\.id\)\)\.use.*exportCaptureWave\(context,item\.entry\.id\)/);
  assert.doesNotMatch(selection, /\bload\(|RabiAudioRecordRepository\.(page|listCaptureRecords)\(/);
  const close = panel.slice(panel.lastIndexOf('fun close()'));
  assert.match(close, /scroll\.removeCallbacks\(afterRowsBound\)\s*scroll\.adapter = null/);
  assert.match(close, /cards\.clear\(\)\s*items = emptyList\(\)\s*displayedItems = emptyList\(\)\s*markers = emptyList\(\)/);
});

test('list ordering and initial playback have independent anchors without changing marker seeking', () => {
  assert.match(panel, /fun recordingEntryPlaybackStart\([^]*?ReviewTimeline\.timeFor\(spans, 0L\) \?: listTime/);
  const binding = panel.slice(panel.indexOf('private fun bindCard('), panel.indexOf('private fun open(item:'));
  assert.match(binding, /val playbackStart = recordingEntryPlaybackStart\(item\.spans, entry\.started\)/);
  assert.equal(binding.match(/open\(item,\s*playbackStart/g)?.length, 2, 'whole row and play button');
  assert.doesNotMatch(binding, /open\(item,\s*entry\.started/);
  assert.match(binding, /format\(Date\(entry\.started\)\)/);
  assert.match(panel, /ReviewTimeline\.mediaAt\(item\.spans,marker\.at\)\?\.let \{ player\?\.seekTo\(it\) \}/);
  assert.match(panel, /ReviewTimeline\.timeFor\(item\.spans,replayOffset\)/);
});
