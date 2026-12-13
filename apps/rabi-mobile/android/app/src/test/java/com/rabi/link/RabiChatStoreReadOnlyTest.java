package com.rabi.link;

import org.junit.Test;
import org.junit.Rule;
import org.junit.rules.TemporaryFolder;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import org.json.JSONArray;
import org.json.JSONObject;
import static org.junit.Assert.*;

public final class RabiChatStoreReadOnlyTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    @Test public void readingOldBlankRouteHistoryKeepsBytesAndNeverAssignsItToNewPersona() throws Exception {
        File files = folder.newFolder("files");
        File directory = new File(files, "rabi-conversation");
        assertTrue(directory.mkdir());
        File history = new File(directory, "chat.json");
        byte[] original = ("[\n {\"id\":\"original\",\"role\":\"assistant\",\"text\":\"fixture retained\","
            + "\"routeProfileId\":\"\",\"createdAt\":123},"
            + "{\"id\":\"bound\",\"role\":\"user\",\"text\":\"fixture bound\",\"routeProfileId\":\"old-persona\"}\n]")
            .getBytes(StandardCharsets.UTF_8);
        Files.write(history.toPath(), original);
        RabiChatStore store = new RabiChatStore(files);
        assertEquals(2, store.list().size());
        assertEquals("", store.list().get(0).routeProfileId);
        assertEquals(1, store.listForConversation(RabiConversationRules.LEGACY_CONVERSATION_ID).size());
        assertTrue(store.listForConversation("new-persona").isEmpty());
        assertEquals(1, store.listForConversation("old-persona").size());
        assertTrue(store.conversationIds().contains(RabiConversationRules.LEGACY_CONVERSATION_ID));
        assertFalse(store.conversationIds().contains("new-persona"));
        assertArrayEquals(original, Files.readAllBytes(history.toPath()));
        assertFalse(new File(directory, "conversation-state.json").exists());
    }

    @Test public void conversationReadsReuseCommittedRowsAcrossStoresAndTrackActualWrites() throws Exception {
        File files = folder.newFolder("indexed");
        RabiChatStore writer = new RabiChatStore(files);
        RabiChatStore reader = new RabiChatStore(files);
        writer.append("pending", "user", "text", "message", "", "", "selected", "", "pending", "queued", "");
        writer.append("other", "assistant", "text", "other", "", "", "another");
        RabiChatStore.Message original = reader.listForConversation("selected").get(0);
        File history = new File(files, "rabi-conversation/chat.json");
        if (Files.readAttributes(history.toPath(), BasicFileAttributes.class).fileKey() != null) {
            assertSame(original, writer.listForConversation("selected").get(0));
            assertSame(original, reader.list().get(0));
        }
        reader.listForConversation("selected").clear();
        assertEquals(1, reader.listForConversation("selected").size());
        writer.updateDelivery("pending", "delivered", "");
        RabiChatStore.Message changed = reader.listForConversation("selected").get(0);
        assertEquals("delivered", changed.deliveryState);
        assertNotSame(original, changed);
        assertEquals("other", reader.listForConversation("another").get(0).id);

        RabiChatStore otherFile = new RabiChatStore(folder.newFolder("other-index"));
        assertTrue(otherFile.listForConversation("selected").isEmpty());
        assertEquals("delivered", reader.listForConversation("selected").get(0).deliveryState);
    }

    @Test public void cachedQuestionOptionsRemainIsolatedFromModifyingCallers() throws Exception {
        RabiChatStore store = new RabiChatStore(folder.newFolder("question"));
        store.appendQuestion("question", "selected", "Choose", new JSONObject().put("questionOptions",
            new JSONArray().put(new JSONObject().put("label", "Original"))));
        store.listForConversation("selected").get(0).questionOptions.getJSONObject(0).put("label", "Modified");
        assertEquals("Original", store.list().get(0).questionOptions.getJSONObject(0).getString("label"));
    }

    @Test public void replacingTheCommittedFileInvalidatesAnEqualSizeAndTimestampSnapshot() throws Exception {
        File files = folder.newFolder("restored");
        RabiChatStore store = new RabiChatStore(files);
        store.append("stable", "user", "text", "before", "", "", "selected");
        assertEquals("before", store.listForConversation("selected").get(0).text);

        File history = new File(files, "rabi-conversation/chat.json");
        File replacement = new File(history.getParentFile(), "replacement.json");
        String original = new String(Files.readAllBytes(history.toPath()), StandardCharsets.UTF_8);
        Files.write(replacement.toPath(), original.replace("before", "after!").getBytes(StandardCharsets.UTF_8));
        Files.setLastModifiedTime(replacement.toPath(), Files.getLastModifiedTime(history.toPath()));
        Files.move(replacement.toPath(), history.toPath(), StandardCopyOption.REPLACE_EXISTING);

        assertEquals("after!", store.listForConversation("selected").get(0).text);
    }
}
