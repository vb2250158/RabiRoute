package com.rabi.link.modules.rokid;

import com.rabi.link.recording.AudioHistoryProbe;
import com.rabi.link.recording.RecordingArchiveContract;
import com.rabi.link.recording.RecordingArchiveCoordinator;

import org.json.JSONObject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FilenameFilter;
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
        return recover(root.toFile(), 4);
    }

    private RabiDurableAudioSpool recover(File directory, int chunkBytes) throws Exception {
        RabiDurableAudioSpool.Policy policy = new RabiDurableAudioSpool.Policy(chunkBytes, 5000, 1_000_000, 0, 999_000_000L);
        return new RabiDurableAudioSpool(directory, policy, () -> NOW, ignored -> Long.MAX_VALUE);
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

    @Test public void archiveDiscoverySharesOneRootListingAfterTransactionRecovery() throws Exception {
        final int[] listings = {0};
        File observed = new File(root.toString()) {
            @Override public String[] list() {
                listings[0]++;
                return super.list();
            }
            @Override public File[] listFiles(FilenameFilter filter) {
                listings[0]++;
                return super.listFiles(filter);
            }
        };
        recover(observed, 32_000).close();
        // Audit and quarantine may scan separately. Archive discovery needs just one more listing.
        assertTrue("root scans: " + listings[0], listings[0] > 0 && listings[0] <= 3);
    }

    @Test public void onlyAnIdenticalCommittedIntentCanRestoreItsBoundary() throws Exception {
        RecordingArchiveCoordinator.Target target = archiveTarget();
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, target);
        spool.close();
        Path marker = root.resolve("event-record.json");
        Path intent = root.resolve("event-intent-record.json");
        JSONObject committed = read(intent);
        write(root.resolve("event-intent-other.json"), committed);
        write(intent, new JSONObject(committed.toString()).put("state", "prepared"));
        Files.delete(marker);
        recover(root.toFile(), 32_000).close();
        assertFalse(Files.exists(marker));

        write(intent, committed);
        Files.write(marker, new byte[]{'{'});
        spool = recover(root.toFile(), 32_000);
        assertTrue(read(marker).getBoolean("complete"));
        assertEquals(64_000, spool.health().getLong("storedBytes"));
        assertTrue(spool.health().getBoolean("accountingBalanced"));
        spool.close();
    }

    @Test public void metadataRepairAndQuarantineRefreshTheSameStartupInventory() throws Exception {
        partial(1, 4, true);
        partial(2, 6, true);
        recover().close();
        Path repaired = segments.resolve("audio-" + id(1) + ".json");
        Path damaged = segments.resolve("audio-" + id(2) + ".json");
        Files.delete(repaired);
        write(segments.resolve(id(1) + "-0000000002200.pcm.partial.meta"),
                new JSONObject().put("sequence", 1).put("startedAt", 2200).put("source", "phone"));
        Files.write(damaged, new byte[]{'{'});
        for (int attempt = 0; attempt < 2; attempt++) {
            RabiDurableAudioSpool spool = recover();
            assertEquals(1, spool.nextUpload().sequence);
            JSONObject health = spool.health();
            assertEquals(4, health.getLong("pendingBytes"));
            assertEquals(6, health.getLong("quarantinedAudioBytes"));
            assertEquals(health.getLong("quarantineBytes") + 4, health.getLong("storedBytes"));
            assertTrue(health.getBoolean("accountingBalanced"));
            assertTrue(Files.isRegularFile(repaired));
            assertFalse(Files.exists(damaged));
            spool.close();
        }
    }

    @Test public void startupCommitProofDoesNotAuthorizeLaterWrites() throws Exception {
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, archiveTarget());
        spool.close();
        spool = recover(root.toFile(), 32_000);
        Path marker = root.resolve("event-record.json");
        Path intent = root.resolve("event-intent-record.json");
        Files.delete(marker);
        write(intent, read(intent).put("state", "prepared"));
        spool.completeEvent("record");
        assertFalse(Files.exists(marker));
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

    @Test public void recoveryReadsBothLargeAndShortMetadataWithoutTruncation() throws Exception {
        RecordingArchiveCoordinator.Target target = archiveTarget();
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, target);
        spool.close();
        Path first = segments.resolve("audio-" + id(1) + ".json");
        String padding = String.join("", Collections.nCopies(5_000, "录"));
        write(first, read(first).put("futureExtension", padding));
        byte[] original = Files.readAllBytes(first);

        spool = recover(root.toFile(), 32_000);
        assertArrayEquals(original, Files.readAllBytes(first));
        assertEquals(2, spool.health().getLong("pendingSegments"));
        assertEquals(0, spool.health().getLong("quarantinedAudioBytes"));
        assertEquals(64_000, spool.archivePendingSummaries(target, 1).getJSONObject(0).getLong("totalBytes"));
        assertTrue(spool.health().getBoolean("accountingBalanced"));
        spool.close();
    }

    @Test public void firstHistoryPageIncludesSegmentsCommittedAfterRecovery() throws Exception {
        RecordingArchiveCoordinator.Target target = archiveTarget();
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, target);
        spool.close();

        spool = recover(root.toFile(), 32_000);
        assertTrue(spool.appendCompleteEvent(new byte[32_000], "phone", "", "new-capture", "transcribe",
                NOW - 1_000, "received", "recent").accepted);
        JSONObject before = spool.health();
        assertEquals(Arrays.asList("recent", "record"), AudioHistoryProbe.eventIds(segments.toFile()));
        assertEquals(before.getLong("pendingBytes"), spool.health().getLong("pendingBytes"));
        assertEquals(96_000, spool.health().getLong("storedBytes"));
        assertEquals(Collections.singletonList("record"), spool.nextArchiveCandidates(target, 32));
        assertTrue(spool.health().getBoolean("accountingBalanced"));
        spool.close();
    }

    @Test public void pendingArchiveSummaryIsFreshAndChecksEveryLocalShard() throws Exception {
        RecordingArchiveCoordinator.Target target = archiveTarget();
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, target);
        assertEquals(0, spool.archivePendingSummaries(target, 0).length());
        JSONObject initial = spool.archivePendingSummaries(target, 1).getJSONObject(0);
        assertEquals("record", initial.getString("recordId"));
        assertEquals("record", initial.getString("eventId"));
        assertEquals("capture", initial.getString("captureId"));
        assertEquals("phone", initial.getString("source"));
        assertEquals(NOW - 2_000, initial.getLong("startedAt"));
        assertEquals(64_000, initial.getLong("totalBytes"));
        assertTrue(initial.getBoolean("uploadable"));
        assertEquals("pending", initial.getString("archiveState"));
        long end = initial.getLong("endedAt");
        initial.put("totalBytes", 0).put("source", "changed");
        assertEquals(64_000, spool.archivePendingSummaries(target, 1).getJSONObject(0).getLong("totalBytes"));
        spool.close();

        spool = recover(root.toFile(), 32_000);
        JSONObject recovered = spool.archivePendingSummaries(target, 1).getJSONObject(0);
        assertEquals("phone", recovered.getString("source"));
        assertEquals(end, recovered.getLong("endedAt"));
        assertEquals(64_000, recovered.getLong("totalBytes"));
        assertTrue(recovered.getBoolean("localMediaPresent"));
        Path missing = segments.resolve(read(segments.resolve("audio-" + id(2) + ".json")).getString("pcmFileName"));
        Path temporarilyAbsent = Files.move(missing, root.resolve("detached.pcm"));
        try {
            JSONObject blocked = spool.archivePendingSummaries(target, 1).getJSONObject(0);
            assertEquals("blocked", blocked.getString("archiveState"));
            assertEquals("missing_local_media", blocked.getString("reason"));
            assertFalse(blocked.getBoolean("uploadable"));
        } finally {
            Files.move(temporarilyAbsent, missing);
        }
        assertTrue(spool.archivePendingSummaries(target, 1).getJSONObject(0).getBoolean("uploadable"));
        spool.close();
    }

    @Test public void missingOrDamagedArchiveReceiptsKeepTheOriginalAudioEligible() throws Exception {
        RecordingArchiveCoordinator.Target target = archiveTarget();
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, target);
        spool.close();
        Path receipt = root.resolve("archive-receipt-record.json");
        for (boolean damaged : new boolean[]{false, true}) {
            if (damaged) Files.write(receipt, new byte[]{'{'});
            spool = recover(root.toFile(), 32_000);
            assertEquals(Collections.singletonList("record"), spool.nextArchiveCandidates(target, 32));
            assertEquals(64_000, spool.health().getLong("storedBytes"));
            assertTrue(spool.health().getBoolean("accountingBalanced"));
            if (damaged) {
                assertEquals("archive_receipt_invalid", spool.health().getString("lastFailure"));
                assertEquals(1L, Files.size(receipt));
            }
            spool.close();
        }
    }

    @Test public void unreadableDirectoryStillChecksAnExistingArchiveReceipt() throws Exception {
        RecordingArchiveCoordinator.Target target = archiveTarget();
        RabiDurableAudioSpool spool = recover(root.toFile(), 32_000);
        appendTranscription(spool, target);
        RecordingArchiveCoordinator.Snapshot snapshot = spool.acquireArchiveSnapshot("record", target);
        try {
            JSONObject manifest = snapshot.manifest();
            spool.persistArchiveReceipt(target, manifest, new JSONObject().put("schemaVersion", 1)
                    .put("workerId", "worker").put("storageNamespaceId", target.namespace)
                    .put("recordId", "record").put("manifestHash", RecordingArchiveContract.recordingManifestHash(manifest))
                    .put("totalBytes", 64_000).put("segmentCount", 2).put("committedAt", NOW)
                    .put("durability", "archived").put("retention", "indefinite"));
        } finally {
            snapshot.close();
            spool.close();
        }

        File unavailable = new File(root.toString()) {
            @Override public String[] list() { return null; }
            @Override public File[] listFiles(FilenameFilter filter) {
                if (filter != null && filter.accept(this, "archive-receipt-record.json")) return null;
                return super.listFiles(filter);
            }
        };
        spool = recover(unavailable, 32_000);
        assertTrue(spool.nextArchiveCandidates(target, 32).isEmpty());
        assertEquals(64_000, spool.health().getLong("storedBytes"));
        assertTrue(spool.health().getBoolean("accountingBalanced"));
        spool.close();
    }

    private static RecordingArchiveCoordinator.Target archiveTarget() {
        return new RecordingArchiveCoordinator.Target("worker", "11111111-1111-1111-1111-111111111111", "pc", 1, true);
    }

    private static void appendTranscription(RabiDurableAudioSpool spool, RecordingArchiveCoordinator.Target target)
            throws Exception {
        assertTrue(spool.appendCompleteEvent(new byte[64_000], "phone", "", "capture", "transcribe",
                NOW - 2_000, "received", "record").accepted);
        spool.authorizeArchive("capture", target);
        assertEquals(Collections.singletonList("record"), spool.nextArchiveCandidates(target, 1));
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
