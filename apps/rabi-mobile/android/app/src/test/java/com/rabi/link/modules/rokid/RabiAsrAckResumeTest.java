package com.rabi.link.modules.rokid;

import com.rabi.link.modules.rokid.RabiDurableAudioSpool.Segment;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.*;

/** Recover a committed VAD event without treating an arbitrary pending suffix as ASR input. */
public final class RabiAsrAckResumeTest {
    @Rule public final TemporaryFolder folders = TemporaryFolder.builder().assureDeletion().build();
    private static final String ACCOUNT = "asr:fixture";
    private static final String CAPTURE = "fixture";
    private static final String EVENT = "speech";
    private static final RabiDurableAudioSpool.Policy POLICY =
            new RabiDurableAudioSpool.Policy(4, 5000, 1_000_000, 0, 0);
    private static final byte[] AUDIO = { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 };
    private File root;
    private List<Segment> parts;

    private RabiDurableAudioSpool open() throws Exception {
        RabiDurableAudioSpool spool = new RabiDurableAudioSpool(root, POLICY, true);
        spool.retireUnscopedUploads();
        spool.setAsrEndpointIdentity(ACCOUNT);
        return spool;
    }

    private static JSONObject receipt(String capture) throws Exception {
        return new JSONObject().put("eventId", EVENT).put("captureId", capture)
                .put("timelineScope", ACCOUNT).put("workerId", "@phone").put("transport", "phone")
                .put("text", "").put("processedAt", 1001);
    }

    private static void ack(RabiDurableAudioSpool spool, Segment part) throws Exception {
        Segment assigned = spool.assignServerSequence(part, part.sequence);
        assertTrue(spool.acknowledge(assigned.id, assigned.sequence, assigned.bytes, assigned.sha256));
    }

    private RabiDurableAudioSpool prepare(String capture, boolean local, int acknowledged) throws Exception {
        root = folders.newFolder();
        RabiDurableAudioSpool spool = open();
        spool.bindCaptureEndpoint(capture, local ? "" : ACCOUNT);
        assertTrue(spool.appendCompleteEvent(AUDIO, "phone", "", capture,
                local ? "local_only" : "transcribe", 1000, "received", EVENT).accepted);
        if (local) assertTrue(spool.enrollLocalEventsForAsr(2000, ACCOUNT, ""));
        parts = spool.transcriptionEvent(spool.nextTranscriptionUpload());
        assertEquals(3, parts.size());
        spool.saveEventReceipt(EVENT, receipt(capture));
        for (int i = 0; i < acknowledged; i++) ack(spool, parts.get(i));
        return spool;
    }

    private static JSONObject read(File path) throws Exception {
        return new JSONObject(new String(Files.readAllBytes(path.toPath()), StandardCharsets.UTF_8));
    }

    private static void write(File path, JSONObject value) throws Exception {
        Files.write(path.toPath(), value.toString().getBytes(StandardCharsets.UTF_8));
    }

    @Test public void resumesOnlySuffixAfterReopenAndAdvancesToNextEvent() throws Exception {
        for (int count : new int[]{1, 2}) {
            RabiDurableAudioSpool spool = prepare(CAPTURE, false, count);
            assertTrue(spool.appendCompleteEvent(new byte[]{11,12}, "phone", "", CAPTURE,
                    "transcribe", 2000, "received", "later").accepted);
            spool.close();
            RabiDurableAudioSpool recovered = open();
            Segment head = recovered.nextTranscriptionUpload();
            assertEquals(parts.get(count).id, head.id);
            assertTrue(recovered.transcriptionEvent(head).isEmpty());
            assertTrue(recovered.resumeTranscriptionAcknowledgements(head, () -> {
                assertFalse(Thread.holdsLock(recovered));
                return true;
            }));
            assertEquals("later", recovered.nextTranscriptionUpload().eventId);
            assertFalse(recovered.resumeTranscriptionAcknowledgements(head, () -> true));
            assertEquals(AUDIO.length, recovered.health().getLong("totalAcknowledgedBytes"));
            assertEquals(3, recovered.health().getInt("ackJournalRecords"));
            recovered.close();
        }
    }

    @Test public void generationAndAccountChangesStopBeforeNextWrite() throws Exception {
        RabiDurableAudioSpool spool = prepare(CAPTURE, false, 1);
        Segment head = spool.nextTranscriptionUpload();
        spool.setAsrEndpointIdentity("asr:other");
        assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> true));
        spool.setAsrEndpointIdentity(ACCOUNT);
        AtomicInteger checks = new AtomicInteger();
        assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> checks.getAndIncrement() == 0));
        assertEquals(8, spool.health().getLong("totalAcknowledgedBytes"));
        Segment last = spool.nextTranscriptionUpload();
        assertFalse(spool.resumeTranscriptionAcknowledgements(last, () -> {
            spool.setAsrEndpointIdentity("asr:other");
            return true;
        }));
        assertEquals(8, spool.health().getLong("totalAcknowledgedBytes"));
        spool.setAsrEndpointIdentity(ACCOUNT);
        assertTrue(spool.resumeTranscriptionAcknowledgements(last, () -> true));
        assertNull(spool.nextTranscriptionUpload());
        spool.close();
    }

    @Test public void enrolledLocalAndCallAreEligibleButOrdinaryArchiveIsNot() throws Exception {
        RabiDurableAudioSpool local = prepare(CAPTURE, true, 1);
        assertTrue(local.resumeTranscriptionAcknowledgements(local.nextTranscriptionUpload(), () -> true));
        local.close();
        for (String capture : new String[]{CAPTURE, "call_fixture"}) {
            RabiDurableAudioSpool spool = prepare(capture, false, 1);
            Segment head = spool.nextTranscriptionUpload();
            write(new File(root, "archive-target-" + capture + ".json"),
                    new JSONObject().put("bindingRevision", 1).put("owner", "fixture"));
            spool.saveEventReceipt(EVENT, receipt(capture).put("transport", "relay").put("workerId", "pc")
                    .put("timelineWorker", new JSONObject().put("id", "pc")));
            assertEquals(capture.startsWith("call_"), spool.resumeTranscriptionAcknowledgements(head, () -> true));
            assertEquals(capture.startsWith("call_") ? 10 : 4, spool.health().getLong("totalAcknowledgedBytes"));
            spool.close();
        }
    }

    @Test public void rejectsUnprovenOrWrongAccountReceipts() throws Exception {
        RabiDurableAudioSpool spool = prepare(CAPTURE, false, 1);
        Segment head = spool.nextTranscriptionUpload();
        assertTrue(new File(root, "asr-" + EVENT + ".json").delete());
        assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> true));
        for (JSONObject invalid : new JSONObject[]{new JSONObject(), receipt(CAPTURE).put("text", JSONObject.NULL),
                receipt(CAPTURE).put("eventId", "another"), receipt("different"),
                receipt(CAPTURE).put("timelineScope", "asr:other"), receipt(CAPTURE).put("workerId", ""),
                receipt(CAPTURE).put("processedAt", 0), receipt(CAPTURE).put("transcriptionState", "processing")}) {
            spool.saveEventReceipt(EVENT, invalid);
            assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> true));
        }
        spool.saveEventReceipt(EVENT, receipt(CAPTURE));
        write(new File(root, "capture-" + CAPTURE + ".json"),
                new JSONObject().put("captureId", CAPTURE).put("endpointIdentity", "asr:other"));
        assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> true));
        assertEquals(4, spool.health().getLong("totalAcknowledgedBytes"));
        spool.close();
    }

    @Test public void refusesMissingTamperedArchivedOrUncommittedPartsBeforeAnyAck() throws Exception {
        for (String damage : new String[]{"gap", "journal", "tuple", "invalid", "state", "head", "sha", "prefix", "remote", "missing",
                "tail", "intent", "marker", "incomplete", "extra"}) {
            RabiDurableAudioSpool spool = prepare(CAPTURE, false, 1);
            Segment head = spool.nextTranscriptionUpload(), first = parts.get(0), last = parts.get(2);
            File journal = new File(root, "ack-journal/ack-00000000000000000001.json");
            File intent = new File(root, "event-intent-" + EVENT + ".json");
            switch (damage) {
                case "gap": ack(spool, last); break;
                case "journal": assertTrue(journal.delete()); break;
                case "tuple": write(journal, read(journal).put("acceptedBytes", 3)); break;
                case "invalid": write(journal, read(journal).put("sha256", "invalid")); break;
                case "state": write(last.metadataFile, read(last.metadataFile).put("uploadState", "invalid")); break;
                case "head": write(head.metadataFile, read(head.metadataFile).put("captureId", "other")); break;
                case "sha": write(intent, read(intent).put("sha256", first.sha256)); break;
                case "prefix": Files.write(first.pcmFile.toPath(), new byte[4]); break;
                case "remote": write(first.metadataFile, read(first.metadataFile).put("remoteRef", EVENT)); break;
                case "missing": assertTrue(first.pcmFile.delete()); break;
                case "tail": Files.write(last.pcmFile.toPath(), new byte[2]); break;
                case "intent": write(intent, read(intent).put("state", "prepared")); break;
                case "marker": write(new File(root, "event-" + EVENT + ".json"), new JSONObject().put("complete", false)); break;
                case "incomplete": write(intent, read(intent).put("expectedBytes", 12)); break;
                case "extra": write(intent, read(intent).put("sequence", 4)); break;
            }
            long before = spool.health().getLong("totalAcknowledgedBytes");
            assertFalse(damage, spool.resumeTranscriptionAcknowledgements(head, () -> true));
            assertEquals(damage, before, spool.health().getLong("totalAcknowledgedBytes"));
            spool.close();
        }
    }

    @Test public void fullAndLegacyEventsStayOnExistingPath() throws Exception {
        RabiDurableAudioSpool spool = prepare(CAPTURE, false, 0);
        Segment head = spool.nextTranscriptionUpload();
        assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> true));
        assertEquals(3, spool.transcriptionEvent(head).size());
        Files.write(parts.get(1).pcmFile.toPath(), new byte[4]);
        assertTrue(spool.transcriptionEvent(head).isEmpty());
        assertFalse(spool.resumeTranscriptionAcknowledgements(head, () -> true));
        spool.close();

        root = folders.newFolder();
        spool = open();
        spool.bindCaptureEndpoint(CAPTURE, ACCOUNT);
        assertTrue(spool.append(AUDIO, "phone", "", CAPTURE, "transcribe", 1000, "received", EVENT).accepted);
        spool.sealCapture();
        spool.saveEventReceipt(EVENT, receipt(CAPTURE));
        ack(spool, spool.nextTranscriptionUpload());
        Segment next = spool.nextTranscriptionUpload();
        assertFalse(spool.resumeTranscriptionAcknowledgements(next, () -> true));
        assertEquals(2, spool.transcriptionEvent(next).size());
        spool.close();
    }
}
