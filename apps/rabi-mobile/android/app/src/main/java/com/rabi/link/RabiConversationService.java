package com.rabi.link;

import com.rabi.link.modules.rokid.GlassWidgetLink;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.IBinder;
import android.provider.OpenableColumns;

import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import androidx.core.app.NotificationCompat;

import com.rabi.link.modules.rokid.RabiGlassPcBackend;
import com.rabi.link.modules.rokid.RokidCxrController;
import com.rabi.link.modules.rokid.RabiGlassBridge;
import com.rabi.link.modules.rokid.RabiGlassBridgeFactory;
import com.rabi.link.modules.conversation.RabiPhoneAudioCapture;
import com.rabi.link.modules.conversation.RabiBoundedAudioCache;
import com.rabi.link.modules.conversation.RabiMobileSpeechArchive;
import com.rabi.link.recording.AllDayRecordingSettings;
import com.rabi.link.modules.rokid.RabiLiveRecordingController;
import com.rabi.link.modules.wearable.WearableHealthController;

/** Foreground phone client. Glasses are optional; this service works with the phone alone. */
public final class RabiConversationService extends Service {
    static final String ACTION_ACCOUNT_PROFILE_CHANGED = "com.rabi.link.account.PROFILE_CHANGED";
    static final String ACTION_COMPUTER_DIRECTORY_CHANGED = "com.rabi.link.computers.DIRECTORY_CHANGED";
    static final String ACTION_RELAY_EVENTS_READY = "com.rabi.link.relay.EVENTS_READY";
    static final String ACTION_ROUTE_AGENT_ACTIVITY_CHANGED = "com.rabi.link.conversation.AGENT_ACTIVITY_CHANGED";
    static final String ACTION_PC_HISTORY_INVALIDATED = "com.rabi.link.history.INVALIDATED";
    static final String EXTRA_ACCOUNT_SCOPE = "accountScope";
    static final String EXTRA_ACTIVITY_WORKER_ID = "workerId";
    static final String EXTRA_HISTORY_WORKER_GUID = "workerGuid";
    static final String EXTRA_ACTIVITY_ROUTE_ID = "wireRouteId";
    static final String EXTRA_AGENT_ACTIVITY = "agentActivity";
    private static volatile RabiConversationService currentInstance;

    public static void widgetPreferenceChanged(boolean enabled) {
        RabiConversationService service = currentInstance;
        if (service == null || service.shutdownComplete || !service.voiceServiceActive || service.voiceCall != null) return;
        if (service.glassController != null) {
            service.stopGlassesBackend();
            service.reconcileAudioSource();
        }
        if (enabled) service.startGlassesBackend();
    }

    private volatile Runnable interruptReply;
    public static void interruptWidgetPlayback() {
        RabiConversationService service = currentInstance;
        Runnable stop = service == null ? null : service.interruptReply;
        if (stop != null) stop.run();
    }

    private com.rabi.link.modules.rokid.RabiDeviceAgentWakeConsumer deviceAgentWake;
    private com.rabi.link.transport.RabiManagerHttpTransport managerHttpTransport;
    private com.rabi.link.transport.RabiPhoneEyeBridge phoneEyeBridge;
    public static synchronized org.json.JSONObject openPhoneEyeBridge() {
        RabiConversationService current = currentInstance;
        if (current == null || current.shutdownComplete) throw new IllegalStateException("PHONE_SERVICE_REQUIRED");
        if (current.phoneEyeBridge == null || !current.phoneEyeBridge.isCurrent()) {
            if (current.phoneEyeBridge != null) current.phoneEyeBridge.close();
            current.phoneEyeBridge = new com.rabi.link.transport.RabiPhoneEyeBridge(current);
        }
        return current.phoneEyeBridge.connectionInfo();
    }
    public static void pauseForLocalCapture() {
        RabiConversationService current = currentInstance;
        if (current != null) pauseRecording(current);
    }
    public static final String ACTION_ASR = "com.rabi.link.recording.ASR";
    public static final String ACTION_RECORD = "com.rabi.link.recording.START";
    public static final String ACTION_PAUSE_RECORD = "com.rabi.link.recording.PAUSE";
    public static final String ACTION_HEALTH = "com.rabi.link.recording.HEALTH";
    public static final String ACTION_MARK = "com.rabi.link.recording.MARK";
    public static final String ACTION_CALL_START = "com.rabi.link.call.START";
    public static final String ACTION_CALL_END = "com.rabi.link.call.END";
    public static final String ACTION_CALL_MUTE = "com.rabi.link.call.MUTE";
    private volatile RabiVoiceCallSession voiceCall;
    private RabiLinkRelayConfig voiceCallRelay;
    private volatile AudioTrack callPlaybackTrack;
    private volatile CountDownLatch callPlaybackCompleted;
    private boolean callStarting;

    public static void startVoiceCall(Context context, String workerId, String routeId) {
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_CALL_START)
                .putExtra("callWorkerId", workerId).putExtra(EXTRA_ROUTE_PROFILE_ID, routeId));
    }
    public static void endVoiceCall(Context context) {
        context.startService(new Intent(context, RabiConversationService.class).setAction(ACTION_CALL_END));
    }
    public static void muteVoiceCall(Context context) {
        context.startService(new Intent(context, RabiConversationService.class).setAction(ACTION_CALL_MUTE));
    }

    /** Call intent is ephemeral. User recording settings remain the durable source for restoration. */
    private AllDayRecordingSettings recordingSettings() {
        AllDayRecordingSettings saved = AllDayRecordingSettings.load(this);
        RabiVoiceCallSession call = voiceCall;
        return call == null ? saved : new AllDayRecordingSettings(true, "audio", "mobile", "transcribe",
                call.routeId, saved.healthEnabled, true, false, saved.windowStartedAt);
    }
    private void callStatus(String state, String detail) {
        getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit().putString("callState", state)
                .putBoolean("callActive", voiceCall != null)
                .putString("callStatus", detail).putBoolean("callMuted", voiceCall != null && voiceCall.muted)
                .putLong("updatedAt", System.currentTimeMillis()).apply();
        broadcastRuntimeUpdated();
    }
    private void beginVoiceCall(String worker, String route) {
        if (worker == null || worker.isEmpty() || route == null || route.isEmpty()) { callStatus("error", "未取得明确的电脑和路线，未启动通话"); return; }
        if (voiceCall != null || callStarting) { updateStatus("已有通话，请先挂断"); return; }
        getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit().putString("callRouteId", route).apply();
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            callStatus("error", "麦克风权限未授予，未启动通话"); return;
        }
        RabiLinkRelayConfig relay = RabiLinkRelaySettings.load(this);
        com.rabiroute.sdk.RabiRouteInfo target = null;
        for (com.rabiroute.sdk.RabiRouteInfo item : RabiRouteMetadataCache.INSTANCE.load(this, relay)) if (route.equals(item.getId())) target = item;
        if (!relay.getConfigured() || target == null || !target.getRawJson().optBoolean("chatAvailable")
                || target.getRawJson().optInt("voiceCallProtocol") != 1 || !worker.equals(target.getRawJson().optString("ownerWorkerId"))) {
            callStatus("error", "电脑未确认通话合同或路线不可用，请刷新会话并检查详情"); return;
        }
        voiceCall = new RabiVoiceCallSession(worker, route, RabiConversationRules.INSTANCE.wireRouteId(target));
        voiceCallRelay = relay;
        callStarting = true;
        getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit().putString("callId", voiceCall.id)
                .putString("callRouteId", route).putString("callWorkerId", worker).apply();
        callStatus("connecting", "正在保存原记录，连接所选电脑与路线");
        backend.queueDiagnostic("conversation.call_start", "info", "live voice capture requested");
        pauseRecordingInternal(() -> { callStarting = false; applyRecording(); });
    }
    private void finishVoiceCall(boolean restoreRecording) {
        RabiVoiceCallSession call = voiceCall;
        if (call == null) return;
        endCallPlayback(call);
        voiceCall = null; voiceCallRelay = null; callStarting = false;
        callStatus("ended", "通话已挂断；已送达的 Agent 任务可能继续，迟到回复保留为消息");
        backend.queueDiagnostic("conversation.call_end", "info", "live input and automatic playback fenced");
        pauseRecordingInternal(restoreRecording && AllDayRecordingSettings.load(this).running ? this::applyRecording : null);
    }
    private void endCallPlayback(RabiVoiceCallSession call) {
        synchronized (call) {
            call.ended = true;
            AudioTrack track = callPlaybackTrack;
            if (track != null) try { track.pause(); } catch (Throwable ignored) { }
            CountDownLatch completed = callPlaybackCompleted;
            if (completed != null) completed.countDown();
        }
    }
    private RabiLiveRecordingController videoController;
    private WearableHealthController healthController;
    private com.rabi.link.location.LocationController locationController;
    private boolean locationForegroundActive;
    private static final String ACTION_LOCATION = "com.rabi.link.location.REFRESH";

    /** Invoked by the visible settings screen, without interrupting audio/video. */
    public static void refreshLocation(Context context) {
        if (AllDayRecordingSettings.load(context).running)
            context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_LOCATION));
    }
    private com.rabi.link.modules.rokid.VideoAudioDerivation videoAudio;
    private AllDayRecordingSettings videoBinding;
    private String videoCaptureId = "";
    private com.rabi.link.modules.rokid.RabiGlassStatusPublisher glassStatusPublisher;
    private boolean captureTransition;
    private volatile long captureGeneration;
    private volatile long glassesGeneration;
    private volatile long glassesCaptureGeneration;
    private boolean glassesAudioStarted;
    private boolean glassesConnected;
    private long lastGlassRetryAt;
    private final com.rabi.link.recording.AutomaticAudioSource automaticSource = new com.rabi.link.recording.AutomaticAudioSource();
    private final Runnable audioSourceWatchdog = new Runnable() {
        @Override public void run() {
            if (shutdownComplete || !AllDayRecordingSettings.load(RabiConversationService.this).running) return;
            reconcileAudioSource();
            long now = android.os.SystemClock.elapsedRealtime();
            if ("mobile".equals(automaticSource.preferred(now)) && now - lastGlassRetryAt >= 30000) {
                lastGlassRetryAt = now;
                try {
                    if (glassController == null) startGlassesBackend();
                    else if (glassesConnected) {
                        glassController.stopAudioStream();
                        glassesAudioStarted = glassController.startAudioStream();
                    }
                } catch (RuntimeException error) {
                    updateRuntime("glasses", "眼镜暂不可用 · 使用手机，稍后重试");
                }
            }
            notificationHandler.postDelayed(this, 1000);
        }
    };
    private String activeCaptureSource = "mobile";
    private boolean stopAfterCapture;
    private boolean captureSaveFailed;
    private String captureFailure = "";
    private String terminalCaptureError = "";
    private long lastCaptureUiAt;
    private String captureRecordId = "";
    private String captureStatus = "全天记录已暂停";

    public static RabiLiveRecordingController currentVideo() {
        RabiConversationService current = currentInstance;
        return current == null ? null : current.videoController;
    }
    private static long recordingStartPendingUntil;
    /** Persisted intent is not evidence of a live microphone owner after an app update or process death. */
    public static boolean evictArchivedAudio(java.io.File file) throws Exception {
        RabiConversationService current = currentInstance;
        return current != null && current.backend != null && current.backend.evictArchivedAudio(file);
    }
    public static boolean recordingOwnerAvailable() {
        return (currentInstance != null && !currentInstance.shutdownComplete)
                || android.os.SystemClock.elapsedRealtime() < recordingStartPendingUntil;
    }
    public static boolean recoveringRecording() {
        RabiConversationService current = currentInstance;
        return (current != null && !current.initialized && !current.shutdownComplete)
                || android.os.SystemClock.elapsedRealtime() < recordingStartPendingUntil;
    }
    /** Called only from a resumed Activity, where Android permits microphone foreground work. */
    public static void resumeRecordingFromForeground(Context context) {
        AllDayRecordingSettings settings = AllDayRecordingSettings.load(context);
        if (!settings.autoResume && !settings.running) return;
        RabiConversationService current = currentInstance;
        if (android.os.SystemClock.elapsedRealtime() < recordingStartPendingUntil
                || (current != null && !current.shutdownComplete && (current.captureTransition
                    || current.voiceServiceActive || (current.videoController != null && current.videoController.getActive())
                    || ("health".equals(settings.mode) && settings.running)
                    || (current.locationController != null && current.locationController.isActive())))) return;
        if ("audio".equals(settings.mode) && androidx.core.content.ContextCompat.checkSelfPermission(context,
                android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            context.getSharedPreferences("rabi_conversation_runtime", Context.MODE_PRIVATE).edit()
                    .putString("allDayStatus", "记录已开启，等待麦克风权限").apply();
            return;
        }
        try {
            startRecording(context);
            android.app.NotificationManager notifications = context.getSystemService(android.app.NotificationManager.class);
            if (notifications != null) notifications.cancel(701);
        }
        catch (RuntimeException error) {
            context.getSharedPreferences("rabi_conversation_runtime", Context.MODE_PRIVATE).edit()
                    .putString("allDayStatus", "记录已开启，恢复失败；请在记录页重试").apply();
        }
    }
    /** Explicit user intent can be retained while Android is still asking for permissions. */
    public static void rememberRecordingRequest(Context context) {
        AllDayRecordingSettings s = AllDayRecordingSettings.load(context);
        s.withEnabled(true, System.currentTimeMillis()).save(context);
        if (!s.running) context.getSharedPreferences("rabi_conversation_runtime",Context.MODE_PRIVATE).edit()
                .putLong("captureLastReceivedAt",0).putString("allDayStatus","等待启动采集").apply();
    }
    public static void startRecording(Context context) {
        rememberRecordingRequest(context);
        recordingStartPendingUntil = android.os.SystemClock.elapsedRealtime() + 15000;
        try { context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_RECORD)); }
        catch (RuntimeException error) {
            recordingStartPendingUntil = 0;
            AllDayRecordingSettings.load(context).withRunning(false, System.currentTimeMillis()).save(context);
            throw error;
        }
    }
    /** Capture owner facts; the UI must not infer save completion from a disabled switch. */
    public static boolean recordingSaveInProgress() {
        RabiConversationService service = currentInstance;
        return service != null && service.captureTransition;
    }
    public static String recordingSaveError() {
        RabiConversationService service = currentInstance;
        if (service == null || service.captureTransition || !service.captureSaveFailed) return "";
        return service.terminalCaptureError.isEmpty() ? "本次记录未能完整保存，请检查存储与设备" : service.terminalCaptureError;
    }
    public static void pauseRecording(Context context) {
        AllDayRecordingSettings s = AllDayRecordingSettings.load(context);
        s.withEnabled(false, System.currentTimeMillis()).save(context);
        context.startService(new Intent(context, RabiConversationService.class).setAction(ACTION_PAUSE_RECORD));
    }

    private static volatile java.util.function.Consumer<byte[]> assistantPcm;

    public static synchronized void observeAssistantPcm(java.util.function.Consumer<byte[]> listener) {
        assistantPcm = listener;
    }

    public static synchronized void releaseAssistantPcm(java.util.function.Consumer<byte[]> listener) {
        if (assistantPcm == listener) assistantPcm = null;
    }

    public static void setAssistantTranscription(Context context, boolean enabled) {
        AllDayRecordingSettings saved = AllDayRecordingSettings.load(context);
        boolean requested = saved.running || saved.autoResume;
        if (!enabled) {
            if (requested && saved.isAssistantAudioTranscription()) pauseRecording(context);
            return;
        }
        if (requested && !saved.isAssistantAudioTranscription())
            throw new IllegalStateException("请先结束当前记录，再开启语音助手");
        if (context.getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).getBoolean("callActive", false))
            throw new IllegalStateException("请先结束当前通话，再开启语音助手");
        if (requested) {
            resumeRecordingFromForeground(context);
            return;
        }
        if (!saved.isAssistantAudioTranscription()) {
            new AllDayRecordingSettings(false, "audio", saved.source, "transcribe", saved.routeProfileId,
                    saved.healthEnabled, true, false, saved.windowStartedAt).save(context);
        }
        startRecording(context);
    }
    public static void syncHealth(Context context) {
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_HEALTH));
    }
    public static void markRecording(Context context) {
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_MARK));
    }
    public static final String ACTION_START = "com.rabi.link.conversation.START";
    public static final String ACTION_STOP = "com.rabi.link.conversation.STOP";
    public static final String ACTION_REVIEW = "com.rabi.link.conversation.REVIEW";
    public static final String ACTION_REFRESH_NOTIFICATION = "com.rabi.link.conversation.REFRESH_NOTIFICATION";
    public static final String ACTION_MEDIA = "com.rabi.link.conversation.MEDIA";
    public static final String ACTION_TEXT = "com.rabi.link.conversation.TEXT";
    public static final String ACTION_RETRY = "com.rabi.link.conversation.RETRY";
    public static final String ACTION_CONFIG = "com.rabi.link.conversation.CONFIG";
    public static final String ACTION_RESTORE = "com.rabi.link.conversation.RESTORE";
    public static final String ACTION_PREFERENCE = "com.rabi.link.conversation.PREFERENCE";
    public static final String ACTION_REPLAY_TTS = "com.rabi.link.conversation.REPLAY_TTS";
    public static final String ACTION_CLEAR_AUDIO_QUARANTINE = "com.rabi.link.conversation.CLEAR_AUDIO_QUARANTINE";
    private static final String LISTENING_CHANNEL = "rabi_all_day_status";
    private static final int REVIEW_NOTIFICATION_ID = 7422;
    private static final long REVIEW_NOTIFICATION_REFRESH_MS = 6L * 60L * 60L * 1000L;
    private static final long NETWORK_EVENT_FALLBACK_CHECK_MS = 5L * 60L * 1000L;
    private static final String EXTRA_ROUTE_PROFILE_ID = "route_profile_id";
    private static final String EXTRA_CLIENT_MESSAGE_ID = "client_message_id";
    private static final String EXTRA_PROACTIVITY_PREFERENCE = "proactivity_preference";
    private static final String EXTRA_TTS_MESSAGE_ID = "tts_message_id";
    private static final String EXTRA_TTS_LOCAL_PATH = "tts_local_path";
    private static final long MAX_REPLAY_WAV_BYTES = 32L * 1024L * 1024L;

    private RabiPhoneAudioCapture phoneAudioCapture;
    private RabiMobileSpeechArchive speechArchive;
    private volatile RabiGlassPcBackend backend;
    private volatile com.rabi.link.recording.RecordingArchiveSession archiveSession;
    private static volatile java.util.concurrent.CompletableFuture<Void> archiveShutdownBarrier = java.util.concurrent.CompletableFuture.completedFuture(null);
    private static int offlineReadCount;
    private static java.util.concurrent.CompletableFuture<Void> offlineReadPrerequisite;
    private static java.util.concurrent.CompletableFuture<Void> offlineReadDrained;
    /** null means ownership unavailable; legacy workers must defer rather than guess. */
    public static Boolean archiveOwnership(String captureId) {
        RabiConversationService service = currentInstance;
        return service == null || service.backend == null ? null : service.backend.archiveOwnership(captureId);
    }
    public static org.json.JSONArray archivePendingSummaries(com.rabi.link.recording.RecordingArchiveCoordinator.Target target, int limit) {
        RabiConversationService service = currentInstance;
        if (service == null || service.backend == null) return null;
        try { return service.backend.archivePendingSummaries(target, limit); }
        catch (Exception unavailable) { return null; }
    }
    public static AutoCloseable pinLocalEvents(java.util.Collection<String> ids) throws Exception {
        for(String id : ids) if(id == null || !id.matches("[A-Za-z0-9_-]{1,120}")) throw new IllegalArgumentException("record id");
        java.util.concurrent.CompletableFuture<Void> prerequisite;
        java.util.concurrent.CompletableFuture<Void> releaseGroup;
        synchronized(RabiConversationService.class) {
            RabiConversationService service = currentInstance;
            if(service != null) {
                if(service.backend == null || service.shutdownComplete) throw new IllegalStateException("正在恢复本机记录，请稍后重试");
                return service.backend.pinLocalEvents(ids);
            }
            // No writer exists. Reuse its lifecycle barrier rather than starting capture or a second spool.
            // A service created during this export waits until the read lease has been released.
            if(offlineReadCount == 0) {
                offlineReadPrerequisite = archiveShutdownBarrier;
                offlineReadDrained = new java.util.concurrent.CompletableFuture<>();
                archiveShutdownBarrier = offlineReadPrerequisite.thenCombine(offlineReadDrained,(a,b) -> null);
            }
            prerequisite = offlineReadPrerequisite;
            releaseGroup = offlineReadDrained;
            offlineReadCount++;
        }
        java.util.concurrent.atomic.AtomicBoolean closed = new java.util.concurrent.atomic.AtomicBoolean();
        AutoCloseable lease = () -> {
            if(!closed.compareAndSet(false,true)) return;
            synchronized(RabiConversationService.class) { if(--offlineReadCount == 0) releaseGroup.complete(null); }
        };
        try { prerequisite.join(); }
        catch(RuntimeException failure) { lease.close(); throw failure; }
        return lease;
    }
    public static void kickArchive() {
        RabiConversationService service = currentInstance;
        if (service != null && service.archiveSession != null) service.archiveSession.kick();
    }
    public static void authorizeArchiveHistory(String captureId) throws Exception {
        RabiConversationService service = currentInstance;
        if (service == null || service.archiveSession == null) throw new IllegalStateException("recording writer unavailable");
        service.archiveSession.authorizeHistory(captureId);
    }
    private final java.util.concurrent.ExecutorService initializationExecutor = java.util.concurrent.Executors.newSingleThreadExecutor();
    private final java.util.ArrayDeque<Runnable> pendingStarts = new java.util.ArrayDeque<>();
    private volatile boolean initialized;
    private boolean initializing;
    private RabiChatStore chatStore;
    private RokidCxrController glassController;
    private RabiGlassBridge glassBridge;
    private volatile com.rabi.link.modules.rokid.RabiGlassTextOutput activeGlassTextOutput;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private volatile boolean shutdownComplete;
    private boolean networkKnownOffline;
    private boolean networkFallbackCheckScheduled;
    private boolean voiceServiceActive;
    private final Object phonePlaybackLock = new Object();
    private final Set<String> pendingTtsReplayIds = Collections.synchronizedSet(new HashSet<>());
    private RabiConversationSettings.InputMode inputMode = RabiConversationSettings.InputMode.PAUSED;
    private final android.os.Handler notificationHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable reviewNotificationRefresh = new Runnable() {
        @Override public void run() {
            postReviewShortcut();
            notificationHandler.postDelayed(this, REVIEW_NOTIFICATION_REFRESH_MS);
        }
    };
    private final Runnable networkEventFallbackCheck = new Runnable() {
        @Override public void run() {
            networkFallbackCheckScheduled = false;
            if (shutdownComplete || !networkKnownOffline) return;
            ConnectivityManager manager = connectivityManager;
            RabiGlassPcBackend target = backend;
            try {
                if (manager != null && manager.getActiveNetwork() != null) {
                    networkKnownOffline = false;
                    MobileAgentSync.connectivity(true);
                    if (target != null) target.onNetworkAvailable();
                    return;
                }
            } catch (Throwable ignored) { }
            scheduleNetworkEventFallbackCheck();
        }
    };

    public static void start(Context context) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        Intent intent = new Intent(context, RabiConversationService.class).setAction(ACTION_START);
        context.startForegroundService(intent);
    }

    public static void stop(Context context) {
        RabiConversationServiceState.setRestoreEnabled(context, false);
        context.startService(new Intent(context, RabiConversationService.class).setAction(ACTION_STOP));
    }

    public static void requestReview(Context context) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_REVIEW));
    }

    public static void enqueueMedia(Context context, Uri uri, String contentType, String routeProfileId) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        Intent intent = new Intent(context, RabiConversationService.class).setAction(ACTION_MEDIA)
                .setData(uri).putExtra("contentType", contentType == null ? "application/octet-stream" : contentType)
                .putExtra(EXTRA_ROUTE_PROFILE_ID, routeProfileId == null ? "" : routeProfileId)
                .putExtra(EXTRA_CLIENT_MESSAGE_ID, "phone-media-" + System.currentTimeMillis() + "-" + UUID.randomUUID())
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        context.startForegroundService(intent);
    }

    public static void enqueueMedia(Context context, Uri uri, String contentType) {
        enqueueMedia(context, uri, contentType, RabiConversationTarget.load(context));
    }

    public static void sendText(Context context, String text, String routeProfileId) {
        sendText(context, text, routeProfileId, "phone-text-" + System.currentTimeMillis() + "-" + UUID.randomUUID(), "", "", false);
    }

    public static void sendQuestionAnswer(Context context, String text, String routeProfileId, String clientMessageId, String questionId, String optionId, boolean skipped) {
        sendText(context, text, routeProfileId, clientMessageId, questionId, optionId, skipped);
    }

    private static void sendText(Context context, String text, String routeProfileId, String clientMessageId, String questionId, String optionId, boolean skipped) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_TEXT)
                .putExtra("text", text == null ? "" : text)
                .putExtra(EXTRA_ROUTE_PROFILE_ID, routeProfileId == null ? "" : routeProfileId)
                .putExtra(EXTRA_CLIENT_MESSAGE_ID, clientMessageId)
                .putExtra("questionId", questionId).putExtra("questionOptionId", optionId).putExtra("questionSkipped", skipped));
    }

    public static void sendText(Context context, String text) {
        sendText(context, text, RabiConversationTarget.load(context));
    }

    public static void sendConfigurationRequest(Context context, String text, String routeProfileId) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_CONFIG)
                .putExtra("text", text == null ? "" : text)
                .putExtra(EXTRA_ROUTE_PROFILE_ID, routeProfileId == null ? "" : routeProfileId)
                .putExtra(EXTRA_CLIENT_MESSAGE_ID, "phone-config-" + System.currentTimeMillis() + "-" + UUID.randomUUID()));
    }

    public static void sendConfigurationRequest(Context context, String text) {
        sendConfigurationRequest(context, text, RabiConversationTarget.load(context));
    }
    public static void retryFailed(Context context) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_RETRY));
    }

    /** Retry the existing durable item without creating another message or changing its destination. */
    public static void retryMessage(Context context, String clientMessageId, String routeProfileId) {
        if (clientMessageId == null || clientMessageId.trim().isEmpty() || routeProfileId == null || routeProfileId.trim().isEmpty())
            throw new IllegalArgumentException("缺少原消息或会话标识");
        RabiConversationServiceState.setRestoreEnabled(context, true);
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_RETRY)
                .putExtra(EXTRA_CLIENT_MESSAGE_ID, clientMessageId).putExtra(EXTRA_ROUTE_PROFILE_ID, routeProfileId));
    }

    /** Replays only the locally retained WAV belonging to an Agent TTS chat message. */
    public static void replayTts(Context context, String messageId, String localPath) {
        Intent intent = new Intent(context, RabiConversationService.class).setAction(ACTION_REPLAY_TTS)
                .putExtra(EXTRA_TTS_MESSAGE_ID, messageId == null ? "" : messageId)
                .putExtra(EXTRA_TTS_LOCAL_PATH, localPath == null ? "" : localPath);
        context.startForegroundService(intent);
    }

    public static void restoreAfterBoot(Context context) {
        context.startForegroundService(new Intent(context, RabiConversationService.class).setAction(ACTION_RESTORE));
    }

    public static void clearAudioQuarantineAfterUserConfirmation(Context context) {
        context.startForegroundService(new Intent(context, RabiConversationService.class)
                .setAction(ACTION_CLEAR_AUDIO_QUARANTINE));
    }

    @Override
    public void onCreate() {
        synchronized(RabiConversationService.class) { currentInstance = this; }
        getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit().putString("callState", "ended")
                .putBoolean("callActive", false)
                .putString("callStatus", "没有进行中的通话").apply();
        super.onCreate();
        MobileAgentSync.startService(this);
        com.rabi.link.assistant.MobileVoiceSettings.retry(this);
        managerHttpTransport = new com.rabi.link.transport.RabiManagerHttpTransport(this);
        deviceAgentWake = new com.rabi.link.modules.rokid.RabiDeviceAgentWakeConsumer(this, () -> glassController,
                managerHttpTransport, state -> updateRuntime("deviceAgentWake", state));
        com.rabi.link.recording.RecordingResourceCache.start(this);
        createChannel();
        chatStore = new RabiChatStore(this);
        glassStatusPublisher = new com.rabi.link.modules.rokid.RabiGlassStatusPublisher(this, () -> {
            if (glassStatusPublisher != null) updateRuntime("glassDeviceStatus", glassStatusPublisher.getStatus());
        }, managerHttpTransport);
        phoneAudioCapture = new RabiPhoneAudioCapture(this, new RabiPhoneAudioCapture.Listener() {
            @Override public void onPcm(byte[] pcm) {
                RabiVoiceCallSession call = voiceCall;
                if (call != null && call.muted) return;
                if (backend != null && inputMode == RabiConversationSettings.InputMode.PHONE) {
                    backend.streamPcmFromSource(pcm, RabiGlassPcBackend.SOURCE_PHONE);
                    captureReceived(pcm);
                }
            }
            @Override public void onPlaybackSuppressed() { }
            @Override public void onGap(String reason, long estimatedBytes) {
                RabiGlassPcBackend target = backend;
                if (target != null) target.recordAudioGap(reason, estimatedBytes, RabiGlassPcBackend.SOURCE_PHONE);
            }
            @Override public void onStatus(String status) { updateStatus(status); }
            @Override public void onDiagnostic(String event, String level, String state) {
                RabiGlassPcBackend target = backend;
                if (target != null) target.queueDiagnostic(event, level, state);
            }
        });
    }

    /** Queue recovery can inspect many files. It must never run on Android's main thread. */
    private void initializeBackend() {
        // This method runs on initializationExecutor, not main. Never overlap spool owners.
        archiveShutdownBarrier.join();
        if (shutdownComplete) return;
        speechArchive = RabiMobileSpeechArchive.tryCreate(this);
        com.rabi.link.modules.rokid.RabiRecordingEventSync.wake(this);
        if (speechArchive != null) try { speechArchive.cleanup(); }
        catch (Throwable ignored) { }
        backend = new RabiGlassPcBackend(this, new RabiGlassPcBackend.Listener() {
            @Override public void onStatus(String status) { updateStatus(status); if (glassBridge != null) glassBridge.sendGlassAudioStatus(status); }
            @Override public void onTranscript(String text, String routeProfileId) { chatStore.append(null, "user", "voice", text, "", "audio/pcm", routeProfileId); updateRuntime("transcript", text); if (glassBridge != null) glassBridge.sendGlassTranscript(text); updateStatus("识别 · " + shortText(text)); }
            @Override public void onRecordingAsrRequest(String captureId, String eventId, long endedAt, boolean started) {
                notificationHandler.post(() -> assistantVoice(captureId, eventId, endedAt, started, null));
            }
            @Override public void onFinalRecordingTranscript(String captureId, String eventId, String text, long endedAt) {
                notificationHandler.post(() -> {
                    RabiVoiceCallSession call = voiceCall;
                    if (call == null) {
                        assistantVoice(captureId, eventId, endedAt, false, text);
                        return;
                    }
                    if (text == null || text.trim().isEmpty()) return;
                    String id = call.admit(captureId, eventId, endedAt, System.currentTimeMillis());
                    if (id.isEmpty()) return;
                    chatStore.append(id, "user", "voice", text, "", "audio/pcm", call.routeId);
                    backend.submitText(text, call.routeId, id);
                    callStatus("waiting", "转写已入队，等待投递与 Agent 回复");
                });
            }
            @Override public boolean acceptsLiveInput(String id) {
                RabiVoiceCallSession call = voiceCall;
                return call != null && call.acceptsInput(id, System.currentTimeMillis());
            }
            @Override public void onLiveInputAccepted(String id, String taskId) {
                String[] parts = id.split("\\.");
                if (parts.length == 6 && !taskId.isEmpty() && !getSharedPreferences("rabi_voice_call_history", MODE_PRIVATE).edit()
                        .putString("task:" + taskId, parts[1]).commit()) throw new IllegalStateException("通话关联保存失败");
            }
            @Override public String replyCallId(org.json.JSONObject item) {
                org.json.JSONObject metadata = item.optJSONObject("metadata");
                String task = item.optString("taskId");
                if (task.isEmpty() && metadata != null) task = metadata.optString("messageId", metadata.optString("sourceMessageId"));
                if (task.startsWith("rabi-call-v1.")) {
                    String[] parts = task.split("\\.");
                    if (parts.length == 6) return parts[1];
                }
                return getSharedPreferences("rabi_voice_call_history", MODE_PRIVATE).getString("task:" + task, "");
            }
            @Override public boolean phoneCallReply(org.json.JSONObject item) {
                RabiVoiceCallSession call = voiceCall;
                return call != null && call.acceptsReply(replyCallId(item), item.optString("routeProfileId"));
            }
            @Override public boolean synthesizeReply(org.json.JSONObject item) {
                String id = replyCallId(item);
                return id.isEmpty() || phoneCallReply(item);
            }
            @Override public void onDeliveryState(String clientMessageId, String routeProfileId, String state, String failure) {
                chatStore.updateDelivery(clientMessageId, state, failure);
                switch (state) {
                    case "failed": GlassWidgetLink.event("delivery", "发送失败", state); break;
                    case "unconfirmed": GlassWidgetLink.event("delivery", "送达待确认", state); break;
                    case "submitted": GlassWidgetLink.event("delivery", "已提交回答", state); break;
                    case "waiting_connection": GlassWidgetLink.event("delivery", "等待连接", state); break;
                }
                updateRuntime("delivery", state + (failure == null || failure.trim().isEmpty() ? "" : " · " + friendlyError(failure)));
            }
            @Override public RabiGlassPcBackend.ReplyDeliveryResult onQuestion(String messageId, String routeProfileId, String text, org.json.JSONObject question) {
                chatStore.appendQuestion(messageId, routeProfileId, text, question);
                if (!shutdownComplete && currentInstance == RabiConversationService.this)
                    GlassWidgetLink.question(messageId, text, question);
                showAgentMessage(messageId, routeProfileId, text);
                return new RabiGlassPcBackend.ReplyDeliveryResult(true, false, false, RabiGlassPcBackend.SOURCE_PHONE, "");
            }
            @Override public void onQuestionSubmitted(String questionId) {
                if (!shutdownComplete && currentInstance == RabiConversationService.this)
                    GlassWidgetLink.dismissQuestion(questionId);
            }
            @Override public boolean onRoleChatNotice(String workerId, String routeId, String messageId) {
                if (workerId.isEmpty() || routeId.isEmpty()) return false;
                return RoleChatCache.INSTANCE.syncNotice(RabiConversationService.this,
                        RabiLinkRelaySettings.load(RabiConversationService.this), workerId, routeId, messageId,
                        (id, conversation, text) -> {
                            GlassWidgetLink.event("reply", text);
                            showAgentMessage(id, conversation, text);
                            return kotlin.Unit.INSTANCE;
                        });
            }
            @Override public RabiGlassPcBackend.ReplyDeliveryResult onReply(String messageId, String routeProfileId, String text, byte[] pcm, org.json.JSONArray attachments) {
                return onReply(messageId, messageId, routeProfileId, text, pcm, attachments);
            }
            @Override public RabiGlassPcBackend.ReplyDeliveryResult onReply(String transportId, String messageId, String routeProfileId, String text, byte[] pcm, org.json.JSONArray attachments) {
                String ttsPath = persistTtsMessage(text, routeProfileId, pcm);
                if ((text != null && !text.trim().isEmpty()) || (pcm != null && pcm.length > 0)) {
                    chatStore.append(messageId, "assistant", pcm != null && pcm.length > 0 ? "tts" : "text", text,
                            pcm != null && pcm.length > 0 ? "Agent-TTS.wav" : "", pcm != null && pcm.length > 0 ? "audio/wav" : "text/plain", routeProfileId, ttsPath);
                    if (pcm != null && pcm.length > 0 && !ttsPath.isEmpty()) chatStore.attachReplyAudio(messageId, ttsPath);
                }
                for (int index = 0; attachments != null && index < attachments.length(); index++) {
                    org.json.JSONObject item = attachments.optJSONObject(index); if (item == null) continue;
                    chatStore.append(messageId + ":attachment:" + index, "assistant", item.optString("kind", "file"), "",
                            item.optString("fileName", "attachment.bin"), item.optString("contentType", "application/octet-stream"),
                            routeProfileId, item.optString("localPath", ""));
                }
                String replySummary = text == null || text.trim().isEmpty()
                        ? "Agent 发来了 " + (attachments == null ? 0 : attachments.length()) + " 个附件"
                        : text;
                GlassWidgetLink.event("reply", replySummary);
                updateRuntime("reply", replySummary); showAgentMessage(messageId, routeProfileId, replySummary);
                String replyCall = getSharedPreferences("rabi_glass_phone_backend", MODE_PRIVATE).getString("replyCall:" + transportId, "");
                RabiVoiceCallSession call = voiceCall;
                boolean liveReply = call != null && call.acceptsReply(replyCall, routeProfileId);
                if (!liveReply && !GlassWidgetLink.enabled(RabiConversationService.this) && com.rabi.link.modules.rokid.RabiGlassTextOutput.enabled(RabiConversationService.this)
                        && text != null && !text.trim().isEmpty()) {
                    // Capture owns its CXR session; text must not silently replace an active recorder.
                    boolean displayed = false;
                    if (glassController == null && (videoController == null || !videoController.getActive())) {
                        com.rabi.link.modules.rokid.RabiGlassTextOutput output = new com.rabi.link.modules.rokid.RabiGlassTextOutput(RabiConversationService.this);
                        activeGlassTextOutput = output;
                        try { displayed = output.deliver(messageId, text); }
                        finally { output.close(); activeGlassTextOutput = null; }
                    }
                    updateRuntime("glassText", displayed ? "眼镜已显示文字" : "眼镜未确认显示，等待重试或释放采集通道");
                    return new RabiGlassPcBackend.ReplyDeliveryResult(displayed, false, false,
                            RabiGlassPcBackend.SOURCE_GLASSES, "");
                }
                if (inputMode == RabiConversationSettings.InputMode.GLASSES && glassBridge != null) {
                    glassBridge.sendGlassReplyText(replySummary);
                }
                return playReplyAudio(messageId, pcm, replyCall, call, liveReply);
            }
            @Override public RabiGlassPcBackend.ReplyDeliveryResult onReplyAudio(String messageId, String routeProfileId, String text, byte[] pcm) {
                String ttsPath = persistTtsMessage(text, routeProfileId, pcm);
                if (!chatStore.attachReplyAudio(messageId, ttsPath)) {
                    return new RabiGlassPcBackend.ReplyDeliveryResult(true, false, false, RabiGlassPcBackend.SOURCE_PHONE, "");
                }
                return playReplyAudio(messageId, pcm, "", voiceCall, false);
            }
            @Override public void onReplyAudioFailed(String messageId, String failure) {
                onReplyAudioFailed(messageId, messageId, failure);
            }
            @Override public void onReplyAudioFailed(String transportId, String messageId, String failure) {
                String detail = friendlyError(failure);
                chatStore.updatePlayback(messageId, "failed", detail);
                updateRuntime("ttsPlayback", "回复已收取 · 语音合成失败 · " + detail);
                RabiVoiceCallSession call = voiceCall;
                String callId = getSharedPreferences("rabi_glass_phone_backend", MODE_PRIVATE).getString("replyCall:" + transportId, "");
                if (call != null && call.acceptsReply(callId, call.routeId)) callStatus("error", "回复已收取 · " + detail);
            }
            private RabiGlassPcBackend.ReplyDeliveryResult playReplyAudio(String messageId, byte[] pcm, String replyCall,
                                                                           RabiVoiceCallSession call, boolean liveReply) {
                RabiConversationSettings settings = RabiConversationSettings.load(RabiConversationService.this);
                boolean playbackRequested = (liveReply || (call == null && replyCall.isEmpty() && settings.autoPlayAgentVoice)) && pcm != null && pcm.length > 0;
                boolean played = false;
                boolean glassesOutput = !liveReply && inputMode == RabiConversationSettings.InputMode.GLASSES && glassBridge != null;
                String outputDeviceKind = glassesOutput ? RabiGlassPcBackend.SOURCE_GLASSES : RabiGlassPcBackend.SOURCE_PHONE;
                String playbackFailure = "";
                if (playbackRequested) {
                    chatStore.updatePlayback(messageId, "playing", "");
                    if (glassesOutput) {
                        played = glassBridge != null && glassBridge.sendAudioPcmToGlass(messageId, pcm);
                        if (!played) playbackFailure = glassBridge == null ? "眼镜播放通道未连接" : "眼镜未确认播放完成";
                    } else {
                        if (liveReply) callStatus("speaking", "手机正在播报；播报期间暂停收音，暂不支持自然插话");
                        played = playOnPhone(pcm, liveReply ? call : null);
                        if (!played) playbackFailure = "手机未确认播放完成";
                    }
                    chatStore.updatePlayback(messageId, played ? "played" : "failed", playbackFailure);
                    updateRuntime("ttsPlayback", played ? "语音播放完成" : "语音播放失败 · " + playbackFailure);
                    if (liveReply && voiceCall == call && !call.ended) callStatus(played ? (call.muted ? "muted" : "listening") : "error", played ? (call.muted ? "已静音" : "聆听中") : playbackFailure);
                }
                return new RabiGlassPcBackend.ReplyDeliveryResult(true, playbackRequested, played,
                        outputDeviceKind, playbackFailure);
            }
            @Override public void onAccountProfileChanged() {
                sendBroadcast(new Intent(ACTION_ACCOUNT_PROFILE_CHANGED).setPackage(getPackageName()));
            }
            @Override public void onComputerDirectoryChanged() {
                MobileAgentSync.rosterChanged(null);
                sendBroadcast(new Intent(ACTION_COMPUTER_DIRECTORY_CHANGED).setPackage(getPackageName()));
            }
            @Override public void onRelayEventsReady(String accountScope) {
                RabiChatAgentActivity.invalidate(accountScope);
                MobileAgentSync.rosterChanged(accountScope);
                sendBroadcast(new Intent(ACTION_RELAY_EVENTS_READY).setPackage(getPackageName())
                        .putExtra(EXTRA_ACCOUNT_SCOPE, accountScope));
            }
            @Override public void onRouteAgentActivityChanged(String accountScope, String workerId, String routeId, String status) {
                RabiChatAgentActivity.recordEvent(accountScope, workerId, routeId, status);
                MobileAgentSync.routeChanged(accountScope, workerId);
                GlassWidgetLink.activity(accountScope, workerId, routeId, status);
                sendBroadcast(new Intent(ACTION_ROUTE_AGENT_ACTIVITY_CHANGED).setPackage(getPackageName())
                        .putExtra(EXTRA_ACCOUNT_SCOPE, accountScope)
                        .putExtra(EXTRA_ACTIVITY_WORKER_ID, workerId)
                        .putExtra(EXTRA_ACTIVITY_ROUTE_ID, routeId)
                        .putExtra(EXTRA_AGENT_ACTIVITY, status));
            }
            @Override public void onPcHistoryInvalidated(String accountScope, String workerId, String workerGuid) {
                sendBroadcast(new Intent(ACTION_PC_HISTORY_INVALIDATED).setPackage(getPackageName())
                        .putExtra(EXTRA_ACCOUNT_SCOPE, accountScope)
                        .putExtra(EXTRA_ACTIVITY_WORKER_ID, workerId)
                        .putExtra(EXTRA_HISTORY_WORKER_GUID, workerGuid));
            }
            @Override public void onPersonaAvatarChanged(String roleId, String avatarVersion, String avatarUrl) {
                String role = roleId == null ? "" : roleId.trim();
                if (role.isEmpty()) return;
                String version = avatarVersion == null ? "" : avatarVersion.trim();
                getSharedPreferences("rabi_persona_avatars", MODE_PRIVATE).edit()
                        .putString("version:" + role, version)
                        .putBoolean("configured:" + role, !version.isEmpty()).apply();
                sendBroadcast(new Intent(RabiPersonaAvatarEvents.ACTION_CHANGED)
                        .setPackage(getPackageName())
                        .putExtra(RabiPersonaAvatarEvents.EXTRA_ROLE_ID, role)
                        .putExtra(RabiPersonaAvatarEvents.EXTRA_AVATAR_VERSION, version)
                        .putExtra(RabiPersonaAvatarEvents.EXTRA_AVATAR_URL, avatarUrl == null ? "" : avatarUrl.trim()));
            }
            @Override public void onCaptureBlocked(String reason) {
                notificationHandler.post(() -> {
                    captureFailure = reason == null ? "采集被阻止" : reason;
                    terminalCaptureError = captureFailure;
                    if (voiceCall != null) {
                        finishVoiceCall(false);
                        callStatus("error", "通话记录失败，采集已停止 · " + captureFailure);
                        return;
                    }
                    AllDayRecordingSettings.load(RabiConversationService.this).withRunning(false, System.currentTimeMillis()).save(RabiConversationService.this);
                    pauseRecordingInternal(null);
                    setCaptureStatus("采集失败 · " + captureFailure);
                    updateRuntime("error", captureFailure);
                });
            }
            @Override public void onError(String message) {
                updateRuntime("error", friendlyError(message));
                if (voiceCall != null) callStatus("error", "通话连接或处理异常 · " + friendlyError(message));
                updateStatus("错误 · " + friendlyError(message));
                if (backend != null) backend.queueDiagnostic("conversation.error", "error", "conversation backend error");
            }
        });
        archiveSession = new com.rabi.link.recording.RecordingArchiveSession(this, backend);
        backend.attachArchiveSession(archiveSession);
        archiveSession.kick();
    }

    public static void updateProactivityPreference(Context context, String preference) {
        RabiConversationServiceState.setRestoreEnabled(context, true);
        context.startForegroundService(new Intent(context, RabiConversationService.class)
                .setAction(ACTION_PREFERENCE)
                .putExtra(EXTRA_PROACTIVITY_PREFERENCE, preference == null ? "agent_decides" : preference));
    }

    private void registerNetworkEvents() {
        connectivityManager = getSystemService(ConnectivityManager.class);
        if (connectivityManager == null || networkCallback != null) return;
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) {
                markNetworkAvailable();
            }

            @Override public void onLost(Network network) {
                if (connectivityManager != null && connectivityManager.getActiveNetwork() != null) return;
                markNetworkUnavailable();
            }
        };
        try {
            connectivityManager.registerDefaultNetworkCallback(networkCallback, notificationHandler);
            if (connectivityManager.getActiveNetwork() == null) markNetworkUnavailable();
            else markNetworkAvailable();
        } catch (Throwable error) {
            networkCallback = null;
            networkKnownOffline = false;
            cancelNetworkEventFallbackCheck();
            RabiGlassPcBackend target = backend;
            if (target != null) target.onNetworkAvailable();
            updateStatus("系统网络事件不可用 · 保留连接退避恢复");
        }
    }

    private void markNetworkAvailable() {
        networkKnownOffline = false;
        MobileAgentSync.connectivity(true);
        cancelNetworkEventFallbackCheck();
        RabiGlassPcBackend target = backend;
        if (target != null) target.onNetworkAvailable();
        if (voiceCall != null) callStatus("connecting", "网络已恢复，正在确认连接；过期通话输入不补投");
        if (healthController != null) healthController.syncNow();
        if (glassStatusPublisher != null) glassStatusPublisher.onNetworkAvailable();
        if (deviceAgentWake != null) deviceAgentWake.onConnectionAvailable();
        com.rabi.link.recording.RecordingResourceCache.kick();
        drainVideoAudio();
    }

    private void markNetworkUnavailable() {
        networkKnownOffline = true;
        MobileAgentSync.connectivity(false);
        RabiGlassPcBackend target = backend;
        if (target != null) target.onNetworkUnavailable();
        if (voiceCall != null) callStatus("offline", "网络已断开，记录仍保留；超过90秒的输入不交给 Agent");
        scheduleNetworkEventFallbackCheck();
    }

    private void scheduleNetworkEventFallbackCheck() {
        if (shutdownComplete || !networkKnownOffline || networkFallbackCheckScheduled) return;
        networkFallbackCheckScheduled = true;
        // event-driven-allow: known-offline connectivity callback safety check; no business state is read.
        notificationHandler.postDelayed(networkEventFallbackCheck, NETWORK_EVENT_FALLBACK_CHECK_MS);
    }

    private void cancelNetworkEventFallbackCheck() {
        if (!networkFallbackCheckScheduled) return;
        notificationHandler.removeCallbacks(networkEventFallbackCheck);
        networkFallbackCheckScheduled = false;
    }

    private void unregisterNetworkEvents() {
        cancelNetworkEventFallbackCheck();
        networkKnownOffline = false;
        ConnectivityManager manager = connectivityManager;
        ConnectivityManager.NetworkCallback callback = networkCallback;
        networkCallback = null;
        connectivityManager = null;
        if (manager == null || callback == null) return;
        try { manager.unregisterNetworkCallback(callback); }
        catch (Throwable ignored) { }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_RESTORE : intent.getAction();
        // Acquire while-in-use location eligibility before asynchronous queue recovery.
        if ((ACTION_RECORD.equals(action) || ACTION_LOCATION.equals(action))
                && AllDayRecordingSettings.load(this).running
                && com.rabi.link.location.LocationController.requested(this)
                && com.rabi.link.location.LocationController.permitted(this)) {
            locationForegroundActive = true;
            try { promote("正在准备位置记录", voiceServiceActive); }
            catch (SecurityException denied) {
                locationForegroundActive = false;
                updateRuntime("locationStatus", "请在手机前台重新开启位置记录");
            }
        }
        if (intent == null && !initialized) {
            // Android process restoration is not foreground microphone consent.
            AllDayRecordingSettings.load(RabiConversationService.this).withRunning(false, System.currentTimeMillis()).save(RabiConversationService.this);
            captureStatus = "系统恢复后采集已暂停，请打开记录页恢复";
            updateRuntime("allDayStatus", captureStatus);
        }
        if (!initialized && !ACTION_STOP.equals(action)) {
            startForeground(REVIEW_NOTIFICATION_ID, new NotificationCompat.Builder(this, LISTENING_CHANNEL)
                    .setSmallIcon(com.rabi.link.R.drawable.rabiroute_icon).setContentTitle("正在恢复消息记录")
                    .setContentText("后台读取历史队列，等待恢复结果").setOngoing(true).build(),
                    android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                        | (locationForegroundActive ? android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0));
            Intent deferred = intent == null ? null : new Intent(intent);
            pendingStarts.add(() -> onStartCommand(deferred, flags, startId));
            if (!initializing || ACTION_RECORD.equals(action) || ACTION_PAUSE_RECORD.equals(action)) {
                // An explicit start can arrive after the message service began recovering the queue.
                AllDayRecordingSettings saved = AllDayRecordingSettings.load(this);
                if (intent != null && saved.running && "audio".equals(saved.mode)) {
                    getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit()
                            .putLong("captureLastReceivedAt", 0L).putString("actualAudioSource", "")
                            .putString("allDayStatus", "正在恢复录音队列，等待收音").apply();
                }
                ensureResidentAssistant(saved);
            }
            if (!initializing) {
                initializing = true;
                initializationExecutor.execute(() -> {
                    try {
                        initializeBackend();
                        if (shutdownComplete) { if (backend != null) backend.stop(); return; }
                        notificationHandler.post(() -> {
                            if (shutdownComplete) return;
                            initialized = true; initializing = false;
                            videoAudio = new com.rabi.link.modules.rokid.VideoAudioDerivation(this, () -> {
                                if (videoAudio != null && !shutdownComplete) {
                                    updateRuntime("videoProcessing", videoAudio.getStatus());
                                    com.rabi.link.recording.RecordingResourceCache.kick();
        drainVideoAudio();
                                }
                            });
                            ensureHealthController();
                            videoAudio.resume();
                            com.rabi.link.recording.RecordingResourceCache.kick();
        drainVideoAudio();
                            registerNetworkEvents();
                            while (!pendingStarts.isEmpty() && !shutdownComplete) pendingStarts.removeFirst().run();
                        });
                    } catch (Exception error) {
                        notificationHandler.post(() -> {
                            if (shutdownComplete) return;
                            initializing = false; pendingStarts.clear();
                            AllDayRecordingSettings.load(RabiConversationService.this).withRunning(false, System.currentTimeMillis()).save(RabiConversationService.this);
                            setCaptureStatus("队列恢复失败，已保留原文件，未启动采集");
                            updateStatus("消息队列恢复失败，已保留原文件；请稍后重试");
                            android.util.Log.e("RabiConversation", "queue_initialization_failed", error);
                            shutdown(false); stopSelf();
                        });
                    }
                });
            }
            return START_NOT_STICKY;
        }
        updateRuntime("serviceAction", action == null ? ACTION_START : action);
        if (ACTION_STOP.equals(action)) {
            AllDayRecordingSettings.load(RabiConversationService.this).withEnabled(false, System.currentTimeMillis()).save(RabiConversationService.this);
            RabiConversationServiceState.setRestoreEnabled(this, false);
            stopAfterCapture = true;
            if (!initialized) { shutdown(true); return START_NOT_STICKY; }
            pauseRecordingInternal(null);
            return START_NOT_STICKY;
        }
        if (ACTION_CALL_START.equals(action)) {
            beginVoiceCall(intent.getStringExtra("callWorkerId"), intent.getStringExtra(EXTRA_ROUTE_PROFILE_ID));
            return START_STICKY;
        }
        if (ACTION_CALL_END.equals(action)) { finishVoiceCall(true); return START_STICKY; }
        if (ACTION_CALL_MUTE.equals(action)) {
            RabiVoiceCallSession call = voiceCall;
            if (call != null) {
                call.muted = !call.muted;
                backend.recordAudioGap("call_mute_boundary", 0, RabiGlassPcBackend.SOURCE_PHONE);
                boolean speaking = callPlaybackTrack != null;
                callStatus(speaking ? "speaking" : call.muted ? "muted" : "listening",
                        speaking ? (call.muted ? "手机正在播报 · 麦克风已静音" : "手机正在播报 · 播报期间暂停收音")
                                : call.muted ? "麦克风已静音，回复仍可播报" : "聆听中");
            }
            return START_STICKY;
        }
        if (ACTION_RECORD.equals(action) || ACTION_PAUSE_RECORD.equals(action) || ACTION_STOP.equals(action)) finishVoiceCall(false);
        if (ACTION_ASR.equals(action)) {
            promote("正在处理录音转录", false);
            configureBackend();
            backend.start();
            if (AllDayRecordingSettings.load(this).running) applyRecording();
            return START_STICKY;
        }
        if (ACTION_RECORD.equals(action)) {
            applyRecording();
            return START_STICKY;
        }
        if (ACTION_LOCATION.equals(action)) {
            applyLocation();
            promote(captureStatus, voiceServiceActive);
            return START_STICKY;
        }
        if (ACTION_PAUSE_RECORD.equals(action)) {
            AllDayRecordingSettings previous = AllDayRecordingSettings.load(this);
            // Notification pause reaches the service directly. In-app and remote pauses already saved their intent.
            if (previous.isAssistantAudioTranscription() && (previous.running || previous.autoResume))
                com.rabi.link.assistant.MobileVoiceSettings.change(this, false, null);
            previous.withEnabled(false, System.currentTimeMillis()).save(this);
            pauseRecordingInternal(null);
            return START_STICKY;
        }
        if (ACTION_HEALTH.equals(action)) {
            ensureHealthController();
            if (healthController != null) healthController.syncNow();
            promote("健康同步", voiceServiceActive);
            return START_STICKY;
        }
        if (ACTION_MARK.equals(action)) {
            if (!AllDayRecordingSettings.load(this).running || captureTransition) {
                promote(captureStatus, voiceServiceActive);
                return START_STICKY;
            }
            try {
                com.rabi.link.recording.RecordingMarkerStore.add(this, captureRecordId, System.currentTimeMillis());
                updateRuntime("marker", "已标记此刻");
            } catch (Exception error) { updateRuntime("error", "标记保存失败"); }
            promote("已标记此刻", voiceServiceActive);
            return START_STICKY;
        }
        if (!ACTION_RESTORE.equals(action)) {
            RabiConversationServiceState.setRestoreEnabled(this, true);
        }
        if (ACTION_RESTORE.equals(action)) {
            if (voiceServiceActive || captureTransition || (videoController != null && videoController.getActive())
                    || (healthController != null && AllDayRecordingSettings.load(this).running)) {
                // A delayed boot/transport restore must never downgrade an already running
                // user-started microphone session.
                promote(personaDisplayName() + " 移动端持续服务", voiceServiceActive);
                showReviewShortcut();
                if (configureBackend()) backend.start();
                return START_STICKY;
            }
            voiceServiceActive = false;
            pauseAllCaptureModes();
            promote(personaDisplayName() + " 消息连接正常", false);
            showReviewShortcut();
            if (configureBackend()) {
                backend.start();
                updateStatus("消息连接正常 · 语音采集未启动");
            } else {
                updateStatus("等待手机重新配置 RabiLink");
            }
            return START_STICKY;
        }
        if (ACTION_PREFERENCE.equals(action)) {
            promote("正在保存主动性偏好", false);
            showReviewShortcut();
            if (configureBackend()) backend.start();
            backend.submitProactivityPreference(intent.getStringExtra(EXTRA_PROACTIVITY_PREFERENCE));
            return START_STICKY;
        }
        if (ACTION_REFRESH_NOTIFICATION.equals(action)) {
            promote(personaDisplayName() + " 消息连接", false);
            showReviewShortcut();
            return START_STICKY;
        }
        if (ACTION_REVIEW.equals(action)) {
            promote("正在提示 " + personaDisplayName() + " 审阅", false);
            showReviewShortcut();
            if (configureBackend()) backend.start();
            if (backend != null) backend.requestConversationReview();
            return START_STICKY;
        }
        if (ACTION_REPLAY_TTS.equals(action)) {
            promote("正在重播夜雨语音", false);
            String messageId = intent.getStringExtra(EXTRA_TTS_MESSAGE_ID);
            String localPath = intent.getStringExtra(EXTRA_TTS_LOCAL_PATH);
            queueTtsReplay(messageId, localPath);
            return START_STICKY;
        }
        if (ACTION_MEDIA.equals(action)) {
            promote("正在保存媒体到可靠队列", false);
            if (configureBackend()) backend.start();
            Uri uri = intent.getData();
            String contentType = intent.getStringExtra("contentType");
            String routeProfileId = intent.getStringExtra(EXTRA_ROUTE_PROFILE_ID);
            String clientMessageId = intent.getStringExtra(EXTRA_CLIENT_MESSAGE_ID);
            new Thread(() -> enqueueMedia(uri, contentType, routeProfileId, clientMessageId), "rabi-phone-media-import").start();
            return START_STICKY;
        }
        if (ACTION_TEXT.equals(action) || ACTION_CONFIG.equals(action)) {
            promote("正在发送文本消息", false); showReviewShortcut(); if (configureBackend()) backend.start();
            String text = intent.getStringExtra("text");
            String routeProfileId = intent.getStringExtra(EXTRA_ROUTE_PROFILE_ID);
            if (routeProfileId == null || routeProfileId.trim().isEmpty()) routeProfileId = RabiConversationTarget.load(this);
            String clientMessageId = intent.getStringExtra(EXTRA_CLIENT_MESSAGE_ID);
            String questionId = intent.getStringExtra("questionId");
            boolean skipped = questionId != null && !questionId.isEmpty() && intent.getBooleanExtra("questionSkipped", false);
            if (clientMessageId == null || clientMessageId.trim().isEmpty()) clientMessageId = "phone-text-" + System.currentTimeMillis() + "-" + UUID.randomUUID();
            if (skipped || (text != null && !text.trim().isEmpty())) {
                chatStore.append(clientMessageId, "user", ACTION_CONFIG.equals(action) ? "configuration" : "text",
                        skipped ? "已跳过问题" : text.trim(), "", "text/plain",
                        routeProfileId, "", clientMessageId, "queued", "");
                if (questionId != null && !questionId.isEmpty()) {
                    backend.submitQuestionAnswer(text, routeProfileId, clientMessageId, questionId, intent.getStringExtra("questionOptionId"), skipped);
                } else if (ACTION_CONFIG.equals(action)) backend.submitConfigurationRequest(text, routeProfileId, clientMessageId);
                else backend.submitText(text, routeProfileId, clientMessageId);
            }
            return START_STICKY;
        }
        if (ACTION_RETRY.equals(action)) {
            promote("正在重试失败消息", false); showReviewShortcut(); if (configureBackend()) backend.start();
            String messageId = intent.getStringExtra(EXTRA_CLIENT_MESSAGE_ID);
            if (messageId == null || messageId.trim().isEmpty()) backend.retryFailedItems();
            else backend.retryMessage(messageId, intent.getStringExtra(EXTRA_ROUTE_PROFILE_ID));
            return START_STICKY;
        }
        if (ACTION_CLEAR_AUDIO_QUARANTINE.equals(action)) {
            promote("正在清理隔离录音", false);
            boolean cleared = backend != null && backend.clearAudioQuarantineAfterUserConfirmation();
            updateStatus(cleared ? "隔离录音已按你的确认清理" : "隔离录音清理失败 · 原文件仍保留");
            updateRuntime("queue", backend == null ? "服务尚未初始化" : backend.reliableQueueSummary());
            return START_STICKY;
        }
        promote("正在连接 " + personaDisplayName(), false);
        showReviewShortcut();
        startConversation();
        return START_STICKY;
    }

    private void ensureHealthController() {
        if (shutdownComplete || healthController != null) return;
        healthController = new WearableHealthController(this, () -> {
            if (healthController != null && !shutdownComplete) {
                updateRuntime("healthStatus", healthController.getStatus());
                getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit()
                        .putLong("healthLastReceivedAt", healthController.getLastReceivedAt()).apply();
            }
        });
    }

    private void startConversation() {
        ensureHealthController();
        if (healthController != null) healthController.syncNow();
        configureBackend();
        backend.start();
        promote("消息连接", voiceServiceActive);
        updateStatus(backend.configured() ? "消息连接已启动" : "未配置电脑 · 本地记录仍可使用");
    }

    private volatile AssistantMeter assistantMeter;

    public static boolean assistantSegmentOpen() {
        RabiConversationService service = currentInstance;
        if (service == null || service.assistantMeter == null) return false;
        RabiGlassPcBackend target = service.backend;
        return target != null && target.hasOpenSegment(service.captureRecordId);
    }

    private final class AssistantMeter implements Runnable {
        private final GlassAssistantFeed.Meter meter =
                new GlassAssistantFeed.Meter(com.rabi.link.recording.AudioLevels.INSTANCE::snapshot);
        private int shown = -1;

        private final String capture = captureRecordId;

        void accept(long elapsed) {
            RabiGlassPcBackend target = backend;
            if (meter.accept(elapsed, target != null && target.hasOpenSegment(capture)))
                notificationHandler.post(this);
        }

        @Override public void run() {
            if (assistantMeter != this || shutdownComplete || voiceCall != null) return;
            // Collapse queued levels and the old expiry callback into one current reading.
            notificationHandler.removeCallbacks(this);
            long elapsed = android.os.SystemClock.elapsedRealtime();
            int level = meter.current(elapsed);
            if (shown != level) {
                shown = level;
                GlassWidgetLink.voiceLevel(level);
            }
            if (level >= 0) notificationHandler.postDelayed(this, meter.expiresIn(elapsed));
        }
    }

    private void captureReceived(byte[] pcm) {
        if (pcm == null || pcm.length == 0) return;
        AssistantMeter meter = assistantMeter;
        java.util.function.Consumer<byte[]> listener = assistantPcm;
        if (listener != null && voiceCall == null && voiceServiceActive) listener.accept(pcm);
        long elapsed = android.os.SystemClock.elapsedRealtime();
        com.rabi.link.recording.AudioLevels.accept(pcm, elapsed);
        if (meter != null && voiceCall == null) meter.accept(elapsed);
        boolean signal = false;
        for (byte value : pcm) { if (value != 0) { signal = true; break; } }
        final boolean hasSignal = signal;
        final long generation = captureGeneration;
        final String recordId = captureRecordId;
        long now = System.currentTimeMillis();
        if (now - lastCaptureUiAt < 1000) return;
        lastCaptureUiAt = now;
        notificationHandler.post(() -> {
            if (shutdownComplete || generation != captureGeneration || !recordId.equals(captureRecordId)) return;
            AllDayRecordingSettings settings = recordingSettings();
            if (!settings.running) return;
            getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit()
                    .putLong("captureLastReceivedAt", now).putBoolean("captureHasSignal", hasSignal).apply();
            setCaptureStatus(("glasses".equals(activeCaptureSource) ? "眼镜" : "手机") + (hasSignal ? " · 正在接收声音" : " · 收到静音数据，请检查麦克风占用"));
            if (voiceCall != null && "connecting".equals(getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).getString("callState", "")))
                callStatus("listening", "手机正在收音；每句转写会交给所选路线");
        });
    }

    private void setCaptureStatus(String value) {
        captureStatus = value;
        updateRuntime("allDayStatus", value);
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null && !shutdownComplete) manager.notify(REVIEW_NOTIFICATION_ID, notification(value));
    }

    private void applyLocation() {
        if (!recordingSettings().running || !com.rabi.link.location.LocationController.requested(this)) {
            if (locationController != null) locationController.stop();
            locationForegroundActive = false;
            return;
        }
        if (!locationForegroundActive) {
            updateRuntime("locationStatus", "位置记录未启动，请在前台授予定位权限后重试");
            return;
        }
        if (locationController == null) locationController = new com.rabi.link.location.LocationController(this);
        locationController.start();
    }

    private final GlassAssistantFeed assistantFeed = new GlassAssistantFeed();

    private long assistantVoiceSince() {
        if (voiceCall != null || shutdownComplete || captureTransition || !voiceServiceActive || !assistantFeed.active()) return 0;
        long since = GlassWidgetLink.acceptingVoiceSince();
        if (since <= 0) return 0;
        AllDayRecordingSettings settings = recordingSettings();
        return settings.running && settings.isAssistantAudioTranscription() ? since : 0;
    }

    /** Called on the main thread by the WebView that currently borrows the recorder's PCM. */
    public static void setAssistantUtterance(java.util.function.Consumer<byte[]> listener, String observer, boolean active) {
        RabiConversationService service = currentInstance;
        if (service == null || (active && assistantPcm != listener)) return;
        if (service.assistantFeed.selectUtterance(observer, active, System.currentTimeMillis()))
            GlassWidgetLink.event("voice", "", "clear");
    }

    public static void assistantUtterance(java.util.function.Consumer<byte[]> listener, String observer, String requestId,
                                           boolean started, String text) {
        RabiConversationService service = currentInstance;
        if (service == null || assistantPcm != listener) return;
        long since = service.assistantVoiceSince();
        if (since <= 0) return;
        long now = System.currentTimeMillis();
        if (started) {
            if (service.assistantFeed.startUtterance(since, observer, requestId, now))
                GlassWidgetLink.event("voice", "", "transcribing");
        } else {
            String state = service.assistantFeed.finishUtterance(since, observer, requestId, now, text);
            if (state != null) GlassWidgetLink.event("voice", "final".equals(state) ? text : "", state);
        }
    }

    private void assistantVoice(String captureId, String eventId, long endedAt, boolean started, String text) {
        long since = assistantVoiceSince();
        if (since <= 0) return;
        long now = System.currentTimeMillis();
        if (started) {
            if (assistantFeed.start(since, captureId, eventId, endedAt, now))
                GlassWidgetLink.event("voice", "", "transcribing");
        } else {
            String state = assistantFeed.finish(since, captureId, eventId, endedAt, now, text);
            if (state != null) GlassWidgetLink.event("voice", "final".equals(state) ? text : "", state);
        }
    }

    private com.rabi.link.assistant.ResidentAssistant residentAssistant;

    private void ensureResidentAssistant(AllDayRecordingSettings settings) {
        if (!settings.running || !settings.isAssistantAudioTranscription() || voiceCall != null) {
            stopResidentAssistant();
        } else if (residentAssistant == null) {
            residentAssistant = new com.rabi.link.assistant.ResidentAssistant(this);
            residentAssistant.start();
        }
    }

    private void stopResidentAssistant() {
        if (residentAssistant != null) residentAssistant.close();
        residentAssistant = null;
    }

    private void applyRecording() {
        if (captureTransition) { afterCaptureStopped = this::applyRecording; setCaptureStatus("正在保存上一段，完成后应用新模式"); return; }
        AllDayRecordingSettings s = recordingSettings();
        if (!s.running) { pauseRecordingInternal(null); return; }
        if (voiceServiceActive || (videoController != null && videoController.getActive())) {
            pauseRecordingInternal(this::applyRecording);
            return;
        }
        terminalCaptureError = "";
        activeCaptureSource = "video".equals(s.mode) ? "glasses" : "mobile";
        captureSaveFailed = false;
        final long generation = ++captureGeneration;
        configureBackend();
        ensureResidentAssistant(s);
        backend.setProcessingEnabled(s.uploadEnabled);
        backend.start();
        applyLocation();
        if ("location".equals(s.mode)) {
            if (!locationForegroundActive) {
                s.withRunning(false, System.currentTimeMillis()).save(this);
                setCaptureStatus("位置记录未启动，请检查权限后重试");
            } else setCaptureStatus("仅位置记录 · 详情见位置记录页");
            promote(captureStatus, false);
            return;
        }
        ensureHealthController();
        if (s.healthEnabled || "health".equals(s.mode)) {
            if (!s.healthEnabled && "health".equals(s.mode)) {
                s = new AllDayRecordingSettings(s.running, s.mode, s.source, s.processingPolicy,
                        s.routeProfileId, true, s.uploadEnabled, s.autoResume, s.windowStartedAt);
                s.save(this);
            }
            healthController.start();
        }
        if ("health".equals(s.mode)) {
            setCaptureStatus("仅健康记录 · 等待设备样本");
            promote(captureStatus, false);
            return;
        }
        if ("video".equals(s.mode)) {
            videoBinding = s;
            videoCaptureId = UUID.randomUUID().toString();
            try { backend.registerCaptureEndpoint(videoCaptureId); }
            catch (Exception error) {
                AllDayRecordingSettings.load(RabiConversationService.this).withRunning(false, System.currentTimeMillis()).save(RabiConversationService.this);
                setCaptureStatus("无法保存视频归属，未开始录像");
                return;
            }
            if (videoController != null) videoController.close();
            final RabiLiveRecordingController[] ownedVideo = new RabiLiveRecordingController[1];
            videoController = new RabiLiveRecordingController(this, () -> {
                RabiLiveRecordingController video = videoController;
                if (video != null && generation == captureGeneration) {
                    updateRuntime("video", video.getStatus());
                    setCaptureStatus(video.getStatus());
                    if (video.getReceiving()) getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE)
                            .edit().putLong("videoFirstReceivedAt", video.getReceivedAt()).apply();
                }
                return kotlin.Unit.INSTANCE;
            }, () -> {
                if (shutdownComplete || videoController != ownedVideo[0]) return kotlin.Unit.INSTANCE;
                captureSaveFailed = !videoController.getSaveSucceeded();
                if (!captureTransition) {
                    AllDayRecordingSettings.load(this).withRunning(false, System.currentTimeMillis()).save(this);
                    if (healthController != null) healthController.stop();
                    captureTransition = true;
                    afterCaptureStopped = null;
                }
                if (captureSaveFailed) {
                    terminalCaptureError = "视频保存清单失败，禁止自动重新启动";
                    AllDayRecordingSettings.load(this).withRunning(false, System.currentTimeMillis()).save(this);
                }
                if (!captureTransition) setCaptureStatus(captureSaveFailed ? terminalCaptureError : "视频已停止，已有记录保留");
                submitVideoAudio();
                finishCaptureTransition();
                return kotlin.Unit.INSTANCE;
            });
            ownedVideo[0] = videoController;
            promote("等待眼镜推流", false);
            videoController.start(false, videoCaptureId, "glasses", s.routeProfileId, s.processingPolicy);
            return;
        }
        automaticSource.disconnected();
        startSelectedAudio("mobile");
        if (voiceServiceActive && voiceCall == null) {
            try { startGlassesBackend(); }
            catch (RuntimeException error) { updateRuntime("glasses", "眼镜暂不可用 · 使用手机"); }
            notificationHandler.removeCallbacks(audioSourceWatchdog);
            notificationHandler.postDelayed(audioSourceWatchdog, 1000);
        }
    }

    private void startSelectedAudio(String source) {
        AllDayRecordingSettings s = recordingSettings();
        if (!s.running || shutdownComplete || !"audio".equals(s.mode)) return;
        try {
            if (!com.rabi.link.recording.CaptureOwnership.acquire("conversation")) throw new IllegalStateException("麦克风仍由其他记录持有，未启动");
            com.rabi.link.recording.AudioLevels.reset();
            activeCaptureSource = source;
            RabiVoiceCallSession call = voiceCall;
            if (call != null) {
                captureRecordId = backend.beginCapture("mobile", call.routeId, "transcribe", call.captureId);
            } else if (s.isAssistantAudioTranscription()) {
                captureRecordId = backend.beginCapture(source, "", "transcribe", com.rabi.link.recording.AssistantSpeech.newCaptureId());
            } else {
                captureRecordId = backend.beginCapture(source, s.routeProfileId, s.processingPolicy);
            }
            if (call == null && s.isAssistantAudioTranscription()) {
                assistantFeed.begin(captureRecordId);
                assistantMeter = new AssistantMeter();
            }
            updateRuntime("recordId", captureRecordId);
            updateRuntime("actualAudioSource", source);
            if (call == null) GlassWidgetLink.event("record", ("glasses".equals(source) ? "眼镜" : "手机") +
                    ("transcribe".equals(s.processingPolicy) ? " · 仅转写" : " · 录音"), "recording");
            voiceServiceActive = true;
            promote("准备录音", true);
            if ("glasses".equals(source)) setInputMode(RabiConversationSettings.InputMode.GLASSES);
            else {
                setInputMode(RabiConversationSettings.InputMode.PHONE);
                startPhoneCapture();
            }
            setCaptureStatus(("glasses".equals(source) ? "眼镜" : "手机") + " · 等待实际声音数据");
        } catch (Throwable error) {
            if (voiceCall != null) {
                finishVoiceCall(false);
                callStatus("error", "通话收音未启动 · " + friendlyError(error.getMessage()));
                return;
            }
            AllDayRecordingSettings.load(this).withRunning(false, System.currentTimeMillis()).save(this);
            terminalCaptureError = "录音未启动 · " + friendlyError(error.getMessage());
            pauseRecordingInternal(null);
        }
    }

    /** Seal the old physical source before accepting the new one; keep CXR monitoring alive. */
    private void reconcileAudioSource() {
        if (captureTransition || shutdownComplete || !voiceServiceActive || voiceCall != null) return;
        AllDayRecordingSettings s = AllDayRecordingSettings.load(this);
        if (!s.running || !"audio".equals(s.mode)) return;
        String next = automaticSource.preferred(android.os.SystemClock.elapsedRealtime());
        if (next.equals(activeCaptureSource)) return;
        backend.recordAudioGap("automatic_source_switch", 0, activeCaptureSource);
        backend.queueDiagnostic("conversation.source_switch", "info", activeCaptureSource + " -> " + next);
        clearAssistantVoice();
        captureTransition = true;
        setInputMode(RabiConversationSettings.InputMode.PAUSED);
        phoneAudioCapture.pause();
        voiceServiceActive = false;
        updateRuntime("actualAudioSource", "");
        setCaptureStatus("正在保存并自动切换声音设备");
        afterCaptureStopped = () -> startSelectedAudio(automaticSource.preferred(android.os.SystemClock.elapsedRealtime()));
        backend.endCapture(() -> notificationHandler.post(this::finishCaptureTransition));
    }

    private void applyUploadPolicy() {
        if (backend != null) backend.setProcessingEnabled(recordingSettings().uploadEnabled);
    }

    private void drainVideoAudio() {
        if (videoAudio == null || backend == null || shutdownComplete) return;
        videoAudio.drainReady((source, route, policy, recordId, file) -> {
            try { return backend.appendImportedCapture(source, route, policy, recordId, file); }
            catch (Exception error) { updateRuntime("videoProcessing", "视频音轨处理失败，原文件保留"); return false; }
        });
    }

    private void submitVideoAudio() {
        RabiLiveRecordingController video = videoController;
        AllDayRecordingSettings binding = videoBinding;
        if (video == null || binding == null || videoAudio == null || shutdownComplete) return;
        String id = video.getSessionId();
        String frozenCaptureId = videoCaptureId;
        initializationExecutor.execute(() -> {
            try {
                for (com.rabi.link.recording.RecordingStore.Entry entry : new com.rabi.link.recording.RecordingStore(this).list()) {
                    if (id.equals(entry.getId())) {
                        videoAudio.submit(id, "glasses", binding.routeProfileId, binding.processingPolicy, frozenCaptureId, entry.getFiles());
                        break;
                    }
                }
            } catch (Exception error) { updateRuntime("videoProcessing", "视频音轨任务未提交，原视频保留"); }
        });
    }

    private Runnable afterCaptureStopped;
    private void clearAssistantVoice() {
        AssistantMeter meter = assistantMeter;
        assistantMeter = null;
        if (meter != null) {
            notificationHandler.removeCallbacks(meter);
            GlassWidgetLink.voiceLevel(-1);
        }
        if (assistantFeed.active()) {
            assistantFeed.begin("");
            GlassWidgetLink.event("voice", "", "clear");
        }
    }

    private void pauseRecordingInternal(Runnable after) {
        clearAssistantVoice();
        stopResidentAssistant();
        if (locationController != null) locationController.stop();
        // Keep acquired foreground eligibility across a user-requested mode transition.
        if (after == null) locationForegroundActive = false;
        if (captureTransition) {
            afterCaptureStopped = after;
            notificationHandler.removeCallbacks(audioSourceWatchdog);
            stopGlassesBackend();
            if (healthController != null) healthController.stop();
            return;
        }
        notificationHandler.removeCallbacks(audioSourceWatchdog);
        captureTransition = true;
        afterCaptureStopped = after;
        ++captureGeneration;
        setCaptureStatus("正在停止并保存");
        if (healthController != null) healthController.stop();
        setInputMode(RabiConversationSettings.InputMode.PAUSED);
        if (phoneAudioCapture != null) phoneAudioCapture.pause();
        stopGlassesBackend();
        voiceServiceActive = false;
        updateRuntime("actualAudioSource", "");
        if (videoController != null && videoController.getActive()) {
            videoController.stop();
        } else if (backend != null) {
            backend.endCapture(() -> notificationHandler.post(this::finishCaptureTransition));
        } else finishCaptureTransition();
    }

    private void finishCaptureTransition() {
        if (!captureTransition) return;
        captureTransition = false;
        if (stopAfterCapture) {
            stopAfterCapture = false;
            afterCaptureStopped = null;
            shutdown(true);
            return;
        }
        com.rabi.link.recording.AudioLevels.reset();
        captureRecordId = "";
        com.rabi.link.recording.CaptureOwnership.release("conversation");
        updateRuntime("recordId", "");
        GlassWidgetLink.event("record", terminalCaptureError.isEmpty() ? "记录已暂停" : "保存异常", terminalCaptureError.isEmpty() ? "paused" : "failed");
        setCaptureStatus(terminalCaptureError.isEmpty() ? "全天记录已暂停 · 已保存内容仍可处理" : "全天记录已停止 · " + terminalCaptureError);
        Runnable after = afterCaptureStopped;
        afterCaptureStopped = null;
        if (!shutdownComplete) {
            promote(captureStatus, after != null && recordingSettings().running && "audio".equals(recordingSettings().mode));
            if (com.rabi.link.recording.CaptureCompletionPolicy.mayRestart(after != null,
                    recordingSettings().running, captureSaveFailed, shutdownComplete)) after.run();
            else {
                if (callStarting && voiceCall != null) {
                    endCallPlayback(voiceCall);
                    voiceCall = null; voiceCallRelay = null; callStarting = false;
                    callStatus("error", "原记录未能安全保存，通话未启动；请检查记录详情");
                }
                com.rabi.link.recording.RecordingResourceCache.kick();
        drainVideoAudio();
                if (healthController != null) healthController.syncNow();
            }
        }
    }

    private void pauseAllCaptureModes() {
        clearAssistantVoice();
        if (locationController != null) locationController.stop();
        locationForegroundActive = false;
        if (phoneAudioCapture != null) phoneAudioCapture.pause();
        stopGlassesBackend();
        if (backend != null) backend.pauseCaptureTransport();
        setInputMode(RabiConversationSettings.InputMode.PAUSED);
        com.rabi.link.recording.CaptureOwnership.release("conversation");
    }

    private void setInputMode(RabiConversationSettings.InputMode next) {
        boolean changed = inputMode != next;
        inputMode = next;
        updateRuntime("activeMode", next.name());
        updateRuntime("capture", next == RabiConversationSettings.InputMode.PHONE
                ? "手机麦克风采集中"
                : next == RabiConversationSettings.InputMode.GLASSES
                        ? "眼镜麦克风采集中" : "采集已暂停");
        if (changed && backend != null) backend.queueDiagnostic("conversation.input_mode", "info", next.name().toLowerCase(java.util.Locale.ROOT));
    }

    private void promote(String text, boolean conversation) {
        AllDayRecordingSettings settings = AllDayRecordingSettings.load(this);
        int type = android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;
        if (locationForegroundActive) type |= android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
        // Transport commands must not remove the type of a microphone already in use.
        if (voiceServiceActive || conversation) {
            // Retain microphone eligibility during automatic glasses capture so fallback can
            // occur with the screen off. The foreground type does not open AudioRecord.
            type |= android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            if (checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) == android.content.pm.PackageManager.PERMISSION_GRANTED)
                type |= android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        }
        if (settings.running && "video".equals(settings.mode)) {
            type |= android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
        }
        startForeground(REVIEW_NOTIFICATION_ID, notification(text), type);
    }

    private boolean acceptsGlassCallback(long generation) {
        AllDayRecordingSettings s = AllDayRecordingSettings.load(this);
        return generation == glassesGeneration && glassesCaptureGeneration == captureGeneration
                && !shutdownComplete && s.running && "audio".equals(s.mode);
    }

    private void startGlassesBackend() {
        if (glassBridge != null || glassController != null) return;
        if (checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) != android.content.pm.PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(android.Manifest.permission.BLUETOOTH_SCAN) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            updateRuntime("glasses", "附近设备权限未授予 · 使用手机");
            return;
        }
        glassesCaptureGeneration = captureGeneration;
        final long callbackGeneration = ++glassesGeneration;
        android.content.SharedPreferences values = getSharedPreferences("rokid_probe", MODE_PRIVATE);
        String token = values.getString("rokid_token", "");
        if (token == null || token.trim().isEmpty()) {
            updateRuntime("glasses", "眼镜模式不可用：尚未完成 Rokid 授权");
            updateStatus("眼镜模式不可用 · 请从设置打开眼镜后端并完成授权");
            return;
        }
        glassBridge = RabiGlassBridgeFactory.create(this, new RabiGlassBridge.Listener() {
            @Override public void onNativeVoiceLog(String line) { }
            @Override public void onNativeAsrText(String text, String channel, String clientId) { }
            @Override public void onNativeTtsAck(String text, String channel, String clientId) { }
            @Override public void onNativeCommandAck(String kind, String text, String channel, String clientId) { }
            @Override public void onNativeStatus(String text, String channel, String clientId) { if (!acceptsGlassCallback(callbackGeneration)) return; updateStatus("眼镜 · " + shortText(text)); }
            @Override public void onNativeVoiceError(String kind, String text, String channel, String clientId) { if (!acceptsGlassCallback(callbackGeneration)) return; backend.queueDiagnostic("glasses." + kind, "error", "glasses bridge error"); }
            @Override public void onGlassAudioPcm(byte[] pcm) {
                // CXR-L is the selected capture provider; do not ingest a second native stream.
            }
            @Override public void onGlassReviewRequested() { if (!acceptsGlassCallback(callbackGeneration)) return; backend.requestConversationReview(RabiGlassPcBackend.SOURCE_GLASSES); }
            @Override public void onGlassVideoH264(byte[] bytes) { /* Video uses the selected local receiver only. */ }
            @Override public void onGlassVideoState(String state) { if (!acceptsGlassCallback(callbackGeneration)) return; updateRuntime("video", state); }
        }, values.getString("native_voice_access_key", ""), values.getString("native_voice_secret_key", ""));
        if (glassBridge != null) {
            glassBridge.start();
        } else {
            updateRuntime("glasses-bridge", "手机精简包未加载可选 Rokid Phone SDK；RabiPC 语音主链不受影响");
        }
        RokidCxrController.Listener captureListener = new RokidCxrController.Listener() {
            @Override public void onLog(String line) { }
            @Override public void onCxrConnectionChanged(boolean connected) {
                notificationHandler.post(() -> {
                    if (!acceptsGlassCallback(callbackGeneration)) return;
                    updateRuntime("glasses", connected ? "眼镜 CXR 已连接，等待声音" : "眼镜未连接 · 使用手机");
                    if (!connected) glassConnectionChanged(false, callbackGeneration);
                });
            }
            @Override public void onGlassBtConnectionChanged(boolean connected) {
                notificationHandler.post(() -> glassConnectionChanged(connected, callbackGeneration));
            }
            @Override public void onGlassDeviceInfo(com.rokid.cxr.link.utils.GlassInfo info) {
                if (!acceptsGlassCallback(callbackGeneration) || info == null) return;
                if (glassBridge != null) glassBridge.sendGlassDeviceState(info.batteryLevel, info.ischarging);
                if (glassStatusPublisher != null) glassStatusPublisher.accept(info.batteryLevel, info.ischarging);
            }
            @Override public void onPhoto(byte[] data) { if (!acceptsGlassCallback(callbackGeneration)) return; if (data != null && data.length > 0) backend.submitMediaFromSource(data, "image/jpeg", "rabi-glass-photo-" + System.currentTimeMillis() + ".jpg", "眼镜拍摄的照片", RabiGlassPcBackend.SOURCE_GLASSES); }
            @Override public void onGlassAppResult(String status, String summary, String error) { if (!acceptsGlassCallback(callbackGeneration)) return; updateStatus("眼镜 App · " + shortText(status + " " + summary)); }
            @Override public void onNativeVoiceProtocol(String payload, String channel, String clientId) { if (!acceptsGlassCallback(callbackGeneration)) return; if (deviceAgentWake != null) deviceAgentWake.onProtocol(payload, clientId); if (glassBridge != null) glassBridge.handleIncomingProtocol(channel, payload, clientId); }
            @Override public void onAudioPcm(byte[] data, int offset, int length) {
                if (data == null || offset < 0 || length <= 0 || offset > data.length - length) return;
                byte[] chunk = java.util.Arrays.copyOfRange(data, offset, offset + length);
                notificationHandler.post(() -> {
                    if (!acceptsGlassCallback(callbackGeneration) || !glassesConnected || !glassesAudioStarted) return;
                    automaticSource.receivedGlassesPcm(android.os.SystemClock.elapsedRealtime());
                    reconcileAudioSource();
                    if (!captureTransition && voiceServiceActive && inputMode == RabiConversationSettings.InputMode.GLASSES) {
                        backend.streamPcmFromSource(chunk, RabiGlassPcBackend.SOURCE_GLASSES);
                        captureReceived(chunk);
                    }
                });
            }
        };
        if (GlassWidgetLink.enabled(this)) {
            glassController = GlassWidgetLink.borrow(this, captureListener);
            if (glassController != null) glassController.disableDiagnosticAudioBuffer();
            return;
        }
        glassController = new RokidCxrController(this, captureListener);
        glassController.disableDiagnosticAudioBuffer();
        boolean connectionStarted = glassController.connectCustomViewSession(token.trim());
        if (!connectionStarted) {
            updateRuntime("glasses", "眼镜模式不可用：Rokid 连接请求未启动");
            updateStatus("眼镜连接未启动 · 请检查 Rokid AI App、配对和授权");
            stopGlassesBackend();
            return;
        }
        new android.os.Handler(getMainLooper()).postDelayed(() -> {
            if (acceptsGlassCallback(callbackGeneration) && glassController != null) {
                glassController.getGlassDeviceInfo();
            }
        }, 1500);
        updateStatus("眼镜后台正在连接");
    }

    private void glassConnectionChanged(boolean connected, long generation) {
        if (!acceptsGlassCallback(generation)) return;
        glassesConnected = connected;
        if (connected) {
            if (glassController != null && !glassesAudioStarted) {
                lastGlassRetryAt = android.os.SystemClock.elapsedRealtime();
                glassesAudioStarted = glassController.startAudioStream();
            }
            updateRuntime("glasses", "眼镜已连接 · 等待真实音频");
        } else {
            automaticSource.disconnected();
            glassesAudioStarted = false;
            if (glassController != null) glassController.stopAudioStream();
            updateRuntime("glasses", "眼镜已断开 · 自动使用手机");
            reconcileAudioSource();
        }
    }

    private void stopGlassesBackend() {
        ++glassesGeneration;
        glassesConnected = false;
        automaticSource.disconnected();
        glassesAudioStarted = false;
        if (glassController != null) {
            RokidCxrController old = glassController;
            glassController = null;
            old.stopAudioStream();
            if (!GlassWidgetLink.release(old)) old.disconnect();
        }
        if (glassBridge != null) {
            glassBridge.stop();
            glassBridge = null;
        }
    }

    private boolean configureBackend() {
        RabiLinkRelayConfig relay = voiceCallRelay == null ? RabiLinkRelaySettings.load(this) : voiceCallRelay;
        if (!relay.getConfigured()) {
            if (backend != null) {
                backend.configure("", "", RabiMobileDeviceIdentity.load(this));
                backend.setTargetWorkerId("");
                backend.setProcessingEnabled(false);
            }
            return false;
        }
        backend.configure(relay.getBaseUrl(), relay.getToken(), RabiMobileDeviceIdentity.load(this));
        applyUploadPolicy();
        RabiVoiceCallSession call = voiceCall;
        backend.setTargetWorkerId(call == null ? com.rabi.link.recording.TargetWorkerIdentity.load(this, relay.getBaseUrl(), relay.getToken()) : call.workerId);
        backend.reloadSettings();
        return true;
    }

    private void enqueueMedia(Uri uri, String contentType, String routeProfileId, String clientMessageId) {
        if (uri == null) { updateStatus("媒体选择无效"); return; }
        try {
            String fileName = "phone-media-" + System.currentTimeMillis();
            try (android.database.Cursor cursor = getContentResolver().query(uri,
                    new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) fileName = cursor.getString(0);
            }
            byte[] data;
            try (InputStream input = getContentResolver().openInputStream(uri);
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                if (input == null) throw new IllegalStateException("无法读取媒体");
                byte[] buffer = new byte[32768];
                int read;
                int total = 0;
                while ((read = input.read(buffer)) >= 0) {
                    total += read;
                    if (total > 64 * 1024 * 1024) throw new IllegalArgumentException("媒体超过 64 MiB");
                    output.write(buffer, 0, read);
                }
                data = output.toByteArray();
            }
            String stableRoute = routeProfileId == null ? "" : routeProfileId.trim();
            String stableClientMessageId = clientMessageId == null || clientMessageId.trim().isEmpty()
                    ? "phone-media-" + System.currentTimeMillis() + "-" + UUID.randomUUID() : clientMessageId.trim();
            String kind = contentType != null && contentType.startsWith("image/") ? "image"
                    : contentType != null && contentType.startsWith("video/") ? "video"
                    : contentType != null && contentType.startsWith("audio/") ? "audio-file" : "file";
            chatStore.append(stableClientMessageId, "user", kind, "", fileName, contentType, stableRoute, uri.toString(),
                    stableClientMessageId, "queued", "");
            backend.submitMedia(data, contentType, fileName, "手机发送的媒体消息", stableRoute, stableClientMessageId);
        } catch (Throwable error) {
            updateStatus("媒体导入失败 · " + error.getMessage());
        }
    }

    private void startPhoneCapture() {
        phoneAudioCapture.start();
    }

    private boolean playOnPhone(byte[] pcm) {
        return playOnPhone(pcm, null);
    }
    private boolean playOnPhone(byte[] pcm, RabiVoiceCallSession call) {
        synchronized (phonePlaybackLock) {
            if (call != null && (voiceCall != call || call.ended)) return false;
            if (pcm == null || pcm.length < 4) return false;
            phoneAudioCapture.setPlaybackSuppressed(true);
            int minimum = AudioTrack.getMinBufferSize(16000, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
            AudioTrack track = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(new AudioFormat.Builder().setSampleRate(16000).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setBufferSizeInBytes(Math.max(minimum, pcm.length))
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build();
            CountDownLatch completed = new CountDownLatch(1);
            AtomicBoolean markerReached = new AtomicBoolean(false);
            try {
                int markerFrames = phonePlaybackMarkerFrames(pcm.length);
                int trackState = track.getState();
                if (!phonePlaybackStateReadyForWrite(trackState)) return false;
                track.setPlaybackPositionUpdateListener(new AudioTrack.OnPlaybackPositionUpdateListener() {
                    @Override public void onMarkerReached(AudioTrack ignored) {
                        markerReached.set(true);
                        completed.countDown();
                    }
                    @Override public void onPeriodicNotification(AudioTrack ignored) { }
                }, new android.os.Handler(getMainLooper()));
                int written = track.write(pcm, 0, pcm.length);
                if (written != pcm.length) return false;
                int markerResult = track.setNotificationMarkerPosition(markerFrames);
                if (markerResult != AudioTrack.SUCCESS) return false;
                interruptReply = () -> {
                    try { track.pause(); } catch (IllegalStateException ignored) {}
                    completed.countDown();
                };
                if (call == null) track.play();
                else synchronized (call) {
                    if (voiceCall != call || call.ended) return false;
                    callPlaybackTrack = track; callPlaybackCompleted = completed;
                    track.play();
                }
                long timeoutMs = com.rabi.link.transport.ScopedManagerTimeouts.active(this).get("android.voice.localPlayback", Math.max(5000, (pcm.length * 1000L) / 32000L + 5000L));
                if (!completed.await(timeoutMs, TimeUnit.MILLISECONDS)) return false;
                return markerReached.get();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                return false;
            } catch (Throwable ignored) {
                return false;
            } finally {
                interruptReply = null;
                try { track.stop(); } catch (Throwable ignored) { }
                track.release();
                if (call != null) synchronized (call) {
                    if (callPlaybackTrack == track) { callPlaybackTrack = null; callPlaybackCompleted = null; }
                }
                phoneAudioCapture.setPlaybackSuppressed(false);
            }
        }
    }

    private void queueTtsReplay(String messageId, String localPath) {
        String safeId = messageId == null ? "" : messageId.trim();
        String safePath = localPath == null ? "" : localPath.trim();
        if (safeId.isEmpty() || safePath.isEmpty() || !pendingTtsReplayIds.add(safeId)) return;
        chatStore.updatePlayback(safeId, "queued", "");
        updateRuntime("ttsPlayback", "语音等待重播");
        new Thread(() -> {
            String failure = "";
            boolean played = false;
            try {
                chatStore.updatePlayback(safeId, "playing", "");
                updateRuntime("ttsPlayback", "正在重播夜雨语音");
                played = playOnPhone(readCachedTtsPcm(safePath));
                if (!played) failure = "手机未确认播放完成";
            } catch (Throwable error) {
                failure = replayFailure(error);
            } finally {
                pendingTtsReplayIds.remove(safeId);
                chatStore.updatePlayback(safeId, played ? "played" : "failed", failure);
                updateRuntime("ttsPlayback", played ? "语音重播完成" : "语音重播失败 · " + failure);
                // A foreground service must remain visible, but its transient replay
                // label must not get stuck after AudioTrack reaches its marker.
                notificationHandler.post(() -> promote("持续会话就绪", false));
            }
        }, "rabi-phone-tts-replay").start();
    }

    private byte[] readCachedTtsPcm(String localPath) throws IOException {
        File cacheRoot = new File(getFilesDir(), "rabi-conversation/audio-cache/tts-audio").getCanonicalFile();
        File file = new File(localPath).getCanonicalFile();
        if (!file.getParentFile().equals(cacheRoot)) throw new IOException("语音缓存位置无效");
        if (!file.isFile() || file.length() < 44L) throw new IOException("语音缓存已失效");
        if (file.length() > MAX_REPLAY_WAV_BYTES) throw new IOException("语音缓存过大");
        byte[] wav = new byte[(int) file.length()];
        try (FileInputStream input = new FileInputStream(file)) {
            int offset = 0;
            while (offset < wav.length) {
                int count = input.read(wav, offset, wav.length - offset);
                if (count < 0) throw new IOException("语音缓存读取不完整");
                offset += count;
            }
        }
        return pcmFromWav(wav);
    }

    static byte[] pcmFromWav(byte[] wav) throws IOException {
        if (wav == null || wav.length < 44 || wav[0] != 'R' || wav[1] != 'I' || wav[2] != 'F' || wav[3] != 'F'
                || wav[8] != 'W' || wav[9] != 'A' || wav[10] != 'V' || wav[11] != 'E') throw new IOException("不是 WAV 语音缓存");
        ByteBuffer values = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
        int offset = 12;
        int channels = 0, sampleRate = 0, bitsPerSample = 0, dataOffset = -1, dataSize = 0;
        while (offset + 8 <= wav.length) {
            int chunkSize = values.getInt(offset + 4);
            if (chunkSize < 0 || offset + 8L + chunkSize > wav.length) throw new IOException("WAV 数据损坏");
            boolean format = wav[offset] == 'f' && wav[offset + 1] == 'm' && wav[offset + 2] == 't' && wav[offset + 3] == ' ';
            boolean data = wav[offset] == 'd' && wav[offset + 1] == 'a' && wav[offset + 2] == 't' && wav[offset + 3] == 'a';
            if (format) {
                if (chunkSize < 16 || values.getShort(offset + 8) != 1) throw new IOException("WAV 编码不受支持");
                channels = values.getShort(offset + 10); sampleRate = values.getInt(offset + 12); bitsPerSample = values.getShort(offset + 22);
            } else if (data) { dataOffset = offset + 8; dataSize = chunkSize; break; }
            offset += 8 + chunkSize + (chunkSize & 1);
        }
        if (channels != 1 || sampleRate != 16000 || bitsPerSample != 16 || dataOffset < 0 || dataSize < 4) throw new IOException("语音格式不受支持");
        byte[] pcm = new byte[dataSize];
        System.arraycopy(wav, dataOffset, pcm, 0, dataSize);
        return pcm;
    }

    private static String replayFailure(Throwable error) {
        String message = error == null ? "未知错误" : error.getMessage();
        return message == null || message.trim().isEmpty() ? "未知错误" : shortText(message);
    }

    static int phonePlaybackMarkerFrames(int pcmByteCount) {
        return Math.max(1, (pcmByteCount / 2) - 1);
    }

    static boolean phonePlaybackStateReadyForWrite(int state) {
        return state == AudioTrack.STATE_INITIALIZED || state == AudioTrack.STATE_NO_STATIC_DATA;
    }

    private String persistTtsMessage(String text, String routeProfileId, byte[] pcm) {
        if (pcm == null || pcm.length == 0 || speechArchive == null) return "";
        try {
            speechArchive.cleanup();
            RabiConversationSettings settings = RabiConversationSettings.load(this);
            RabiBoundedAudioCache.Entry retained = speechArchive.retainTts(
                    pcm, text, "rabi-phone", routeProfileId, settings.ttsModel, settings.ttsVoice);
            return retained.file.getAbsolutePath();
        } catch (Throwable ignored) { return ""; }
    }

    private void updateStatus(String text) {
        android.content.SharedPreferences.Editor runtime = getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit()
                .putString("status", text)
                .putLong("updatedAt", System.currentTimeMillis());
        if (backend != null) runtime.putString("queue", backend.reliableQueueSummary());
        String normalized = text == null ? "" : text;
        if (normalized.contains("事件流已连接") || normalized.contains("消息连接已恢复") || normalized.contains("消息连接正常")) {
            runtime.putString("connection", "已连接 Rabi PC");
        } else if (normalized.contains("网络已断开")) {
            runtime.putString("connection", "网络离线，等待系统联网事件");
        } else if (normalized.contains("等待手机配置") || normalized.contains("等待配置")) {
            runtime.putString("connection", "RabiLink 尚未配置");
        } else if (normalized.startsWith("错误")) {
            runtime.putString("connection", "连接异常，可靠队列保留待重试");
        }
        runtime.apply();
        broadcastRuntimeUpdated();
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify(REVIEW_NOTIFICATION_ID, notification(text));
    }

    private void updateRuntime(String key, String value) {
        getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).edit()
                .putString(key, value).putLong("updatedAt", System.currentTimeMillis()).apply();
        broadcastRuntimeUpdated();
    }

    private void broadcastRuntimeUpdated() {
        sendBroadcast(new Intent("com.rabi.link.conversation.RUNTIME_UPDATED").setPackage(getPackageName()));
    }

    private static String shortText(String text) {
        String value = text == null ? "" : text.replace('\n', ' ').trim();
        return value.length() > 80 ? value.substring(0, 80) : value;
    }

    private static String friendlyError(String message) {
        String value = message == null ? "连接失败" : message.trim();
        String lower = value.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("unauthorized") || lower.contains("http 401")) return "RabiLink 登录已失效，请进入设置重新登录";
        return shortText(value);
    }

    private Notification notification(String text) {
        AllDayRecordingSettings s = AllDayRecordingSettings.load(this);
        RabiVoiceCallSession call = voiceCall;
        PendingIntent content = PendingIntent.getActivity(this, REVIEW_NOTIFICATION_ID,
                call == null ? new Intent(this, com.rabi.link.recording.RabiRecordingHubActivity.class)
                        : new Intent(this, MainActivity.class).putExtra(EXTRA_ROUTE_PROFILE_ID, call.routeId),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent pause = PendingIntent.getService(this, REVIEW_NOTIFICATION_ID + 1,
                new Intent(this, RabiConversationService.class).setAction(ACTION_PAUSE_RECORD),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent mark = PendingIntent.getService(this, REVIEW_NOTIFICATION_ID + 2,
                new Intent(this, RabiConversationService.class).setAction(ACTION_MARK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, LISTENING_CHANNEL)
                .setSmallIcon(com.rabi.link.R.drawable.rabiroute_icon)
                .setContentTitle(call != null ? "Rabi · 语音通话" : s.running ? "Rabi · 本机采集" : "Rabi · 记录已暂停")
                .setContentText(call != null ? getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE).getString("callStatus", "正在连接") : captureStatus)
                .setContentIntent(content).setOngoing(true).setOnlyAlertOnce(true).setSilent(true)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE);
        if (call != null) {
            PendingIntent hangup = PendingIntent.getService(this, REVIEW_NOTIFICATION_ID + 3,
                    new Intent(this, RabiConversationService.class).setAction(ACTION_CALL_END), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            builder.addAction(0, "挂断", hangup);
        } else if (s.running) builder.addAction(0, "暂停", pause).addAction(0, "标记", mark);
        return builder.build();
    }

    private void showReviewShortcut() { postReviewShortcut(); }

    private void postReviewShortcut() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify(REVIEW_NOTIFICATION_ID, notification(captureStatus));
    }

    private String personaDisplayName() {
        return personaDisplayName(RabiConversationTarget.load(this));
    }

    private String personaDisplayName(String routeProfileId) {
        String id = routeProfileId == null ? "" : routeProfileId.trim();
        try {
            RabiLinkRelayConfig relay = RabiLinkRelaySettings.load(this);
            if (relay.getConfigured()) {
                for (com.rabiroute.sdk.RabiRouteInfo route : RabiRouteMetadataCache.INSTANCE.load(this, relay)) {
                    if (id.equals(route.getId())) {
                        String display = RabiConversationRules.INSTANCE.personaDisplayName(
                                route.getPersonaDisplayName(), route.getAgentRoleId(), route.getName(),
                                route.getConfigName(), route.getId());
                        if (display != null && !display.trim().isEmpty()) return display.trim();
                    }
                }
            }
        } catch (Throwable ignored) { }
        if (!id.isEmpty()) {
            String lower = id.toLowerCase(java.util.Locale.ROOT);
            if (lower.equals("yeyu") || lower.equals("night-rain") || lower.equals("night_rain") || id.contains("夜雨")) {
                return "夜雨";
            }
        }
        return "Rabi";
    }

    private void showAgentMessage(String messageId, String routeProfileId, String text) {
        // Ordinary chat notifications must never overwrite the capture foreground status.
        Intent destination = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_ROUTE_PROFILE_ID, routeProfileId == null ? "" : routeProfileId);
        String conversationKey = routeProfileId == null || routeProfileId.trim().isEmpty() ? "legacy" : routeProfileId.trim();
        String persona = personaDisplayName(conversationKey);
        destination.setData(Uri.parse("rabi-link://conversation/" + Uri.encode(conversationKey)));
        PendingIntent content = PendingIntent.getActivity(this, 0, destination,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification value = new NotificationCompat.Builder(this, "rabi_chat_messages")
                .setSmallIcon(com.rabi.link.R.drawable.rabiroute_icon).setContentTitle(persona + " · 新消息")
                .setContentText("收到新消息，打开会话查看")
                .setContentIntent(content).setAutoCancel(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).build();
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify("chat:" + conversationKey, 1, value);
    }

    public static void clearConversationNotification(Context context, String routeProfileId) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.cancel(legacyConversationNotificationId(routeProfileId));
            String key = routeProfileId == null || routeProfileId.trim().isEmpty() ? "legacy" : routeProfileId.trim();
            manager.cancel("chat:" + key, 1);
        }
        context.startService(new Intent(context, RabiConversationService.class).setAction(ACTION_REFRESH_NOTIFICATION));
    }

    /** Clears notifications emitted by pre-unification builds; new messages never use this ID. */
    private static int legacyConversationNotificationId(String routeProfileId) {
        String key = routeProfileId == null || routeProfileId.trim().isEmpty() ? "legacy" : routeProfileId.trim();
        return 7500 + Math.abs(key.hashCode() % 20000);
    }

    private void createChannel() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            manager.createNotificationChannel(new NotificationChannel(LISTENING_CHANNEL, "Rabi 全天记录状态", NotificationManager.IMPORTANCE_LOW));
            manager.createNotificationChannel(new NotificationChannel("rabi_chat_messages", "Rabi 聊天消息", NotificationManager.IMPORTANCE_DEFAULT));
            for (int id : new int[]{7440, 7430, 4103, 1703}) manager.cancel(id);
        }
    }

    private void shutdown(boolean explicitStop) {
        if (shutdownComplete) return;
        shutdownComplete = true;
        clearAssistantVoice();
        stopResidentAssistant();
        RabiVoiceCallSession call = voiceCall;
        if (call != null) { endCallPlayback(call); voiceCall = null; voiceCallRelay = null; callStatus("ended", "服务已退出，通话已结束；回复仍可保留"); }
        pendingStarts.clear();
        ++captureGeneration;
        if (healthController != null) healthController.close();
        if (locationController != null) locationController.close();
        if (videoController != null) videoController.close();
        if (videoAudio != null) videoAudio.close();
        if (glassStatusPublisher != null) glassStatusPublisher.close();
        notificationHandler.removeCallbacks(reviewNotificationRefresh);
        notificationHandler.removeCallbacks(audioSourceWatchdog);
        unregisterNetworkEvents();
        RabiAudioShutdownSequence.run(
                () -> { if (phoneAudioCapture != null) phoneAudioCapture.close(explicitStop); },
                this::stopGlassesBackend,
                () -> {
                    com.rabi.link.recording.RecordingArchiveSession session = archiveSession;
                    RabiGlassPcBackend target = backend;
                    if (session != null) session.close();
                    // Publish before starting the closer so a new service cannot open a second spool.
                    java.util.concurrent.CompletableFuture<Void> barrier = new java.util.concurrent.CompletableFuture<>();
                    archiveShutdownBarrier = barrier;
                    new Thread(() -> {
                        try {
                            if (session != null) session.awaitStopped();
                            if (target != null) target.stop();
                            com.rabi.link.recording.CaptureOwnership.release("conversation");
                            barrier.complete(null);
                        } catch (Throwable failed) {
                            com.rabi.link.recording.CaptureOwnership.release("conversation");
                            barrier.completeExceptionally(failed);
                        }
                    }, "rabi-archive-shutdown").start();
                });
        inputMode = RabiConversationSettings.InputMode.PAUSED;
        stopForeground(STOP_FOREGROUND_REMOVE);
        // Capture ownership is released only after the old spool writer has stopped.
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(REVIEW_NOTIFICATION_ID);
        if (explicitStop) stopSelf();
    }

    @Override public void onDestroy() {
        MobileAgentSync.stopService(this);
        if (deviceAgentWake != null) deviceAgentWake.close();
        if (managerHttpTransport != null) managerHttpTransport.close();
        if (phoneEyeBridge != null) phoneEyeBridge.close();
        if (activeGlassTextOutput != null) activeGlassTextOutput.close();
        initializationExecutor.shutdown();
        shutdown(false);
        synchronized(RabiConversationService.class) { if (currentInstance == this) currentInstance = null; }
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
