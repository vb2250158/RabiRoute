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

    @Test public void failedRequestExpiresEvenIfItsPhaseWasAlreadyReconnecting() throws org.json.JSONException {
        JSONObject pc = new JSONObject().put("machine", "selected").put("model", "a");
        RabiEventAsrUploader.Snapshot failed = new RabiEventAsrUploader.Snapshot("account", "reconnecting", pc, 100);
        assertTrue(failed.blocksReady("account", pc, 75100));
        assertFalse(failed.blocksReady("account", pc, 75101));
        assertFalse(failed.blocksReady("new-account", pc, 200));
        assertFalse(failed.blocksReady("account", null, 200));
        assertFalse(failed.blocksReady("account", new JSONObject().put("machine", "@phone").put("model", "a"), 200));
        assertFalse(failed.blocksReady("account", new JSONObject().put("machine", "selected").put("model", "b"), 200));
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
