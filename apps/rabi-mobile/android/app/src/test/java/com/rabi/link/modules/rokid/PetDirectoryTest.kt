package com.rabi.link.modules.rokid

import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class PetDirectoryTest {
    @Test fun onlyEnabledBindingsWithPacksAreListedAndBadRowsDoNotHideTheRest() {
        val pc=RabiLinkPc("pc-1","worker-1","Office","","",true,"",JSONObject())
        fun binding(pack:Any,enabled:Boolean=true)=JSONObject().put("enabled",enabled).put("packId",pack)
        val bindings=JSONObject().put("noPack",binding(JSONObject.NULL)).put("disabled",binding("p",false))
            .put("valid",binding("p")).put("library",binding("library"))
        val roles=JSONArray().put(JSONObject.NULL).put(2)
        for(id in listOf("noPack","disabled","unbound","valid","library"))roles.put(JSONObject().put("personaId",id))
        val result=PetAssets.rolesFrom("account",pc,bindings,roles)
        assertEquals(listOf("valid","library"),result.map { it.id })
        assertEquals("valid",result.first().title)
        val other=PetAssets.rolesFrom("account",pc.copy(id="pc-2"),bindings,roles)
        assertNotEquals(result.first().key,other.first().key)
        assertNotEquals(result.first().key,PetAssets.rolesFrom("other",pc,bindings,roles).first().key)
    }

    @Test fun refreshWhileBusyCoalescesAndStillDeliversTheLatestComputer() {
        val started=CountDownLatch(2)
        val release=CountDownLatch(1)
        val finished=CountDownLatch(3)
        val hits=AtomicInteger()
        val winner=AtomicReference<String>()
        PetDirectoryRequests().use { requests->
            try {
                fun refresh(host:String) {
                    requests.submit(host,true) { current ->
                        hits.incrementAndGet()
                        started.countDown()
                        release.await(8,TimeUnit.SECONDS)
                        if(current())winner.set(host)
                        finished.countDown()
                    }
                }
                refresh("first")
                // Wait for the first request before switching so both worker slots stay busy.
                val firstDeadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(3)
                while(hits.get()==0 && System.nanoTime()<firstDeadline)Thread.sleep(5)
                assertEquals(1,hits.get())
                refresh("second")
                assertTrue(started.await(3,TimeUnit.SECONDS))
                refresh("old")
                repeat(6){refresh("company")}
                release.countDown()
                assertTrue(finished.await(3,TimeUnit.SECONDS))
                assertEquals(3,hits.get())
                assertEquals("company",winner.get())
            } finally { release.countDown() }
        }
    }

    @Test fun closingTheEditorDiscardsLateCallbacks() {
        val ready=CountDownLatch(1)
        val callback=AtomicReference<()->Boolean>()
        PetDirectoryRequests().use { requests->
            requests.submit("pc",true) { current->callback.set(current);ready.countDown() }
            assertTrue(ready.await(3,TimeUnit.SECONDS))
            assertTrue(callback.get().invoke())
        }
        assertFalse(callback.get().invoke())
    }
}
