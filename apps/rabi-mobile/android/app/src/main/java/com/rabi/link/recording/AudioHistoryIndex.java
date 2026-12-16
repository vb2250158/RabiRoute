package com.rabi.link.recording;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.*;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/** Read-only index of sealed audio. A snapshot contains no receipt, PCM, JSON tree or absolute file path. */
public final class AudioHistoryIndex {
    private static final int MAX_METADATA_BYTES = 65536;
    private static final AtomicReference<Seed> recovered = new AtomicReference<>();

    /** Reuse the writer's recovery pass without making it wait for any history reader. */
    public static Seed begin(File directory) {
        return new Seed(directory, Math.min(16L << 20, Runtime.getRuntime().maxMemory() / 12));
    }

    public static final class Seed {
        private final File directory;
        private final long startedAt = System.currentTimeMillis();
        private final List<Part> parts = new ArrayList<>();
        private Map<String, String> ids = new HashMap<>();
        private long remaining;

        Seed(File directory, long budget) {
            this.directory = directory.getAbsoluteFile();
            remaining = budget;
        }

        public void add(File file, JSONObject row) {
            if (ids == null || remaining <= 0) return;
            try {
                if (!directory.equals(file.getAbsoluteFile().getParentFile())) return;
                String name = file.getName();
                if (RecentAudioIndex.sequence(name) < 0 || !valid(row)) return;
                // An approximate allocation budget for compact refs, shared ids and the temporary dictionary.
                // Unseeded files are read normally. This never limits what the user can browse.
                String event = row.optString("eventId"), capture = row.optString("captureId");
                remaining -= 88 + price(event) + price(capture) + price(row.optString("source"));
                if (remaining >= 0) parts.add(new Part(name, row, ids));
            } catch (RuntimeException unusable) {
                remaining = 0;
            }
        }

        private int price(String id) {
            return id.isEmpty() || ids.containsKey(id) ? 0 : 128 + 2 * id.length();
        }

        public void publish() {
            ids = null;
            recovered.set(this);
        }
    }

    static final class Part {
        final long fileNumber, sequence, startedAt, bytes;
        final String alias, id, captureId, source;

        Part(String name, JSONObject row, Map<String, String> ids) {
            fileNumber = RecentAudioIndex.sequence(name);
            alias = fileNumber < 0 ? name : null;
            sequence = row.optLong("sequence");
            startedAt = row.optLong("startedAt");
            bytes = row.optLong("bytes");
            source = shared(ids, row.optString("source"));
            captureId = shared(ids, row.optString("captureId"));
            String event = row.optString("eventId");
            id = event.isEmpty() ? captureId : shared(ids, event);
        }

        String name() {
            return alias != null ? alias : String.format(Locale.US, "audio-%020d.json", fileNumber);
        }

        private static String shared(Map<String, String> ids, String value) {
            String prior = ids.putIfAbsent(value, value);
            return prior == null ? value : prior;
        }

        boolean matches(JSONObject row) {
            String event = row.optString("eventId");
            return sequence == row.optLong("sequence") && startedAt == row.optLong("startedAt")
                    && bytes == row.optLong("bytes") && captureId.equals(row.optString("captureId"))
                    && id.equals(event.isEmpty() ? captureId : event)
                    && source.equals(row.optString("source"));
        }
    }

    static final class View {
        final List<Part> parts;

        private View(List<Part> parts) {
            parts.sort(Comparator.comparingLong(part -> part.sequence));
            this.parts = Collections.unmodifiableList(parts);
        }

        /** Filter by the first playable timestamp per event, then return up to 100 rows plus the lookahead. */
        Map<String, Part> page(long time, String cursorId, boolean older, int sourceFilter, long from, long until) {
            checkCancelled();
            Map<String, Part> starts = new HashMap<>();
            for (int i = 0; i < parts.size(); i++) {
                if ((i & 255) == 0) checkCancelled();
                Part part = parts.get(i);
                if (part.bytes < 32 || sourceFilter != 0 && (sourceFilter == 2) != "glasses".equals(part.source)) continue;
                Part first = starts.get(part.id);
                if (first == null || first.startedAt > part.startedAt) starts.put(part.id, part);
            }
            Comparator<Part> order = Comparator.comparingLong((Part p) -> p.startedAt).thenComparing(p -> p.id);
            // Keep the farthest item at the head, so only the closest 101 survive.
            PriorityQueue<Part> nearest = new PriorityQueue<>(102, older ? order : order.reversed());
            for (Part part : starts.values()) {
                checkCancelled();
                if (part.startedAt < from || part.startedAt >= until) continue;
                int position = Long.compare(part.startedAt, time);
                if (position == 0) position = part.id.compareTo(cursorId);
                if (older ? position >= 0 : position <= 0) continue;
                nearest.add(part);
                if (nearest.size() > 101) nearest.remove();
            }
            List<Part> ordered = new ArrayList<>(nearest.size());
            while (!nearest.isEmpty()) ordered.add(nearest.remove());
            Collections.reverse(ordered);
            Map<String, Part> selected = new LinkedHashMap<>();
            for (Part part : ordered) selected.put(part.id, part);
            return selected;
        }

        /** A matching shard selects the entire event. The cap uses the first shard in sequence order. */
        Set<String> overlapping(int limit, long from, long to) {
            Set<String> matches = new HashSet<>();
            if (limit <= 0) return matches;
            for (Part part : parts) {
                checkCancelled();
                long duration = part.bytes * 1000L / 32000L;
                if (duration > 0 && part.startedAt <= to && part.startedAt + duration > from) matches.add(part.id);
            }
            if (matches.size() <= limit) return matches;
            List<Part> first = new ArrayList<>(matches.size());
            for (Part part : parts) {
                checkCancelled();
                if (matches.remove(part.id)) first.add(part);
            }
            first.sort((a,b) -> Long.compare(b.startedAt, a.startedAt));
            for (int i = 0; i < limit; i++) matches.add(first.get(i).id);
            return matches;
        }
    }

    private final File directory;
    private final RecordingFileChanges changes;
    private final Set<String> pending = new HashSet<>();
    private final AtomicLong invalidations = new AtomicLong();
    private long applied;
    private View current;

    AudioHistoryIndex(File directory) {
        this(directory, null);
    }

    AudioHistoryIndex(File directory, RecordingFileChanges changes) {
        this.directory = directory.getAbsoluteFile();
        this.changes = changes;
    }

    // A pathless notification cannot be merged into a named update. Never take the reader lock in an observer.
    void invalidate() { invalidations.incrementAndGet(); }
    long generation() { return invalidations.get(); }

    boolean forDirectory(File dir) { return directory.equals(dir.getAbsoluteFile()); }

    /** Only index refreshes share this lock. A wake, a live capture and observer callbacks never wait for it. */
    synchronized View read() {
        checkCancelled();
        if (changes != null) pending.addAll(changes.takeMetadata());
        Seed seed = recovered.get();
        if (seed != null && !directory.equals(seed.directory)) seed = null;
        long generation = generation();
        boolean invalidated = applied != generation;
        if (!invalidated && current != null && pending.isEmpty() && seed == null) return current;
        try {
            // Only an unidentifiable change needs a complete rebuild. Live .partial and PCM activity
            // also changes the directory timestamp, so polling it would starve the recorder.
            List<Part> parts;
            if (invalidated) parts = scan(null);
            else if (current == null || seed != null) parts = scan(seed);
            else parts = refresh();
            checkCancelled();
            View next = new View(parts);
            checkCancelled();
            if (changes != null) current = next;
            applied = generation;
            // A cancelled scan leaves both the seed and the complete change batch available for retry.
            pending.clear();
            if (seed != null) recovered.compareAndSet(seed, null);
            return next;
        } catch (IOException unavailable) {
            throw new UncheckedIOException("Recording directory unavailable", unavailable);
        }
    }

    private List<Part> scan(Seed seed) throws IOException {
        List<Part> hints = seed == null ? Collections.emptyList() : new ArrayList<>(seed.parts);
        if (!hints.isEmpty()) hints.sort(Comparator.comparingLong(part -> part.fileNumber));
        List<Part> result = new ArrayList<>(hints.size());
        Map<String, String> ids = new HashMap<>();
        try (DirectoryStream<Path> files = Files.newDirectoryStream(directory.toPath())) {
            for (Path path : files) {
                checkCancelled();
                String name = path.getFileName().toString();
                if (!name.endsWith(".json")) continue;
                Part hint = find(hints, RecentAudioIndex.sequence(name));
                if (hint != null && !pending.contains(name) && unchanged(path, seed.startedAt)) {
                    result.add(hint);
                } else {
                    add(result, ids, name);
                }
            }
        }
        return result;
    }

    private static Part find(List<Part> hints, long number) {
        int lo = 0, hi = hints.size() - 1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            Part part = hints.get(mid);
            if (part.fileNumber == number) return part;
            if (part.fileNumber < number) lo = mid + 1;
            else hi = mid - 1;
        }
        return null;
    }

    private static boolean unchanged(Path path, long startedAt) {
        try {
            BasicFileAttributes stat = Files.readAttributes(path, BasicFileAttributes.class);
            return stat.isRegularFile() && stat.size() <= MAX_METADATA_BYTES && stat.lastModifiedTime().toMillis() < startedAt;
        } catch (IOException gone) {
            return false;
        }
    }

    private List<Part> refresh() {
        long[] changed = new long[pending.size()];
        int count = 0;
        for (String name : pending) changed[count++] = RecentAudioIndex.sequence(name);
        Arrays.sort(changed);
        List<Part> result = new ArrayList<>(current.parts.size() + count);
        for (Part part : current.parts) {
            checkCancelled();
            boolean replace = part.alias == null ? Arrays.binarySearch(changed, part.fileNumber) >= 0 : pending.contains(part.alias);
            if (!replace) result.add(part);
        }
        Map<String, String> ids = new HashMap<>();
        for (String name : pending) {
            checkCancelled();
            add(result, ids, name);
        }
        return result;
    }

    private void add(List<Part> result, Map<String, String> ids, String name) {
        JSONObject row = metadata(new File(directory, name));
        if (row != null) result.add(new Part(name, row, ids));
    }

    static JSONObject metadata(File file) {
        try {
            if (!file.isFile() || file.length() > MAX_METADATA_BYTES) return null;
            JSONObject row = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
            return valid(row) ? row : null;
        } catch (IOException | org.json.JSONException invalid) {
            return null;
        }
    }

    private static boolean valid(JSONObject row) {
        return !row.optString("captureId").isEmpty() && !row.optString("sha256").isEmpty();
    }

    static void checkCancelled() {
        if (Thread.currentThread().isInterrupted()) throw new CancellationException("Recording history cancelled");
    }
}
