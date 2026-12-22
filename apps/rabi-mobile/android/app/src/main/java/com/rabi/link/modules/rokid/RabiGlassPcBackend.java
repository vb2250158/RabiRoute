package com.rabi.link.modules.rokid;

import com.rabi.link.RabiConversationRules;
import com.rabi.link.RabiConversationSettings;
import com.rabi.link.RabiConversationTarget;
import com.rabi.link.RabiLinkRelayConfig;
import com.rabi.link.RabiRouteMetadataCache;

import org.json.JSONArray;
import org.json.JSONObject;

import android.os.Build;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.Arrays;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Comparator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** Phone-owned backend for the thin glasses client. No Agent or model runs on Android. */
public final class RabiGlassPcBackend {
    public static final String SOURCE_PHONE = "phone";
    public static final String SOURCE_GLASSES = "glasses";
    private static final int MAX_CONTROL_QUEUE_ITEMS = 2000;
    private static final int MAX_MEDIA_QUEUE_ITEMS = 500;
    private static final long REPLY_RECONCILE_MS = 30_000L;
    private static final long REPLY_CATCH_UP_MS = 250L;
    private long timeoutSetting(String key,long fallback) {
        return new com.rabi.link.transport.ScopedManagerTimeouts(context,new com.rabi.link.RabiLinkRelayConfig(baseUrl,token,true),targetWorkerId).get(key,fallback);
    }
    private static final int AUDIO_CAPTURE_QUEUE_CAPACITY = 256;
    private static final long AUDIO_CAPTURE_QUEUE_MAX_BYTES = 2L * 1024L * 1024L;

    public interface Listener {
        void onStatus(String status);
        void onTranscript(String text, String routeProfileId);
        default void onRecordingAsrRequest(String captureId, String eventId, long endedAt, boolean started) { }
        default void onFinalRecordingTranscript(String captureId, String eventId, String text, long endedAt) { }
        default boolean acceptsLiveInput(String clientMessageId) { return false; }
        default void onLiveInputAccepted(String clientMessageId, String taskId) { }
        default String replyCallId(JSONObject item) { return ""; }
        default boolean phoneCallReply(JSONObject item) { return false; }
        default boolean synthesizeReply(JSONObject item) { return true; }
        void onDeliveryState(String clientMessageId, String routeProfileId, String state, String failure);
        ReplyDeliveryResult onReply(String messageId, String routeProfileId, String text, byte[] pcm, JSONArray attachments);
        default boolean onRoleChatNotice(String workerId, String routeId, String messageId) { return false; }
        default ReplyDeliveryResult onReply(String transportId, String localId, String routeProfileId, String text, byte[] pcm, JSONArray attachments) {
            return onReply(localId, routeProfileId, text, pcm, attachments);
        }
        default ReplyDeliveryResult onReplyAudio(String messageId, String routeProfileId, String text, byte[] pcm) {
            return new ReplyDeliveryResult(true, false, false, SOURCE_PHONE, "");
        }
        default void onReplyAudioFailed(String messageId, String failure) { }
        default void onReplyAudioFailed(String transportId, String localId, String failure) { onReplyAudioFailed(localId, failure); }
        default ReplyDeliveryResult onQuestion(String messageId, String routeProfileId, String text, JSONObject question) {
            return onReply(messageId, routeProfileId, text, new byte[0], null);
        }
        default void onQuestionSubmitted(String questionId) {}
        void onPersonaAvatarChanged(String roleId, String avatarVersion, String avatarUrl);
        default void onAccountProfileChanged() {}
        default void onComputerDirectoryChanged() {}
        default void onRelayEventsReady(String accountScope) {}
        default void onRouteAgentActivityChanged(String accountScope, String workerId, String routeId, String status) {}
        default void onPcHistoryInvalidated(String accountScope, String workerId, String workerGuid) {}
        void onError(String message);
        /** Local capture cannot be durably accepted. Owner must stop hardware; never emitted for network failures. */
        default void onCaptureBlocked(String reason) { }
    }

    public static final class ReplyDeliveryResult {
        public final boolean delivered;
        public final boolean playbackRequested;
        public final boolean played;
        public final String outputDeviceKind;
        public final String playbackFailure;

        public ReplyDeliveryResult(boolean delivered, boolean playbackRequested, boolean played,
                                   String outputDeviceKind, String playbackFailure) {
            this.delivered = delivered;
            this.playbackRequested = playbackRequested;
            this.played = played;
            this.outputDeviceKind = clean(outputDeviceKind).isEmpty() ? SOURCE_PHONE : clean(outputDeviceKind);
            this.playbackFailure = clean(playbackFailure);
        }
    }

    private final ScheduledExecutorService uploadExecutor = Executors.newSingleThreadScheduledExecutor();
    private final ExecutorService eventExecutor = Executors.newSingleThreadExecutor();
    private final ScheduledThreadPoolExecutor replySyncExecutor = new ScheduledThreadPoolExecutor(1);
    private final ExecutorService replyAudioExecutor = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(16));
    private ScheduledFuture<?> scheduledReplySync;
    private long replySyncTicket;
    private int replySyncFailures;
    private volatile long replySourceGeneration;
    private final ScheduledExecutorService audioStreamExecutor = Executors.newSingleThreadScheduledExecutor();
    private volatile Thread audioWriterThread;
    private volatile com.rabi.link.recording.RecordingArchiveSession archiveSession;
    private final ExecutorService audioWriteExecutor = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "rabi-audio-writer"); audioWriterThread = thread; return thread;
    });
    public void attachArchiveSession(com.rabi.link.recording.RecordingArchiveSession session) { archiveSession = session; }
    private <T> T archiveOnWriter(java.util.concurrent.Callable<T> action) throws Exception {
        if (Thread.currentThread() == audioWriterThread) return action.call();
        if (audioSpoolClosed.get()) throw new IllegalStateException("audio writer closed");
        try { return audioWriteExecutor.submit(action).get(); }
        catch (java.util.concurrent.ExecutionException e) { Throwable cause=e.getCause(); if(cause instanceof Exception) throw (Exception)cause; throw new IllegalStateException(cause); }
    }
    public void archiveAuthorize(String captureId, com.rabi.link.recording.RecordingArchiveCoordinator.Target target) throws Exception {
        archiveOnWriter(() -> { audioSpool.authorizeArchive(captureId,target); return null; });
    }
    public org.json.JSONObject archiveAuthorizeHistory(com.rabi.link.recording.RecordingArchiveCoordinator.Target target,String after,int limit) throws Exception {
        return archiveOnWriter(() -> audioSpool.authorizeArchiveHistory(target,after,limit));
    }
    public java.util.List<String> archiveCandidates(com.rabi.link.recording.RecordingArchiveCoordinator.Target target,int limit) throws Exception {
        return archiveOnWriter(() -> audioSpool.nextArchiveCandidates(target,limit));
    }
    /** Independent cleanup candidates; never feed these IDs back into upload. */
    public java.util.List<String> archiveEvictionCandidates(com.rabi.link.recording.RecordingArchiveCoordinator.Target target, int limit) throws Exception {
        return archiveOnWriter(() -> audioSpool.nextArchiveEvictions(target, Math.min(32, Math.max(1, limit))));
    }
    public org.json.JSONObject archiveEvictionReceipt(com.rabi.link.recording.RecordingArchiveCoordinator.Target target, String recordId) throws Exception {
        return archiveOnWriter(() -> audioSpool.archiveEvictionReceipt(target, recordId));
    }
    public org.json.JSONArray archivePendingSummaries(com.rabi.link.recording.RecordingArchiveCoordinator.Target target, int limit) throws Exception {
        return archiveOnWriter(() -> audioSpool.archivePendingSummaries(target, Math.min(32, Math.max(1, limit))));
    }
    public AutoCloseable pinLocalEvents(java.util.Collection<String> eventIds) throws Exception {
        AutoCloseable pin = archiveOnWriter(() -> audioSpool.pinLocalEvents(eventIds));
        return () -> archiveOnWriter(() -> { pin.close(); return null; });
    }
    public Boolean archiveOwnership(String captureId) {
        try { return archiveOnWriter(() -> audioSpool.isArchiveAuthorizedCapture(captureId)); } catch(Exception unavailable) { return null; }
    }
    public com.rabi.link.recording.RecordingArchiveCoordinator.Snapshot archiveSnapshot(String id,com.rabi.link.recording.RecordingArchiveCoordinator.Target target) throws Exception {
        com.rabi.link.recording.RecordingArchiveCoordinator.Snapshot value=archiveOnWriter(() -> audioSpool.acquireArchiveSnapshot(id,target));
        return new com.rabi.link.recording.RecordingArchiveCoordinator.Snapshot() {
            public org.json.JSONObject manifest() throws Exception { return value.manifest(); }
            public com.rabi.link.recording.RecordingArchiveCoordinator.Target target() { return value.target(); }
            public boolean complete() { return value.complete(); }
            public java.io.InputStream openObject(String hash) throws Exception { return value.openObject(hash); }
            public void close() throws Exception { archiveOnWriter(() -> { value.close(); return null; }); }
        };
    }
    public void archivePersist(com.rabi.link.recording.RecordingArchiveCoordinator.Target target,org.json.JSONObject manifest,org.json.JSONObject receipt) throws Exception {
        archiveOnWriter(() -> { audioSpool.persistArchiveReceipt(target,manifest,receipt); return null; });
    }
    public boolean archiveEvict(com.rabi.link.recording.RecordingArchiveCoordinator.Target target,org.json.JSONObject manifest,org.json.JSONObject receipt) throws Exception {
        return archiveOnWriter(() -> audioSpool.evictArchive(target,manifest,receipt,true));
    }
    private final RabiBoundedAudioWriteQueue audioWriteQueue =
            new RabiBoundedAudioWriteQueue(AUDIO_CAPTURE_QUEUE_CAPACITY, AUDIO_CAPTURE_QUEUE_MAX_BYTES);
    private final AtomicBoolean audioWriteDrainActive = new AtomicBoolean();
    private final AtomicBoolean audioSpoolClosed = new AtomicBoolean();
    private final Object audioWriteIoLock = new Object();
    private final Object audioStreamQueueLock = new Object();
    private final RabiSingleDrainGate audioStreamDrainGate = new RabiSingleDrainGate();
    private final AtomicBoolean eventLoopActive = new AtomicBoolean();
    private final AtomicBoolean eventReconnectRequested = new AtomicBoolean();
    private final AtomicLong audioStreamRecoveryGeneration = new AtomicLong();
    private final RabiNetworkWakeGate networkWakeGate = new RabiNetworkWakeGate();
    private final android.content.SharedPreferences preferences;
    private final android.content.Context context;
    private final com.rabi.link.RabiPhoneFileConnection phoneFiles;
    private final com.rabi.link.RabiPhoneFileConnection phoneLocation;
    private final com.rabi.link.RabiPhoneFileConnection phoneScreen;
    private final com.rabi.link.recording.AudioEventSplitter eventSplitter;
    private volatile String openSegmentCapture;

    public boolean hasOpenSegment(String captureId) {
        return captureId != null && captureId.equals(openSegmentCapture);
    }
    // Writer-owned attribution for buffered speech; never use the current UI selection when sealing.
    private RabiBoundedAudioWriteQueue.Entry bufferedAudioOwner;
    private final RabiAudioSampleClock audioSampleClock = new RabiAudioSampleClock();
    private final File replyQueueDirectory;
    private final File mediaQueueDirectory;
    private final File controlQueueDirectory;
    private final File diagnosticQueueDirectory;
    private final File receiptQueueDirectory;
    private final Listener listener;
    private volatile boolean running;
    private volatile HttpURLConnection eventConnection;
    private volatile boolean drainScheduled;
    private String baseUrl = "";
    private String token = "";
    private String deviceId = "rabi-glass";
    private volatile RabiConversationSettings settings;
    private String lastDiagnosticKey = "";
    private long lastDiagnosticAt;
    private final RabiDurableAudioSpool audioSpool;
    public boolean evictArchivedAudio(java.io.File file) throws Exception { return audioSpool.evictArchived(file); }
    private String activeAudioStreamId = "";
    private String activeAudioStreamSource = "";
    private String activeAudioStreamRoute = "";
    private long audioStreamSequence;
    private int audioStreamChunkFailures;
    private boolean audioStreamRetryWaiting;
    private boolean audioStorageFailureReported;
    private volatile boolean audioStreamKeepaliveUnsupported;
    private ScheduledFuture<?> audioStreamKeepaliveFuture;
    private int eventReconnectAttempt;
    private volatile boolean processingEnabled = true;
    private final RabiAudioCapabilityCache audioCapabilityCache = new RabiAudioCapabilityCache();
    private volatile String targetWorkerId = "";
    private final RabiEventAsrUploader eventAsr;
    private volatile long endpointGeneration;
    private final ThreadLocal<Long> responseEndpointGeneration = new ThreadLocal<>();
    static boolean sameEndpointGeneration(long requested, long current) { return requested == current; }
    private void requireCurrentResponseGeneration() {
        Long responseGeneration = responseEndpointGeneration.get();
        if (responseGeneration == null || !sameEndpointGeneration(responseGeneration, endpointGeneration))
            throw new IllegalStateException("endpoint changed during audio request; response deferred");
    }
    private volatile String activeExpectedWorkerId = "";
    private volatile String activeExpectedEndpointIdentity = "";

    public synchronized void setTargetWorkerId(String workerId) {
        if (!targetWorkerId.equals(clean(workerId))) { endpointGeneration++; audioCapabilityCache.invalidate(); }
        targetWorkerId = clean(workerId);
        audioSpool.setEndpointIdentity(endpointIdentity());
        audioSpool.setAsrEndpointIdentity(asrEndpointIdentity());
        requestAudioStreamDrain();
    }

    private String endpointIdentity() {
        if (!configured() || targetWorkerId.isEmpty()) return "";
        try {
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest((trimSlash(baseUrl) + "\\n" + token + "\\n" + targetWorkerId).getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte value : bytes) result.append(String.format(java.util.Locale.US, "%02x", value & 255));
            return result.toString();
        } catch (Exception error) { throw new IllegalStateException("endpoint identity unavailable", error); }
    }
    private String asrEndpointIdentity() {
        if (!configured()) return "";
        return com.rabi.link.transport.AsrDirectory.accountIdentity(baseUrl, token);
    }

    private final Object captureLock = new Object();
    private CaptureContext captureContext;
    private boolean importingCapture;
    private boolean captureEnding;
    private final java.util.concurrent.atomic.AtomicBoolean captureBlocked = new java.util.concurrent.atomic.AtomicBoolean();

    private void blockCapture(String reason) {
        if (!captureBlocked.compareAndSet(false, true)) return;
        synchronized (captureLock) { captureContext = null; }
        listener.onCaptureBlocked(reason == null || reason.isEmpty() ? "local_storage_failure" : reason);
    }
    private static final class CaptureContext {
        final String id, source, route, policy;
        CaptureContext(String id, String source, String route, String policy) {
            this.id = id; this.source = source; this.route = route; this.policy = policy;
        }
    }

    /** Starts local admission without requiring a Relay or PC. The caller owns microphone lifetime. */
    public String beginCapture(String source, String frozenRoute, String processingPolicy) {
        return beginCapture(source, frozenRoute, processingPolicy, java.util.UUID.randomUUID().toString());
    }

    public String beginCapture(String source, String frozenRoute, String processingPolicy, String captureId) {
        if (!java.util.Arrays.asList("local_only", "transcribe", "agent").contains(processingPolicy))
            throw new IllegalArgumentException("unknown audio processing policy");
        if (captureId == null || !captureId.matches("[A-Za-z0-9_-]{1,100}")) throw new IllegalArgumentException("invalid capture id");
        source = normalizeCaptureSource(source);
        com.rabi.link.recording.RecordingArchiveSession session = archiveSession;
        if (session != null && "transcribe".equals(processingPolicy)) {
            com.rabi.link.recording.RecordingArchiveCoordinator.Target target = session.targetForNewCapture();
            if (target != null) try { archiveAuthorize(captureId,target); }
            catch (Exception error) { throw new IllegalStateException("cannot freeze archive authorization",error); }
        }
        synchronized (captureLock) {
            if (captureContext != null || importingCapture || captureEnding) throw new IllegalStateException("previous capture/import is still active");
            if (audioSpoolClosed.get() || !audioWriteQueue.isAccepting()) throw new IllegalStateException("backend is closed");
            try { audioSpool.bindCaptureEndpoint(captureId, "transcribe".equals(processingPolicy) ? asrEndpointIdentity() : endpointIdentity()); }
            catch (Exception error) { throw new IllegalStateException("cannot persist capture endpoint", error); }
            captureBlocked.set(false);
            captureContext = new CaptureContext(captureId, normalizedSourceKind(source), clean(frozenRoute), processingPolicy);
        }
        start();
        return captureId;
    }

    /** Close admission first; callback is on the writer executor after all admitted PCM is sealed. */
    public void endCapture(Runnable onDrained) {
        synchronized (captureLock) { captureContext = null; captureEnding = true; }
        enqueueAudioWriteControl(() -> {
            try {
                finishBufferedAudioEvent();
                audioSpool.sealCapture();
                synchronized (captureLock) { captureEnding = false; }
                if (onDrained != null) onDrained.run();
                requestAudioStreamDrain();
            } catch (Exception error) {
                blockCapture("seal_failure");
                listener.onError("录音封口失败，原文件保留 · " + shortError(error));
            }
        });
    }

    public void setProcessingEnabled(boolean enabled) {
        processingEnabled = enabled;
        if (enabled) requestAudioStreamDrain();
    }

    public void registerCaptureEndpoint(String recordId) throws Exception {
        audioSpool.bindCaptureEndpoint(recordId, endpointIdentity());
    }

    /** Blocking import; call only from a background worker after video decoding completes. */
    public boolean appendImportedCapture(String source, String route, String policy, String recordId, File pcmFile) throws Exception {
        return appendImportedCapture(source, route, policy, recordId, pcmFile, 0L);
    }
    public boolean appendImportedCapture(String source, String route, String policy, String recordId, File pcmFile, long capturedAt) throws Exception {
        synchronized (captureLock) {
            if (captureContext != null || importingCapture) return false;
            importingCapture = true;
        }
        try {
            boolean complete;
            synchronized (audioWriteIoLock) {
                if (audioSpoolClosed.get()) throw new IllegalStateException("audio repository is closed");
                // Derived task IDs use parentCaptureId:taskHash; colon is normalized for Windows filenames.
                String durableId = recordId;
                int separator = recordId == null ? -1 : recordId.indexOf(':');
                if (separator > 0) {
                    String parent = recordId.substring(0, separator);
                    String child = recordId.substring(separator + 1);
                    if (!parent.matches("[A-Za-z0-9_-]{1,100}") || !child.matches("[A-Za-z0-9_-]{1,100}"))
                        throw new IllegalArgumentException("invalid derived capture id");
                    java.security.MessageDigest hash = java.security.MessageDigest.getInstance("SHA-256");
                    StringBuilder suffix = new StringBuilder();
                    for (byte value : hash.digest(recordId.getBytes(StandardCharsets.UTF_8))) suffix.append(String.format(java.util.Locale.US, "%02x", value & 255));
                    durableId = "derived-" + suffix;
                    audioSpool.bindDerivedEndpoint(durableId, parent);
                } else audioSpool.bindCaptureEndpoint(durableId, "");
                complete = audioSpool.importCapture(normalizedSourceKind(source), clean(route), policy, durableId, pcmFile, capturedAt,
                        com.rabi.link.recording.EventSplitSettings.load(context));
            }
            if (complete) requestAudioStreamDrain();
            return complete;
        } finally { synchronized (captureLock) { importingCapture = false; } }
    }

    public JSONArray listCaptureRecords(int limit) {
        return com.rabi.link.recording.RabiAudioRecordRepository.listCaptureRecords(context, limit);
    }

    public File exportCaptureWave(String captureId) throws Exception {
        return com.rabi.link.recording.RabiAudioRecordRepository.exportCaptureWave(context, captureId);
    }

    public RabiGlassPcBackend(android.content.Context context, Listener listener) {
        replySyncExecutor.setRemoveOnCancelPolicy(true);
        eventAsr = new RabiEventAsrUploader(context, () -> {
            synchronized (RabiGlassPcBackend.this) {
                return new com.rabi.link.RabiLinkRelayConfig(baseUrl, token, true);
            }
        });
        eventAsr.setRequestListener(listener::onRecordingAsrRequest);
        eventAsr.setTranscriptListener(listener::onFinalRecordingTranscript);
        this.context = context.getApplicationContext();
        this.phoneFiles = new com.rabi.link.RabiPhoneFileConnection(this.context);
        this.phoneLocation = com.rabi.link.RabiPhoneFileConnection.location(this.context);
        this.phoneScreen = com.rabi.link.RabiPhoneFileConnection.screen(this.context);
        this.eventSplitter = new com.rabi.link.recording.AudioEventSplitter(() -> com.rabi.link.recording.EventSplitSettings.load(this.context));
        this.preferences = this.context.getSharedPreferences("rabi_glass_phone_backend", android.content.Context.MODE_PRIVATE);
        this.listener = listener;
        this.settings = RabiConversationSettings.load(this.context);
        this.replyQueueDirectory = new File(this.context.getFilesDir(), "rabi-conversation/reply-queue");
        this.replyQueueDirectory.mkdirs();
        this.mediaQueueDirectory = new File(this.context.getFilesDir(), "rabi-conversation/media-queue");
        this.mediaQueueDirectory.mkdirs();
        this.controlQueueDirectory = new File(this.context.getFilesDir(), "rabi-conversation/control-queue");
        this.controlQueueDirectory.mkdirs();
        this.diagnosticQueueDirectory = new File(this.context.getFilesDir(), "rabi-conversation/diagnostic-queue");
        this.diagnosticQueueDirectory.mkdirs();
        this.receiptQueueDirectory = new File(this.context.getFilesDir(), "rabi-conversation/receipt-queue");
        this.receiptQueueDirectory.mkdirs();
        try {
            this.audioSpool = new RabiDurableAudioSpool(
                    new File(this.context.getFilesDir(), "rabi-conversation/audio-spool"),
                    audioPolicy(this.settings), true);
            this.audioSpool.retireUnscopedUploads();
        } catch (Throwable error) {
            throw new IllegalStateException("无法恢复手机本地录音队列", error);
        }
        recoverReliableQueueDirectories();
    }

    private void recoverReliableQueueDirectories() {
        for (File directory : new File[]{replyQueueDirectory, mediaQueueDirectory, controlQueueDirectory,
                diagnosticQueueDirectory, receiptQueueDirectory}) {
            RabiReliableQueueFiles.cleanupTemporaryFiles(directory);
        }
        for (File binary : RabiReliableQueueFiles.list(mediaQueueDirectory, ".bin")) {
            File metadata = new File(mediaQueueDirectory, binary.getName().replace(".bin", ".json"));
            if (!metadata.exists()) quarantineQueueItem(mediaQueueDirectory, "媒体", "orphan_binary", binary);
        }
    }

    private JSONObject readQueueJson(File queueDirectory, String label, File metadata, File... related) {
        try {
            return new JSONObject(new String(RabiReliableQueueFiles.read(metadata), StandardCharsets.UTF_8));
        } catch (Throwable error) {
            File[] evidence = new File[related.length + 1];
            evidence[0] = metadata;
            System.arraycopy(related, 0, evidence, 1, related.length);
            quarantineQueueItem(queueDirectory, label, "invalid_json_" + error.getClass().getSimpleName(), evidence);
            return null;
        }
    }

    private boolean quarantineQueueItem(File queueDirectory, String label, String reason, File... evidence) {
        try {
            RabiReliableQueueFiles.quarantine(queueDirectory, reason, evidence);
            listener.onError(label + "可靠队列发现损坏项目，已隔离并继续处理后续项目");
            return true;
        } catch (Throwable error) {
            listener.onError(label + "可靠队列损坏且无法隔离 · " + shortError(error));
            return false;
        }
    }

    public synchronized void configure(String baseUrl, String token, String deviceId) {
        String nextDeviceId = clean(deviceId).isEmpty() ? "rabi-glass" : clean(deviceId);
        boolean connectionChanged = !this.baseUrl.equals(trimSlash(baseUrl)) || !this.token.equals(clean(token)) || !this.deviceId.equals(nextDeviceId);
        if (connectionChanged) {
            replySourceGeneration++;
        }
        if (!this.baseUrl.equals(trimSlash(baseUrl)) || !this.token.equals(clean(token))) {
            endpointGeneration++;
            audioCapabilityCache.invalidate();
            audioStreamKeepaliveUnsupported = false;
        }
        this.baseUrl = trimSlash(baseUrl);
        this.token = clean(token);
        this.deviceId = nextDeviceId;
        String cursorOwnerKey = "cursorOwner:" + nextDeviceId;
        if (configured() && preferences.contains("cursor:" + nextDeviceId) && !preferences.contains(cursorOwnerKey)) {
            preferences.edit().putString(cursorOwnerKey, replyScope()).apply();
        }
        audioSpool.setEndpointIdentity(endpointIdentity());
        audioSpool.setAsrEndpointIdentity(asrEndpointIdentity());
        HttpURLConnection current = eventConnection;
        if (running && current != null && connectionChanged) {
            eventReconnectRequested.set(true);
            current.disconnect();
        }
        if (running) {
            ensureEventLoop();
            scheduleReplySync(0);
        }
    }

    public boolean configured() {
        return !baseUrl.isEmpty() && !token.isEmpty();
    }

    public void reloadSettings() {
        settings = RabiConversationSettings.load(context);
        audioSpool.updatePolicy(audioPolicy(settings));
    }

    static RabiDurableAudioSpool.Policy audioPolicy(RabiConversationSettings settings) {
        long mib = 1024L * 1024L;
        return new RabiDurableAudioSpool.Policy(
                160L * 1024L,
                5_000L,
                Long.MAX_VALUE,
                settings.audioReserveFreeMb * mib,
                settings.audioRetentionHours * 60L * 60L * 1000L);
    }

    public void start() {
        if (running) return;
        running = true;
        audioStreamExecutor.scheduleWithFixedDelay(() -> {
            try {
                if (!running || !processingEnabled || !networkWakeGate.isAvailable()) return;
                com.rabi.link.recording.AllDayRecordingSettings s = com.rabi.link.recording.AllDayRecordingSettings.load(context);
                if (s.running && s.isAssistantAudioTranscription()) eventAsr.keepAlive();
            } catch (Exception ignored) { /* Transient failures are retried on the next tick. */ }
        }, 0, 25, TimeUnit.SECONDS);
        requestDrain(0);
        requestAudioStreamDrain();
        ensureEventLoop();
        scheduleReplySync(0);
    }

    public void stop() {
        running = false;
        replySyncExecutor.shutdownNow();
        replyAudioExecutor.shutdownNow();
        phoneFiles.close();
        phoneLocation.close();
        phoneScreen.close();
        audioWriteQueue.closeAdmission();
        networkWakeGate.close();
        cancelAudioStreamKeepalive();
        HttpURLConnection current = eventConnection;
        if (current != null) current.disconnect();
        enqueueAudioControl(this::stopActiveAudioStream);
        CountDownLatch audioWritesClosed = new CountDownLatch(1);
        try {
            audioWriteExecutor.execute(() -> {
                try {
                    closeAudioSpoolDurably();
                } finally {
                    audioWritesClosed.countDown();
                }
            });
            if (!awaitDrainOrTakeOver(audioWritesClosed, timeoutSetting("android.audio.drain",10000), TimeUnit.MILLISECONDS, this::closeAudioSpoolDurably)) {
                listener.onStatus("录音关闭等待超过 10 秒 · 已转为同步落盘，完成前不会丢弃队列");
            }
        } catch (Throwable error) {
            closeAudioSpoolDurably();
        }
        audioWriteExecutor.shutdownNow();
        eventAsr.close();
        uploadExecutor.shutdownNow();
        eventExecutor.shutdownNow();
        audioStreamExecutor.shutdown();
    }

    public void streamPcmFromSource(byte[] pcm, String sourceDeviceKind) {
        byte[] copy = pcm == null ? new byte[0] : pcm.clone();
        if (copy.length == 0) return;
        synchronized (captureLock) {
        String source = normalizedSourceKind(sourceDeviceKind);
        CaptureContext capture = captureContext;
        if (capture == null || !capture.source.equals(source)) return;
        String route = capture.route;
        if (!running || !audioWriteQueue.isAccepting()) {
            audioSpool.recordGap("capture_after_backend_stop", copy.length, source, route);
            return;
        }
        if (!audioWriteQueue.offer(copy, source, route, capture.id, capture.policy,
                Math.max(1L, System.currentTimeMillis() - copy.length * 1000L / 32000L))) {
            if (!audioStorageFailureReported) {
                audioStorageFailureReported = true;
                listener.onError("录音落盘队列已满 · 已记录背压缺口，采集已暂停");
            }
            blockCapture("capture_backpressure");
            if (!audioWriteQueue.isAccepting()) {
                flushAudioBackpressureGaps();
                return;
            }
        }
        requestAudioWriteDrain();
        }
    }

    public void onNetworkAvailable() {
        audioCapabilityCache.invalidate();
        networkWakeGate.setAvailable(true);
        requestDrain(0);
        scheduleAudioStreamRecovery(0);
        scheduleReplySync(0);
    }

    public void onNetworkUnavailable() {
        networkWakeGate.setAvailable(false);
        eventAsr.offline();
        audioStreamRecoveryGeneration.incrementAndGet();
        cancelAudioStreamKeepalive();
        HttpURLConnection current = eventConnection;
        if (current != null) current.disconnect();
        enqueueAudioControl(() -> {
            audioStreamRetryWaiting = true;
            listener.onStatus("网络已断开 · 当前待确认 PCM 将在联网后自动续传");
        });
    }

    public void pauseCaptureTransport() {
        enqueueAudioBoundary("capture_paused", () -> enqueueAudioControl(this::stopActiveAudioStream));
    }

    public void recordAudioGap(String reason, long estimatedBytes, String sourceDeviceKind) {
        String source = normalizedSourceKind(sourceDeviceKind);
        String route = routeProfileId();
        if (!audioWriteQueue.isAccepting()) {
            audioSpool.boundary(reason);
            audioSpool.recordGap(reason, estimatedBytes, source, route);
            return;
        }
        enqueueAudioWriteControl(() -> {
            finishBufferedAudioEvent();
            audioSpool.boundary(reason);
            audioSpool.recordGap(reason, estimatedBytes, source, route);
        });
    }

    private void requestAudioWriteDrain() {
        if (audioWriteExecutor.isShutdown() || !audioWriteDrainActive.compareAndSet(false, true)) return;
        try {
            audioWriteExecutor.execute(() -> {
                try {
                    drainAudioWritesNow();
                    flushAudioBackpressureGaps();
                } finally {
                    audioWriteDrainActive.set(false);
                    if (audioWriteQueue.hasWork()) requestAudioWriteDrain();
                }
            });
        } catch (RejectedExecutionException ignored) {
            audioWriteDrainActive.set(false);
        }
    }

    private void drainAudioWritesNow() {
        synchronized (audioWriteIoLock) {
            RabiBoundedAudioWriteQueue.Entry item;
            while ((item = audioWriteQueue.poll()) != null) {
                if (bufferedAudioOwner != null && !audioEventOwner(bufferedAudioOwner).equals(audioEventOwner(item))) {
                    finishBufferedAudioEvent();
                }
                bufferedAudioOwner = item;
                long referenceTime = audioSampleClock.accept(item.capturedAt, item.pcm.length);
                java.util.List<com.rabi.link.recording.AudioEventSplitter.Part> parts =
                        eventSplitter.accept(audioEventOwner(item), item.pcm);
                openSegmentCapture = eventSplitter.isSegmentOpen() ? item.captureId : null;
                persistAudioEvents(parts, item, referenceTime);
            }
        }
    }

    private static String audioEventOwner(RabiBoundedAudioWriteQueue.Entry item) {
        return item.captureId + "/" + item.source + "/" + item.route + "/" + item.processingPolicy;
    }

    private void persistAudioEvents(java.util.List<com.rabi.link.recording.AudioEventSplitter.Part> parts,
                                    RabiBoundedAudioWriteQueue.Entry owner, long referenceTime) {
        for (com.rabi.link.recording.AudioEventSplitter.Part part : parts) {
            RabiDurableAudioSpool.AppendResult written = audioSpool.appendCompleteEvent(part.pcm, owner.source, owner.route,
                    owner.captureId, owner.processingPolicy, referenceTime + part.offset * 1000L / 32000L,
                    "received", part.eventId);
            if (!written.accepted) {
                blockCapture(written.failure);
                if (!audioStorageFailureReported) {
                    audioStorageFailureReported = true;
                    listener.onError("手机录音未能落盘 · 已留下缺口记录，请检查存储水位");
                }
                continue;
            }
            audioStorageFailureReported = false;
            com.rabi.link.recording.RecordingArchiveSession session = archiveSession;
            if (session != null) session.kick();
            requestAudioStreamDrain();
        }
    }

    private void finishBufferedAudioEvent() {
        synchronized (audioWriteIoLock) {
            java.util.List<com.rabi.link.recording.AudioEventSplitter.Part> parts = eventSplitter.finish();
            openSegmentCapture = null;
            if (bufferedAudioOwner != null) {
                persistAudioEvents(parts, bufferedAudioOwner, audioSampleClock.endTime());
            }
            bufferedAudioOwner = null;
            audioSampleClock.reset();
        }
    }

    private void flushAudioBackpressureGaps() {
        synchronized (audioWriteIoLock) {
            List<RabiBoundedAudioWriteQueue.Gap> gaps = audioWriteQueue.takeRejected();
            if (gaps.isEmpty()) return;
            finishBufferedAudioEvent();
            audioSpool.boundary("capture_backpressure");
            for (RabiBoundedAudioWriteQueue.Gap gap : gaps) {
                String reason = audioWriteQueue.isAccepting() ? "capture_backpressure" : "capture_after_backend_stop";
                audioSpool.recordGap(reason, gap.bytes, gap.source, gap.route);
            }
        }
    }

    private void closeAudioSpoolDurably() {
        synchronized (audioWriteIoLock) {
            if (audioSpoolClosed.compareAndSet(false, true)) {
                closeAudioWriter(this::drainAudioWritesNow, this::finishBufferedAudioEvent,
                        this::flushAudioBackpressureGaps, audioSpool::close);
            }
        }
    }

    /** The shutdown path must use the same acoustic writer as live capture, never a raw PCM drain. */
    static void closeAudioWriter(Runnable drain, Runnable finish, Runnable gaps, Runnable close) {
        drain.run();
        finish.run();
        gaps.run();
        close.run();
    }

    static boolean awaitDrainOrTakeOver(CountDownLatch completed, long timeout, TimeUnit unit,
                                         Runnable synchronousTakeover) {
        boolean interrupted = false;
        try {
            if (completed.await(timeout, unit)) return true;
        } catch (InterruptedException error) {
            interrupted = true;
        }
        synchronousTakeover.run();
        if (interrupted) Thread.currentThread().interrupt();
        return false;
    }

    private void enqueueAudioBoundary(String reason) {
        enqueueAudioBoundary(reason, null);
    }

    private void enqueueAudioBoundary(String reason, Runnable afterBoundary) {
        enqueueAudioWriteControl(() -> {
            finishBufferedAudioEvent();
            audioSpool.boundary(reason);
            if (afterBoundary != null) afterBoundary.run();
        });
    }

    private void enqueueAudioWriteControl(Runnable control) {
        if (audioWriteExecutor.isShutdown()) return;
        try {
            audioWriteExecutor.execute(() -> {
                drainAudioWritesNow();
                flushAudioBackpressureGaps();
                control.run();
            });
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void enqueueAudioControl(Runnable command) {
        if (audioStreamExecutor.isShutdown()) return;
        try {
            audioStreamExecutor.execute(command);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void requestAudioStreamDrain() {
        if (audioStreamExecutor.isShutdown()) return;
        audioStreamDrainGate.request(audioStreamExecutor, this::drainAudioStream);
    }

    private void drainAudioStream() {
        // Lack of setup is a deferred processing state, never a recording failure.
        if (!processingEnabled || !configured()) return;
        if (!networkWakeGate.isAvailable()) {
            audioStreamRetryWaiting = true;
            return;
        }
        try {
            android.content.SharedPreferences asrPrefs = context.getSharedPreferences("rabi_asr_enrollment", android.content.Context.MODE_PRIVATE);
            long requested = asrPrefs.getLong("requestedAt", 0);
            if (requested > asrPrefs.getLong("completedAt", 0) && asrEndpointIdentity().equals(asrPrefs.getString("scope", ""))) {
                String active;
                synchronized (captureLock) { active = captureEnding || importingCapture ? null : captureContext == null ? "" : captureContext.id; }
                boolean enrolled = active != null && audioSpool.enrollLocalEventsForAsr(requested, asrEndpointIdentity(), active);
                if (enrolled) {
                    if (!asrPrefs.edit().putLong("completedAt", requested).commit()) throw new IllegalStateException("Cannot persist ASR enrollment");
                } else audioStreamExecutor.schedule(this::requestAudioStreamDrain, 1, TimeUnit.SECONDS);
            }
            audioStreamRetryWaiting = false;
            while (true) {
                if (!processingEnabled || !configured()) return;
                boolean transcriptionOnly = "transcribe".equals(com.rabi.link.recording.AllDayRecordingSettings.load(context).processingPolicy);
                RabiDurableAudioSpool.Segment head = transcriptionOnly ? audioSpool.nextTranscriptionUpload() : audioSpool.nextUpload();
                if (head == null) return;
                String source = head.source;
                String route = head.routeProfileId;
                if (source.isEmpty()) return;
                synchronized (this) {
                    activeExpectedEndpointIdentity = audioSpool.captureEndpointIdentity(head.captureId);
                    if (!activeExpectedEndpointIdentity.isEmpty() && !activeExpectedEndpointIdentity.equals(activeExpectedEndpointIdentity.startsWith("asr:") ? asrEndpointIdentity() : endpointIdentity())) return;
                    activeExpectedWorkerId = activeExpectedEndpointIdentity.isEmpty() ? "" : targetWorkerId;
                }
                String policy = head.processingPolicy;
                String captureId = head.captureId;
                if ("transcribe".equals(policy) && audioSpool.isArchiveAuthorizedCapture(captureId) && !captureId.startsWith("call_")) {
                    com.rabi.link.recording.RecordingArchiveSession session = archiveSession;
                    if (session != null) session.kick();
                    return; // Archive owns this capture; never feed it through legacy ASR/ACK.
                }
                if ("transcribe".equals(policy) && !head.eventId.isEmpty()) {
                    final long processingGeneration = endpointGeneration;
                    if (!eventAsr.process(audioSpool, head, () -> processingEnabled && processingGeneration == endpointGeneration)) return;
                    if (captureId.startsWith("call_") && archiveSession != null) archiveSession.kick();
                    audioStreamChunkFailures = 0;
                    continue;
                }
                if (!captureId.isEmpty() && !supportsCaptureProcessing(policy)) {
                    listener.onStatus("录音已保存 · 电脑尚未确认目标围栏/处理策略能力，处理已挂起");
                    return;
                }
                ensureAudioStream(source, route, policy, captureId);
                flushAudioStreamChunk();
            }
        } catch (Throwable error) {
            handleAudioStreamFailure(error);
        }
    }

    private void handleAudioStreamFailure(Throwable error) {
        audioStreamChunkFailures += 1;
        audioStreamRetryWaiting = true;
        if (audioStreamChunkFailures >= 3) resetAudioStreamTransportForRetry();
        listener.onError("音频流中断 · " + shortError(error));
        if (networkWakeGate.isAvailable()) scheduleAudioStreamRecovery(audioStreamRetryDelayMs(audioStreamChunkFailures));
    }

    private void scheduleAudioStreamRecovery(long delayMs) {
        if (audioStreamExecutor.isShutdown()) return;
        long generation = audioStreamRecoveryGeneration.incrementAndGet();
        try {
            audioStreamExecutor.schedule(() -> {
                if (generation != audioStreamRecoveryGeneration.get() || !networkWakeGate.isAvailable()) return;
                if (generation != audioStreamRecoveryGeneration.get()
                        || audioSpool.nextUpload() == null) return;
                audioStreamDrainGate.request(audioStreamExecutor, this::drainAudioStream);
            }, Math.max(0, delayMs), TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private static long audioStreamRetryDelayMs(int failures) {
        if (failures <= 1) return 1_000L;
        if (failures == 2) return 2_000L;
        if (failures == 3) return 5_000L;
        if (failures == 4) return 10_000L;
        return 30_000L;
    }

    private String activeAudioProcessingPolicy = "agent";
    private String activeAudioCaptureId = "";
    private volatile long activeAudioEndpointGeneration = -1L;
    private boolean supportsCaptureProcessing(String policy) {
        Boolean cached = audioCapabilityCache.get(policy);
        if (cached != null) return cached;
        long revision = audioCapabilityCache.revision();
        boolean agent = false, transcribe = false;
        try {
            JSONObject response = jsonRequest("GET", "/api/rabilink/speech/v1/capabilities", null, null, 10000);
            JSONObject capability = response.optJSONObject("rabilinkAudioStream");
            if (capability == null && response.optJSONObject("data") != null) capability = response.getJSONObject("data").optJSONObject("rabilinkAudioStream");
            agent = capability != null && capability.optBoolean("expectedWorkerFencing");
            if (agent && capability.optBoolean("processingPolicyFrozen")) {
                JSONArray policies = capability.optJSONArray("processingPolicies");
                if (policies != null) for (int i = 0; i < policies.length(); i++)
                    if ("transcribe".equals(policies.optString(i))) transcribe = true;
            }
        } catch (Exception ignored) { /* Failure is cached until an explicit retry/config/network event. */ }
        if (!audioCapabilityCache.store(revision, agent, transcribe)) return false;
        return Boolean.TRUE.equals(audioCapabilityCache.get(policy));
    }

    private void ensureAudioStream(String sourceDeviceKind, String routeProfileId, String processingPolicy, String captureId) throws Exception {
        if (!configured()) throw new IllegalStateException("RabiLink 尚未配置");
        String route = clean(routeProfileId);
        if (!activeAudioStreamId.isEmpty()
                && activeAudioStreamSource.equals(sourceDeviceKind)
                && activeAudioStreamRoute.equals(route) && activeAudioProcessingPolicy.equals(processingPolicy)
                && activeAudioCaptureId.equals(captureId) && activeAudioEndpointGeneration == endpointGeneration) return;
        if (!activeAudioStreamId.isEmpty()) {
            stopActiveAudioStream();
        }
        String suffix = SOURCE_GLASSES.equals(sourceDeviceKind) ? "glasses" : "phone";
        String streamId = captureStreamId(deviceId, suffix, route, processingPolicy, captureId);
        boolean glasses = SOURCE_GLASSES.equals(sourceDeviceKind);
        String deviceModel = glasses ? "" : clean(Build.MODEL);
        String deviceLabel = deviceLabel(deviceId, glasses, deviceModel);
        JSONObject body = new JSONObject()
                .put("stream_id", streamId)
                .put("name", deviceLabel)
                .put("device_kind", glasses ? "glasses" : "mobile")
                .put("device_model", deviceModel)
                .put("source_device_id", deviceId)
                .put("source_device_kind", sourceDeviceKind)
                .put("channel_type", "audio_stream")
                .put("proactivity_preference", settings.proactivityPreference.wireValue)
                .put("route_profile_id", route)
                .put("session_id", deviceId)
                .put("captureId", captureId)
                .put("processingPolicy", processingPolicy);
        JSONObject streamState = jsonRequest("POST", "/api/rabilink/speech/v1/audio-streams/rabilink/start",
                "application/json; charset=utf-8", body.toString().getBytes(StandardCharsets.UTF_8), 60000);
        if (!supportsDurableChunkProtocol(streamState)) {
            try {
                JSONObject stopBody = new JSONObject().put("stream_id", streamId);
                jsonRequest("POST", "/api/rabilink/speech/v1/audio-streams/rabilink/stop",
                        "application/json; charset=utf-8",
                        stopBody.toString().getBytes(StandardCharsets.UTF_8), 60000);
            } catch (Throwable ignored) { }
            throw new IllegalStateException("Rabi PC 音频服务版本过旧，未发送 PCM；请先更新支持持久 ACK v2 的 RabiSpeech");
        }
        synchronized (this) {
        requireCurrentResponseGeneration();
        activeAudioStreamId = streamId;
        activeAudioEndpointGeneration = endpointGeneration;
        activeAudioStreamSource = sourceDeviceKind;
        activeAudioStreamRoute = route;
        activeAudioProcessingPolicy = processingPolicy;
        activeAudioCaptureId = captureId;
        audioStreamSequence = resumeAudioStreamSequence(findAudioStreamSequence(streamState, streamId));
        String serverChunkId = findAudioStreamChunkId(streamState, streamId);
        long serverChunkBytes = findAudioStreamChunkBytes(streamState, streamId);
        String serverChecksum = findAudioStreamChecksum(streamState, streamId);
        if (!audioSpool.reconcileLastServerAck(audioStreamSequence, serverChunkId,
                serverChunkBytes, serverChecksum)) {
            RabiDurableAudioSpool.Segment head = audioSpool.nextUpload();
            if (head != null && head.serverSequence > 0L && head.serverSequence != audioStreamSequence + 1L) {
                audioSpool.resetHeadServerAssignment();
            }
        }
        audioStreamChunkFailures = 0;
        audioStreamRetryWaiting = false;
        audioStorageFailureReported = false;
        armAudioStreamKeepalive();
        listener.onStatus("手机音频流已接入 Rabi PC");
        }
    }

    static String deviceLabel(String stableDeviceId, boolean glasses, String deviceModel) {
        String value = clean(stableDeviceId);
        int split = value.lastIndexOf('-');
        String suffix = split >= 0 && split + 1 < value.length() ? value.substring(split + 1) : value;
        if (suffix.length() > 6) suffix = suffix.substring(suffix.length() - 6);
        String base = glasses ? "Rabi Glass" : "Rabi Android";
        String model = clean(deviceModel);
        if (!model.isEmpty()) base += " · " + model;
        return suffix.isEmpty() ? base : base + " · " + suffix;
    }

    static boolean supportsDurableChunkProtocol(JSONObject streamState) {
        JSONObject protocol = streamState == null ? null : streamState.optJSONObject("rabilink_chunk_protocol");
        return protocol != null
                && protocol.optInt("version", 0) >= 2
                && protocol.optBoolean("durable_ack_tuple", false)
                && protocol.optBoolean("cross_process_claim", false)
                && "retain_without_ack".equals(protocol.optString("ambiguous_replay_policy", ""));
    }

    private static long findAudioStreamSequence(JSONObject streamState, String streamId) {
        JSONArray clients = streamState == null ? null : streamState.optJSONArray("clients");
        for (int index = 0; clients != null && index < clients.length(); index++) {
            JSONObject client = clients.optJSONObject(index);
            if (client != null && clean(streamId).equals(clean(client.optString("id", "")))) {
                return client.optLong("last_sequence", 0L);
            }
        }
        return 0L;
    }

    private static String findAudioStreamChecksum(JSONObject streamState, String streamId) {
        JSONArray clients = streamState == null ? null : streamState.optJSONArray("clients");
        for (int index = 0; clients != null && index < clients.length(); index++) {
            JSONObject client = clients.optJSONObject(index);
            if (client != null && clean(streamId).equals(clean(client.optString("id", "")))) {
                return client.optString("last_chunk_sha256", "");
            }
        }
        return "";
    }

    private static String findAudioStreamChunkId(JSONObject streamState, String streamId) {
        JSONArray clients = streamState == null ? null : streamState.optJSONArray("clients");
        for (int index = 0; clients != null && index < clients.length(); index++) {
            JSONObject client = clients.optJSONObject(index);
            if (client != null && clean(streamId).equals(clean(client.optString("id", "")))) {
                return client.optString("last_chunk_id", "");
            }
        }
        return "";
    }

    private static long findAudioStreamChunkBytes(JSONObject streamState, String streamId) {
        JSONArray clients = streamState == null ? null : streamState.optJSONArray("clients");
        for (int index = 0; clients != null && index < clients.length(); index++) {
            JSONObject client = clients.optJSONObject(index);
            if (client != null && clean(streamId).equals(clean(client.optString("id", "")))) {
                return client.optLong("last_chunk_bytes", -1L);
            }
        }
        return -1L;
    }

    static long resumeAudioStreamSequence(long serverSequence) {
        return Math.max(0L, serverSequence);
    }

    static long nextPendingAudioSequence(long serverSequence, boolean hasPending) {
        return hasPending ? resumeAudioStreamSequence(serverSequence) + 1L : 0L;
    }

    private void flushAudioStreamChunk() throws Exception {
        if (activeAudioStreamId.isEmpty()) return;
        RabiDurableAudioSpool.Segment pending = audioSpool.nextUpload(activeAudioStreamSource, activeAudioStreamRoute);
        if (pending == null || !processingEnabled) return;
        if (!pending.processingPolicy.equals(activeAudioProcessingPolicy) || !pending.captureId.equals(activeAudioCaptureId))
            throw new IllegalStateException("audio stream capture identity mismatch");
        long serverSequence = pending.serverSequence;
        if (serverSequence <= 0L) {
            serverSequence = audioStreamSequence + 1L;
            pending = audioSpool.assignServerSequence(pending, serverSequence);
        }
        String path = "/api/rabilink/speech/v1/audio-streams/rabilink/chunk?streamId="
                + encode(activeAudioStreamId) + "&sequence=" + serverSequence
                + "&chunkId=" + encode(pending.id);
        byte[] pcm;
        try {
            pcm = audioSpool.readPcm(pending);
        } catch (RabiDurableAudioSpool.PoisonedSegmentException poisoned) {
            if (!poisoned.isolated) throw poisoned;
            listener.onError("录音分片校验失败 · 已隔离并记录缺口，后续分片继续补传");
            return;
        }
        try {
            JSONObject acknowledgement = new JSONObject(new String(
                    request("POST", path, "application/octet-stream", pcm, 60000), StandardCharsets.UTF_8));
            if (!acknowledgement.optBoolean("ok", false)
                    || acknowledgement.optLong("accepted_bytes", -1L) != pending.bytes
                    || acknowledgement.optLong("sequence", -1L) != serverSequence
                    || !pending.id.equals(acknowledgement.optString("chunk_id", ""))
                    || !pending.sha256.equalsIgnoreCase(acknowledgement.optString("sha256", ""))) {
                throw new IllegalStateException("Rabi PC 未返回完整录音分片确认");
            }
            synchronized (this) {
                requireCurrentResponseGeneration();
                audioSpool.acknowledge(pending.id, serverSequence, pending.bytes, pending.sha256);
            }
        } catch (Throwable error) {
            audioSpool.markUploadFailure(pending, error);
            throw error;
        }
        audioStreamSequence = serverSequence;
        audioStreamChunkFailures = 0;
        audioStreamRetryWaiting = false;
        armAudioStreamKeepalive();
    }

    static long audioStreamKeepaliveDelayMs() {
        return 5_000L;
    }

    private synchronized void armAudioStreamKeepalive() {
        cancelAudioStreamKeepaliveLocked();
        if (audioStreamExecutor.isShutdown() || activeAudioStreamId.isEmpty()
                || audioStreamKeepaliveUnsupported || !networkWakeGate.isAvailable()) return;
        try {
            audioStreamKeepaliveFuture = audioStreamExecutor.schedule(
                    () -> enqueueAudioControl(this::sendAudioStreamKeepalive),
                    audioStreamKeepaliveDelayMs(),
                    TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void sendAudioStreamKeepalive() {
        if (activeAudioStreamId.isEmpty() || !networkWakeGate.isAvailable()) return;
        String streamId = activeAudioStreamId;
        try {
            request("POST",
                    "/api/rabilink/speech/v1/audio-streams/rabilink/keepalive?streamId=" + encode(streamId),
                    "application/octet-stream", new byte[0], 60_000);
            audioStreamChunkFailures = 0;
            audioStreamRetryWaiting = false;
            if (streamId.equals(activeAudioStreamId)) armAudioStreamKeepalive();
        } catch (Throwable error) {
            if (shouldDisableAudioStreamKeepalive(error)) {
                audioStreamKeepaliveUnsupported = true;
                cancelAudioStreamKeepalive();
                listener.onStatus("当前 Relay 版本不支持音频保活，继续按 PCM 事件自动恢复");
                return;
            }
            handleAudioStreamFailure(error);
        }
    }

    static boolean shouldDisableAudioStreamKeepalive(Throwable error) {
        return clean(error == null ? "" : error.getMessage()).startsWith("Relay HTTP 404:");
    }

    private synchronized void cancelAudioStreamKeepalive() {
        cancelAudioStreamKeepaliveLocked();
    }

    private void cancelAudioStreamKeepaliveLocked() {
        ScheduledFuture<?> current = audioStreamKeepaliveFuture;
        audioStreamKeepaliveFuture = null;
        if (current != null) current.cancel(false);
    }

    private void stopActiveAudioStream() {
        cancelAudioStreamKeepalive();
        if (activeAudioStreamId.isEmpty()) {
            resetAudioStream();
            return;
        }
        String streamId = activeAudioStreamId;
        if (activeAudioEndpointGeneration != endpointGeneration) { resetAudioStream(); return; }
        try {
            JSONObject body = new JSONObject().put("stream_id", streamId);
            jsonRequest("POST", "/api/rabilink/speech/v1/audio-streams/rabilink/stop",
                    "application/json; charset=utf-8", body.toString().getBytes(StandardCharsets.UTF_8), 60000);
        } catch (Throwable ignored) {
        } finally {
            resetAudioStream();
        }
    }

    private void resetAudioStream() {
        cancelAudioStreamKeepalive();
        activeAudioStreamId = "";
        activeAudioStreamSource = "";
        activeAudioStreamRoute = "";
        audioStreamSequence = 0;
        audioStreamChunkFailures = 0;
        audioStreamRetryWaiting = false;
        audioStorageFailureReported = false;
        audioStreamRecoveryGeneration.incrementAndGet();
    }

    private void resetAudioStreamTransportForRetry() {
        cancelAudioStreamKeepalive();
        activeAudioStreamId = "";
        activeAudioStreamSource = "";
        activeAudioStreamRoute = "";
        audioStreamSequence = 0;
    }

    static String captureStreamId(String deviceId, String source, String route, String policy, String captureId) {
        if (clean(captureId).isEmpty()) return safeStreamId(deviceId + "-" + source + "-" + routeKey(route) + "-audio");
        try {
            // Length-prefixed tuple avoids delimiter ambiguity; full digest survives the server's 100-character limit.
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            for (String part : new String[]{deviceId, source, route, policy, captureId}) {
                byte[] bytes = clean(part).getBytes(StandardCharsets.UTF_8);
                digest.update(java.nio.ByteBuffer.allocate(4).putInt(bytes.length).array());
                digest.update(bytes);
            }
            StringBuilder id = new StringBuilder("capture-audio-");
            for (byte value : digest.digest()) id.append(String.format(java.util.Locale.US, "%02x", value & 255));
            return id.toString();
        } catch (Exception error) { throw new IllegalStateException("cannot derive audio stream identity", error); }
    }

    private static String safeStreamId(String value) {
        String normalized = clean(value).replaceAll("[^A-Za-z0-9._-]", "-");
        return normalized.length() > 100 ? normalized.substring(0, 100) : normalized;
    }

    public void retryFailedItems() {
        audioCapabilityCache.invalidate();
        requestAudioStreamDrain();
        File[] deferred = RabiReliableQueueFiles.list(replyQueueDirectory, ".json");
        for (File file : deferred) try {
            JSONObject item = readQueueJson(replyQueueDirectory, "延迟回复", file);
            if (item == null) continue;
            persistDeferredReply(item, item.optInt("failures", 3), 0);
        } catch (Throwable ignored) { }
        listener.onStatus("已重新启用失败项重试"); requestDrain(0);
        scheduleReplySync(0);
    }

    public void retryMessage(String clientMessageId, String routeProfileId) {
        String messageId = clean(clientMessageId);
        String routeId = clean(routeProfileId);
        if (messageId.isEmpty() || routeId.isEmpty()) return;
        uploadExecutor.execute(() -> {
            if (!networkWakeGate.isAvailable() || !configured()) {
                listener.onDeliveryState(messageId, routeId, "failed", "连接尚未恢复，消息保留在手机，联网后会自动重试");
                return;
            }
            drainControlQueue(messageId, routeId);
            drainMediaQueue(messageId, routeId);
        });
    }

    private void drainQueues() {
        drainControlQueue();
        drainMediaQueue();
        drainDeferredReplies();
        drainReceiptQueue();
        drainDiagnostics();
    }

    private synchronized void requestDrain(long delayMs) {
        if (!running || drainScheduled) return;
        drainScheduled = true;
        uploadExecutor.schedule(() -> {
            synchronized (RabiGlassPcBackend.this) { drainScheduled = false; }
            if (!networkWakeGate.isAvailable()) return;
            drainQueues();
            if (networkWakeGate.isAvailable() && hasPendingQueueItems()) requestDrain(5000);
        }, Math.max(0, delayMs), TimeUnit.MILLISECONDS);
    }

    private boolean hasPendingQueueItems() {
        return hasPendingReplyItems(replyQueueDirectory, "延迟回复")
                || hasFiles(mediaQueueDirectory, ".json")
                || hasFiles(controlQueueDirectory, ".json")
                || hasPendingReplyItems(receiptQueueDirectory, "移动端播放回执")
                || hasFiles(diagnosticQueueDirectory, ".json");
    }

    private boolean hasPendingReplyItems(File directory, String label) {
        for (File file : RabiReliableQueueFiles.list(directory, ".json")) {
            JSONObject item = readQueueJson(directory, label, file);
            if (item != null && replyBelongsHere(item)) return true;
        }
        return false;
    }

    private static boolean hasFiles(File directory, String suffix) {
        return RabiReliableQueueFiles.list(directory, suffix).length > 0;
    }

    public synchronized void queueDiagnostic(String event, String level, String state) {
        try {
            long now = System.currentTimeMillis();
            String safeEvent = clean(event).replaceAll("[^a-zA-Z0-9._:-]", "_");
            String safeState = clean(state).replaceAll("https?://\\S+|rbl_[0-9A-Za-z_-]+", "[redacted]");
            String diagnosticKey = safeEvent + "\n" + level + "\n" + safeState;
            if (diagnosticKey.equals(lastDiagnosticKey) && now - lastDiagnosticAt < 60_000L) return;
            lastDiagnosticKey = diagnosticKey;
            lastDiagnosticAt = now;
            JSONObject value = new JSONObject().put("id", "mobile-" + now + "-" + UUID.randomUUID())
                    .put("time", new java.util.Date(now).toInstant().toString())
                    .put("event", safeEvent.substring(0, Math.min(80, safeEvent.length())))
                    .put("level", "error".equals(level) ? "error" : "info")
                    .put("message", safeState.substring(0, Math.min(160, safeState.length())));
            File file = new File(diagnosticQueueDirectory, String.format(java.util.Locale.US, "%013d-%s.json", now, UUID.randomUUID()));
            RabiReliableQueueFiles.writeAtomically(file, value.toString().getBytes(StandardCharsets.UTF_8));
            pruneFiles(diagnosticQueueDirectory, ".json", 500, 7L * 24L * 60L * 60L * 1000L);
            requestDrain(0);
        } catch (Throwable ignored) { }
    }

    private void drainDiagnostics() {
        if (!configured()) return;
        File[] pending = RabiReliableQueueFiles.list(diagnosticQueueDirectory, ".json");
        if (pending.length == 0) return;
        JSONArray logs = new JSONArray(); List<File> batch = new ArrayList<>();
        for (int index = 0; index < Math.min(20, pending.length); index++) {
            JSONObject item = readQueueJson(diagnosticQueueDirectory, "诊断", pending[index]);
            if (item == null) continue;
            logs.put(item);
            batch.add(pending[index]);
        }
        if (logs.length() == 0) return;
        try {
            JSONObject body = new JSONObject().put("deviceId", deviceId).put("deviceKind", deviceId.contains("glass") ? "glasses" : "phone")
                    .put("deviceName", deviceId.contains("glass") ? "Rabi Glass" : "Rabi 移动端")
                    .put("source", "rabi-mobile-endpoint").put("logs", logs);
            jsonRequest("POST", "/api/rabilink/devices/logs", "application/json; charset=utf-8", body.toString().getBytes(StandardCharsets.UTF_8), 20000);
            for (File file : batch) file.delete();
        } catch (Throwable ignored) { }
    }

    private static void pruneFiles(File directory, String suffix, int maximum, long maxAgeMs) {
        File[] files = directory.listFiles((parent, name) -> name.endsWith(suffix)); if (files == null) return;
        Arrays.sort(files, Comparator.comparing(File::getName)); long cutoff = System.currentTimeMillis() - maxAgeMs;
        int excess = Math.max(0, files.length - maximum);
        for (int index = 0; index < files.length; index++) if (index < excess || files[index].lastModified() < cutoff) files[index].delete();
    }

    public void requestConversationReview() {
        requestConversationReview(SOURCE_PHONE);
    }

    public void requestConversationReview(String sourceDeviceKind) {
        try {
            long now = System.currentTimeMillis();
            String origin = normalizedSourceKind(sourceDeviceKind);
            JSONObject body = new JSONObject()
                    .put("text", origin.equals("glasses")
                            ? "用户在眼镜连接会话模式单击触摸板，要求现在审阅会话记录。"
                            : "用户在手机持续会话中点击提示，要求现在审阅会话记录。")
                    .put("type", "rabilink.review_request")
                    .put("deliveryMode", "observe")
                    .put("reviewRequested", true)
                    .put("source", "rabilink-" + origin + "-review")
                    .put("sender", origin.equals("glasses") ? "Rokid Glass" : "RabiLink Phone")
                    .put("sourceDeviceId", deviceId)
                    .put("sourceDeviceName", origin.equals("glasses") ? "Rabi Glass" : "RabiLink Phone")
                    .put("sourceDeviceKind", origin)
                    .put("channelType", "control")
                    .put("proactivityPreference", settings.proactivityPreference.wireValue)
                    .put("transport", "phone-control-backend")
                    .put("clientMessageId", origin + "-review-" + now + "-" + UUID.randomUUID())
                    .put("sessionId", deviceId)
                    .put("routeProfileId", routeProfileId())
                    .put("capturedAt", now);
            controlQueueDirectory.mkdirs();
            ensureQueueCapacity(controlQueueDirectory, ".json", MAX_CONTROL_QUEUE_ITEMS, "文字与控制");
            File target = new File(controlQueueDirectory, String.format(java.util.Locale.US, "%013d-%s.json", now, UUID.randomUUID()));
            RabiReliableQueueFiles.writeAtomically(target, body.toString().getBytes(StandardCharsets.UTF_8));
            listener.onStatus("审阅提示已进入手机待传队列");
            requestDrain(0);
        } catch (Throwable error) {
            listener.onError(shortError(error));
        }
    }

    public void submitText(String text) {
        submitText(text, routeProfileId(), "", false);
    }

    public void submitText(String text, String routeProfileId, String clientMessageId) {
        submitText(text, routeProfileId, clientMessageId, false);
    }

    public void submitConfigurationRequest(String text) {
        submitText(text, routeProfileId(), "", true);
    }

    public void submitConfigurationRequest(String text, String routeProfileId, String clientMessageId) {
        submitText(text, routeProfileId, clientMessageId, true);
    }

    public void submitProactivityPreference(String preference) {
        try {
            RabiConversationSettings.ProactivityPreference selected =
                    RabiConversationSettings.ProactivityPreference.fromPersisted(preference);
            long now = System.currentTimeMillis();
            JSONObject body = new JSONObject()
                    .put("text", "用户明确更新了主动性偏好：" + selected.wireValue)
                    .put("type", "rabilink.preference")
                    .put("deliveryMode", "observe")
                    .put("preferenceKind", "proactivity")
                    .put("preferenceValue", selected.wireValue)
                    .put("explicitPreference", true)
                    .put("source", "rabilink-phone-settings")
                    .put("sender", "RabiLink Phone")
                    .put("sourceDeviceId", deviceId)
                    .put("sourceDeviceName", "RabiLink Phone")
                    .put("sourceDeviceKind", SOURCE_PHONE)
                    .put("channelType", "settings")
                    .put("transport", "phone-control-backend")
                    .put("clientMessageId", "phone-proactivity-" + now + "-" + UUID.randomUUID())
                    .put("sessionId", deviceId)
                    .put("routeProfileId", routeProfileId())
                    .put("capturedAt", now);
            ensureQueueCapacity(controlQueueDirectory, ".json", MAX_CONTROL_QUEUE_ITEMS, "文字与控制");
            File target = new File(controlQueueDirectory,
                    String.format(java.util.Locale.US, "%013d-%s.json", now, UUID.randomUUID()));
            RabiReliableQueueFiles.writeAtomically(target, body.toString().getBytes(StandardCharsets.UTF_8));
            listener.onStatus("主动性偏好已进入手机可靠待传队列");
            requestDrain(0);
        } catch (Throwable error) {
            listener.onError(shortError(error));
        }
    }

    private void submitText(String text, String routeProfileId, String clientMessageId, boolean configurationRequest) {
        submitText(text, routeProfileId, clientMessageId, configurationRequest, "", "", false);
    }

    public void submitQuestionAnswer(String text, String routeProfileId, String clientMessageId, String questionId, String optionId, boolean skipped) {
        submitText(text, routeProfileId, clientMessageId, false, questionId, optionId, skipped);
    }

    private void submitText(String text, String routeProfileId, String clientMessageId, boolean configurationRequest, String questionId, String optionId, boolean skipped) {
        String value = clean(text);
        if (value.isEmpty() && !skipped) return;
        try {
            long now = System.currentTimeMillis();
            String stableClientMessageId = clean(clientMessageId).isEmpty() ? "phone-text-" + now + "-" + UUID.randomUUID() : clean(clientMessageId);
            RabiLinkRelayConfig relay = relayConnection();
            RabiRouteMetadataCache.Destination destination = RabiRouteMetadataCache.INSTANCE.destination(context, relay, clean(routeProfileId));
            String worker = destination.getWorkerId();
            if (stableClientMessageId.startsWith("rabi-call-v1.")) {
                if (worker.isEmpty() || !worker.equals(targetWorkerId)) throw new IllegalStateException("通话缺少固定电脑，未投递");
            }
            JSONObject body = new JSONObject().put("text", value).put("type", configurationRequest ? "rabilink.configuration_request" : "rabilink.message")
                    .put("deliveryMode", "direct").put("source", "rabilink-phone-chat")
                    .put("configurationRequested", configurationRequest)
                    .put("sender", "RabiLink Phone").put("sourceDeviceId", deviceId)
                    .put("sourceDeviceName", "RabiLink Phone").put("sourceDeviceKind", "phone")
                    .put("channelType", configurationRequest ? "configuration" : "chat")
                    .put("proactivityPreference", settings.proactivityPreference.wireValue)
                    .put("transport", "phone-chat-backend").put("clientMessageId", stableClientMessageId)
                    .put("sessionId", deviceId).put("routeProfileId", clean(routeProfileId)).put("capturedAt", now);
            if (!questionId.isEmpty()) body.put("questionId", questionId).put("questionOptionId", optionId);
            if (skipped) body.put("questionSkipped", true);
            storeChatDestination(body, relay, destination);
            body.put("connectionScope", com.rabi.link.AiuiGlassesClient.Companion.accountScope(relay));
            ensureQueueCapacity(controlQueueDirectory, ".json", MAX_CONTROL_QUEUE_ITEMS, "文字与控制");
            File target = new File(controlQueueDirectory, String.format(java.util.Locale.US, "%013d-%s.json", now, UUID.randomUUID()));
            RabiReliableQueueFiles.writeAtomically(target, body.toString().getBytes(StandardCharsets.UTF_8));
            listener.onStatus(configurationRequest ? "配置请求已进入 Rabi PC 安全队列" : "文本消息已进入手机待传队列"); requestDrain(0);
        } catch (Throwable error) {
            if (!questionId.isEmpty()) listener.onDeliveryState(clientMessageId, routeProfileId, "failed", shortError(error));
            listener.onError(shortError(error));
        }
    }

    private void drainControlQueue() {
        drainControlQueue("", "");
    }

    private void drainControlQueue(String onlyMessageId, String onlyRouteId) {
        if (!configured()) return;
        File[] pending = RabiReliableQueueFiles.list(controlQueueDirectory, ".json");
        if (pending.length == 0) return;
        java.util.Set<String> unavailableWorkers = new java.util.HashSet<>();
        for (File item : pending) {
            JSONObject queued = readQueueJson(controlQueueDirectory, "文字与控制", item);
            if (queued == null) continue;
            if (!matchesRetryTarget(queued, onlyMessageId, onlyRouteId)) continue;
            String liveId = queued.optString("clientMessageId");
            String worker = queued.optString("workerId", queued.optString("targetDeviceId"));
            if (!queued.optString("relayChatEventId").isEmpty()) {
                refreshChatDeliveryReceipt(item, queued);
                continue;
            }
            if (unavailableWorkers.contains(worker)) continue;
            if (liveId.startsWith("rabi-call-v1.") && !listener.acceptsLiveInput(liveId)) {
                if (!item.delete()) { listener.onError("过期通话输入清理失败，未投递"); return; }
                listener.onDeliveryState(liveId, queued.optString("routeProfileId"), "expired", "通话已结束或输入超过90秒；录音保留");
                continue;
            }
            String routeProfileId = queued.optString("routeProfileId", "");
            try {
                String clientMessageId = queued.optString("clientMessageId", "");
                listener.onDeliveryState(clientMessageId, routeProfileId, "sending", "");
                String scope = queued.optString("connectionScope");
                boolean questionAnswer = !queued.optString("questionId").isEmpty();
                JSONObject wire = new JSONObject(queued.toString());
                wire.put("routeProfileId", queued.optString("wireRouteId", routeProfileId));
                wire.remove("wireRouteId");
                wire.remove("workerId");
                wire.remove("connectionScope");
                boolean readChatReceipt = !questionAnswer && "rabilink.message".equals(wire.optString("type"))
                        && "direct".equals(wire.optString("deliveryMode")) && "phone".equals(wire.optString("sourceDeviceKind"))
                        && !wire.optString("routeProfileId").isEmpty() && !liveId.startsWith("rabi-call-v1.");
                String endpoint = questionAnswer ? "/api/rabilink/devices/question-answer" : "/api/rabilink/devices/input";
                JSONObject receipt = new JSONObject(new String(request("POST", endpoint, "application/json; charset=utf-8",
                        wire.toString().getBytes(StandardCharsets.UTF_8), 20000, worker, scope), StandardCharsets.UTF_8));
                if (liveId.startsWith("rabi-call-v1.")) listener.onLiveInputAccepted(liveId, receipt.optString("eventId"));
                if (readChatReceipt) {
                    String eventId = receipt.optString("eventId");
                    if (!receipt.optBoolean("ok") || eventId.isEmpty()) throw new IllegalStateException("Relay 未返回原消息编号");
                    queued.put("relayChatEventId", eventId);
                    RabiReliableQueueFiles.writeAtomically(item, queued.toString().getBytes(StandardCharsets.UTF_8));
                    refreshChatDeliveryReceipt(item, queued);
                    continue;
                }
                if (!item.delete()) throw new IllegalStateException("无法确认审阅提示队列项");
                String type = queued.optString("type", "");
                listener.onStatus("rabilink.review_request".equals(type)
                        ? "已推送审阅请求 · 等待 Rabi"
                        : "rabilink.configuration_request".equals(type)
                                ? "配置请求已提交"
                                 : "消息已提交");
                listener.onDeliveryState(clientMessageId, routeProfileId, questionAnswer ? "submitted" : "sent", "");
                // The durable queue retains the original delivery id across retries and service restarts.
                if (questionAnswer && !scope.isEmpty() && scope.equals(replyScope()))
                    listener.onQuestionSubmitted(queued.getString("questionId"));
            } catch (Throwable error) {
                boolean reconnecting = error instanceof java.io.IOException
                        || error instanceof RelayHttpFailure && ((RelayHttpFailure) error).canRetry();
                listener.onDeliveryState(liveId, routeProfileId, reconnecting ? "waiting_connection" : "failed",
                        reconnecting ? "" : shortError(error));
                listener.onError(shortError(error));
                if (worker.isEmpty()) return;
                unavailableWorkers.add(worker);
            }
        }
    }

    private void refreshChatDeliveryReceipt(File item, JSONObject queued) {
        String eventId = queued.optString("relayChatEventId");
        String messageId = queued.optString("clientMessageId");
        String routeId = queued.optString("routeProfileId");
        JSONObject receipt;
        try {
            receipt = new JSONObject(new String(request("GET", "/rokid/rabilink/tasks/" + encode(eventId),
                    "application/json", null, 5000, "", queued.optString("connectionScope")), StandardCharsets.UTF_8));
        } catch (Exception error) {
            if (clean(error.getMessage()).startsWith("Relay HTTP 404:")) {
                listener.onDeliveryState(messageId, routeId, "unconfirmed", "");
                if (!item.delete() && item.exists()) listener.onError("无法清理已过期的消息回执");
            }
            return;
        }
        if (!eventId.equals(receipt.optString("taskId"))) return;
        String taskStatus = receipt.optString("status");
        String delivery = RabiConversationRules.chatDeliveryState(taskStatus, receipt.optString("chatDeliveryStatus"));
        if (!delivery.isEmpty()) listener.onDeliveryState(messageId, routeId, delivery, "");
        if (RabiConversationRules.isTerminalChatTask(taskStatus) && !item.delete() && item.exists()) {
            listener.onError("无法清理已结束的消息回执");
        }
    }

    public void submitMedia(byte[] data, String contentType, String fileName, String caption) {
        submitMedia(data, contentType, fileName, caption, routeProfileId(), "");
    }

    public void submitMedia(byte[] data, String contentType, String fileName, String caption,
                            String routeProfileId, String clientMessageId) {
        byte[] copy = data == null ? new byte[0] : data.clone();
        try {
            if (copy.length == 0) throw new IllegalArgumentException("媒体内容为空");
            persistMedia(copy, contentType, fileName, caption, routeProfileId, clientMessageId, SOURCE_PHONE);
            listener.onStatus("媒体已进入手机可靠待传队列");
            requestDrain(0);
        } catch (Throwable error) {
            listener.onError(shortError(error));
        }
    }

    public void submitMediaFromSource(byte[] data, String contentType, String fileName, String caption, String sourceDeviceKind) {
        byte[] copy = data == null ? new byte[0] : data.clone();
        try {
            if (copy.length == 0) throw new IllegalArgumentException("媒体内容为空");
            persistMedia(copy, contentType, fileName, caption, routeProfileId(), "", normalizedSourceKind(sourceDeviceKind));
            listener.onStatus("媒体已进入手机可靠待传队列");
            requestDrain(0);
        } catch (Throwable error) {
            listener.onError(shortError(error));
        }
    }

    private void persistMedia(byte[] data, String contentType, String fileName, String caption,
                              String routeProfileId, String clientMessageId, String sourceDeviceKind) throws Exception {
        mediaQueueDirectory.mkdirs();
        ensureQueueCapacity(mediaQueueDirectory, ".json", MAX_MEDIA_QUEUE_ITEMS, "媒体");
        String id = String.format(java.util.Locale.US, "%013d-%s", System.currentTimeMillis(), UUID.randomUUID());
        File binary = new File(mediaQueueDirectory, id + ".bin");
        File metadata = new File(mediaQueueDirectory, id + ".json");
        RabiReliableQueueFiles.writeAtomically(binary, data);
        JSONObject value = new JSONObject().put("contentType", clean(contentType)).put("fileName", clean(fileName))
                .put("caption", clean(caption)).put("clientMessageId", clean(clientMessageId).isEmpty() ? "queued-media-" + id : clean(clientMessageId))
                .put("routeProfileId", clean(routeProfileId))
                .put("sourceDeviceKind", sourceDeviceKind)
                .put("proactivityPreference", settings.proactivityPreference.wireValue)
                .put("capturedAt", System.currentTimeMillis());
        RabiLinkRelayConfig relay = relayConnection();
        storeChatDestination(value, relay, RabiRouteMetadataCache.INSTANCE.destination(context, relay, clean(routeProfileId)));
        RabiReliableQueueFiles.writeAtomically(metadata, value.toString().getBytes(StandardCharsets.UTF_8));
    }

    private void drainMediaQueue() {
        drainMediaQueue("", "");
    }

    static boolean matchesRetryTarget(JSONObject item, String messageId, String routeId) {
        return messageId.isEmpty() || (messageId.equals(item.optString("clientMessageId")) && routeId.equals(item.optString("routeProfileId")));
    }

    private void drainMediaQueue(String onlyMessageId, String onlyRouteId) {
        if (!configured()) return;
        File[] pending = RabiReliableQueueFiles.list(mediaQueueDirectory, ".json");
        java.util.Set<String> unavailableWorkers = new java.util.HashSet<>();
        if (pending.length == 0) return;
        for (File metadata : pending) {
            File binary = new File(mediaQueueDirectory, metadata.getName().replace(".json", ".bin"));
            if (!binary.exists()) {
                quarantineQueueItem(mediaQueueDirectory, "媒体", "missing_binary", metadata);
                continue;
            }
            JSONObject value = readQueueJson(mediaQueueDirectory, "媒体", metadata, binary);
            if (value == null) continue;
            if (!matchesRetryTarget(value, onlyMessageId, onlyRouteId)) continue;
            String worker = value.optString("workerId");
            String scope = value.optString("connectionScope");
            if (unavailableWorkers.contains(worker)) continue;
            try {
                listener.onDeliveryState(value.optString("clientMessageId", ""), value.optString("routeProfileId", ""), "sending", "");
                byte[] data = RabiReliableQueueFiles.read(binary);
                listener.onStatus("手机正在慢传媒体 · 剩余 " + pending.length);
                String path = "/api/rabilink/devices/media?fileName=" + encode(value.optString("fileName", "media.bin"));
                JSONObject receipt = new JSONObject(new String(request("POST", path,
                        value.optString("contentType", "application/octet-stream"), data, 10 * 60 * 1000, "", scope), StandardCharsets.UTF_8));
                publishMediaObservation(value.optString("caption", ""), receipt.getJSONObject("attachment"),
                        value.optString("clientMessageId"), value.optLong("capturedAt", metadata.lastModified()),
                        value.optString("wireRouteId", value.optString("routeProfileId")),
                        normalizedSourceKind(value.optString("sourceDeviceKind", SOURCE_PHONE)),
                        value.optString("proactivityPreference", "agent_decides"), worker, scope);
                if (!binary.delete() || !metadata.delete()) throw new IllegalStateException("无法确认媒体队列项");
                listener.onDeliveryState(value.optString("clientMessageId", ""), value.optString("routeProfileId", ""), "sent", "");
                listener.onStatus("媒体已进入 Rabi PC 消息端");
            } catch (Throwable error) {
                listener.onDeliveryState(value.optString("clientMessageId", ""), value.optString("routeProfileId", ""), "failed", shortError(error));
                listener.onError(shortError(error));
                if (worker.isEmpty()) return;
                unavailableWorkers.add(worker);
            }
        }
    }

    private void eventLoop() {
        while (running) {
            try {
                if (!networkWakeGate.awaitAvailable()) return;
                if (!configured()) {
                    listener.onStatus("等待配置 RabiLink 事件流");
                    return;
                }
                final String eventBase, eventToken, eventDeviceId, eventScope, fileSession;
                final HttpURLConnection connection;
                synchronized (this) {
                    if (!configured()) return;
                    eventBase = baseUrl;
                    eventToken = token;
                    eventDeviceId = deviceId;
                    eventScope = replyScope();
                    String cursor = replyCursor(eventDeviceId, eventScope);
                    String deviceKind = eventDeviceId.contains("glass") ? "glasses" : "phone";
                    String model = clean(android.os.Build.MODEL);
                    boolean phone = "phone".equals(deviceKind);
                    String name = phone && !model.isEmpty() ? model : eventDeviceId;
                    URL url = new URL(eventBase + "/api/rabilink/events?deviceId=" + encode(eventDeviceId)
                            + "&deviceKind=" + encode(deviceKind) + "&deviceName=" + encode(name)
                            + (phone ? "&capabilities=phone-file-control-v1,phone-location-v1,phone-screen-v1,phone-screen-consent-v1,phone-screen-status-events-v1"
                                + (com.rabi.link.phonecontrol.PhoneInputAccess.supported(context) ? ",phone-input-v1,phone-apps-v1" : "") : "")
                            + "&after=" + encode(cursor));
                    connection = (HttpURLConnection) url.openConnection();
                    fileSession = phone ? com.rabi.link.RabiPhoneFileConnection.newSession() : "";
                    eventReconnectRequested.set(false);
                    eventConnection = connection;
                }
                connection.setInstanceFollowRedirects(false);
                connection.setRequestMethod("GET");
                connection.setRequestProperty("Accept", "text/event-stream");
                connection.setRequestProperty("X-RabiLink-Token", eventToken);
                if (!fileSession.isEmpty()) connection.setRequestProperty("X-RabiLink-Phone-Session", fileSession);
                connection.setConnectTimeout((int)timeoutSetting("android.relay.connect",15000));
                // Transport-level stall deadline: Relay emits a keepalive every 15 seconds.
                // A silent half-open socket must reconnect and run the ready -> cursor catch-up path.
                connection.setReadTimeout((int)timeoutSetting("android.relay.eventIdle",45000));
                if (connection.getResponseCode() < 200 || connection.getResponseCode() >= 300) {
                    throw new IllegalStateException("RabiLink 事件流连接失败 · HTTP " + connection.getResponseCode());
                }
                eventReconnectAttempt = 0;
                listener.onStatus("RabiLink 事件流已连接");
                onNetworkAvailable();
                requestDrain(0);
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                    String event = "message";
                    StringBuilder eventData = new StringBuilder();
                    String line;
                    while (running && (line = reader.readLine()) != null) {
                        if (line.startsWith("event:")) {
                            event = line.substring(6).trim();
                        } else if (line.startsWith("data:")) {
                            eventData.append(line.substring(5).trim());
                        } else if (line.isEmpty()) {
                            if ("ready".equals(event) || "outbox_available".equals(event)) scheduleReplySync(0);
                            if (!fileSession.isEmpty() && ("ready".equals(event) || "phone_files_available".equals(event))) {
                                phoneFiles.available(eventBase, eventToken, eventDeviceId, fileSession,
                                        () -> running && connection == eventConnection && !eventReconnectRequested.get()
                                                && eventBase.equals(baseUrl) && eventToken.equals(token));
                            }
                            if (!fileSession.isEmpty() && ("ready".equals(event) || "phone_location_available".equals(event))) {
                                phoneLocation.available(eventBase, eventToken, eventDeviceId, fileSession,
                                        () -> running && connection == eventConnection && !eventReconnectRequested.get()
                                                && eventBase.equals(baseUrl) && eventToken.equals(token));
                            }
                            if (!fileSession.isEmpty() && ("ready".equals(event) || "phone_screen_available".equals(event))) {
                                phoneScreen.available(eventBase, eventToken, eventDeviceId, fileSession,
                                        () -> running && connection == eventConnection && !eventReconnectRequested.get()
                                                && eventBase.equals(baseUrl) && eventToken.equals(token));
                            }
                            if (!fileSession.isEmpty() && "ready".equals(event) &&
                                    "enabled".equals(connection.getHeaderField("x-rabilink-phone-screen-status-events"))) {
                                phoneScreen.screenStatusReady(eventBase, eventToken, eventDeviceId, fileSession,
                                        () -> running && connection == eventConnection && !eventReconnectRequested.get()
                                                && eventBase.equals(baseUrl) && eventToken.equals(token));
                            }
                            if ("mobile_account_changed".equals(event)) listener.onAccountProfileChanged();
                            if ("peer_changed".equals(event)) listener.onComputerDirectoryChanged();
                            if (connection == eventConnection && !eventReconnectRequested.get()
                                    && eventBase.equals(baseUrl) && eventToken.equals(token)) {
                                if ("ready".equals(event)) listener.onRelayEventsReady(eventScope);
                                if ("route_agent_activity_changed".equals(event)) {
                                    try {
                                        JSONObject data = new JSONObject(eventData.toString());
                                        listener.onRouteAgentActivityChanged(eventScope, data.optString("workerId", ""),
                                                data.optString("routeId", ""), data.optString("status", ""));
                                    } catch (org.json.JSONException ignored) { }
                                }
                                if ("persona_chat_history_invalidated".equals(event)) {
                                    try {
                                        JSONObject data = new JSONObject(eventData.toString());
                                        Object workerId = data.opt("workerId"), workerGuid = data.opt("workerGuid");
                                        if (workerId instanceof String && workerGuid instanceof String) {
                                            listener.onPcHistoryInvalidated(eventScope, (String) workerId, (String) workerGuid);
                                        }
                                    } catch (org.json.JSONException ignored) { }
                                }
                            }
                            if ("persona_avatar_changed".equals(event)) {
                                try {
                                    JSONObject data = new JSONObject(eventData.toString());
                                    listener.onPersonaAvatarChanged(data.optString("roleId", ""), data.optString("avatarVersion", ""), data.optString("avatarUrl", ""));
                                } catch (Throwable ignored) { }
                            }
                            event = "message";
                            eventData.setLength(0);
                        }
                    }
                }
            } catch (Throwable error) {
                if (!running) return;
                if (error instanceof InterruptedException) {
                    Thread.currentThread().interrupt();
                    return;
                }
                if (eventReconnectRequested.getAndSet(false)) {
                    eventReconnectAttempt = 0;
                    continue;
                }
                if (!networkWakeGate.isAvailable()) continue;
                listener.onError(shortError(error));
                long delayMs = eventReconnectDelayMs(++eventReconnectAttempt);
                try {
                    if (!networkWakeGate.awaitRetry(delayMs)) return;
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    return;
                }
            } finally {
                HttpURLConnection current = eventConnection;
                eventConnection = null;
                if (current != null) current.disconnect();
            }
        }
    }

    private void ensureEventLoop() {
        networkWakeGate.wake();
        if (!running || !eventLoopActive.compareAndSet(false, true)) return;
        try {
            eventExecutor.execute(() -> {
                try {
                    eventLoop();
                } finally {
                    eventLoopActive.set(false);
                    if (running && configured()) ensureEventLoop();
                }
            });
        } catch (RejectedExecutionException error) {
            eventLoopActive.set(false);
        }
    }

    private static long eventReconnectDelayMs(int failures) {
        if (failures <= 1) return 1_000L;
        if (failures == 2) return 2_500L;
        if (failures == 3) return 5_000L;
        if (failures == 4) return 10_000L;
        return 30_000L;
    }

    private synchronized void scheduleReplySync(long delayMs) {
        if (!running || !configured() || !networkWakeGate.isAvailable() || replySyncExecutor.isShutdown()) return;
        if (scheduledReplySync != null && !scheduledReplySync.isDone()) {
            if (scheduledReplySync.getDelay(TimeUnit.MILLISECONDS) <= delayMs) return;
            if (!scheduledReplySync.cancel(false)) return;
        }
        try {
            long ticket = ++replySyncTicket;
            scheduledReplySync = replySyncExecutor.schedule(() -> syncReplies(ticket), delayMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException stopped) {
            // The service can close between the lifecycle check and submission.
        }
    }

    private void syncReplies(long ticket) {
        long sourceGeneration;
        String sourceDeviceId;
        String scope;
        synchronized (this) {
            if (ticket != replySyncTicket) return;
            scheduledReplySync = null;
            if (!running || !configured() || !networkWakeGate.isAvailable()) return;
            sourceGeneration = replySourceGeneration;
            sourceDeviceId = deviceId;
            scope = replyScope();
        }
        long delayMs = REPLY_RECONCILE_MS;
        try {
            if (fetchAvailableReplies(sourceGeneration, sourceDeviceId, scope)) delayMs = REPLY_CATCH_UP_MS;
            replySyncFailures = 0;
        } catch (Exception error) {
            if (running && sourceGeneration == replySourceGeneration && networkWakeGate.isAvailable()) {
                replySyncFailures = Math.min(5, replySyncFailures + 1);
                delayMs = eventReconnectDelayMs(replySyncFailures);
                if (replySyncFailures == 1) listener.onError("回复同步待重试 · " + shortError(error));
            }
        } finally {
            scheduleReplySync(delayMs);
        }
    }

    private boolean fetchAvailableReplies(long sourceGeneration, String sourceDeviceId, String scope) throws Exception {
        String cursor = replyCursor(sourceDeviceId, scope);
        String deviceKind = sourceDeviceId.contains("glass") ? "glasses" : "phone";
        String path = "/api/rabilink/devices/messages?deviceId=" + encode(sourceDeviceId)
                + "&deviceKind=" + deviceKind + "&after=" + encode(cursor) + "&waitMs=0&stream=1";
        JSONObject page = new JSONObject(new String(request("GET", path, null, null, 20_000, "", scope), StandardCharsets.UTF_8));
        String next = page.optString("nextCursor", page.optString("cursor", cursor));
        boolean cursorReset = page.optBoolean("cursorReset", false);
        JSONArray messages = page.getJSONArray("messages");
        for (int index = 0; index < messages.length(); index++) {
            JSONObject item = messages.optJSONObject(index);
            String text = item == null ? "" : item.optString("text", "").trim();
            JSONArray attachments = item == null ? null : item.optJSONArray("attachments");
            if (text.isEmpty() && (attachments == null || attachments.length() == 0)) continue;
            String messageId = replyMessageId(item);
            if (messageId.isEmpty()) {
                listener.onError("忽略缺少消息编号的 RabiLink 回复");
                continue;
            }
            synchronized (this) {
                if (!running || sourceGeneration != replySourceGeneration) return false;
                try {
                    deliverReply(item);
                } catch (Exception error) {
                    String failureKey = "replyFailures:" + sourceDeviceId + ":" + messageId;
                    int failures = preferences.getInt(failureKey, 0) + 1;
                    preferences.edit().putInt(failureKey, failures).apply();
                    if (!shouldDeferReplyDelivery(failures)) throw error;
                    long retryDelayMs = deferredReplyRetryDelayMs(failures);
                    item.put("connectionScope", scope).put("replyDeviceId", sourceDeviceId);
                    persistDeferredReply(item, failures, System.currentTimeMillis() + retryDelayMs);
                    requestDrain(retryDelayMs);
                    listener.onStatus(deferredReplyNotice());
                }
            }
        }
        synchronized (this) {
            if (!running || sourceGeneration != replySourceGeneration || next.isEmpty() || next.equals(cursor)) return false;
            if (!preferences.edit().putString(replyCursorKey(sourceDeviceId, scope), next).commit()) {
                throw new java.io.IOException("回复同步游标未保存");
            }
            if (cursorReset) listener.onStatus("RabiLink 下行游标已重建，正在按本机幂等记录补齐保留消息");
            return true;
        }
    }

    private String replyScope() {
        return com.rabi.link.AiuiGlassesClient.Companion.accountScope(relayConnection());
    }

    private static String replyCursorKey(String sourceDeviceId, String scope) {
        return "replyCursor:" + scope + ":" + sourceDeviceId;
    }

    private String replyCursor(String sourceDeviceId, String scope) {
        String cursor = preferences.getString(replyCursorKey(sourceDeviceId, scope), null);
        if (cursor != null) return cursor;
        if (scope.equals(preferences.getString("cursorOwner:" + sourceDeviceId, ""))) {
            return preferences.getString("cursor:" + sourceDeviceId, "");
        }
        return "";
    }

    private static String replyMessageId(JSONObject item) {
        String deliveryId = clean(item.optString("deliveryId"));
        return deliveryId.isEmpty() ? clean(item.optString("id")) : deliveryId;
    }

    private synchronized boolean replyBelongsHere(JSONObject item) {
        String scope = item.optString("connectionScope");
        String ownerDevice = item.optString("replyDeviceId", item.optString("deviceId"));
        return (scope.isEmpty() || scope.equals(replyScope())) && (ownerDevice.isEmpty() || ownerDevice.equals(deviceId));
    }

    static String replyStorageId(JSONObject item, String transportId, boolean question) {
        String deliveryId = item.optString("deliveryId");
        if (question || clean(deliveryId).isEmpty() || !"RabiRoute role chat reply".equals(item.optString("source"))) return transportId;
        try {
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(deliveryId.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder("reply-");
            for (byte value : digest) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
            return result.toString();
        } catch (java.security.NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private synchronized void deliverReply(JSONObject item) throws Exception {
        String text = item.optString("text", "").trim();
        String messageId = replyMessageId(item);
        if (messageId.isEmpty()) throw new IllegalArgumentException("RabiLink 回复缺少消息编号");
        String sourceWorker = item.optString("sourceWorkerId");
        String routeProfileId = item.optString("routeProfileId", "");
        if ("RabiRoute role chat".equals(item.optString("source"))) {
            String reference = item.optString("deliveryId");
            String prefix = "role-chat:";
            if (!reference.startsWith(prefix) || reference.length() == prefix.length()) {
                throw new IllegalArgumentException("角色聊天通知缺少原消息编号");
            }
            if (!wasDelivered(messageId) && !listener.onRoleChatNotice(sourceWorker, routeProfileId, reference.substring(prefix.length()))) {
                throw new IllegalStateException("角色聊天等待从电脑同步");
            }
            queueMessageReceipt(item, SOURCE_PHONE, "delivered", "", true);
            markDelivered(messageId);
            cleanupCompletedReply(messageId);
            return;
        }
        if (!sourceWorker.isEmpty() && !routeProfileId.isEmpty()) {
            routeProfileId = RabiRouteMetadataCache.INSTANCE.conversationId(context, relayConnection(), sourceWorker, routeProfileId);
            item = new JSONObject(item.toString()).put("routeProfileId", routeProfileId);
        }
        JSONArray sourceAttachments = item.optJSONArray("attachments");
        if (text.isEmpty() && (sourceAttachments == null || sourceAttachments.length() == 0)) return;
        if (wasDelivered(messageId)) {
            cleanupCompletedReply(messageId);
            return;
        }
        JSONArray presentation = item.optJSONArray("presentation");
        JSONArray questionOptions = item.optJSONArray("questionOptions");
        boolean question = questionOptions != null && questionOptions.length() > 0
                && !item.optString("deliveryId").isEmpty() && !routeProfileId.isEmpty();
        boolean wantsTts = !text.isEmpty() && (presentation == null || presentation.length() == 0);
        for (int index = 0; !text.isEmpty() && presentation != null && index < presentation.length(); index++) if ("tts".equals(presentation.optString(index))) wantsTts = true;
        if (RabiGlassTextOutput.enabled(context)) wantsTts = false;
        boolean callReply = listener.phoneCallReply(item);
        if (callReply) wantsTts = !text.isEmpty();
        if (question || !listener.synthesizeReply(item)) wantsTts = false;
        byte[] pcm = new byte[0];
        String audioFailure = "";
        if (callReply && wantsTts) {
            listener.onStatus("Rabi PC 正在合成通话回复");
            try {
                pcm = cachedReply(messageId);
                if (pcm == null) {
                    pcm = synthesizeReplyAudio(text, deviceId, sourceWorker, "");
                    persistReply(messageId, pcm);
                }
            } catch (Exception error) {
                pcm = new byte[0];
                audioFailure = shortError(error);
            }
        }
        JSONArray attachments = materializeIncomingAttachments(sourceAttachments, messageId);
        if (!preferences.edit().putString("replyCall:" + messageId, listener.replyCallId(item)).commit())
            throw new java.io.IOException("Cannot persist reply call association; reply retained for retry");
        String localId = replyStorageId(item, messageId, question);
        ReplyDeliveryResult delivery = question ? listener.onQuestion(messageId, routeProfileId, text, item)
                : listener.onReply(messageId, localId, routeProfileId, text, pcm, attachments);
        if (shouldRetryReplyDelivery(delivery)) throw new IllegalStateException("回复尚未被当前输出设备确认");
        // Text/attachments reaching the local ledger is the delivery terminal.
        // Playback is a separate observable outcome and must never re-deliver
        // the already visible reply.
        queueMessageReceipt(item, delivery.outputDeviceKind, "delivered", "", true);
        boolean playbackFailed = delivery.playbackRequested && !delivery.played;
        if (playbackFailed) {
            queueMessageReceipt(item, delivery.outputDeviceKind, "playback_failed",
                    delivery.playbackFailure.isEmpty() ? "输出设备未确认播放完成" : delivery.playbackFailure, false);
            requestDrain(0);
        }
        if (delivery.played) queueMessageReceipt(item, delivery.outputDeviceKind, "played", "", true);
        markDelivered(messageId);
        cleanupCompletedReply(messageId);
        requestDrain(0);
        if (wantsTts && !callReply) scheduleReplyAudio(item, messageId, localId, routeProfileId, text);
        if (!audioFailure.isEmpty()) listener.onReplyAudioFailed(messageId, localId, audioFailure);
        listener.onStatus(playbackFailed ? playbackFailureNotice() : "Rabi 回复已投递到移动设备消息端");
    }

    private byte[] synthesizeReplyAudio(String text, String targetDeviceId, String worker, String scope) throws Exception {
        byte[] body = new JSONObject().put("model", settings.ttsModel).put("input", text).put("voice", settings.ttsVoice)
                .put("response_format", "wav").put("sample_rate", 16000).put("play", false).put("session_id", targetDeviceId)
                .toString().getBytes(StandardCharsets.UTF_8);
        return wavPcm(request("POST", "/api/rabilink/speech/v1/audio/speech", "application/json; charset=utf-8",
                body, 240_000, worker, scope));
    }

    private void scheduleReplyAudio(JSONObject item, String transportId, String localId, String routeProfileId, String text) {
        long generation = replySourceGeneration;
        String targetDeviceId = deviceId;
        String scope = replyScope();
        try {
            replyAudioExecutor.execute(() -> {
                if (!running || generation != replySourceGeneration) return;
                try {
                    byte[] pcm = synthesizeReplyAudio(text, targetDeviceId, "", scope);
                    if (!running || generation != replySourceGeneration) return;
                    ReplyDeliveryResult audio = listener.onReplyAudio(localId, routeProfileId, text, pcm);
                    synchronized (this) {
                        if (!running || generation != replySourceGeneration) return;
                        if (audio.played) queueMessageReceipt(item, audio.outputDeviceKind, "played", "", true);
                        else if (audio.playbackRequested) queueMessageReceipt(item, audio.outputDeviceKind, "playback_failed", audio.playbackFailure, false);
                        if (audio.playbackRequested) requestDrain(0);
                    }
                } catch (Exception error) {
                    if (running && generation == replySourceGeneration) listener.onReplyAudioFailed(transportId, localId, shortError(error));
                }
            });
        } catch (RejectedExecutionException queueFullOrStopped) {
            if (running) listener.onReplyAudioFailed(transportId, localId, "语音合成队列繁忙");
        }
    }

    static boolean shouldRetryReplyDelivery(ReplyDeliveryResult delivery) {
        return delivery == null || !delivery.delivered;
    }

    static boolean shouldDeferReplyDelivery(int failures) {
        return failures >= 3;
    }

    static long deferredReplyRetryDelayMs(int failures) {
        if (failures <= 3) return 30_000L;
        return Math.min(10L * 60L * 1000L, 30_000L * failures);
    }

    static String deferredReplyNotice() {
        return "回复暂未送达 · 连续尝试 3 次后已暂缓，网络恢复后自动重试";
    }

    static String playbackFailureNotice() {
        return "回复已收到 · 语音播放未完成，可在会话中点按重播";
    }

    private void cleanupCompletedReply(String messageId) {
        replyFile(messageId).delete();
        deferredReplyFile(messageId).delete();
        preferences.edit().remove("replyFailures:" + deviceId + ":" + messageId).apply();
    }

    private void queueMessageReceipt(JSONObject item, String outputDeviceKind, String state, String failure,
                                     boolean terminal) throws Exception {
        String messageId = item.optString("id", "");
        String deliveryId = item.optString("deliveryId", "");
        String receiptIdentity = clean(deliveryId).isEmpty() ? messageId : deliveryId;
        String key = Base64.encodeToString((receiptIdentity + ":" + outputDeviceKind + ":" + state).getBytes(StandardCharsets.UTF_8),
                Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        if (key.length() > 180) key = key.substring(0, 180) + "-" + Integer.toHexString(receiptIdentity.hashCode());
        JSONObject body = new JSONObject()
                .put("messageId", messageId)
                .put("deliveryId", deliveryId)
                .put("deviceId", deviceId)
                .put("connectionScope", replyScope())
                .put("deviceKind", clean(outputDeviceKind).isEmpty() ? SOURCE_PHONE : clean(outputDeviceKind))
                .put("state", state)
                .put("terminal", terminal);
        if (!clean(failure).isEmpty()) body.put("failure", clean(failure).substring(0, Math.min(240, clean(failure).length())));
        RabiReliableQueueFiles.writeAtomically(new File(receiptQueueDirectory, key + ".json"),
                body.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static void ensureQueueCapacity(File directory, String suffix, int maximum, String label) {
        if (RabiReliableQueueFiles.list(directory, suffix).length >= maximum) {
            throw new IllegalStateException(label + "可靠队列已满；请恢复连接或清理已确认项目后重试");
        }
    }

    private void drainReceiptQueue() {
        if (!configured()) return;
        File[] pending = RabiReliableQueueFiles.list(receiptQueueDirectory, ".json");
        for (File file : pending) {
            JSONObject receipt = readQueueJson(receiptQueueDirectory, "移动端播放回执", file);
            if (receipt == null || !replyBelongsHere(receipt)) continue;
            try {
                String scope = receipt.optString("connectionScope");
                JSONObject wire = new JSONObject(receipt.toString());
                wire.remove("connectionScope");
                byte[] body = wire.toString().getBytes(StandardCharsets.UTF_8);
                request("POST", "/api/rabilink/devices/message-receipts", "application/json; charset=utf-8", body, 20_000, "", scope);
                synchronized (this) {
                    if (receipt.optBoolean("terminal", false) && replyBelongsHere(receipt)) {
                        String localMessageId = clean(receipt.optString("deliveryId"));
                        if (localMessageId.isEmpty()) localMessageId = clean(receipt.optString("messageId"));
                        if (!localMessageId.isEmpty()) markDelivered(localMessageId);
                    }
                }
                if (!file.delete()) throw new IllegalStateException("无法确认移动端播放回执队列项");
            } catch (Throwable error) {
                listener.onError("移动端播放回执待网络恢复后重试 · " + shortError(error));
                return;
            }
        }
    }

    private File deferredReplyFile(String messageId) { return new File(replyQueueDirectory, replyFile(messageId).getName().replace(".pcm", ".json")); }

    private void persistDeferredReply(JSONObject item, int failures, long nextRetryAt) throws Exception {
        String messageId = replyMessageId(item);
        if (messageId.isEmpty()) throw new IllegalArgumentException("RabiLink 回复缺少消息编号");
        JSONObject saved = new JSONObject(item.toString()).put("failures", failures).put("nextRetryAt", nextRetryAt);
        RabiReliableQueueFiles.writeAtomically(deferredReplyFile(messageId),
                saved.toString().getBytes(StandardCharsets.UTF_8));
    }

    private JSONArray materializeIncomingAttachments(JSONArray input, String messageId) throws Exception {
        JSONArray result = new JSONArray();
        if (input == null) return result;
        File directory = new File(context.getFilesDir(), "rabi-conversation/incoming/" + Integer.toHexString(messageId.hashCode()));
        directory.mkdirs();
        for (int index = 0; index < Math.min(8, input.length()); index++) {
            JSONObject item = input.optJSONObject(index); if (item == null) continue;
            String downloadPath = item.optString("downloadPath", "");
            if (!downloadPath.startsWith("/api/rabilink/devices/media/")) continue;
            String fileName = new File(item.optString("fileName", "attachment.bin")).getName();
            byte[] data = request("GET", downloadPath, null, null, 10 * 60 * 1000);
            File target = new File(directory, fileName);
            RabiReliableQueueFiles.writeAtomically(target, data);
            result.put(new JSONObject(item.toString()).put("localPath", target.getAbsolutePath()));
        }
        return result;
    }

    private void drainDeferredReplies() {
        if (!configured()) return;
        for (File file : RabiReliableQueueFiles.list(replyQueueDirectory, ".json")) {
            JSONObject item = readQueueJson(replyQueueDirectory, "延迟回复", file);
            if (item == null) continue;
            try {
                if (item.optLong("nextRetryAt", 0) > System.currentTimeMillis()) continue;
                synchronized (this) {
                    if (!running || !replyBelongsHere(item)) continue;
                    try { deliverReply(item); }
                    catch (Exception error) {
                        int failures = item.optInt("failures", 3) + 1;
                        persistDeferredReply(item, failures, System.currentTimeMillis() + deferredReplyRetryDelayMs(failures));
                    }
                }
            } catch (Throwable error) { listener.onError(shortError(error)); }
        }
    }

    private File replyFile(String messageId) {
        String key = Base64.encodeToString(messageId.getBytes(StandardCharsets.UTF_8),
                Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        if (key.length() > 180) key = key.substring(0, 180) + "-" + Integer.toHexString(messageId.hashCode());
        return new File(replyQueueDirectory, key + ".pcm");
    }

    private byte[] cachedReply(String messageId) throws Exception {
        File file = replyFile(messageId);
        if (!file.exists()) return null;
        return RabiReliableQueueFiles.read(file);
    }

    private void persistReply(String messageId, byte[] pcm) throws Exception {
        RabiReliableQueueFiles.writeAtomically(replyFile(messageId), pcm);
    }

    private boolean wasDelivered(String messageId) {
        if (preferences.getString("delivered:" + deviceId + ":" + messageId, null) != null) return true;
        for (File receipt : RabiReliableQueueFiles.list(receiptQueueDirectory, ".json")) {
            JSONObject value = readQueueJson(receiptQueueDirectory, "移动端播放回执", receipt);
            if (value == null || !replyBelongsHere(value)) continue;
            if (!value.optBoolean("terminal", false)) continue;
            if (messageId.equals(value.optString("deliveryId", ""))
                    || messageId.equals(value.optString("messageId", ""))) return true;
        }
        return false;
    }

    private void markDelivered(String messageId) {
        long now = System.currentTimeMillis();
        String prefix = "delivered:" + deviceId + ":";
        android.content.SharedPreferences.Editor editor = preferences.edit()
                .putString(prefix + messageId, Long.toString(now));
        List<Map.Entry<String, ?>> delivered = new ArrayList<>();
        for (Map.Entry<String, ?> entry : preferences.getAll().entrySet()) {
            if (!entry.getKey().startsWith(prefix)) continue;
            long savedAt;
            try { savedAt = Long.parseLong(String.valueOf(entry.getValue())); }
            catch (NumberFormatException error) { savedAt = 0; }
            if (savedAt < now - 48L * 60L * 60L * 1000L) editor.remove(entry.getKey());
            else delivered.add(entry);
        }
        delivered.sort(Comparator.comparingLong(entry -> {
            try { return Long.parseLong(String.valueOf(entry.getValue())); }
            catch (NumberFormatException error) { return 0L; }
        }));
        for (int index = 0; index < Math.max(0, delivered.size() - 1999); index++) {
            editor.remove(delivered.get(index).getKey());
        }
        if (!editor.commit()) throw new IllegalStateException("无法持久化移动端已投递状态");
    }

    private void publishMediaObservation(String caption, JSONObject attachment, String clientMessageId, long capturedAt,
                                         String routeProfileId, String sourceDeviceKind,
                                         String proactivityPreference, String worker, String scope) throws Exception {
        long now = System.currentTimeMillis();
        boolean glasses = SOURCE_GLASSES.equals(normalizedSourceKind(sourceDeviceKind));
        String kind = attachment.optString("kind", "file");
        String text = clean(caption);
        if (text.isEmpty()) text = "眼镜发送了一条" + ("image".equals(kind) ? "照片" : "video".equals(kind) ? "视频" : "媒体") + "消息。";
        JSONObject body = new JSONObject().put("text", text).put("type", "rabilink.observation")
                .put("deliveryMode", "observe").put("source", "rabilink-glasses-phone-backend")
                .put("sourceDeviceId", deviceId).put("sourceDeviceName", glasses ? "Rabi Glass" : "Rabi 移动端")
                .put("sourceDeviceKind", glasses ? "glasses" : "phone")
                .put("channelType", "media")
                .put("proactivityPreference", RabiConversationSettings.ProactivityPreference
                        .fromPersisted(proactivityPreference).wireValue)
                .put("transport", "phone-media-backend")
                .put("clientMessageId", clean(clientMessageId).isEmpty() ? "glass-media-" + now + "-" + UUID.randomUUID() : clientMessageId)
                .put("routeProfileId", routeProfileId)
                .put("sessionId", deviceId)
                .put("capturedAt", capturedAt > 0 ? capturedAt : now)
                .put("attachments", new JSONArray().put(attachment));
        request("POST", "/api/rabilink/devices/input", "application/json; charset=utf-8",
                body.toString().getBytes(StandardCharsets.UTF_8), 20000, worker, scope);
    }

    private synchronized RabiLinkRelayConfig relayConnection() {
        return new RabiLinkRelayConfig(baseUrl, token, configured());
    }

    private static void storeChatDestination(JSONObject item, RabiLinkRelayConfig relay, RabiRouteMetadataCache.Destination destination) throws Exception {
        if (destination.getWorkerId().isEmpty()) return;
        item.put("workerId", destination.getWorkerId()).put("wireRouteId", destination.getWireRouteId())
                .put("connectionScope", com.rabi.link.AiuiGlassesClient.Companion.accountScope(relay));
    }

    public String reliableQueueSummary() {
        JSONObject audio = audioSpool.health();
        return "录音待传 " + audio.optInt("pendingSegments", 0)
                + " · 待落盘 " + audioWriteQueue.size()
                + " · 本地 " + String.format(java.util.Locale.US, "%.1f MiB", audio.optLong("storedBytes", 0L) / 1048576.0)
                + " · 隔离 " + audio.optLong("quarantineItems", 0L)
                + " · 文字/控制 " + RabiReliableQueueFiles.list(controlQueueDirectory, ".json").length
                + " · 媒体 " + RabiReliableQueueFiles.list(mediaQueueDirectory, ".json").length
                + " · 下行 " + RabiReliableQueueFiles.list(replyQueueDirectory, ".json").length
                + " · 回执 " + RabiReliableQueueFiles.list(receiptQueueDirectory, ".json").length;
    }

    private static String routeKey(String route) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(clean(route).getBytes(StandardCharsets.UTF_8));
            StringBuilder value = new StringBuilder(12);
            for (int index = 0; index < 6; index++) value.append(String.format(java.util.Locale.US, "%02x", digest[index] & 0xff));
            return value.toString();
        } catch (Throwable ignored) {
            return Integer.toHexString(clean(route).hashCode());
        }
    }

    public JSONObject audioSpoolHealth() {
        JSONObject health = audioSpool.health();
        try {
            health.put("captureQueueItems", audioWriteQueue.size())
                    .put("captureBufferedBytes", audioWriteQueue.queuedBytes());
        } catch (Throwable ignored) { }
        return health;
    }

    public boolean clearAudioQuarantineAfterUserConfirmation() {
        return audioSpool.clearQuarantineAfterUserConfirmation();
    }

    private JSONObject jsonRequest(String method, String path, String contentType, byte[] body, int timeout) throws Exception {
        return new JSONObject(new String(request(method, path, contentType, body, timeout), StandardCharsets.UTF_8));
    }

    public JSONObject exchangeVideoOffer(String sdp) throws Exception {
        if (!configured()) throw new IllegalStateException("RabiLink is not configured");
        byte[] body = new JSONObject().put("deviceId", deviceId).put("sdp", sdp).toString().getBytes(StandardCharsets.UTF_8);
        if (body.length > 64 * 1024) throw new IllegalArgumentException("Video signalling is too large");
        return jsonRequest("POST", "/api/rabilink/video/offer", "application/json", body, 30000);
    }

    private byte[] request(String method, String path, String contentType, byte[] body, int timeout) throws Exception {
        return request(method, path, contentType, body, timeout, "", "");
    }

    private byte[] request(String method, String path, String contentType, byte[] body, int timeout, String worker, String scope) throws Exception {
        HttpURLConnection connection;
        long requestGeneration;
        synchronized (this) {
            requestGeneration = endpointGeneration;
            if (!scope.isEmpty() && !scope.equals(com.rabi.link.AiuiGlassesClient.Companion.accountScope(relayConnection())))
                throw new IllegalStateException("消息所属连接已切换");
            boolean fenced = path.startsWith("/api/rabilink/speech/") && !activeExpectedEndpointIdentity.isEmpty();
            if (fenced && !activeExpectedEndpointIdentity.equals(endpointIdentity()))
                throw new IllegalStateException("recorded target changed; audio processing deferred");
            connection = (HttpURLConnection) new URL(baseUrl + path).openConnection();
            connection.setRequestMethod(method); connection.setConnectTimeout((int)timeoutSetting("android.relay.connect",15000)); connection.setReadTimeout((int)timeoutSetting("android.relay.request",timeout));
            connection.setRequestProperty("X-Rabi-Timeout-Ms",Integer.toString(connection.getReadTimeout()));
            connection.setRequestProperty("X-RabiLink-Token", token); connection.setRequestProperty("Accept", "application/json, audio/wav");
            if (fenced) connection.setRequestProperty("X-RabiLink-Expected-Worker-Id", activeExpectedWorkerId);
            if (!worker.isEmpty()) {
                connection.setRequestProperty("X-RabiLink-Portable-Target", worker);
                connection.setRequestProperty("X-RabiLink-Expected-Worker-Id", worker);
            }
        }
        int status;
        byte[] response;
        try {
            if (body != null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", contentType);
                connection.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            }
            status = connection.getResponseCode();
            response = readAll(status >= 200 && status < 300 ? connection.getInputStream() : connection.getErrorStream());
        } finally {
            connection.disconnect();
        }
        synchronized (this) {
            if (path.startsWith("/api/rabilink/speech/") && !sameEndpointGeneration(requestGeneration, endpointGeneration))
                throw new IllegalStateException("endpoint changed during audio request; response deferred");
            responseEndpointGeneration.set(requestGeneration);
        }
        if (status < 200 || status >= 300) throw new RelayHttpFailure(status, new String(response, StandardCharsets.UTF_8));
        return response;
    }

    private static final class RelayHttpFailure extends IllegalStateException {
        private final int status;
        RelayHttpFailure(int status, String response) {
            super("Relay HTTP " + status + ": " + response);
            this.status = status;
        }
        boolean canRetry() {
            return status == 408 || status == 429 || status >= 500;
        }
    }

    private static byte[] wavPcm(byte[] wav) { if (wav == null || wav.length < 44) throw new IllegalArgumentException("TTS response is not WAV"); ByteBuffer b = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN); int offset = 12; while (offset + 8 <= wav.length) { int id = b.getInt(offset), size = b.getInt(offset + 4), start = offset + 8; if (id == 0x61746164 && size >= 0 && start + size <= wav.length) { byte[] pcm = new byte[size]; System.arraycopy(wav, start, pcm, 0, size); return pcm; } offset = start + size + (size & 1); } throw new IllegalArgumentException("TTS WAV has no data chunk"); }
    private static byte[] readAll(InputStream input) throws Exception { if (input == null) return new byte[0]; try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) { byte[] buffer = new byte[8192]; int read; while ((read = in.read(buffer)) >= 0) out.write(buffer, 0, read); return out.toByteArray(); } }
    private static String encode(String value) throws Exception { return URLEncoder.encode(value == null ? "" : value, "UTF-8"); }
    private static String clean(String value) { return value == null ? "" : value.trim(); }
    static String normalizeCaptureSource(String source) {
        if ("mobile".equals(source) || SOURCE_PHONE.equals(source)) return SOURCE_PHONE;
        if (SOURCE_GLASSES.equals(source)) return SOURCE_GLASSES;
        throw new IllegalArgumentException("unsupported capture source");
    }
    private static String normalizedSourceKind(String value) {
        return SOURCE_GLASSES.equalsIgnoreCase(clean(value)) ? SOURCE_GLASSES : SOURCE_PHONE;
    }
    private static String trimSlash(String value) { String result = clean(value); while (result.endsWith("/")) result = result.substring(0, result.length() - 1); return result; }
    private static String shortError(Throwable error) { String text = error.getMessage(); if (text == null || text.trim().isEmpty()) text = error.getClass().getSimpleName(); text = text.replace('\n', ' '); return text.length() > 160 ? text.substring(0, 160) : text; }
    private String routeProfileId() { return RabiConversationTarget.load(context); }
}
