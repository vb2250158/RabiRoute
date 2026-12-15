package com.rabi.link.protocol;

/** Time-based movement. Never extend the lifetime of a message to finish a scroll. */
public final class GlassTicker {
    private GlassTicker() {}

    public static final int MOTION_MS=1000;
    /** Single travelling wave. No change in stroke length, width or luminance. */
    public static float barShift(long age,int bar) {
        long t=age-bar*60L;
        if(t<=0 || t>=760)return 0;
        double wave=Math.sin(Math.PI*t/760);
        return (float)(-1.5*wave*wave);
    }

    public static String dialogue(String value) {
        String flat = value.replaceAll("\\s+", " ").trim();
        // Bound the CXR message without cutting a surrogate pair.
        return flat.codePointCount(0, flat.length()) <= 240 ? flat :
                flat.substring(0, flat.offsetByCodePoints(0, 239)) + "…";
    }

    /** Delay scrolling until the first phrase is readable. Never outlive the desktop event. */
    public static long dialogueHold(long duration) {
        return Math.min(2100, Math.max(0,duration/3));
    }

    public static float dialogueOffset(float overflow,long age,long duration,boolean motion,float window) {
        long lead=dialogueHold(duration),tail=Math.min(1200,Math.max(0,duration/5));
        if(overflow<=0 || age<=lead || duration<=0)return 0;
        if(age>=duration-tail)return overflow;
        float p=(age-lead)/(float)(duration-lead-tail);
        if(!motion){
            int steps=(int)Math.ceil(overflow/Math.max(1,window-24));
            return overflow*Math.round(steps*p)/steps;
        }
        // Linear reading pace with short acceleration and deceleration ramps.
        float eased=p<.1f?5*p*p:p>.9f?.9f-5*(1-p)*(1-p):p-.05f;
        return overflow*(eased/.9f);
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
