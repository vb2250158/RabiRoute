package com.rabi.link.modules.rokid;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;

/** One multipart request. Only the shard currently being sent needs to be in memory. */
final class AsrUpload extends InputStream {
    interface Shards { byte[] read(int index) throws Exception; }
    private final Shards shards;
    private final int count;
    private final byte[] trailer;
    private int next;
    private ByteArrayInputStream current;

    AsrUpload(byte[] header, int count, Shards shards, byte[] trailer) {
        current = new ByteArrayInputStream(header);
        this.count = count;
        this.shards = shards;
        this.trailer = trailer;
    }

    private boolean advance() throws IOException {
        while (current.available() == 0) {
            if (next > count) return false;
            try {
                current = new ByteArrayInputStream(next == count ? trailer : shards.read(next));
                next++;
            } catch (IOException failure) {
                throw failure;
            } catch (Exception failure) {
                throw new IOException("Cannot read recording shard", failure);
            }
        }
        return true;
    }

    @Override public int read() throws IOException { return advance() ? current.read() : -1; }
    @Override public int read(byte[] buffer, int offset, int length) throws IOException {
        if (length == 0) return 0;
        return advance() ? current.read(buffer, offset, length) : -1;
    }
}
