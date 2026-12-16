package com.rabi.link.recording;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.security.MessageDigest;
import java.util.*;

/** Read-only projection of sealed durable PCM. Never constructs a backend or recovers/mutates its queue. */
public final class RabiAudioRecordRepository {
    private RabiAudioRecordRepository() { }
    private static volatile String cachedRoot = "";
    private static volatile AudioHistoryIndex history;
    private static RecentAudioIndex recentIndex = new RecentAudioIndex();
    private static volatile RecordingFileChanges recentChanges = new RecordingFileChanges();
    private static volatile RecordingFileChanges changes = new RecordingFileChanges();
    private static android.os.FileObserver metadataObserver, receiptObserver;
    private static void changed(String path, boolean metadata) {
        if (path == null || path.isEmpty()) {
            if (metadata) history.invalidate();
            else transcriptCache.clear();
            return;
        }
        changes.mark(path,metadata);
        if (metadata) recentChanges.mark(path,true);
        else if (path.startsWith("asr-")) transcriptCache.remove(new File(new File(cachedRoot).getParentFile(), path).getAbsolutePath());
    }
    public static long revision(Context context) {
        String root = segments(context).getAbsolutePath();
        if (root.equals(cachedRoot)) return changes.revision() + history.generation();
        synchronized (RabiAudioRecordRepository.class) {
            if (!root.equals(cachedRoot)) {
                if (metadataObserver != null) metadataObserver.stopWatching();
                if (receiptObserver != null) receiptObserver.stopWatching();
                segments(context).mkdirs();
                transcriptCache.clear();
                previewCache.clear();
                changes = new RecordingFileChanges();
                history = new AudioHistoryIndex(segments(context), changes);
                recentIndex = new RecentAudioIndex();
                recentChanges = new RecordingFileChanges();
                int events = android.os.FileObserver.CLOSE_WRITE | android.os.FileObserver.MOVED_TO | android.os.FileObserver.DELETE | android.os.FileObserver.MOVED_FROM;
                metadataObserver = new android.os.FileObserver(root, events) {
                    public void onEvent(int event, String path) { changed(path, true); }
                };
                receiptObserver = new android.os.FileObserver(segments(context).getParent(), events) {
                    public void onEvent(int event, String path) { changed(path, false); }
                };
                metadataObserver.startWatching(); receiptObserver.startWatching();
                cachedRoot = root;
            }
        }
        return changes.revision() + history.generation();
    }
    // The wake reader and history page share only small transcript projections, never recognition vectors.
    private static final Map<String, CachedMetadata> transcriptCache = Collections.synchronizedMap(
        new LinkedHashMap<String, CachedMetadata>(128, 0.75f, true) {
            protected boolean removeEldestEntry(Map.Entry<String, CachedMetadata> entry) { return size() > 256; }
        });

    private static JSONObject transcript(Context context, String id, String captureId) {
        return transcript(context, id, captureId, false);
    }

    private static JSONObject transcript(Context context, String id, String captureId, boolean compact) {
        if (!id.matches("[A-Za-z0-9_-]{1,120}")) return null;
        File file = new File(segments(context).getParentFile(), "asr-" + id + ".json");
        if (!file.isFile() || file.length() >= 2_000_000) return null;
        try {
            CachedMetadata cached = compact ? transcriptCache.get(file.getAbsolutePath()) : null;
            JSONObject receipt;
            if (cached != null && cached.matches(file)) {
                receipt = cached.row;
            } else {
                receipt = new JSONObject(new String(java.nio.file.Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
                if (compact) {
                    receipt = new JSONObject().put("eventId", receipt.optString("eventId"))
                            .put("captureId", receipt.optString("captureId")).put("text", receipt.optString("text"))
                            .put("timelineScope", receipt.optString("timelineScope")).put("processedAt", receipt.optLong("processedAt"));
                    int chars = receipt.optString("text").length() + receipt.optString("eventId").length()
                            + receipt.optString("captureId").length() + receipt.optString("timelineScope").length();
                    if (chars <= 4096) transcriptCache.put(file.getAbsolutePath(), new CachedMetadata(file, receipt));
                }
            }
            return id.equals(receipt.optString("eventId")) && captureId.equals(receipt.optString("captureId")) ? receipt : null;
        } catch (Exception ignored) { return null; }
    }
    private static final class CachedMetadata {
        final long modified, length;
        final JSONObject row;
        CachedMetadata(File file, JSONObject row) { modified = file.lastModified(); length = file.length(); this.row = row; }
        boolean matches(File file) { return modified == file.lastModified() && length == file.length(); }
    }
    // FileObserver changes replace the Part, even when an atomic rewrite keeps the same name and length.
    // Also require a stable file key and the full timestamp. Unsupported filesystems simply reread the row.
    private static final Map<AudioHistoryIndex.Part, Detail> previewCache = Collections.synchronizedMap(
        new LinkedHashMap<AudioHistoryIndex.Part, Detail>(128, 0.75f, true) {
            protected boolean removeEldestEntry(Map.Entry<AudioHistoryIndex.Part, Detail> entry) { return size() > 512; }
        });

    private static final class Detail {
        final Object fileKey;
        final FileTime modified;
        final long metadataBytes, endedAt;
        final String route, policy, basis;
        final boolean acknowledged;

        Detail(JSONObject row, BasicFileAttributes stamp) {
            fileKey = stamp == null ? null : stamp.fileKey();
            modified = stamp == null ? null : stamp.lastModifiedTime();
            metadataBytes = stamp == null ? 0 : stamp.size();
            endedAt = row.optLong("endedAt");
            route = row.optString("routeProfileId");
            policy = row.optString("processingPolicy", "agent");
            basis = row.optString("timeBasis", "received");
            acknowledged = "acked".equals(row.optString("uploadState"));
        }

        boolean matches(BasicFileAttributes stamp) {
            return stamp.isRegularFile() && fileKey.equals(stamp.fileKey())
                    && modified.equals(stamp.lastModifiedTime()) && metadataBytes == stamp.size();
        }
    }

    private static Detail detail(File file, AudioHistoryIndex.Part part, boolean preview) {
        BasicFileAttributes stamp = null;
        if (preview) {
            try {
                stamp = java.nio.file.Files.readAttributes(file.toPath(), BasicFileAttributes.class);
                Detail cached = previewCache.get(part);
                if (cached != null && cached.matches(stamp)) return cached;
            } catch (IOException | UnsupportedOperationException unavailable) { /* Read directly below. */ }
        }
        JSONObject row = AudioHistoryIndex.metadata(file);
        if (row == null || !part.matches(row)) return null;
        Detail result = new Detail(row, stamp);
        if (result.fileKey != null && result.route.length() + result.policy.length() + result.basis.length() <= 512) {
            previewCache.put(part, result);
        }
        return result;
    }

    private static File segments(Context context) {
        return new File(context.getFilesDir(), "rabi-conversation/audio-spool/segments");
    }
    private static AudioHistoryIndex.View metadata(Context context) {
        AudioHistoryIndex.checkCancelled();
        revision(context);
        AudioHistoryIndex index = history;
        File dir = segments(context);
        return (index.forDirectory(dir) ? index : new AudioHistoryIndex(dir)).read();
    }

    private static JSONObject recentSegment(File file) throws IOException, org.json.JSONException {
        if (!file.isFile() || file.length() > 65536) return null;
        JSONObject row = new JSONObject(new String(java.nio.file.Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        return !row.optString("captureId").isEmpty() && !row.optString("sha256").isEmpty() ? row : null;
    }
    public static JSONArray listCaptureRecords(Context context, int limit) {
        return listCaptureRecords(context, Math.max(0, Math.min(limit, 500)), 0, Long.MAX_VALUE);
    }

    /** Recent completed background turns for the assistant's compact view. */
    public static JSONArray recentBackgroundTranscripts(Context context, int limit) {
        return recentBackgroundTranscripts(context, limit, 0, 0);
    }
    public static JSONArray wakeTranscripts(Context context, long before) {
        AllDayRecordingSettings audio = AllDayRecordingSettings.load(context);
        if (before <= 0 || !audio.running || !audio.isAssistantAudioTranscription()) return new JSONArray();
        return recentBackgroundTranscripts(context, 32, before, audio.windowStartedAt);
    }
    /** User-authorized Agent lookup. Page independently of the short keyword-wake window. */
    public static JSONArray assistantHistory(Context context, int limit, long before) {
        if (limit < 1 || limit > 40 || before <= 0) throw new IllegalArgumentException();
        return scopedTranscripts(context, limit, 0, 0, before);
    }
    private static JSONArray recentBackgroundTranscripts(Context context, int limit, long before, long windowStart) {
        return scopedTranscripts(context, limit, before, windowStart, 0);
    }
    private static synchronized JSONArray scopedTranscripts(Context context, int limit, long before, long windowStart, long historyBefore) {
        com.rabi.link.RabiLinkRelayConfig account = com.rabi.link.RabiLinkRelaySettings.INSTANCE.load(context);
        if (!account.getConfigured()) return new JSONArray();
        String scope = com.rabi.link.transport.AsrDirectory.accountIdentity(account.getBaseUrl(), account.getToken());
        revision(context);
        File dir = segments(context);
        JSONArray result = new JSONArray();
        try {
            if (!recentIndex.update(dir,recentChanges.takeMetadata())) return result;
        } catch (IOException | java.nio.file.DirectoryIteratorException unavailable) { return result; }
        Set<String> seen = new HashSet<>();
        Set<String> displayed = new HashSet<>();
        // A keyword must never wait for a scan of a day of old shards when the current window is empty.
        int lowerBound = before > 0 ? Math.max(0, recentIndex.size() - 512) : 0;
        for (int index = recentIndex.size() - 1; index >= lowerBound && result.length() < limit; index--) {
            if (Thread.currentThread().isInterrupted()) break;
            File file = recentIndex.file(dir,index);
            JSONObject segment;
            try {
                segment = recentSegment(file);
                if (segment == null) continue;
            } catch (IOException | org.json.JSONException invalid) { continue; }
            String captureId = segment.optString("captureId");
            long end = segment.optLong("endedAt");
            // Native audio is appended in sequence order. Older imported clips may be interleaved.
            if (before > 0 && AssistantSpeech.isCapture(captureId) && end > 0 &&
                    end < Math.max(windowStart, before - 90_000L)) break;
            String id = segment.optString("eventId");
            if (!"transcribe".equals(segment.optString("processingPolicy")) || captureId.startsWith("call_")
                    || id.isEmpty() || displayed.contains(id) || !seen.add(id)) continue;
            if (seen.size()>1024) { seen.clear(); seen.add(id); }
            if (historyBefore > 0 && (!AssistantSpeech.isCapture(captureId) || end <= 0 || end >= historyBefore)) continue;
            if (before > 0 && !AssistantSpeech.eligible(captureId, end, windowStart, before)) continue;
            JSONObject receipt = transcript(context, id, captureId, true);
            if (receipt == null || !AssistantSpeech.matchesAccount(scope, receipt.optString("timelineScope"))
                    || receipt.optString("text").trim().isEmpty()) continue;
            try {
                displayed.add(id);
                JSONObject item = new JSONObject().put("text", receipt.getString("text"));
                if (before > 0) item.put("capturedAt", end);
                else item.put("time", end > 0 ? end : receipt.optLong("processedAt"));
                result.put(item);
            } catch (org.json.JSONException ignored) { /* Ignore an invalid receipt and keep the other turns. */ }
        }
        return result;
    }
    /** Window queries retain complete events/offsets and are not truncated by the latest-record cap. */
    public static JSONArray listCaptureRecords(Context context, long from, long to) {
        return listCaptureRecords(context, Integer.MAX_VALUE, from, to);
    }
    public static JSONArray page(Context context, long time, String cursorId, boolean older, int sourceFilter) {
        return page(context,time,cursorId,older,sourceFilter,0,Long.MAX_VALUE);
    }
    public static JSONArray page(Context context, long time, String cursorId, boolean older, int sourceFilter, long from, long until) {
        // Saved audio remains visible independently of transcription progress or text.
        AudioHistoryIndex.View view = metadata(context);
        Map<String, AudioHistoryIndex.Part> anchors = view.page(time, cursorId, older, sourceFilter, from, until);
        return records(context, view, anchors.keySet(), anchors);
    }

    private static JSONArray listCaptureRecords(Context context, int limit, long from, long to) {
        if (limit == 0) return new JSONArray();
        AudioHistoryIndex.View view = metadata(context);
        return records(context, view, view.overlapping(limit, from, to), null);
    }

    private static JSONArray records(Context context, AudioHistoryIndex.View view, Set<String> selected,
                                     Map<String, AudioHistoryIndex.Part> anchors) {
        AudioHistoryIndex.checkCancelled();
        if (selected.isEmpty()) return new JSONArray();
        android.content.SharedPreferences enrollment = context.getSharedPreferences("rabi_asr_enrollment", Context.MODE_PRIVATE);
        com.rabi.link.RabiLinkRelayConfig relay = com.rabi.link.RabiLinkRelaySettings.INSTANCE.load(context);
        long pendingBefore = relay.getConfigured() && com.rabi.link.transport.AsrDirectory.accountIdentity(relay.getBaseUrl(), relay.getToken()).equals(enrollment.getString("scope", ""))
                && enrollment.getLong("requestedAt", 0) > enrollment.getLong("completedAt", 0) ? enrollment.getLong("requestedAt", 0) : 0;
        File directory = segments(context);
        Map<String, JSONObject> records = new LinkedHashMap<>();
        for (AudioHistoryIndex.Part part : view.parts) {
            AudioHistoryIndex.checkCancelled();
            if (!selected.contains(part.id)) continue;
            String id = part.id, captureId = part.captureId;
            File file = new File(directory, part.name());
            Detail segment = detail(file, part, anchors != null);
            if (segment == null) {
                changes.mark(file.getName(), true);
                continue;
            }
            try {
                JSONObject record = records.get(id);
                if (record == null) {
                    // The page cursor follows the first playable timestamp of the chosen source.
                    // Playback offsets and export still follow the complete event's sequence order.
                    AudioHistoryIndex.Part anchor = anchors == null ? part : anchors.get(id);
                    record = new JSONObject().put("id", id).put("captureId", captureId).put("kind", "audio")
                        .put("source", anchor.source)
                        .put("routeProfileId", segment.route)
                        .put("processingPolicy", segment.policy)
                        .put("timeBasis", segment.basis)
                        .put("startedAt", anchor.startedAt).put("endedAt", segment.endedAt)
                        .put("playbackSpans", new JSONArray()).put("bytes", 0L).put("segmentCount", 0).put("acknowledgedSegments", 0)
                        .put("state", "saved_segments");
                    File descriptor = new File(segments(context).getParentFile(), "capture-" + captureId + ".json");
                    if (captureId.matches("[A-Za-z0-9_-]{1,100}") && descriptor.isFile() && descriptor.length() < 65536) {
                        try {
                            JSONObject binding = new JSONObject(new String(java.nio.file.Files.readAllBytes(descriptor.toPath()), StandardCharsets.UTF_8));
                            record.put("parentCaptureId", binding.optString("parentCaptureId", ""));
                            record.put("targetBound", !binding.optString("endpointIdentity", "").isEmpty());
                        } catch (Exception ignored) { record.put("targetBound", false); }
                    }
                    if ("transcribe".equals(record.optString("processingPolicy")))
                        record.put("asrState", com.rabi.link.transport.AsrEventProgress.get(id));
                    else if ("local_only".equals(record.optString("processingPolicy"))) record.put("asrState", pendingBefore > 0 && anchor.startedAt <= pendingBefore ? "pending" : "local_only");
                    records.put(id, record);
                    if (anchors != null) {
                        JSONObject receipt = transcript(context, id, captureId, true);
                        if (receipt != null) record.put("transcript", new JSONObject().put("text", receipt.optString("text")));
                    } else {
                        JSONObject receipt = transcript(context,id,captureId);
                        if (receipt != null) record.put("transcript",receipt);
                    }
                }
                record.getJSONArray("playbackSpans").put(new JSONObject()
                    .put("startedAt", part.startedAt)
                    .put("durationMs", part.bytes * 1000L / 32000L)
                    .put("offsetMs", record.optLong("bytes") * 1000L / 32000L));
                record.put("endedAt", Math.max(record.optLong("endedAt"), segment.endedAt))
                    .put("bytes", record.optLong("bytes") + part.bytes)
                    .put("segmentCount", record.optInt("segmentCount") + 1)
                    .put("acknowledgedSegments", record.optInt("acknowledgedSegments") + (segment.acknowledged ? 1 : 0));
                // Byte duration is actual saved coverage, not wall-clock service uptime.
                record.put("durationMs", record.optLong("bytes") * 1000L / 32000L);
            } catch (Exception ignored) { }
        }
        List<JSONObject> values = new ArrayList<>(records.values());
        values.sort((a, b) -> Long.compare(b.optLong("startedAt"), a.optLong("startedAt")));
        JSONArray result = new JSONArray();
        for (JSONObject value : values) result.put(value);
        AudioHistoryIndex.checkCancelled();
        return result;
    }
    /** Explicit single-record export. Missing/corrupt shards fail rather than silently making a truncated WAV. */
    public static File exportCaptureWave(Context context, String captureId) throws Exception {
        if (captureId == null || !captureId.matches("[A-Za-z0-9_-]{1,100}")) throw new IllegalArgumentException("invalid capture id");
        List<AudioHistoryIndex.Part> rows = new ArrayList<>();
        long bytes = 0;
        for (AudioHistoryIndex.Part part : metadata(context).parts) {
            if (captureId.equals(part.id) || captureId.equals(part.captureId)) {
                rows.add(part);
                bytes += part.bytes;
            }
        }
        if (rows.isEmpty()) throw new IOException("record has no retained sealed audio");
        if (bytes > 0xffffffffL - 36L) throw new IOException("record exceeds WAV size limit; export shorter ranges");
        File directory = new File(context.getCacheDir(), "recording-exports");
        if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("export directory unavailable");
        if (directory.getUsableSpace() < bytes + 44L + 256L * 1024L * 1024L) throw new IOException("insufficient export space");
        String exportId = UUID.randomUUID().toString();
        File destination = new File(directory, captureId + "-" + exportId + ".wav");
        File temporary = new File(directory, captureId + "-" + exportId + ".partial");
        try {
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                output.write("RIFF".getBytes(StandardCharsets.US_ASCII)); le(output, bytes + 36L, 4);
                output.write("WAVEfmt ".getBytes(StandardCharsets.US_ASCII)); le(output, 16, 4); le(output, 1, 2);
                le(output, 1, 2); le(output, 16000, 4); le(output, 32000, 4); le(output, 2, 2); le(output, 16, 2);
                output.write("data".getBytes(StandardCharsets.US_ASCII)); le(output, bytes, 4);
                for (AudioHistoryIndex.Part part : rows) {
                    JSONObject row = AudioHistoryIndex.metadata(new File(segments(context), part.name()));
                    if (row == null || !part.matches(row)) throw new IOException("recording metadata changed during export");
                    File pcm = new File(segments(context), row.getString("pcmFileName")).getCanonicalFile();
                    if (!pcm.getParentFile().equals(segments(context).getCanonicalFile())) throw new IOException("invalid PCM path");
                    MessageDigest digest = MessageDigest.getInstance("SHA-256"); long count = 0;
                    try (InputStream input = new FileInputStream(RecordingResourceCache.materialize(context, pcm))) {
                        byte[] buffer = new byte[32768]; int read;
                        while ((read = input.read(buffer)) != -1) { count += read; digest.update(buffer, 0, read); output.write(buffer, 0, read); }
                    }
                    StringBuilder hash = new StringBuilder(); for (byte value : digest.digest()) hash.append(String.format(Locale.US, "%02x", value & 255));
                    if (count != row.getLong("bytes") || !hash.toString().equalsIgnoreCase(row.getString("sha256"))) throw new IOException("audio changed or checksum mismatch");
                }
                output.flush(); output.getFD().sync();
            }
            java.nio.file.Files.move(temporary.toPath(), destination.toPath());
            return destination;
        } finally { if (temporary.exists()) temporary.delete(); }
    }
    private static void le(OutputStream stream, long value, int bytes) throws IOException {
        for (int i = 0; i < bytes; i++) stream.write((int) (value >>> (8 * i)) & 255);
    }
}
