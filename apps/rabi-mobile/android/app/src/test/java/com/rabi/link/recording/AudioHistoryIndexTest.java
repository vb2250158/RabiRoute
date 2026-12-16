package com.rabi.link.recording;

import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.attribute.FileTime;
import java.util.*;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;

public class AudioHistoryIndexTest {
    @Rule public TemporaryFolder temp = new TemporaryFolder();

    private static File file(File dir, int sequence) {
        return new File(dir, String.format(Locale.US, "audio-%020d.json", sequence));
    }

    private static JSONObject row(int sequence, String event, long start) throws Exception {
        return new JSONObject().put("captureId", "capture").put("eventId", event)
                .put("sequence", sequence).put("sha256", "checksum").put("source", "phone")
                .put("startedAt", start).put("bytes", 32000);
    }

    private static File write(File dir, JSONObject row) throws Exception {
        File path = file(dir, row.getInt("sequence"));
        Files.write(path.toPath(), row.toString().getBytes(StandardCharsets.UTF_8));
        return path;
    }

    private static List<String> ids(Map<String, AudioHistoryIndex.Part> page) {
        return new ArrayList<>(page.keySet());
    }

    private static List<String> latest(AudioHistoryIndex.View view) {
        return ids(view.page(Long.MAX_VALUE, "", true, 0, 0, Long.MAX_VALUE));
    }

    @Test public void firstOpenReconcilesRecoveryWithCurrentFilesAcrossDirectories() throws Exception {
        File dir = temp.newFolder(), other = temp.newFolder();
        JSONObject remote = row(1, "remote", 100).put("remoteRef","remote"),
                deleted = row(2, "deleted", 200), changed = row(3, "before", 300);
        AudioHistoryIndex.Seed seed = AudioHistoryIndex.begin(dir);
        for (JSONObject item : Arrays.asList(remote, deleted, changed)) {
            File path = write(dir, item);
            Files.setLastModifiedTime(path.toPath(), FileTime.fromMillis(1000000));
            seed.add(path, item);
        }
        seed.publish();
        write(other, row(1, "other", 400));
        assertEquals(Collections.singletonList("other"), latest(new AudioHistoryIndex(other).read()));
        Files.delete(file(dir, 2).toPath());
        File replacement = write(dir, row(3, "after", 300));
        Files.setLastModifiedTime(replacement.toPath(), FileTime.fromMillis(System.currentTimeMillis() + 10000));
        write(dir, row(4, "new", 400).put("processingPolicy", "local_only"));
        assertEquals(Arrays.asList("new", "after", "remote"), latest(new AudioHistoryIndex(dir).read()));
    }

    @Test public void recoveredWriterRefreshesTheSameDirectoryEvenWithoutObserverEvents() throws Exception {
        File dir = temp.newFolder();
        AudioHistoryIndex index = new AudioHistoryIndex(dir, new RecordingFileChanges());
        write(dir, row(1, "before", 1));
        assertEquals(Collections.singletonList("before"), latest(index.read()));
        AudioHistoryIndex.Seed next = AudioHistoryIndex.begin(dir);
        JSONObject replacement = row(2, "after", 2);
        Files.delete(file(dir, 1).toPath());
        next.add(write(dir, replacement), replacement);
        next.publish();
        AudioHistoryIndex.View view = index.read();
        assertEquals(Collections.singletonList("after"), latest(view));
        assertSame(view, index.read());
    }

    @Test public void incompleteSeedNeverHidesHistoryAndBadMetadataIsIsolated() throws Exception {
        File dir = temp.newFolder();
        AudioHistoryIndex.Seed seed = new AudioHistoryIndex.Seed(dir, 1);
        JSONObject valid = row(1, "kept", 1);
        seed.add(write(dir, valid), valid);
        seed.publish();
        write(dir, row(2, "unowned", 2).put("captureId", ""));
        write(dir, row(3, "unverified", 3).put("sha256", ""));
        Files.write(file(dir,4).toPath(), "{broken".getBytes(StandardCharsets.UTF_8));
        Files.write(file(dir,5).toPath(), new byte[65537]);
        File legacy = write(dir, row(6, "", 6));
        Files.move(legacy.toPath(), new File(dir, "legacy.json").toPath());
        write(dir, row(7, "short", 7).put("bytes", 31));
        assertEquals(Arrays.asList("capture", "kept"), latest(new AudioHistoryIndex(dir).read()));
    }

    @Test public void timestampsAndIdTiesDrivePaginationEvenForInterleavedImports() throws Exception {
        File dir = temp.newFolder();
        write(dir, row(1, "b", 100));
        write(dir, row(2, "a", 100));
        write(dir, row(3, "c", 100).put("source","glasses"));
        write(dir, row(4, "d", 300));
        write(dir, row(5, "d", 50));
        write(dir, row(6, "e", 400).put("bytes", 0));
        write(dir, row(7, "e", 150));
        AudioHistoryIndex.View view = new AudioHistoryIndex(dir).read();
        assertEquals(Arrays.asList("e","c","b","a","d"), latest(view));
        assertEquals(Arrays.asList("a","d"), ids(view.page(100,"b",true,0,0,200)));
        assertEquals(Arrays.asList("c","e"), ids(view.page(100,"b",false,0,0,200)));
        assertEquals(Arrays.asList("b","a"), ids(view.page(300,"",true,1,100,150)));
        assertEquals(Collections.singletonList("c"), ids(view.page(300,"",true,2,0,200)));
        Map<String, AudioHistoryIndex.Part> day = view.page(200, "", true, 0, 0, 200);
        assertEquals(50, day.get("d").startedAt);
        assertEquals(150, day.get("e").startedAt);
        assertEquals("glasses", day.get("c").source);
        // The non-preview API keeps its original first-sequence timestamp, including a short lead-in.
        assertEquals(Collections.singleton("e"), view.overlapping(1,0,1000));
        assertEquals(Collections.singleton("d"), view.overlapping(500,1299,1300));
        assertTrue(view.overlapping(500,1300,1400).isEmpty());
        assertEquals("d",view.parts.get(3).id);
        assertEquals("d",view.parts.get(4).id);
    }

    @Test public void bothDirectionsKeepExactlyOneLookaheadAndReachTheLastId() throws Exception {
        File dir = temp.newFolder();
        for (int i = 1; i <= 110; i++) write(dir, row(i,"id"+(1000+i),100));
        AudioHistoryIndex.View view = new AudioHistoryIndex(dir).read();
        List<String> first = latest(view);
        assertEquals(101,first.size());
        assertEquals("id1110", first.get(0));
        List<String> older = ids(view.page(100,first.get(99),true,0,0,101));
        assertEquals(10,older.size());
        assertEquals(first.get(100),older.get(0));
        assertEquals("id1001",older.get(9));
        List<String> newer = ids(view.page(100,"id1001",false,0,0,101));
        assertEquals(101,newer.size());
        assertEquals("id1002",newer.get(0));
        assertEquals("id1102",newer.get(100));
    }

    private static void awaitBlocked(Thread reader) throws Exception {
        long until = System.nanoTime() + 5_000_000_000L;
        while (reader.getState() != Thread.State.BLOCKED && System.nanoTime() < until) Thread.sleep(1);
        assertEquals(Thread.State.BLOCKED, reader.getState());
    }

    @Test public void writerMayPublishWhileFirstReaderHoldsTheIndexLock() throws Exception {
        File dir = temp.newFolder();
        RecordingFileChanges changes = new RecordingFileChanges();
        AudioHistoryIndex index = new AudioHistoryIndex(dir, changes);
        AudioHistoryIndex.Seed seed = AudioHistoryIndex.begin(dir);
        JSONObject saved = row(1, "from_recovery", 1);
        seed.add(write(dir, saved), saved);
        AtomicReference<AudioHistoryIndex.View> view = new AtomicReference<>();
        Thread reader = new Thread(() -> view.set(index.read()));
        Thread writer = new Thread(seed::publish);
        synchronized (changes) {
            reader.start();
            awaitBlocked(reader);
            writer.start();
            writer.join(5000);
            assertFalse("writer must not wait for the index reader",writer.isAlive());
            write(dir, row(2,"after_recovery",2));
        }
        reader.join(5000);
        assertFalse(reader.isAlive());
        assertEquals(Arrays.asList("after_recovery","from_recovery"), latest(view.get()));
        assertSame(view.get(), index.read());
    }

    @Test public void cancelledRefreshDoesNotSwallowTheBatchOrMutateEarlierViews() throws Exception {
        File dir = temp.newFolder();
        RecordingFileChanges changes = new RecordingFileChanges();
        AudioHistoryIndex index = new AudioHistoryIndex(dir, changes);
        write(dir, row(1, "remove", 1));
        write(dir, row(2, "old", 2));
        AudioHistoryIndex.View old = index.read();
        Files.delete(file(dir,1).toPath());
        changes.mark(file(dir,1).getName(),true);
        changes.mark(write(dir,row(2,"replacement",2)).getName(),true);
        changes.mark(write(dir,row(3,"insert",3)).getName(),true);

        AtomicReference<Throwable> failure = new AtomicReference<>();
        Thread reader = new Thread(() -> {
            try { index.read(); } catch (Throwable error) { failure.set(error); }
        });
        // Hold the change source until the reader has passed its first interruption check.
        synchronized (changes) {
            reader.start();
            awaitBlocked(reader);
            reader.interrupt();
        }
        reader.join(2000);
        assertFalse(reader.isAlive());
        assertTrue(failure.get() instanceof CancellationException);
        assertEquals(Arrays.asList("insert","replacement"), latest(index.read()));
        assertEquals(Arrays.asList("old","remove"), latest(old));
        assertSame(index.read(), index.read());
    }

    @Test public void unknownFileChangesRebuildWithoutPollingLivePcmActivity() throws Exception {
        File dir = temp.newFolder();
        RecordingFileChanges changes = new RecordingFileChanges();
        AudioHistoryIndex index = new AudioHistoryIndex(dir, changes);
        File existing = write(dir, row(1, "old", 1));
        FileTime stamp = Files.getLastModifiedTime(existing.toPath());
        long bytes = existing.length();
        AudioHistoryIndex.View first = index.read();
        assertTrue(new File(dir, "capture.pcm.partial").createNewFile());
        changes.mark("capture.pcm.partial",true);
        assertSame(first, index.read());
        write(dir, row(1, "new", 1));
        Files.setLastModifiedTime(existing.toPath(), stamp);
        assertEquals(bytes,existing.length());
        write(dir, row(2, "missed", 2));
        index.invalidate();
        assertEquals(Arrays.asList("missed","new"), latest(index.read()));
        assertSame(index.read(), index.read());
    }

    @Test public void unavailableDirectoryIsRetriableAndStaleShardsCannotChangeOwner() throws Exception {
        File dir = new File(temp.getRoot(), "late");
        AudioHistoryIndex index = new AudioHistoryIndex(dir, new RecordingFileChanges());
        try { index.read(); fail("must not publish a false empty view"); }
        catch (UncheckedIOException expected) { /* retry below */ }
        assertTrue(dir.mkdir());
        JSONObject saved = row(1,"chosen",1000);
        write(dir, saved);
        AudioHistoryIndex.Part part = index.read().parts.get(0);
        assertTrue(part.matches(saved));
        assertTrue(part.matches(saved.put("uploadState", "acked").put("remoteRef","chosen")));
        assertFalse(part.matches(row(1,"other",1000)));
        assertFalse(part.matches(row(1,"chosen",1000).put("captureId","other")));
        assertFalse(part.matches(row(1,"chosen",1000).put("bytes", 64000)));
    }
}
