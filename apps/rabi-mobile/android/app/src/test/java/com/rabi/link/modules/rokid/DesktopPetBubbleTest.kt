package com.rabi.link.modules.rokid

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DesktopPetBubbleTest {
    @Test fun desktopSkinPreservesColorsDurationAndExistingPlaybackFields() {
        val style=JSONObject().put("skin","plain").put("textColor","#a9B8c7")
            .put("borderColor","#ff7700").put("displaySeconds",4.5)
        val bubble=DesktopPetBubble.read(JSONObject().put("bubbleStyle",style),false)
        assertEquals(4500L,bubble.durationMs)
        val play=bubble.decorate(JSONObject().put("expires",12345L).put("ttl",3100).put("text","你好"))
        assertEquals("plain",play.getString("skin"))
        assertEquals("#A9B8C7",play.getString("ink"))
        assertEquals("#FF7700",play.getString("outline"))
        assertEquals(12345L,play.getLong("expires"))
        assertEquals(3100,play.getInt("ttl"))
        assertEquals("你好",play.getString("text"))
    }

    @Test fun idleLinesRespectTheDesktopMasterSwitchAndAvatarOnlyMode() {
        val binding=JSONObject().put("companionBubblesEnabled",false).put("conversationBubblesEnabled",false)
        assertTrue(DesktopPetBubble.read(binding,false).enabled)
        assertFalse(DesktopPetBubble.read(binding,true).enabled)
        binding.put("bubbleEnabled",false)
        assertFalse(DesktopPetBubble.read(binding,false).enabled)
    }

    @Test fun fallsBackToDesktopDefaultsAndBoundsDuration() {
        val style=JSONObject().put("skin","unknown").put("textColor","#fff").put("borderColor","red")
        val binding=JSONObject().put("bubbleStyle",style)
        val bubble=DesktopPetBubble.read(binding,false)
        assertEquals(DesktopPetBubble(true,12000L,"cat-paw","#504650","#A58B98"),bubble)
        style.put("displaySeconds",45)
        assertEquals(30000L,DesktopPetBubble.read(binding,false).durationMs)
        style.put("displaySeconds",0.1)
        assertEquals(2000L,DesktopPetBubble.read(binding,false).durationMs)
    }
}
