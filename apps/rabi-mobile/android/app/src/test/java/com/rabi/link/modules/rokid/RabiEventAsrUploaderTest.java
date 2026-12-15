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
        return new RabiLinkPc(id, "guid-" + id, id, "app", "", online, "", new JSONObject());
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
