package com.rabi.link.recording;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import java.io.File;
import java.util.*;
import static org.junit.Assert.*;

public class RecentAudioIndexTest {
    @Rule public TemporaryFolder temp=new TemporaryFolder();

    @Test public void newestSequenceWinsWithoutReadingAudioOrParsingAllHistory() throws Exception {
        File dir=temp.newFolder();
        for(String name:Arrays.asList("audio-00000000000000000009.json","audio-00000000000000000011.json",
            "audio-00000000000000000009.pcm","bad.json","audio-99999999999999999999.json"))
            assertTrue(new File(dir,name).createNewFile());
        RecentAudioIndex index=new RecentAudioIndex();
        assertTrue(index.update(dir,Collections.emptySet()));
        assertEquals(2,index.size());
        assertEquals("audio-00000000000000000011.json",index.file(dir,index.size()-1).getName());
        String name="audio-00000000000000000012.json";
        assertTrue(new File(dir,name).createNewFile());
        index.update(dir,Collections.singleton(name));
        index.update(dir,Collections.singleton(name));
        assertEquals(3,index.size());
        assertEquals(name,index.file(dir,index.size()-1).getName());
    }
}
