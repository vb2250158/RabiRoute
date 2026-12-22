package com.rabi.link.protocol;

import org.json.JSONObject;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** A display snapshot, never a script or a reference to a phone-side data source. */
public final class GlassCard {
    private static final Pattern ID = Pattern.compile("card-[1-9][0-9]{0,5}");
    public static final int MAX_CODE_POINTS = 48;
    public final String title, text;
    public final int progress;
    private final long sequence;

    private GlassCard(String title, String text, int progress, long sequence) {
        this.title = title;
        this.text = text;
        this.progress = progress;
        this.sequence = sequence;
    }

    public static boolean isId(String id) {
        return id != null && ID.matcher(id).matches();
    }

    private static boolean line(Object value) {
        if (!(value instanceof String)) return false;
        String s = (String) value;
        return s.codePointCount(0, s.length()) <= MAX_CODE_POINTS;
    }

    /** Bound to one phone session. A later packet for one card need not supersede another card. */
    public static final class Session {
        private final Map<String, GlassCard> frames = new HashMap<>();
        private long received;

        public void clear() {
            frames.clear();
            received = 0;
        }

        public void retain(Set<String> visible) { frames.keySet().retainAll(visible); }
        public int count() { return frames.size(); }
        public long latest() { return received; }
        public JSONObject acknowledgements() throws org.json.JSONException {
            JSONObject result = new JSONObject();
            for (Map.Entry<String, GlassCard> entry : frames.entrySet())
                result.put(entry.getKey(), entry.getValue().sequence);
            return result;
        }
        public GlassCard get(String id) { return frames.get(id); }

        /** Caller matches the visible layout ID. Only changed content should start an event timer. */
        public boolean receive(String id, JSONObject event) {
            GlassCard old = frames.get(id);
            Object seq = event.opt("cardSeq"), bar = event.opt("progress");
            Object title = event.opt("title"), text = event.opt("text");
            if (!(seq instanceof Number) || !(bar instanceof Number) || !line(title) || !line(text))
                return false;
            long next = ((Number) seq).longValue();
            int progress = ((Number) bar).intValue();
            if (next <= 0 || next != ((Number) seq).doubleValue() || old != null && next <= old.sequence
                    || progress < -1 || progress > 100 || progress != ((Number) bar).doubleValue())
                return false;
            frames.put(id, new GlassCard((String) title, (String) text, progress, next));
            received = Math.max(received, next);
            return old == null || progress != old.progress || !old.title.equals(title) || !old.text.equals(text);
        }
    }
}
