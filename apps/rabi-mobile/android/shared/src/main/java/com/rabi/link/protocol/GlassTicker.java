package com.rabi.link.protocol;

/** Time-based movement. Never extend the lifetime of a message to finish a scroll. */
public final class GlassTicker {
    private GlassTicker() {}

    public static String dialogue(String value) {
        String flat = value.replaceAll("\\s+", " ").trim();
        // Bound the CXR message without cutting a surrogate pair.
        return flat.codePointCount(0, flat.length()) <= 240 ? flat :
                flat.substring(0, flat.offsetByCodePoints(0, 239)) + "…";
    }

    public static float offset(float overflow, long age, long duration, boolean motion, float window) {
        if (overflow <= 0 || duration <= 0 || age <= 0) return 0;
        if (age >= duration) return overflow;
        if (!motion) {
            int pages = (int)Math.ceil(overflow / Math.max(1,window-24)) + 1;
            return overflow * ((age * pages) / duration) / (pages-1);
        }
        long hold = Math.min(750, duration / 6);
        return overflow * Math.max(0f, Math.min(1f, (age-hold)/(float)(duration-2*hold)));
    }
}
