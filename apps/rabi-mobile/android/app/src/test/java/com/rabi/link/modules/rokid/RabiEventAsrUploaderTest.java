package com.rabi.link.modules.rokid;

import com.rabiroute.sdk.RabiHttpException;
import com.rabiroute.sdk.RabiLinkPc;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.function.Supplier;
import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.*;

public class RabiEventAsrUploaderTest {
    private final RabiEventAsrUploader.TargetDirectory directory = new RabiEventAsrUploader.TargetDirectory();
    private final RabiLinkPc selected = pc("selected", true);
    private final RabiLinkPc other = pc("other", true);
    private final JSONObject choice = new JSONObject(Collections.singletonMap("machine", "selected"));
    private final Supplier<List<RabiLinkPc>> unexpected = () -> { throw new AssertionError("unexpected directory read"); };

    private static RabiLinkPc pc(String id, boolean online) {
        return new RabiLinkPc(id, "guid-" + id, id, "app", "", online, "", new JSONObject(Collections.singletonMap("online", online)));
    }

    @Test public void missingOnlineStateCannotCertifyAnExplicitComputerIsOffline() {
        RabiLinkPc unknown = new RabiLinkPc("selected", "guid", "", "", "", false, "", new JSONObject());
        IllegalStateException error = assertThrows(IllegalStateException.class, () ->
            directory.load("account", choice, 0, () -> Collections.singletonList(unknown), unexpected));
        assertEquals("directory", RabiEventAsrUploader.directoryFailure(error));
    }

    @Test public void explicitModelUsesOnlyItsAuthenticatedPcEvenWithoutAnAsrAdvertisement() {
        assertEquals(Collections.singletonList(selected), directory.load("account", choice, 0,
            () -> Arrays.asList(other, selected), unexpected));
        assertSame(selected, directory.load("account", choice, 14999, unexpected, unexpected).get(0));
        assertTrue(directory.load("account", choice, 15000,
            () -> Arrays.asList(other, pc("selected", false)), unexpected).isEmpty());
        assertSame(selected, directory.load("account", choice, 15001,
            () -> Collections.singletonList(selected), unexpected).get(0));
    }

    @Test public void selectionAndAccountChangesNeverReuseAnEarlierTarget() {
        directory.load("account", choice, 0, () -> Arrays.asList(selected, other), unexpected);
        JSONObject changed = new JSONObject(Collections.singletonMap("machine", "other"));
        assertSame(other, directory.load("account", changed, 1, () -> Arrays.asList(selected, other), unexpected).get(0));
        IllegalStateException missing = assertThrows(IllegalStateException.class, () ->
            directory.load("another", changed, 2, () -> Collections.singletonList(selected), unexpected));
        assertEquals("directoryDenied", RabiEventAsrUploader.directoryFailure(missing));
        assertSame(other, directory.load("account", changed, 3, () -> Collections.singletonList(other), unexpected).get(0));
        directory.clear();
        assertTrue(directory.load("account", changed, 4, () -> Collections.singletonList(pc("other", false)), unexpected).isEmpty());
    }

    @Test public void ambiguousOrInvalidSelectionsFailClosedWithoutConsultingTheOwner() {
        IllegalStateException duplicate = assertThrows(IllegalStateException.class, () ->
            directory.load("account", choice, 0, () -> Arrays.asList(selected, other, pc("selected", false)), unexpected));
        assertEquals("directory", RabiEventAsrUploader.directoryFailure(duplicate));
        assertThrows(IllegalStateException.class, () -> directory.load("account", new JSONObject(), 1, unexpected, unexpected));
    }

    @Test public void refreshFailureCannotResurrectExpiredAuthority() {
        directory.load("account", choice, 0, () -> Collections.singletonList(selected), unexpected);
        for (int status : new int[]{401, 403, 503}) {
            RabiHttpException failure = assertThrows(RabiHttpException.class, () -> directory.load("account", choice, 15000,
                () -> { throw new RabiHttpException(status, "test failure"); }, unexpected));
            assertEquals(status == 503 ? "directory" : "directoryDenied", RabiEventAsrUploader.directoryFailure(failure));
        }
    }

    @Test public void automaticAvailabilityUsesOnlyCurrentDirectoryResults() {
        assertEquals("noProviders", RabiEventAsrUploader.noTarget(null, Collections.emptyList()));
        assertEquals("noOnline", RabiEventAsrUploader.noTarget(null, Arrays.asList(pc("a", false), pc("b", false))));
        assertEquals("offline", RabiEventAsrUploader.noTarget(choice, Collections.emptyList()));
        RabiLinkPc unknown = new RabiLinkPc("bad", "guid", "", "", "", false, "", new JSONObject());
        assertEquals("directory", RabiEventAsrUploader.noTarget(null, Collections.singletonList(unknown)));
    }

    @Test public void timeoutsWhileTalkingToAnOnlineWorkerAreNotDirectoryOrModelFailures() {
        for (Exception timeout : Arrays.asList(new java.net.SocketTimeoutException(),
                new IllegalStateException("Tunnel timeout"), new IllegalStateException("Speech request timed out"),
                new IllegalStateException(new java.util.concurrent.TimeoutException()))) {
            assertEquals("timeout", RabiEventAsrUploader.connectionFailure(timeout, 0));
            assertEquals("directory", RabiEventAsrUploader.directoryFailure(timeout));
        }
        assertEquals("timeout", RabiEventAsrUploader.connectionFailure(null, 504));
        assertEquals("timeout", RabiEventAsrUploader.connectionFailure(null, 408));
        assertEquals("service", RabiEventAsrUploader.connectionFailure(null, 503));
        assertEquals("denied", RabiEventAsrUploader.connectionFailure(null, 403));
        assertEquals("handshake", RabiEventAsrUploader.connectionFailure(new javax.net.ssl.SSLException("tls"), 0));
        assertEquals("reconnecting", RabiEventAsrUploader.connectionFailure(new java.io.IOException(), 0));
    }

    @Test public void unboundModelKeysFollowTheActualSavedComputerWithoutFallingBackToAnotherChoice() {
        RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
        assertEquals("pc", progress.modelWorker("pc", () -> { throw new AssertionError("unexpected computer lookup"); }));
        java.util.Map<String,String> choices = new java.util.HashMap<>();
        for (int mask = 0; mask < 4; mask++) {
            choices.clear();
            if ((mask & 1) != 0) choices.put("", "legacy-phone");
            if ((mask & 2) != 0) choices.put(null, "unpaired-pc");
            for (String active : new String[]{"", null}) {
                assertEquals(active, progress.modelWorker("", () -> active));
                String polled = progress.modelWorker("", null);
                assertEquals(active, polled);
                assertEquals(choices.get(active), choices.get(polled));
                assertEquals("pc", progress.modelWorker("pc", null));
            }
        }
        assertThrows(IllegalStateException.class, () -> progress.modelWorker("", () -> "new-pc"));
    }

    @Test public void failedRequestExpiresEvenIfItsPhaseWasAlreadyReconnecting() throws org.json.JSONException {
        JSONObject pc = new JSONObject().put("machine", "selected").put("model", "a");
        RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
        RabiEventAsrUploader.Snapshot route = progress.select("account", pc, 0);
        progress.finish(progress.begin(route, 50), "reconnecting", 100);
        progress.probe(route, "ready", 75100);
        assertEquals("reconnecting", progress.status("account", pc, 75100));
        progress.probe(route, "ready", 75101);
        assertEquals("ready", progress.status("account", pc, 75101));
        assertEquals("starting", progress.status("new-account", pc, 75101));
        assertEquals("starting", progress.status("account", null, 75101));
        assertEquals("starting", progress.status("account", new JSONObject().put("machine","@phone").put("model","a"), 75101));
        assertEquals("starting", progress.status("account", new JSONObject().put("machine","selected").put("model","b"), 75101));
    }

    @Test public void timedOutUntilARealRetrySavesItsReceipt() throws org.json.JSONException {
        JSONObject fixed = new JSONObject().put("machine","selected").put("model","speech");
        for (JSONObject pc : Arrays.asList(fixed, null)) {
            RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
            RabiEventAsrUploader.Snapshot route = progress.select("account", pc, 0);
            progress.probe(route, "ready", 1);
            assertEquals("ready", progress.status("account", pc, 1));
            RabiEventAsrUploader.Snapshot first = progress.begin(route, 2);
            assertEquals("processing", progress.status("account", pc, 3));
            progress.finish(first, "timeout", 16002);
            progress.probe(route, "ready", 16003);
            assertEquals("timeout", progress.status("account", pc, 16004));
            assertSame(route, progress.select("account", pc, 17002));
            RabiEventAsrUploader.Snapshot retry = progress.begin(route, 17002);
            progress.probe(route, "ready", 17003);
            progress.finish(first, "active", 17004);
            assertEquals("retryTimeout", progress.status("account", pc, 17005));
            assertEquals("retryTimeout", progress.status("account", pc, 100000));
            progress.finish(retry, "timeout", 100001);
            assertEquals("timeout", progress.status("account", pc, 100002));
            progress.finish(progress.begin(route, 100003), "active", 100004);
            assertEquals("active", progress.status("account", pc, 100005));
            progress.begin(route, 100006);
            assertEquals("processing", progress.status("account", pc, 100007));
        }
    }

    @Test public void onlyAnActualAttemptCanTurnAProbeTimeoutIntoARetry() {
        RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
        RabiEventAsrUploader.Snapshot route = progress.select("account", null, 0);
        progress.probe(route, "timeout", 1);
        progress.probe(route, "ready", 2);
        assertEquals("timeout", progress.status("account", null, 3));
        progress.begin(route, 4);
        assertEquals("retryTimeout", progress.status("account", null, 5));
    }

    @Test public void otherFailuresPreserveTheirReasonAcrossPhoneAndPcRetries() throws org.json.JSONException {
        for (String reason : Arrays.asList("phoneQuota", "phoneDenied", "phoneError", "phoneMissing",
                "modelError", "denied", "service", "handshake", "reconnecting")) {
            JSONObject selected = new JSONObject().put("machine",reason.startsWith("phone")?"@phone":"pc").put("model","a");
            RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
            RabiEventAsrUploader.Snapshot route = progress.select("account", selected, 1);
            progress.finish(progress.begin(route, 2), reason, 3);
            progress.probe(route, "ready", 4);
            assertEquals(reason, progress.status("account", selected, 5));
            RabiEventAsrUploader.Snapshot next = progress.begin(route, 6);
            assertEquals(reason, progress.status("account", selected, 7));
            progress.finish(next, "active", 8);
            assertEquals("active", progress.status("account", selected, 9));
        }
    }

    @Test public void switchingAccountComputerModeOrModelRejectsLateCompletions() throws org.json.JSONException {
        RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
        JSONObject pc = new JSONObject().put("machine", "selected").put("model", "a");
        for (JSONObject otherChoice : Arrays.asList(null, new JSONObject().put("machine","@phone").put("model","a"),
                new JSONObject().put("machine","other").put("model","a"),
                new JSONObject().put("machine","selected").put("model","b"),pc)) {
            String otherAccount = otherChoice == pc ? "same-key\nsecond" : "same-key\nfirst";
            RabiEventAsrUploader.Snapshot old = progress.select("same-key\nfirst", pc, 100);
            progress.finish(progress.begin(old, 101), "timeout", 102);
            RabiEventAsrUploader.Snapshot late = progress.begin(old, 103);
            assertEquals("starting", progress.status(otherAccount, otherChoice, 104));
            RabiEventAsrUploader.Snapshot replacement = progress.select(otherAccount, otherChoice, 105);
            assertNotSame(old, replacement);
            assertNull(progress.begin(old, 106));
            progress.begin(replacement, 107);
            progress.finish(late, "active", 108);
            progress.probe(old, "denied", 109);
            assertEquals("processing", progress.status(otherAccount, otherChoice, 110));
        }
    }

    @Test public void cancelledExpiredOfflineAndClosedRequestsDoNotLeaveAProcessingStatus() {
        RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
        RabiEventAsrUploader.Snapshot route = progress.select("account", null, 0);
        RabiEventAsrUploader.Snapshot cancelled = progress.begin(route, 1);
        progress.finish(cancelled, null, 2);
        assertEquals("starting", progress.status("account", null, 3));
        assertNull(progress.begin(route, 4));
        route = progress.select("account", null, 5);
        RabiEventAsrUploader.Snapshot expired = progress.begin(route, 6);
        assertEquals("processing", progress.status("account", null, 200006));
        assertEquals("reconnecting", progress.status("account", null, 200007));
        progress.finish(expired, "active", 200008);
        assertEquals("starting", progress.status("account", null, 200009));
        route = progress.select("account", null, 200010);
        RabiEventAsrUploader.Snapshot disconnected = progress.begin(route, 200011);
        progress.offline("account", null, 200012);
        progress.finish(disconnected, "active", 200013);
        assertEquals("network", progress.status("account", null, 200014));
        progress.close();
        assertNull(progress.select("account", null, 200015));
        assertEquals("starting", progress.status("account", null, 200016));
    }

    @Test public void suppressedLegacyAndManualWorkCannotReplaceAnAssistantFailure() throws org.json.JSONException {
        JSONObject phone = new JSONObject().put("machine","@phone").put("model","local")
            .put("selectedAt",500).put("previousComputer",choice);
        RabiEventAsrUploader.Projection progress = new RabiEventAsrUploader.Projection();
        RabiEventAsrUploader.Snapshot route = progress.select("account", phone, 100);
        progress.finish(progress.begin(route, 101), "phoneDenied", 102);
        for (String capture : Arrays.asList("assistant_old","manual_b","call_c")) {
            JSONObject routed = RabiEventAsrUploader.eventChoice(phone, capture, 499);
            assertFalse(RabiEventAsrUploader.reportsSelection(phone, routed, capture));
            progress.probe(null, "ready", 103);
            progress.finish(progress.begin(null, 104), "active", 105);
            assertEquals("phoneDenied", progress.status("account", phone, 106));
        }
    }

    @Test public void aPreviousPcOrManualRecordingDoesNotPublishOverTheCurrentAssistant() throws org.json.JSONException {
        JSONObject phone = new JSONObject().put("machine", "@phone").put("model","test")
            .put("previousComputer", choice).put("selectedAt", 200L);
        assertFalse(RabiEventAsrUploader.reportsSelection(phone, RabiEventAsrUploader.eventChoice(phone, "assistant_a", 199L), "assistant_a"));
        assertTrue(RabiEventAsrUploader.reportsSelection(phone, RabiEventAsrUploader.eventChoice(phone, "assistant_a", 201L), "assistant_a"));
        assertFalse(RabiEventAsrUploader.reportsSelection(choice, choice, "manual_a"));
        assertFalse(RabiEventAsrUploader.reportsSelection(null, null, "call_a"));
        assertTrue(RabiEventAsrUploader.reportsSelection(null, null, "assistant_a"));
        assertTrue(RabiEventAsrUploader.reportsSelection(choice, choice, "assistant_a"));
    }

    @Test public void automaticModeUsesTheOwnerOrderOnlyAndClearsAnyPreviousPin() {
        directory.load("account", choice, 0, () -> Collections.singletonList(selected), unexpected);
        List<RabiLinkPc> ordered = Arrays.asList(other, selected);
        assertEquals(ordered, directory.load("account", null, 1, unexpected, () -> ordered));
        assertTrue(directory.load("account", choice, 2, () -> Collections.singletonList(pc("selected", false)), unexpected).isEmpty());
        assertTrue(directory.load("account", null, 3, unexpected, Collections::emptyList).isEmpty());
        assertThrows(IllegalStateException.class, () -> directory.load("account", null, 4, unexpected,
            () -> { throw new IllegalStateException("owner unavailable"); }));
    }
}
