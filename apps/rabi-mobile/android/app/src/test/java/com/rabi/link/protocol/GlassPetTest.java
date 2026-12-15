package com.rabi.link.protocol;

import org.json.*;
import org.junit.*;
import org.junit.rules.TemporaryFolder;
import java.util.*;
import java.io.*;
import java.nio.file.Files;
import static org.junit.Assert.*;

public class GlassPetTest {
    @Rule public TemporaryFolder folder=new TemporaryFolder();
    @Test public void coldTransferIsBoundedAndRejectsStaleOrCorruptChunks() {
        byte[] data=new byte[GlassPet.MAX];
        new Random(7).nextBytes(data);
        String hash=GlassPet.hash(data);
        GlassPet.Inbox rx=new GlassPet.Inbox(hash,data.length);
        int packets=0;
        while(rx.offset()<data.length) {
            int sent=rx.offset();
            String payload=Base64.getEncoder().encodeToString(Arrays.copyOfRange(data,sent,Math.min(data.length,sent+GlassPet.CHUNK)));
            assertTrue(payload.length()<=1536);
            byte[] received=rx.append(sent,payload);
            packets++;
            if (received!=null)assertArrayEquals(data,received);
            assertThrows(IllegalArgumentException.class,()->rx.append(sent,payload));
        }
        assertEquals(29,packets);
        assertEquals(5760,GlassPet.CHUNK*1000/GlassPet.PACE_MS);
        assertThrows(IllegalArgumentException.class,()->new GlassPet.Inbox(hash,GlassPet.MAX+1));
        assertThrows(IllegalArgumentException.class,()->new GlassPet.Inbox(hash,1).append(0,"AQ=="));
        assertThrows(IllegalArgumentException.class,()->new GlassPet.Inbox("../invalid",1));
    }

    @Test public void sampledStripFitsMemoryAndExpiresByOriginalDeadline() {
        assertArrayEquals(new int[]{0,8,17,26,34,43},GlassPet.sample(52));
        assertArrayEquals(new int[]{0},GlassPet.sample(1));
        assertThrows(IllegalArgumentException.class,()->GlassPet.sample(0));
        assertTrue(GlassPet.validSize(288,48));
        assertFalse(GlassPet.validSize(336,48));
        assertFalse(GlassPet.validSize(48,4800));
        assertEquals(0,GlassPet.remaining(8000,9000,8000));
        assertEquals(1000,GlassPet.remaining(8000,7000,8000));
        assertEquals(8000,GlassPet.remaining(90000,2000,8000));
        assertEquals(0,GlassPet.remaining(90000,2000,31000));
    }

    @Test public void persistentCacheRejectsCorruptionAndEvictsOldest() throws Exception {
        File dir=folder.newFolder();
        GlassPet.Cache cache=new GlassPet.Cache(dir,2);
        byte[] a={1},b={2},c={3};
        String x=GlassPet.hash(a),y=GlassPet.hash(b),z=GlassPet.hash(c);
        cache.put(x,a);cache.put(y,b);
        assertArrayEquals(a,new GlassPet.Cache(dir,2).get(x));
        assertTrue(new File(dir,y).setLastModified(5000));
        cache.put(z,c);
        assertNull(cache.get(y));
        assertEquals(2,dir.list().length);
        Files.write(new File(dir,x).toPath(),new byte[65]);
        assertNull(cache.get(x));
        cache.put(x,a);
        assertArrayEquals(a,cache.get(x));
        assertThrows(IllegalArgumentException.class,()->cache.get("../key"));
    }

    @Test public void layoutAllowsBubbleOverlapAndChecksIdentity() throws Exception {
        String hash=GlassPet.hash(new byte[]{1});
        String pet="{k:pet,x:12,y:80,binding:'"+hash+"'}";
        assertEquals(256,GlassWidgets.width(GlassWidgets.layout("["+pet+"]").getJSONObject(0)));
        assertEquals(100,GlassWidgets.layout("["+pet+",{k:clock,x:100,y:80}]").getJSONObject(1).getInt("x"));
        assertThrows(JSONException.class,()->GlassWidgets.layout("[{k:pet,x:12,y:80}]"));
        assertThrows(JSONException.class,()->GlassWidgets.layout("["+pet+","+pet+"]"));
        assertEquals(2,GlassWidgets.layout("["+pet.replace("}",",brief:true}")+",{k:clock,x:100,y:80}]").length());
    }
}
