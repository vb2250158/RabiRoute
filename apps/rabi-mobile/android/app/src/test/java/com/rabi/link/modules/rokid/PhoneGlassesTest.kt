package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneGlassesTest {
    @Test fun aConnectionDoesNotAssertWearingAndOldOwnersCannotPublish() {
        val first = RokidCxrLinkState()
        first.observe()
        first.setCxrConnected(true)
        first.setGlassBtConnected(true)
        assertFalse(RokidCxrLinkState.current(50).has("wearing"))
        first.deviceInfo("unknown", true, 100)
        assertFalse(RokidCxrLinkState.current(102).has("wearing"))
        first.wearingChanged(true)
        assertTrue(RokidCxrLinkState.current(102).getBoolean("wearing"))
        assertTrue(RokidCxrLinkState.current(102).getBoolean("screenOn"))
        assertFalse(RokidCxrLinkState.current(31_000).has("screenOn"))
        first.setGlassBtConnected(false)
        assertFalse(RokidCxrLinkState.current(102).has("wearing"))
        first.setGlassBtConnected(true)
        assertFalse(RokidCxrLinkState.current(102).has("wearing"))
        first.deviceInfo("true", true, 300)
        first.wearingChanged(false)
        assertFalse(RokidCxrLinkState.current(303).getBoolean("wearing"))
        val second = RokidCxrLinkState()
        second.observe()
        first.wearingChanged(true)
        assertFalse(RokidCxrLinkState.current(304).getBoolean("connected"))
    }

    @Test fun editingOneWidgetKeepsTheOthersAndHideIsReversible() {
        val initial = """[{"k":"agent","x":12,"y":80,"brief":false},{"k":"battery","x":300,"y":120}]"""
        val hidden = JSONObject()
        fun change(raw:String, patch:String) = PhoneGlasses.changed(raw,JSONArray(patch),hidden)
        val moved = change(initial, """[{"id":"agent","x":16,"y":240,"brief":true,"scale":90}]""")
        val item = JSONArray(moved).getJSONObject(0)
        assertEquals(16,item.getInt("x"))
        assertTrue(item.getBoolean("brief"))
        assertEquals(300,JSONArray(moved).getJSONObject(1).getInt("x"))
        val without = change(moved,"""[{"id":"agent","visible":false}]""")
        assertEquals(1,JSONArray(without).length())
        val shown = change(without,"""[{"id":"agent","visible":true}]""")
        assertEquals(240,JSONArray(shown).getJSONObject(1).getInt("y"))
        assertEquals(90,JSONArray(shown).getJSONObject(1).getInt("scale"))
        assertFalse(hidden.has("agent"))
    }

    @Test fun invalidLocationsBindingsAndDuplicatePatchesAreRejected() {
        for (patch in listOf(
            """[{"id":"clock","x":999,"y":100}]""",
            """[{"id":"pet","x":10,"y":40,"binding":"bad"}]""",
            """[{"id":"voice","x":12,"y":40},{"id":"voice","x":45}]""",
            """[{"id":"unknown","x":0,"y":0}]""",
            """[{"id":"clock","x":12,"y":55,"scale":7}]"""
        )) assertThrows(Exception::class.java) { PhoneGlasses.changed("[]", JSONArray(patch), JSONObject()) }
    }
}
