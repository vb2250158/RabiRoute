package com.rabi.link.recording;

import java.io.File;
import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;

/** The durable spool names metadata audio-%020d.json. Store only eight bytes per sequence,
 * then visit newest first. Missing files are harmless while the spool is being pruned. */
final class RecentAudioIndex {
    private long[] sequences = new long[128];
    private int count;
    private boolean built;

    static long sequence(String name) {
        if (name.length()!=31 || !name.startsWith("audio-") || !name.endsWith(".json")) return -1;
        long value=0;
        for(int i=6;i<26;i++){
            int digit=name.charAt(i)-'0';
            if(digit<0 || digit>9 || value>(Long.MAX_VALUE-digit)/10) return -1;
            value=value*10+digit;
        }
        return value;
    }
    private void add(long n) {
        if(count==sequences.length)sequences=Arrays.copyOf(sequences,count*2);
        sequences[count++]=n;
    }
    boolean update(File dir, Set<String> changed) throws IOException {
        if (!built) {
            count=0;
            try (DirectoryStream<Path> files=Files.newDirectoryStream(dir.toPath())) {
                for(Path path:files) {
                    if(Thread.currentThread().isInterrupted())return false;
                    long n=sequence(path.getFileName().toString());
                    if(n>=0)add(n);
                }
            }
            Arrays.sort(sequences,0,count);
            built=true;
        } else {
            int previous=count;
            for(String name:changed) {
                long n=sequence(name);
                if(n>=0 && Arrays.binarySearch(sequences,0,previous,n)<0 && new File(dir,name).isFile())add(n);
            }
            if(previous<count)Arrays.sort(sequences,0,count);
        }
        return true;
    }
    int size(){return count;}
    File file(File dir,int index){
        return new File(dir,String.format(Locale.US,"audio-%020d.json",sequences[index]));
    }
}
