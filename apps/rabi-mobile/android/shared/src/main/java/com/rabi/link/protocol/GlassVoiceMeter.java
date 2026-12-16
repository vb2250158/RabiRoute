package com.rabi.link.protocol;

/** Interpolate the last two measured levels locally. Never synthesize motion between steady samples. */
public final class GlassVoiceMeter {
    public static final long LEASE_MS=23000;
    private static final int[] HEIGHTS={7,15,21,13,6};
    private long deadline,changed;
    private int target=-1,transition;
    private float from;

    public void reset() {
        target=-1;
        deadline=transition=0;
    }
    public boolean active(long now) {
        return target>=0 && now<deadline;
    }
    public long remaining(long now) {
        return active(now)?deadline-now:Long.MAX_VALUE;
    }
    /** True on a state change, false on a heartbeat or an invalid level. */
    public boolean receive(int level,long now) {
        if(level< -1 || level>10)return false;
        if(level==-1){
            boolean clear=target>=0;
            reset();
            return clear;
        }
        boolean live=active(now);
        float previous=live?levelAt(now,true):0;
        deadline=now+LEASE_MS;
        if(live && target==level)return false;
        from=previous;
        changed=now;
        target=level;
        transition=target==from?0:target>from?105:190;
        return true;
    }
    public float levelAt(long now,boolean animate) {
        if(!active(now))return 0;
        if(!animate || !moving(now))return target;
        float t=Math.max(0,now-changed)/(float)transition;
        return from+(target-from)*t*t*(3-2*t);
    }
    public boolean moving(long now){
        return active(now) && now<changed+transition;
    }
    public static float height(int index,float level) {
        return 3+HEIGHTS[index]*(level/10f);
    }
}
