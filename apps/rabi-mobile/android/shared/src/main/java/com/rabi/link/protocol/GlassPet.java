package com.rabi.link.protocol;

import java.io.*;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.Pattern;

/** A strip of up to six square frames. All disk operations run on the companion worker. */
public final class GlassPet {
    private GlassPet() {}
    public static final int SIDE=48, FRAMES=6, MAX=32768, CHUNK=1152, PACE_MS=200;
    private static final Pattern KEY=Pattern.compile("[a-f0-9]{64}");

    public static String hash(byte[] bytes) {
        try {
            byte[] hash=MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder result=new StringBuilder(64);
            for (byte b:hash) result.append(Character.forDigit((b&255)>>4,16)).append(Character.forDigit(b&15,16));
            return result.toString();
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }
    public static int[] sample(int count) {
        if (count<1 || count>10000) throw new IllegalArgumentException();
        int[] frames=new int[Math.min(count,FRAMES)];
        for (int i=0;i<frames.length;i++) frames[i]=i*count/frames.length;
        return frames;
    }
    public static boolean validSize(int w,int h) {
        return h==SIDE && w>0 && w<=SIDE*FRAMES && w%SIDE==0;
    }
    public static long remaining(long expires,long now,long ttl) {
        if (ttl<=0 || ttl>30000 || expires<=now) return 0;
        return Math.min(ttl,expires-now);
    }

    public static final class Inbox {
        public final String key;
        private final byte[] bytes;
        private int offset;
        public Inbox(String key,int length) {
            if (!KEY.matcher(key).matches() || length<1 || length>MAX) throw new IllegalArgumentException();
            this.key=key;
            bytes=new byte[length];
        }
        public int offset() { return offset; }
        public byte[] append(int position,String data) {
            if (position!=offset || data.length()>CHUNK*4/3) throw new IllegalArgumentException();
            byte[] part=Base64.getDecoder().decode(data);
            if (part.length!=Math.min(CHUNK,bytes.length-offset) || part.length==0) throw new IllegalArgumentException();
            System.arraycopy(part,0,bytes,offset,part.length);
            offset+=part.length;
            if (offset!=bytes.length) return null;
            if (!hash(bytes).equals(key)) throw new IllegalArgumentException();
            return bytes;
        }
    }

    /** Only generated files in an app-private directory. Write integrity tag and payload together. */
    public static final class Cache {
        private final File dir;
        private final int limit;
        public Cache(File dir,int limit) { this.dir=dir; this.limit=limit; }
        private File file(String key) {
            if (!KEY.matcher(key).matches()) throw new IllegalArgumentException();
            return new File(dir,key);
        }
        public byte[] get(String key) {
            File src=file(key);
            if (src.length()<=64 || src.length()>MAX+64) return null;
            try (DataInputStream in=new DataInputStream(new FileInputStream(src))) {
                byte[] tag=new byte[64], payload=new byte[(int)src.length()-64];
                in.readFully(tag); in.readFully(payload);
                if (!Arrays.equals(tag,hash(payload).getBytes(java.nio.charset.StandardCharsets.US_ASCII))) return null;
                src.setLastModified(System.currentTimeMillis());
                return payload;
            } catch (IOException ignored) { return null; }
        }
        public void put(String key,byte[] bytes) throws IOException {
            File target=file(key);
            if (bytes.length==0 || bytes.length>MAX) throw new IllegalArgumentException();
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cache unavailable");
            File temp=File.createTempFile("strip-", ".tmp",dir);
            try {
                try (DataOutputStream out=new DataOutputStream(new FileOutputStream(temp))) {
                    out.writeBytes(hash(bytes)); out.write(bytes);
                }
                Files.move(temp.toPath(),target.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
                File[] entries=dir.listFiles();
                if (entries!=null && entries.length>limit) {
                    Arrays.sort(entries,Comparator.comparingLong(File::lastModified));
                    int remove=entries.length-limit;
                    for (File entry:entries) if (remove>0 && !entry.equals(target) && entry.delete()) remove--;
                }
            } finally { temp.delete(); }
        }
    }
}
