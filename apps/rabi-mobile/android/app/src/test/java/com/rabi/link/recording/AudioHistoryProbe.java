package com.rabi.link.recording;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/** Probe the same read path as the first timeline page, without an Android Context. */
public final class AudioHistoryProbe {
    private AudioHistoryProbe() {}

    public static List<String> eventIds(File segments) {
        return new ArrayList<>(new AudioHistoryIndex(segments).read()
                .page(Long.MAX_VALUE, "\uffff", true, 0, 0L, Long.MAX_VALUE).keySet());
    }
}
