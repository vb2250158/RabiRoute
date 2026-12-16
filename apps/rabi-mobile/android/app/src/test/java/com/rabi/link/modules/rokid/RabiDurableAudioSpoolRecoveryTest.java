package com.rabi.link.modules.rokid;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

import static org.junit.Assert.*;

/** Directory enumeration order must not affect transaction repair, sequence allocation or retained bytes. */
public final class RabiDurableAudioSpoolRecoveryTest {
    private static final long NOW = 1_000_000_000L;
    private static final long CUTOFF = NOW - 96L * 3_600_000L;
    private static final String DIGEST = String.join("", Collections.nCopies(64, "a"));

    @Rule public final TemporaryFolder temp = TemporaryFolder.builder().assureDeletion().build();
    private Path root;
    private Path segments;
    private Path journal;

    @Before public void setup() throws Exception {
        root = temp.newFolder().toPath();
        segments = Files.createDirectories(root.resolve("segments"));
        journal = Files.createDirectories(root.resolve("ack-journal"));
    }

    private RabiDurableAudioSpool recover() throws Exception {
        RabiDurableAudioSpool.Policy policy = new RabiDurableAudioSpool.Policy(4, 5000, 1_000_000, 0, 999_000_000L);
        return new RabiDurableAudioSpool(root.toFile(), policy, () -> NOW, ignored -> Long.MAX_VALUE);
    }

    private static void write(Path file, JSONObject obj) throws Exception {
        Files.write(file, obj.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static JSONObject read(Path file) throws Exception {
        return new JSONObject(new String(Files.readAllBytes(file), StandardCharsets.UTF_8));
    }

    private static String id(long sequence) {
        return String.format(Locale.US, "%020d", sequence);
    }

    private Path receipt(long sequence, long timestamp) throws Exception {
        Path file = journal.resolve("ack-" + id(sequence) + ".json");
        write(file, new JSONObject().put("schemaVersion", 1).put("chunkId", "audio-" + id(sequence))
                .put("sourceSequence", sequence).put("acceptedBytes", 4).put("source", "phone")
                .put("sha256", DIGEST).put("serverSequence", sequence + 10).put("ackedAt", timestamp));
        return file;
    }

    private void partial(long sequence, int size, boolean owned) throws Exception {
        Path file = segments.resolve(id(sequence) + "-0000000002200.pcm.partial");
        Files.write(file, new byte[size]);
        if (owned) {
            write(segments.resolve(file.getFileName() + ".meta"), new JSONObject().put("sequence", sequence)
                    .put("startedAt", 2200).put("source", "phone").put("routeProfileId", "test"));
        }
    }

    @Test public void repairsPartialsInSequenceAndReservesUnresolvedNames() throws Exception {
        partial(12, 4, true);
        partial(2, 4, true);
        partial(6, 0, true);
        partial(9, 4, true);
        Files.write(segments.resolve("audio-" + id(79) + ".unresolved"), new byte[0]);
        Files.write(root.resolve(".quarantine-txn-is-a-file"), new byte[0]);
        Files.createDirectory(root.resolve("unrelated-directory"));
        RabiDurableAudioSpool spool = recover();
        List<String> actions = new ArrayList<>();
        for (String line : Files.readAllLines(root.resolve("audit.jsonl"), StandardCharsets.UTF_8)) {
            JSONObject row = new JSONObject(line);
            String event = row.getString("event");
            if (event.startsWith("partial_")) {
                actions.add(event + ":" + row.getJSONObject("details").getLong("sequence"));
            }
        }
        assertEquals(Arrays.asList("partial_recovered:2", "partial_discarded:6",
                "partial_recovered:9", "partial_recovered:12"), actions);
        assertEquals(80, read(root.resolve("state.json")).getLong("nextSequence"));
        assertEquals(12, spool.health().getLong("storedBytes"));
        assertEquals(3, spool.health().getLong("pendingSegments"));
        assertEquals(2, spool.nextUpload().sequence);
        assertEquals(80, spool.append(new byte[]{1, 2, 3, 4}, "phone", "test").segmentSequence);
        spool.close();
        spool = recover();
        assertEquals(81, read(root.resolve("state.json")).getLong("nextSequence"));
        assertEquals(16, spool.health().getLong("storedBytes"));
        spool.close();
    }

    @Test public void firstPruneCountsOnlyReceiptsAtOrAfterCutoff() throws Exception {
        Path expired = receipt(99, CUTOFF - 1);
        Path first = receipt(4, CUTOFF);
        Path second = receipt(22, CUTOFF + 1);
        for (int i = 0; i < 2; i++) {
            RabiDurableAudioSpool spool = recover();
            JSONObject health = spool.health();
            assertFalse(Files.exists(expired));
            assertEquals(2, health.getLong("ackJournalRecords"));
            assertEquals(22, health.getLong("ackJournalMaxSourceSequence"));
            assertEquals(Files.size(first) + Files.size(second), health.getLong("ackJournalBytes"));
            spool.close();
        }
    }

    @Test public void emptyJournalDoesNotSkipUnacknowledgedAudio() throws Exception {
        Path expired = receipt(99, CUTOFF - 1);
        partial(17, 4, true);
        RabiDurableAudioSpool spool = recover();
        JSONObject health = spool.health();
        assertFalse(Files.exists(expired));
        assertEquals(0, health.getLong("ackJournalRecords"));
        assertEquals(0, health.getLong("ackJournalBytes"));
        assertEquals(0, health.getLong("ackJournalMaxSourceSequence"));
        assertEquals(17, spool.nextUpload().sequence);
        assertEquals(4, health.getLong("pendingBytes"));
        spool.close();
    }

    @Test public void invalidReceiptIsRejectedEvenWithoutPcm() throws Exception {
        Path file = receipt(8, CUTOFF);
        write(file, read(file).put("acceptedBytes", -1));
        IllegalStateException error = assertThrows(IllegalStateException.class, this::recover);
        assertTrue(error.getMessage().contains("journal record"));
        assertTrue(Files.exists(file));
    }

    @Test public void receiptConflictDoesNotDiscardUnconfirmedPcm() throws Exception {
        partial(8, 4, true);
        recover().close();
        Path file = receipt(8, CUTOFF);
        IllegalStateException error = assertThrows(IllegalStateException.class, this::recover);
        assertTrue(error.getMessage().contains("conflicts"));
        assertTrue(Files.exists(file));
        assertTrue(Files.exists(segments.resolve(id(8) + "-0000000002200.pcm")));
        assertEquals("sealed", read(segments.resolve("audio-" + id(8) + ".json")).getString("uploadState"));
    }

    @Test public void retainedAndQuarantinedAudioAreCountedOnceAcrossRestarts() throws Exception {
        partial(3, 4, false);
        partial(9, 4, true);
        Files.write(segments.resolve(id(21) + "-0000000002200.pcm"), new byte[4]);
        for (int i = 0; i < 2; i++) {
            RabiDurableAudioSpool spool = recover();
            JSONObject health = spool.health();
            assertEquals(9, spool.nextUpload().sequence);
            assertEquals(8, health.getLong("quarantinedAudioBytes"));
            assertEquals(health.getLong("quarantineBytes") + 4L, health.getLong("storedBytes"));
            assertTrue(health.getBoolean("accountingBalanced"));
            spool.close();
        }
    }
}
