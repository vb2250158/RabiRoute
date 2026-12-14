package com.rabi.link.modules.rokid;

import static org.junit.Assert.*;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public class AsrUploadTest {
    @Test public void aMinuteOfShardsHasOneWavHeaderAndOneTrailer() throws Exception {
        AtomicInteger reads = new AtomicInteger();
        int size = 60 * 32000;
        AsrUpload body = new AsrUpload(RabiEventAsrUploader.wavHeader(size), 60, i -> {
            assertEquals(i, reads.getAndIncrement());
            byte[] shard = new byte[32000];
            Arrays.fill(shard, (byte)i);
            return shard;
        }, new byte[]{101, 102});
        byte[] header = body.readNBytes(44);
        assertEquals(0, reads.get());
        assertEquals(size, ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN).getInt(40));
        for (int i = 0; i < 60; i++) {
            byte[] expected = new byte[32000];
            Arrays.fill(expected, (byte)i);
            assertArrayEquals(expected, body.readNBytes(32000));
            assertEquals(i + 1, reads.get());
        }
        assertArrayEquals(new byte[]{101, 102}, body.readAllBytes());
        assertEquals(-1, body.read());
    }

    @Test public void badShardCannotFinishTheRequest() throws Exception {
        AsrUpload body = new AsrUpload(new byte[]{1}, 2, i -> { throw new IOException("missing"); }, new byte[]{2});
        assertEquals(1, body.read());
        assertThrows(IOException.class, body::read);
    }
}
