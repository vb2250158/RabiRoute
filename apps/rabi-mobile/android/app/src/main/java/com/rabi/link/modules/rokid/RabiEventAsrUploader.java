package com.rabi.link.modules.rokid;

import android.content.Context;
import com.rabi.link.recording.AssistantSpeech;
import com.rabi.link.recording.TargetWorkerIdentity;
import com.rabi.link.models.PhoneModelStore;
import com.rabi.link.models.PhoneSpeech;
import com.rabi.link.RabiLinkRelayConfig;
import com.rabi.link.RabiLinkRelaySettings;
import com.rabi.link.transport.RabiManagerHttpTransport;
import com.rabiroute.sdk.RabiLinkManagerHttpResponse;
import com.rabiroute.sdk.RabiLinkPc;
import com.rabiroute.sdk.RabiHttpException;
import com.rabi.link.assistant.ResidentAssistant;
import com.rabi.link.assistant.VoiceComputerDirectory;
import com.rabi.link.transport.AsrDirectory;
import android.os.SystemClock;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;

/** Transcription-only events use ASR priority; Agent audio keeps its existing explicit message owner. */
public final class RabiEventAsrUploader implements AutoCloseable {
    private final Context context;
    private final java.util.function.Supplier<RabiLinkRelayConfig> relayConfiguration;
    private RabiManagerHttpTransport tunnel;
    private String activeWorker = "", activeUrl = "", activeToken = "";
    RabiEventAsrUploader(Context context) { this(context, () -> RabiLinkRelaySettings.INSTANCE.load(context)); }
    RabiEventAsrUploader(Context context, java.util.function.Supplier<RabiLinkRelayConfig> relayConfiguration) {
        this.context = context.getApplicationContext(); this.relayConfiguration = relayConfiguration;
        activeProjection = projection;
    }

    // The serial audio executor owns requests. Network changes and shutdown can invalidate one in flight.
    static final class Snapshot {
        final String scope, phase, machine, model;
        final boolean automatic, inFlight;
        final long checkedAt;

        Snapshot(String scope, String phase, JSONObject choice, long now) {
            this.scope = scope;
            this.phase = phase;
            automatic = choice == null;
            machine = automatic ? "" : choice.optString("machine");
            model = automatic ? "" : choice.optString("model");
            checkedAt = now;
            inFlight = false;
        }

        Snapshot(Snapshot selection, String phase, long now, boolean inFlight) {
            scope = selection.scope;
            automatic = selection.automatic;
            machine = selection.machine;
            model = selection.model;
            this.phase = phase;
            checkedAt = now;
            this.inFlight = inFlight;
        }

        boolean matches(String account, JSONObject choice) {
            return scope.equals(account) && (choice == null ? automatic : !automatic
                && machine.equals(choice.optString("machine")) && model.equals(choice.optString("model")));
        }

        boolean expired(long now) {
            return now < checkedAt || now - checkedAt > (inFlight ? 200_000 : 75_000);
        }
    }

    static final class Projection {
        private Snapshot selection, visible, failure;
        private boolean closed;
        private volatile String unboundWorker;

        // Migrated accounts can have an active saved computer with workerId "", distinct from
        // no active computer (null). Only the background owner resolves this ambiguity.
        String modelWorker(String verified, Supplier<String> resolveUnbound) {
            if (!verified.isEmpty()) return verified;
            if (resolveUnbound == null) return unboundWorker;
            String selected = resolveUnbound.get();
            if (selected != null && !selected.isEmpty()) throw new IllegalStateException("MOBILE_MODEL_CHANGED");
            unboundWorker = selected;
            return selected;
        }

        synchronized Snapshot select(String scope, JSONObject choice, long now) {
            if (closed) return null;
            if (selection == null || !selection.matches(scope, choice) || visible.expired(now)) {
                selection = visible = new Snapshot(scope, "starting", choice, now);
                failure = null;
            }
            return selection;
        }

        synchronized String status(String scope, JSONObject choice, long now) {
            if (visible == null || !visible.matches(scope, choice)) return "starting";
            return visible.expired(now) ? "reconnecting" : visible.phase;
        }

        synchronized void probe(Snapshot route, String phase, long now) {
            if (route == null || route != selection || visible.inFlight && !visible.expired(now)) return;
            // Listing a model cannot confirm that the last real transcription recovered.
            if ("ready".equals(phase) && failure != null && !failure.expired(now)) {
                visible = failure;
                return;
            }
            visible = new Snapshot(route, phase, now, false);
            if ("timeout".equals(phase) && (failure == null || failure.expired(now))) failure = visible;
        }

        synchronized Snapshot begin(Snapshot route, long now) {
            if (route == null || route != selection) return null;
            String phase = "processing";
            if (failure != null && !failure.expired(now))
                phase = "timeout".equals(failure.phase) ? "retryTimeout" : failure.phase;
            return visible = new Snapshot(route, phase, now, true);
        }

        synchronized void finish(Snapshot request, String result, long now) {
            if (request == null || request != visible || !request.inFlight) return;
            if (result == null || request.expired(now)) {
                clear();
                return;
            }
            visible = new Snapshot(request, result, now, false);
            failure = "active".equals(result) ? null : visible;
        }

        synchronized void offline(String scope, JSONObject choice, long now) {
            if (closed) return;
            selection = visible = new Snapshot(scope, "network", choice, now);
            failure = null;
        }

        synchronized void clear() { selection = visible = failure = null; }

        synchronized void close() {
            closed = true;
            clear();
        }
    }

    private static volatile Projection activeProjection;
    private final Projection projection = new Projection();
    private long lastUse;
    private final TargetDirectory directory = new TargetDirectory();

    // A poll must not load or migrate the saved computer directory. Use the same model preference key
    // as ResidentAssistant, scoped to the verified target, credential digest and signed-in account.
    private static String modelKey(Context context, RabiLinkRelayConfig relay, Projection owner, boolean refresh) {
        String verified = TargetWorkerIdentity.load(context, relay.getBaseUrl(), relay.getToken());
        String worker = owner.modelWorker(verified, refresh ? () -> ResidentAssistant.Companion.selectedComputer(context) : null);
        return ResidentAssistant.Companion.modelKey(relay, worker, "asr");
    }

    private static String scope(Context context, String key) {
        return key + "\n" + RabiLinkRelaySettings.accountId(context);
    }

    private static JSONObject choice(Context context, String key) throws org.json.JSONException {
        String raw = context.getSharedPreferences("mobile_assistant", Context.MODE_PRIVATE).getString(key, null);
        return raw == null ? null : new JSONObject(raw);
    }

    private Snapshot selectStatus(RabiLinkRelayConfig relay, JSONObject choice) {
        try {
            return projection.select(scope(context, modelKey(context, relay, projection, true)), choice, SystemClock.elapsedRealtime());
        } catch (Exception unavailable) {
            projection.clear();
            return null;
        }
    }

    private void publish(Snapshot route, String phase) {
        projection.probe(route, phase, SystemClock.elapsedRealtime());
    }

    private void finish(Snapshot request, java.util.function.BooleanSupplier current, String result) {
        if (request == null) return;
        // The service generation can remain valid across a model change. A status check must never
        // turn a successfully committed receipt into a failed upload.
        try {
            String key = modelKey(context, RabiLinkRelaySettings.load(context), projection, true);
            if (!current.getAsBoolean() || !request.matches(scope(context, key), choice(context, key))) result = null;
        } catch (Exception changed) { result = null; }
        projection.finish(request, result, SystemClock.elapsedRealtime());
    }

    public static String status(Context context, RabiLinkRelayConfig relay) {
        if (!relay.getConfigured()) return "unconfigured";
        Projection active = activeProjection;
        if (active == null) return "starting";
        try {
            String key = modelKey(context, relay, active, false);
            return active.status(scope(context, key), choice(context, key), SystemClock.elapsedRealtime());
        } catch (Exception unavailable) { return "starting"; }
    }

    void offline() {
        directory.clear();
        try {
            String key = modelKey(context, relayConfiguration.get(), projection, true);
            projection.offline(scope(context, key), choice(context, key), SystemClock.elapsedRealtime());
        } catch (Exception changed) { projection.clear(); }
    }

    // The owner orders automatic transcription only. A pinned model may start a stopped
    // engine, so resolve its exact PC from the signed-in application, even without an ASR ad.
    static final class TargetDirectory {
        private String scope;
        private long checkedAt;
        private volatile RabiLinkPc selected;

        void clear() { selected = null; }

        List<RabiLinkPc> load(String account, JSONObject choice, long now,
                             Supplier<List<RabiLinkPc>> authenticated, Supplier<List<RabiLinkPc>> ordered) {
            if (choice == null) {
                clear();
                return ordered.get();
            }
            Object machine = choice.opt("machine");
            RabiLinkPc recent = selected;
            if (recent != null && account.equals(scope) && recent.getId().equals(machine)
                    && now >= checkedAt && now - checkedAt < 15_000) return Collections.singletonList(recent);
            clear();
            if (!(machine instanceof String) || ((String) machine).trim().isEmpty())
                throw new IllegalStateException("MOBILE_MODEL_CHANGED");
            RabiLinkPc match = null;
            for (RabiLinkPc worker : authenticated.get()) {
                if (!machine.equals(worker.getId())) continue;
                if (match != null) throw new IllegalStateException("MOBILE_DIRECTORY_INVALID");
                match = worker;
            }
            if (match == null) throw new IllegalStateException("MOBILE_COMPUTER_AUTHORIZATION_CHANGED");
            if (!match.getOnline()) {
                if (!Boolean.FALSE.equals(match.getRawJson().opt("online")))
                    throw new IllegalStateException("MOBILE_DIRECTORY_INVALID");
                return Collections.emptyList();
            }
            scope = account;
            checkedAt = now;
            selected = match;
            return Collections.singletonList(match);
        }
    }

    private static boolean denied(Exception failure) {
        int status = failure instanceof RabiHttpException ? ((RabiHttpException) failure).getStatusCode() : 0;
        return status == 401 || status == 403 || "MOBILE_COMPUTER_AUTHORIZATION_CHANGED".equals(failure.getMessage());
    }
    static String directoryFailure(Exception failure) {
        return denied(failure) ? "directoryDenied" : "directory";
    }

    static String noTarget(JSONObject choice, List<RabiLinkPc> workers) {
        if (choice != null) return "offline"; // TargetDirectory confirmed the exact authorized PC.
        if (workers.isEmpty()) return "noProviders";
        for (RabiLinkPc worker : workers) {
            if (!Boolean.FALSE.equals(worker.getRawJson().opt("online"))) return "directory";
        }
        return "noOnline";
    }

    static String connectionFailure(Throwable error, int status) {
        if (status == 401 || status == 403) return "denied";
        if (status == 408 || status == 504) return "timeout";
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof java.net.SocketTimeoutException || cause instanceof java.util.concurrent.TimeoutException
                    || "Tunnel timeout".equals(cause.getMessage()) || "Speech request timed out".equals(cause.getMessage()))
                return "timeout";
        }
        if (error == null || status >= 500) return "service";
        return error instanceof javax.net.ssl.SSLException ? "handshake" : "reconnecting";
    }

    private List<RabiLinkPc> targets(RabiLinkRelayConfig relay, JSONObject choice, Snapshot route) throws Exception {
        if (!relay.getConfigured()) { disconnect(); publish(route, "unconfigured"); return Collections.emptyList(); }
        List<RabiLinkPc> workers;
        try {
            String account = AsrDirectory.accountIdentity(relay.getBaseUrl(), relay.getToken());
            RabiLinkRelayConfig active = RabiLinkRelaySettings.load(context);
            if (choice != null) {
                String accountId = RabiLinkRelaySettings.accountId(context);
                if (accountId.isEmpty() || !active.getBaseUrl().equals(relay.getBaseUrl()) || !active.getToken().equals(relay.getToken()))
                    throw new IllegalStateException("MOBILE_COMPUTER_AUTHORIZATION_CHANGED");
                account += ":" + accountId;
            }
            workers = directory.load(account, choice, SystemClock.elapsedRealtime(),
                () -> new VoiceComputerDirectory(context, active).refresh().getWorkers(),
                () -> AsrDirectory.INSTANCE.load(context, relay).getWorkers());
        } catch (Exception error) {
            disconnect();
            publish(route, directoryFailure(error));
            throw error;
        }
        List<RabiLinkPc> candidates = new java.util.ArrayList<>();
        for (RabiLinkPc worker : workers) {
            if (worker.getOnline()) candidates.add(worker);
        }
        if (candidates.isEmpty()) publish(route, noTarget(choice, workers));
        return candidates;
    }
    private void select(RabiLinkRelayConfig relay, RabiLinkPc worker) {
        String identity = worker.getId() + ":" + worker.getGuid() + ":" + worker.getRawJson().optString("peerUrls");
        if (tunnel != null && activeWorker.equals(identity) && activeUrl.equals(relay.getBaseUrl()) && activeToken.equals(relay.getToken())) return;
        closeTransport();
        tunnel = new RabiManagerHttpTransport(context);
        activeWorker = identity; activeUrl = relay.getBaseUrl(); activeToken = relay.getToken();
    }
    void keepAlive() throws Exception {
        RabiLinkRelayConfig relay = relayConfiguration.get();
        JSONObject choice = ResidentAssistant.asrChoice(context, relay);
        Snapshot route = selectStatus(relay, choice);
        if (phone(choice)) {
            disconnect();
            try {
                if (!deviceSpeech().available("asr", choice.optString("model"))) publish(route, "phoneMissing");
                else publish(route, "ready");
            } catch (Exception ignored) { publish(route, "phoneError"); }
            return;
        }
        if (tunnel != null && SystemClock.elapsedRealtime() - lastUse < 18000) return;
        List<RabiLinkPc> workers = targets(relay, choice, route);
        if (workers.isEmpty()) { disconnect(); return; }
        for (RabiLinkPc worker : workers) {
            try {
                select(relay, worker);
                RabiLinkManagerHttpResponse response = tunnel.request(activeUrl, activeToken, worker, "GET",
                    "/api/speech/models?computeDeviceId=", java.util.Collections.emptyMap(), new byte[0]);
                if (response.getStatusCode() != 200) {
                    publish(route, connectionFailure(null, response.getStatusCode()));
                    disconnect();
                    continue;
                }
                org.json.JSONArray models = new JSONObject(new String(response.getBody(), StandardCharsets.UTF_8)).getJSONObject("data").getJSONArray("models");
                boolean found = false;
                for (int i = 0; i < models.length(); i++) {
                    JSONObject item = models.getJSONObject(i);
                    if (!"asr".equals(item.optString("capability")) || choice != null && !choice.optString("model").equals(item.optString("id"))) continue;
                    found = true;
                    if (item.optBoolean("available")) {
                        lastUse = SystemClock.elapsedRealtime();
                        publish(route, "ready");
                        return;
                    }
                }
                publish(route, !found && choice != null ? "missing" : "unavailable");
            } catch (Exception failure) {
                int http = failure instanceof RabiHttpException ? ((RabiHttpException) failure).getStatusCode() : 0;
                publish(route, denied(failure) ? "denied" : connectionFailure(failure, http));
                disconnect();
            }
        }
    }

    interface TranscriptListener { void finalTranscript(String captureId, String eventId, String text, long endedAt); }
    private TranscriptListener transcriptListener;
    void setTranscriptListener(TranscriptListener listener) { transcriptListener = listener; }
    interface RequestListener { void request(String captureId, String eventId, long endedAt, boolean started); }
    private RequestListener requestListener;
    void setRequestListener(RequestListener listener) { requestListener = listener; }

    private static long endedAt(List<RabiDurableAudioSpool.Segment> event) {
        long end = 0;
        for (RabiDurableAudioSpool.Segment part : event) end = Math.max(end, part.endedAt);
        return end;
    }

    private void request(List<RabiDurableAudioSpool.Segment> event, boolean started) {
        RabiDurableAudioSpool.Segment head = event.get(0);
        if (requestListener != null && AssistantSpeech.isCapture(head.captureId))
            requestListener.request(head.captureId, head.eventId, endedAt(event), started);
    }

    boolean process(RabiDurableAudioSpool spool, RabiDurableAudioSpool.Segment head, java.util.function.BooleanSupplier current) throws Exception {
        List<RabiDurableAudioSpool.Segment> event = spool.transcriptionEvent(head);
        if (event.isEmpty()) {
            // An interrupted ACK sequence already published the transcript. Resume only its durable tail.
            if (!spool.resumeTranscriptionAcknowledgements(head, current)) return false;
            com.rabi.link.transport.AsrEventProgress.complete(head.eventId);
            return true;
        }
        try {
            return processEvent(spool, head, current, event);
        } catch (Exception error) {
            request(event, false);
            com.rabi.link.transport.AsrEventProgress.retry(head.eventId);
            throw error;
        }
    }
    private boolean processEvent(RabiDurableAudioSpool spool, RabiDurableAudioSpool.Segment head,
            java.util.function.BooleanSupplier current, List<RabiDurableAudioSpool.Segment> event) throws Exception {
        JSONObject receipt = spool.eventReceipt(head.eventId);
        if (receipt == null) {
            long pcmBytes = 0;
            for (RabiDurableAudioSpool.Segment part : event) pcmBytes = Math.addExact(pcmBytes, part.bytes);
            RabiLinkRelayConfig relay = relayConfiguration.get();
            JSONObject selected = ResidentAssistant.asrChoice(context, relay);
            JSONObject choice = eventChoice(selected, head.captureId, head.startedAt);
            Snapshot route = reportsSelection(selected, choice, head.captureId) ? selectStatus(relay, selected) : null;
            if (phone(choice)) {
                receipt = transcribeOnPhone(relay, choice, pcmBytes, event, spool, current, route);
            } else for (RabiLinkPc worker : targets(relay, choice, route)) {
                if (!current.getAsBoolean()) throw new IllegalStateException("ASR processing context changed");
                Snapshot request = null;
                try {
                    select(relay, worker);
                    com.rabi.link.transport.AsrEventProgress.processing(head.eventId);
                    RabiRecordingEventSync.enqueue(context, new JSONObject().put("eventId",head.eventId).put("text","").put("transcriptionState","processing")
                        .put("timelineWorker",worker.getRawJson()).put("timelineScope",com.rabi.link.transport.AsrDirectory.accountIdentity(relay.getBaseUrl(),relay.getToken())), event);
                    request = projection.begin(route, SystemClock.elapsedRealtime());
                    JSONObject result = transcribe(worker, choice, pcmBytes, event, spool, current);
                    if (!(result.opt("text") instanceof String)) throw new IllegalStateException("Invalid ASR response");
                    if (!current.getAsBoolean()) throw new IllegalStateException("ASR processing context changed");
                    receipt = new JSONObject().put("eventId", head.eventId).put("captureId", head.captureId)
                        .put("workerId", worker.getId()).put("transport", lastTransport).put("text", result.getString("text"))
                        .put("segments", result.optJSONArray("segments")).put("processedAt", System.currentTimeMillis())
                        .put("timelineWorker", worker.getRawJson()).put("timelineScope", com.rabi.link.transport.AsrDirectory.accountIdentity(relay.getBaseUrl(), relay.getToken()));
                    // Commit text before acknowledging any shard. A crash during ACK resumes from this receipt.
                    spool.saveEventReceipt(head.eventId, receipt);
                    lastUse = SystemClock.elapsedRealtime();
                    finish(request, current, "active");
                    break;
                } catch (Exception error) {
                    receipt = null;
                    int http = error instanceof AsrFailure ? ((AsrFailure)error).code :
                        error instanceof com.rabiroute.sdk.RabiHttpException ? ((com.rabiroute.sdk.RabiHttpException)error).getStatusCode() : 0;
                    String phase = http == 404 || http == 422 || http == 400 ? "modelError" : connectionFailure(error, http);
                    if (request != null) finish(request, current, phase);
                    else if (route != null && current.getAsBoolean()) publish(route, phase);
                    android.util.Log.w("RabiBackgroundAsr", "transcription HTTP " + http + " " + error.getClass().getSimpleName() +
                        " at " + (error.getStackTrace().length == 0 ? "unknown" : error.getStackTrace()[0]));
                    disconnect();
                }
                finally {
                    if (receipt == null) RabiRecordingEventSync.enqueue(context, new JSONObject().put("eventId",head.eventId).put("text","").put("transcriptionState","pending")
                        .put("timelineWorker",worker.getRawJson()).put("timelineScope",com.rabi.link.transport.AsrDirectory.accountIdentity(relay.getBaseUrl(),relay.getToken())), event);
                }
            }
            if (receipt == null) throw new IllegalStateException("转写未完成，录音已保留，稍后重试");
        }
        RabiRecordingEventSync.enqueue(context, receipt, event);
        if (transcriptListener != null) {
            transcriptListener.finalTranscript(head.captureId, head.eventId, receipt.optString("text"), endedAt(event));
        }
        for (RabiDurableAudioSpool.Segment part : event) {
            if (!current.getAsBoolean()) throw new IllegalStateException("ASR processing context changed");
            if ("acked".equals(part.uploadState)) continue;
            RabiDurableAudioSpool.Segment assigned = spool.assignServerSequence(part, part.sequence);
            spool.acknowledge(assigned.id, assigned.serverSequence, assigned.bytes, assigned.sha256);
        }
        com.rabi.link.transport.AsrEventProgress.complete(head.eventId);
        return true;
    }
    private static boolean phone(JSONObject choice) {
        return choice != null && PhoneSpeech.MACHINE.equals(choice.optString("machine"));
    }

    // A phone API is chosen for assistant speech only. Keep calls, manual recordings and
    // queued events from before opt-in on their original computer route.
    static JSONObject eventChoice(JSONObject selected, String captureId, long startedAt) {
        if (captureId.startsWith("call_")) return null;
        if (!phone(selected)) return selected;
        if (AssistantSpeech.isCapture(captureId) && startedAt >= selected.optLong("selectedAt", Long.MAX_VALUE))
            return selected;
        return selected.optJSONObject("previousComputer");
    }

    // eventChoice returns the selected instance only for the active route. Other captures still
    // upload and commit in their original order, without taking over the assistant's status.
    static boolean reportsSelection(JSONObject selected, JSONObject routed, String captureId) {
        return selected == routed && AssistantSpeech.isCapture(captureId);
    }

    private PhoneSpeech deviceSpeech;
    private PhoneSpeech deviceSpeech() {
        if (deviceSpeech == null) deviceSpeech = new PhoneModelStore(context).getSpeech();
        return deviceSpeech;
    }

    private boolean phoneCurrent(RabiLinkRelayConfig relay, String model, java.util.function.BooleanSupplier current) {
        if (!current.getAsBoolean()) return false;
        RabiLinkRelayConfig active = RabiLinkRelaySettings.load(context);
        if (!active.getBaseUrl().equals(relay.getBaseUrl()) || !active.getToken().equals(relay.getToken())) return false;
        JSONObject choice = ResidentAssistant.asrChoice(context, relay);
        return phone(choice) && model.equals(choice.optString("model"));
    }

    private JSONObject transcribeOnPhone(RabiLinkRelayConfig relay, JSONObject choice, long pcmBytes,
            List<RabiDurableAudioSpool.Segment> event, RabiDurableAudioSpool spool,
            java.util.function.BooleanSupplier current, Snapshot route) throws Exception {
        disconnect();
        RabiDurableAudioSpool.Segment head = event.get(0);
        String model = choice.getString("model");
        java.util.function.BooleanSupplier active = () -> phoneCurrent(relay, model, current);
        if (!active.getAsBoolean()) throw new IllegalStateException("MOBILE_MODEL_CHANGED");
        com.rabi.link.transport.AsrEventProgress.processing(head.eventId);
        Snapshot request = projection.begin(route, SystemClock.elapsedRealtime());
        try (AsrUpload audio = upload(wavHeader(pcmBytes), new byte[0], event, spool, active)) {
            request(event, true);
            JSONObject result = deviceSpeech().transcribe(model, audio, pcmBytes + 44L);
            if (!active.getAsBoolean()) throw new IllegalStateException("MOBILE_MODEL_CHANGED");
            // No timelineWorker here. The phone's recording stays in its local archive.
            JSONObject receipt = new JSONObject().put("eventId", head.eventId).put("captureId", head.captureId)
                .put("workerId", PhoneSpeech.MACHINE).put("transport", "phone").put("text", result.getString("text"))
                .put("processedAt", System.currentTimeMillis())
                .put("timelineScope", AsrDirectory.accountIdentity(relay.getBaseUrl(), relay.getToken()));
            spool.saveEventReceipt(head.eventId, receipt);
            finish(request, current, "active");
            // Live delivery only, never replay an older receipt or a retried acknowledgement.
            AssistantSpeech.publish(model, head.startedAt, event.get(event.size() - 1).endedAt, result);
            return receipt;
        } catch (Exception error) {
            String code = error.getMessage();
            String phase = "PHONE_MODEL_DENIED".equals(code) ? "phoneDenied" :
                "PHONE_MODEL_QUOTA".equals(code) ? "phoneQuota" :
                "PHONE_MODEL_MISSING".equals(code) || "PHONE_MODEL_UNSUPPORTED".equals(code) ? "phoneMissing" : "phoneError";
            finish(request, current, phase);
            throw error;
        }
    }

    private static AsrUpload upload(byte[] prefix, byte[] trailer, List<RabiDurableAudioSpool.Segment> event,
            RabiDurableAudioSpool spool, java.util.function.BooleanSupplier current) {
        return new AsrUpload(prefix, event.size(), index -> {
            if (!current.getAsBoolean()) throw new java.io.InterruptedIOException("ASR processing context changed");
            RabiDurableAudioSpool.Segment part = event.get(index);
            // Resolve archived media before taking the microphone spool lock.
            com.rabi.link.recording.RecordingResourceCache.resolve(part.pcmFile);
            return spool.readPcm(part);
        }, trailer);
    }

    private static final class AsrFailure extends Exception {
        final int code;
        AsrFailure(int code) { this.code = code; }
    }
    private String lastTransport = "";

    private JSONObject transcribe(RabiLinkPc worker, JSONObject choice, long pcmBytes,
            List<RabiDurableAudioSpool.Segment> event, RabiDurableAudioSpool spool,
            java.util.function.BooleanSupplier current) throws Exception {
        String boundary = "rabi-" + UUID.randomUUID();
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        if (AssistantSpeech.isCapture(event.get(0).captureId)) {
            body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"session_id\"\r\n\r\n"
                    + AssistantSpeech.HISTORY_SESSION + "\r\n").getBytes(StandardCharsets.UTF_8));
        }
        if (choice != null) {
            String model = choice.getString("model");
            if (model.isEmpty() || model.length() > 200 || model.contains("\r") || model.contains("\n")) throw new IllegalArgumentException();
            body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n" + model + "\r\n").getBytes(StandardCharsets.UTF_8));
        }
        body.write(("--" + boundary + "\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\nverbose_json\r\n--" + boundary
            + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"event.wav\"\r\nContent-Type: audio/wav\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        body.write(wavHeader(pcmBytes));
        byte[] trailer = ("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8);
        RabiLinkManagerHttpResponse response;
        try (AsrUpload upload = upload(body.toByteArray(), trailer, event, spool, current)) {
            request(event, true);
            response = tunnel.transcribe(activeUrl, activeToken, worker, "multipart/form-data; boundary=" + boundary,
                upload, body.size() + pcmBytes + trailer.length);
        }
        if (response.getStatusCode() != 200) throw new AsrFailure(response.getStatusCode());
        lastTransport = response.getTransport();
        return new JSONObject(new String(response.getBody(), StandardCharsets.UTF_8));
    }

    static byte[] wav(byte[] pcm) {
        return ByteBuffer.allocate(44 + pcm.length).put(wavHeader(pcm.length)).put(pcm).array();
    }
    static byte[] wavHeader(long length) {
        if (length < 0 || length > 0xffffffffL - 36) throw new IllegalArgumentException("Invalid RIFF length");
        ByteBuffer b = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes(StandardCharsets.US_ASCII)).putInt((int)(36 + length)).put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII))
            .putInt(16).putShort((short)1).putShort((short)1).putInt(16000).putInt(32000).putShort((short)2).putShort((short)16)
            .put("data".getBytes(StandardCharsets.US_ASCII)).putInt((int)length);
        return b.array();
    }
    private void closeTransport() { if (tunnel != null) tunnel.close(); tunnel = null; activeWorker = ""; activeUrl = ""; activeToken = ""; }
    private void disconnect() { directory.clear(); closeTransport(); }
    @Override public void close() { projection.close(); disconnect(); }
}
