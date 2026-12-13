package com.rabi.link;

import android.content.Context;
import android.content.Intent;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Private durable message ledger plus per-conversation read and draft state. */
public final class RabiChatStore {
    public static final String ACTION_CHANGED = "com.rabi.link.conversation.STORE_CHANGED";
    public static final String EXTRA_CONVERSATION_ID = "conversation_id";
    public static final String EXTRA_LIST_STATE_ONLY = "list_state_only";
    private static final Object LOCK = new Object();
    private static LedgerSnapshot ledgerSnapshot;

    public static final class Message {
        public final String id, role, kind, text, fileName, contentType, routeProfileId, localPath;
        public final String clientMessageId, deliveryState, failure, playbackState, playbackFailure;
        public final String questionId;
        public final JSONArray questionOptions;
        public final boolean questionAnswered;
        public final long createdAt;
        Message(JSONObject value) { this(value, false); }

        private Message(JSONObject value, boolean detachOptions) {
            id = value.optString("id"); role = value.optString("role");
            kind = value.optString("kind", "text"); text = value.optString("text");
            fileName = value.optString("fileName"); contentType = value.optString("contentType");
            routeProfileId = value.optString("routeProfileId"); localPath = value.optString("localPath");
            clientMessageId = value.optString("clientMessageId", id);
            deliveryState = value.optString("deliveryState"); failure = value.optString("failure");
            playbackState = value.optString("playbackState"); playbackFailure = value.optString("playbackFailure");
            questionId = value.optString("questionId");
            JSONArray options = value.optJSONArray("questionOptions");
            questionOptions = detachOptions && options != null ? copyOptions(options) : options;
            questionAnswered = value.optBoolean("questionAnswered");
            createdAt = value.optLong("createdAt");
        }

        private static JSONArray copyOptions(JSONArray options) {
            try { return new JSONArray(options.toString()); }
            catch (Exception error) { throw new IllegalStateException("Cannot copy question options", error); }
        }
    }

    private static final class IndexedMessage {
        private final Message message;
        private final JSONObject question;

        IndexedMessage(JSONObject row) {
            message = new Message(row);
            question = message.questionOptions == null ? null : row;
        }

        Message forReader() {
            return question == null ? message : new Message(question, true);
        }
    }

    /** One private, bounded ledger version. Callers never receive its mutable JSON. */
    private static final class LedgerSnapshot {
        private final File file;
        private final BasicFileAttributes version;
        private final List<IndexedMessage> messages = new ArrayList<>();
        private final Map<String, List<IndexedMessage>> conversations = new LinkedHashMap<>();

        LedgerSnapshot(File file, BasicFileAttributes version, JSONArray rows) {
            this.file = file;
            this.version = version;
            for (int index = 0; index < rows.length(); index++) {
                JSONObject row = rows.optJSONObject(index);
                if (row == null) break;
                IndexedMessage entry = new IndexedMessage(row);
                messages.add(entry);
                conversations.computeIfAbsent(normalizedId(entry.message.routeProfileId), key -> new ArrayList<>()).add(entry);
            }
        }

        boolean matches(File file, BasicFileAttributes current) {
            return this.file.equals(file) && version != null && current != null
                    && version.size() == current.size() && version.lastModifiedTime().equals(current.lastModifiedTime())
                    && version.fileKey() != null && version.fileKey().equals(current.fileKey());
        }
    }

    private final AtomicFile chatFile;
    private final AtomicFile stateFile;
    private final Context application;

    /** Rebuilt from the ledger and local conversation state for one list render. */
    public static final class Summary {
        public Message latest;
        public int unread;
        public boolean pinned;
    }

    public Map<String, Summary> summaries() {
        synchronized (LOCK) {
            try {
                JSONObject state = readState();
                Map<String, Summary> result = new LinkedHashMap<>();
                for (Message message : list()) {
                    String id = normalizedId(message.routeProfileId);
                    Summary summary = result.computeIfAbsent(id, key -> new Summary());
                    if (summary.latest == null || message.createdAt >= summary.latest.createdAt) summary.latest = message;
                    if ("assistant".equals(message.role) && message.createdAt > state.getJSONObject("readAt").optLong(id)) summary.unread++;
                }
                for (String key : new String[] { "pinned", "markedUnread" }) {
                    java.util.Iterator<String> ids = state.getJSONObject(key).keys();
                    while (ids.hasNext()) result.computeIfAbsent(ids.next(), id -> new Summary());
                }
                for (Map.Entry<String, Summary> entry : result.entrySet()) {
                    entry.getValue().pinned = state.getJSONObject("pinned").optBoolean(entry.getKey());
                    if (state.getJSONObject("markedUnread").optBoolean(entry.getKey())) entry.getValue().unread = Math.max(1, entry.getValue().unread);
                }
                return result;
            } catch (Exception error) { throw new IllegalStateException("Cannot read conversation state", error); }
        }
    }

    public void setPinned(String conversationId, boolean pinned) {
        saveFlag("pinned", conversationId, pinned);
    }

    public void markUnread(String conversationId) {
        saveFlag("markedUnread", conversationId, true);
    }

    private void saveFlag(String field, String conversationId, boolean enabled) {
        String id = clean(conversationId);
        if (id.isEmpty()) throw new IllegalArgumentException("Conversation ID is required");
        synchronized (LOCK) {
            try {
                JSONObject state = readState();
                JSONObject flags = state.getJSONObject(field);
                if (flags.optBoolean(id) == enabled) return;
                if (enabled) flags.put(id, true);
                else flags.remove(id);
                write(stateFile, state.toString());
            } catch (Exception error) { throw new IllegalStateException("Cannot save conversation state", error); }
        }
        notifyChanged(id, true);
    }

    public RabiChatStore(Context context) {
        this(context.getFilesDir(), context.getApplicationContext());
    }

    RabiChatStore(File filesDirectory) {
        this(filesDirectory, null);
    }

    private RabiChatStore(File filesDirectory, Context application) {
        this.application = application;
        File directory = new File(filesDirectory, "rabi-conversation");
        directory.mkdirs();
        chatFile = new AtomicFile(new File(directory, "chat.json"));
        stateFile = new AtomicFile(new File(directory, "conversation-state.json"));
    }

    private void notifyChanged(String conversationId, boolean listStateOnly) {
        if (application == null) return;
        application.sendBroadcast(new Intent(ACTION_CHANGED).setPackage(application.getPackageName())
                .putExtra(EXTRA_CONVERSATION_ID, conversationId)
                .putExtra(EXTRA_LIST_STATE_ONLY, listStateOnly));
    }

    public void append(String id, String role, String kind, String text, String fileName, String contentType) {
        append(id, role, kind, text, fileName, contentType, "");
    }

    public void append(String id, String role, String kind, String text, String fileName, String contentType, String routeProfileId) {
        append(id, role, kind, text, fileName, contentType, routeProfileId, "");
    }

    public void append(String id, String role, String kind, String text, String fileName, String contentType,
                       String routeProfileId, String localPath) {
        append(id, role, kind, text, fileName, contentType, routeProfileId, localPath,
                id, "user".equals(role) ? "sent" : "received", "");
    }

    public void append(String id, String role, String kind, String text, String fileName, String contentType,
                       String routeProfileId, String localPath, String clientMessageId,
                       String deliveryState, String failure) {
        appendRecorded(id, role, kind, text, fileName, contentType, routeProfileId, localPath, clientMessageId, deliveryState, failure, System.currentTimeMillis());
    }

    public void appendRecorded(String id, String role, String kind, String text, String fileName, String contentType,
                               String routeProfileId, String localPath, String clientMessageId,
                               String deliveryState, String failure, long createdAt) {
        appendRecorded(id, role, kind, text, fileName, contentType, routeProfileId, localPath, clientMessageId,
                deliveryState, failure, createdAt, null);
    }

    public void appendQuestion(String id, String routeId, String text, JSONObject question) {
        appendRecorded(id, "assistant", "question", text, "", "text/plain", routeId, "", id, "received", "",
                question.optLong("createdAt", System.currentTimeMillis()), question);
    }

    private void appendRecorded(String id, String role, String kind, String text, String fileName, String contentType,
                               String routeProfileId, String localPath, String clientMessageId,
                               String deliveryState, String failure, long createdAt, JSONObject question) {
        String changedConversation = normalizedId(routeProfileId);
        synchronized (LOCK) {
            try {
                JSONArray values = readArray(chatFile);
                String stableId = clean(id).isEmpty() ? UUID.randomUUID().toString() : clean(id);
                for (int i = 0; i < values.length(); i++) {
                    if (stableId.equals(values.getJSONObject(i).optString("id"))) return;
                }
                JSONObject value = new JSONObject()
                        .put("id", stableId).put("role", clean(role)).put("kind", clean(kind).isEmpty() ? "text" : clean(kind))
                        .put("text", safe(text)).put("fileName", safe(fileName)).put("contentType", safe(contentType))
                        .put("routeProfileId", safe(routeProfileId)).put("localPath", safe(localPath))
                        .put("clientMessageId", clean(clientMessageId).isEmpty() ? stableId : clean(clientMessageId))
                        .put("deliveryState", safe(deliveryState)).put("failure", safe(failure))
                        .put("playbackState", "").put("playbackFailure", "")
                        .put("createdAt", createdAt);
                if (question != null) value.put("questionId", id)
                        .put("questionOptions", question.optJSONArray("questionOptions"))
                        .put("questionAnswered", question.optBoolean("questionAnswered"));
                values.put(value);
                if (values.length() > 1000) changedConversation = null;
                while (values.length() > 1000) values.remove(0);
                writeLedger(values);
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
        notifyChanged(changedConversation, false);
    }

    public void mergeRoleChatCache(String conversationId, JSONArray page) {
        if (page.length() == 0) return;
        boolean changed = false;
        synchronized (LOCK) {
            try {
                JSONArray values = readArray(chatFile);
                Set<String> known = new java.util.HashSet<>();
                for (int i = 0; i < values.length(); i++) {
                    JSONObject value = values.getJSONObject(i);
                    if (conversationId.equals(value.optString("routeProfileId"))) known.add(value.optString("id"));
                }
                for (int i = 0; i < page.length(); i++) {
                    JSONObject value = page.getJSONObject(i);
                    if (!known.add(value.getString("id"))) continue;
                    values.put(value.put("routeProfileId", conversationId));
                    changed = true;
                }
                if (changed) {
                    List<JSONObject> ordered = new ArrayList<>();
                    for (int i = 0; i < values.length(); i++) ordered.add(values.getJSONObject(i));
                    ordered.sort(java.util.Comparator.comparingLong(value -> value.optLong("createdAt")));
                    JSONArray retained = new JSONArray();
                    for (int i = Math.max(0, ordered.size() - 1000); i < ordered.size(); i++) retained.put(ordered.get(i));
                    writeLedger(retained);
                }
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
        if (changed) notifyChanged(conversationId, false);
    }

    public void updateDelivery(String clientMessageId, String deliveryState, String failure) {
        String target = clean(clientMessageId);
        if (target.isEmpty()) return;
        Set<String> affected = new LinkedHashSet<>();
        synchronized (LOCK) {
            try {
                JSONArray values = readArray(chatFile);
                for (int i = 0; i < values.length(); i++) {
                    JSONObject value = values.getJSONObject(i);
                    if (target.equals(value.optString("clientMessageId", value.optString("id")))
                            && RabiConversationRules.canUpdateDeliveryState(value.optString("deliveryState"), safe(deliveryState))
                            && (!safe(deliveryState).equals(value.optString("deliveryState"))
                            || !safe(failure).equals(value.optString("failure")))) {
                        value.put("deliveryState", safe(deliveryState)).put("failure", safe(failure));
                        affected.add(normalizedId(value.optString("routeProfileId")));
                    }
                }
                if (!affected.isEmpty()) writeLedger(values);
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
        if (!affected.isEmpty()) notifyChanged(affected.size() == 1 ? affected.iterator().next() : null, false);
    }

    /** Keeps local-only TTS replay feedback with the message that owns the cached audio. */
    public void updatePlayback(String messageId, String playbackState, String playbackFailure) {
        updatePlayback(messageId, playbackState, playbackFailure, "");
    }

    public boolean attachReplyAudio(String messageId, String localPath) {
        if (clean(localPath).isEmpty()) return false;
        return updatePlayback(messageId, "ready", "", localPath);
    }

    private boolean updatePlayback(String messageId, String playbackState, String playbackFailure, String localPath) {
        String target = clean(messageId);
        if (target.isEmpty()) return false;
        String changedConversation = null;
        synchronized (LOCK) {
            try {
                JSONArray values = readArray(chatFile);
                for (int i = 0; i < values.length(); i++) {
                    JSONObject value = values.getJSONObject(i);
                    if (target.equals(value.optString("id"))) {
                        if (localPath.isEmpty() && safe(playbackState).equals(value.optString("playbackState"))
                                && safe(playbackFailure).equals(value.optString("playbackFailure"))) return true;
                        if (!localPath.isEmpty()) {
                            value.put("kind", "tts").put("localPath", localPath)
                                    .put("fileName", "Agent-TTS.wav").put("contentType", "audio/wav");
                        }
                        value.put("playbackState", safe(playbackState)).put("playbackFailure", safe(playbackFailure));
                        changedConversation = normalizedId(value.optString("routeProfileId"));
                        break;
                    }
                }
                if (changedConversation != null) writeLedger(values);
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
        if (changedConversation != null) notifyChanged(changedConversation, false);
        return changedConversation != null;
    }

    public List<Message> list() {
        synchronized (LOCK) {
            return readerMessages(readLedger().messages);
        }
    }

    public List<Message> listForConversation(String conversationId) {
        synchronized (LOCK) {
            return readerMessages(readLedger().conversations.get(clean(conversationId)));
        }
    }

    public Set<String> conversationIds() {
        synchronized (LOCK) {
            return new LinkedHashSet<>(readLedger().conversations.keySet());
        }
    }

    private LedgerSnapshot readLedger() {
        File file = chatFile.getBaseFile();
        // Open before checking the snapshot so AtomicFile can restore the last committed file.
        try (FileInputStream input = chatFile.openRead()) {
            BasicFileAttributes version = ledgerVersion(file);
            if (ledgerSnapshot != null && ledgerSnapshot.matches(file, version)) return ledgerSnapshot;
            ledgerSnapshot = new LedgerSnapshot(file, version, new JSONArray(readText(input)));
            return ledgerSnapshot;
        } catch (Exception ignored) {
            return new LedgerSnapshot(file, null, new JSONArray());
        }
    }

    private static BasicFileAttributes ledgerVersion(File file) {
        try { return Files.readAttributes(file.toPath(), BasicFileAttributes.class); }
        catch (java.io.IOException | SecurityException ignored) { return null; }
    }

    private void writeLedger(JSONArray rows) throws Exception {
        if (ledgerSnapshot != null && ledgerSnapshot.file.equals(chatFile.getBaseFile())) ledgerSnapshot = null;
        write(chatFile, rows.toString());
    }

    private static List<Message> readerMessages(List<IndexedMessage> rows) {
        if (rows == null) return new ArrayList<>();
        List<Message> result = new ArrayList<>(rows.size());
        for (IndexedMessage row : rows) result.add(row.forReader());
        return result;
    }

    public Message latest(String conversationId) {
        List<Message> messages = listForConversation(conversationId);
        return messages.isEmpty() ? null : messages.get(messages.size() - 1);
    }

    public int unreadCount(String conversationId) {
        long readAt = readAt(conversationId);
        int result = 0;
        for (Message message : listForConversation(conversationId)) {
            if ("assistant".equals(message.role) && message.createdAt > readAt) result++;
        }
        synchronized (LOCK) {
            try {
                if (readState().getJSONObject("markedUnread").optBoolean(clean(conversationId))) return Math.max(1, result);
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
        return result;
    }

    public void markRead(String conversationId) {
        String target = clean(conversationId);
        long latestIncomingAt = 0;
        for (Message message : listForConversation(target)) {
            if ("assistant".equals(message.role)) latestIncomingAt = Math.max(latestIncomingAt, message.createdAt);
        }
        synchronized (LOCK) {
            try {
                JSONObject state = readState();
                if (latestIncomingAt == state.getJSONObject("readAt").optLong(target)
                        && !state.getJSONObject("markedUnread").has(target)) return;
                state.optJSONObject("readAt").put(target, latestIncomingAt);
                state.getJSONObject("markedUnread").remove(target);
                write(stateFile, state.toString());
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
        notifyChanged(target, true);
    }

    public long readAt(String conversationId) {
        synchronized (LOCK) {
            try { return readState().optJSONObject("readAt").optLong(clean(conversationId)); }
            catch (Exception ignored) { return 0; }
        }
    }

    public String draft(String conversationId) {
        synchronized (LOCK) {
            try { return readState().optJSONObject("drafts").optString(clean(conversationId)); }
            catch (Exception ignored) { return ""; }
        }
    }

    public void saveDraft(String conversationId, String draft) {
        synchronized (LOCK) {
            try {
                JSONObject state = readState();
                String value = safe(draft);
                if (value.length() > 4000) value = value.substring(0, 4000);
                if (value.equals(state.getJSONObject("drafts").optString(clean(conversationId)))) return;
                if (value.isEmpty()) state.optJSONObject("drafts").remove(clean(conversationId));
                else state.optJSONObject("drafts").put(clean(conversationId), value);
                write(stateFile, state.toString());
            } catch (Exception error) { throw new IllegalStateException(error); }
        }
    }

    private JSONObject readState() throws Exception {
        JSONObject state = readObject(stateFile);
        if (state.optJSONObject("readAt") == null) state.put("readAt", new JSONObject());
        if (state.optJSONObject("drafts") == null) state.put("drafts", new JSONObject());
        if (state.optJSONObject("pinned") == null) state.put("pinned", new JSONObject());
        if (state.optJSONObject("markedUnread") == null) state.put("markedUnread", new JSONObject());
        return state;
    }

    private static String normalizedId(String routeProfileId) {
        String value = clean(routeProfileId);
        return value.isEmpty() ? RabiConversationRules.LEGACY_CONVERSATION_ID : value;
    }

    private static JSONArray readArray(AtomicFile file) throws Exception {
        if (!file.getBaseFile().exists()) return new JSONArray();
        return new JSONArray(readText(file));
    }

    private static JSONObject readObject(AtomicFile file) throws Exception {
        if (!file.getBaseFile().exists()) return new JSONObject();
        String value = readText(file);
        return value.trim().isEmpty() ? new JSONObject() : new JSONObject(value);
    }

    private static String readText(AtomicFile file) throws Exception {
        try (FileInputStream input = file.openRead()) {
            return readText(input);
        }
    }

    private static String readText(FileInputStream input) throws Exception {
        try (ByteArrayOutputStreamCompat output = new ByteArrayOutputStreamCompat()) {
            byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) >= 0) output.write(buffer, 0, count);
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static void write(AtomicFile file, String value) throws Exception {
        FileOutputStream output = null;
        try {
            output = file.startWrite();
            output.write(value.getBytes(StandardCharsets.UTF_8));
            file.finishWrite(output);
        } catch (Exception error) {
            if (output != null) file.failWrite(output);
            throw error;
        }
    }

    private static String safe(String value) { return value == null ? "" : value; }
    private static String clean(String value) { return safe(value).trim(); }

    /** Avoids another public dependency while still reading AtomicFile safely. */
    private static final class ByteArrayOutputStreamCompat extends java.io.ByteArrayOutputStream { }
}
