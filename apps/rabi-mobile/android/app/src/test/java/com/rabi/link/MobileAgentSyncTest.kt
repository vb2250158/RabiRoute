package com.rabi.link

import com.rabi.link.transport.PeerLanSignal
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MobileAgentSyncTest {
    private val connection = RabiLinkRelayConfig("https://relay.invalid", "test", true)

    @Test fun pageAndWorkerShareOneReadWithADeadlineMeasuredFromCompletion() {
        val gate = CountDownLatch(1)
        val started = CountDownLatch(1)
        val reads = AtomicInteger()
        val pool = Executors.newFixedThreadPool(5)
        var now = 0L
        val directory = WorkerDirectory({ now }) {
            val value = reads.incrementAndGet()
            started.countDown()
            check(gate.await(5, TimeUnit.SECONDS))
            value
        }
        try {
            val calls = List(5) { pool.submit<Int> { directory.read(connection) } }
            assertTrue(started.await(5, TimeUnit.SECONDS))
            now = 40_000
            gate.countDown()
            calls.forEach { assertEquals(1, it.get(5, TimeUnit.SECONDS)) }
            now += 14_999
            assertEquals(1, directory.read(connection))
            now++
            assertEquals(2, directory.read(connection))
            directory.invalidate()
            assertEquals(3, directory.read(connection))
            assertEquals(4, directory.read(connection.copy(token = "new")))
            assertEquals(5, directory.read(connection.copy(baseUrl = "https://other.invalid")))
        } finally { gate.countDown(); pool.shutdownNow() }
    }

    @Test fun staleCompletionCannotReplaceAReconnectedRoster() {
        val started = CountDownLatch(1)
        val gate = CountDownLatch(1)
        val pool = Executors.newSingleThreadExecutor()
        val reads = AtomicInteger()
        val directory = WorkerDirectory({ 0L }) {
            val value = reads.incrementAndGet()
            if (value == 1) {
                started.countDown()
                check(gate.await(5, TimeUnit.SECONDS))
            }
            value
        }
        try {
            val first = pool.submit<Int> { directory.read(connection) }
            assertTrue(started.await(5, TimeUnit.SECONDS))
            directory.invalidate()
            assertEquals(2, directory.read(connection))
            gate.countDown()
            assertEquals(1, first.get(5, TimeUnit.SECONDS))
            assertEquals(2, directory.read(connection))
        } finally { gate.countDown(); pool.shutdownNow() }
    }

    @Test fun noFailedReadIsCached() {
        var attempts = 0
        val directory = WorkerDirectory({ 0L }) { if (++attempts == 1) error("offline") else "ready" }
        assertThrows(IllegalStateException::class.java) { directory.read(connection) }
        assertEquals("ready", directory.read(connection))
    }

    @Test fun eventNamesAreFramedAcrossChunksAndLargePayloadsAreIgnored() {
        val events = mutableListOf<String>()
        val decoder = AgentEventDecoder { events.add(it) }
        val changed = "agent_thread_directory_changed"
        val text = ": ping\r\nevent: ready\r\ndata: 1\r\n\r\nevent: other\ndata: event: ready\n\n" +
            "event:$changed\ndata: " + "中".repeat(10000) + "\n\n" +
            "event: ready" + " ".repeat(300) + "invalid\n\nevent: ready\n"
        for (chunk in text.toByteArray().asList().chunked(7)) decoder.accept(chunk.toByteArray())
        assertEquals(listOf("ready", changed), events)
        decoder.accept("\n\n".toByteArray())
        assertEquals(listOf("ready", changed, "ready"), events)
    }

    @Test fun localPrivateInterfaceWinsEvenBeyondTheLimitAndNoExternalLocationIsResolved() {
        val network = PeerLanSignal.Network(0xc0a80109.toInt(), 24)
        val addresses = PeerLanSignal.candidates(JSONArray(listOf(
            "http://10.10.0.1:7000", "http://10.11.0.1:7000", "http://10.12.0.1:7000",
            "http://10.13.0.1:7000", "http://192.168.1.3:7010/", "http://192.168.1.3:7010"
        )), listOf(network))
        assertEquals(4, addresses.size)
        assertEquals("192.168.1.3", addresses.first().ip.hostAddress)
        assertEquals(1, addresses.count { it.local })
        val invalid = listOf("https://192.168.1.1:80", "http://user@192.168.1.1:80",
            "http://192.168.1.1:80/other", "http://192.168.1.1:80?q", "http://192.168.1.1:80#x",
            "http://example.invalid:80", "http://192.168.1.1:0", "http://127.0.0.1:80",
            "http://8.8.8.8:80", "http://192.168.1.002:80", "http://[::1]:80")
        assertTrue(PeerLanSignal.candidates(JSONArray(invalid), listOf(network)).isEmpty())
    }

    @Test fun bootstrapTransportUsesOnlyThePeerEndpointAndDoesNotForwardRelayHeaders() {
        val loop = InetAddress.getByName("127.0.0.1")
        val executor = Executors.newSingleThreadExecutor()
        try {
            ServerSocket(0, 1, loop).use { server ->
                val target = PeerLanSignal.Address(URI("http://127.0.0.1:" + server.localPort), loop, true)
                val reply = executor.submit<String> {
                    server.accept().use { client ->
                        client.soTimeout = 2000
                        val input = client.getInputStream().bufferedReader(StandardCharsets.US_ASCII)
                        val header = generateSequence { input.readLine()?.takeIf(String::isNotEmpty) }.toList()
                        val n = header.first { it.startsWith("Content-Length: ") }.substringAfter(": ").toInt()
                        val body = CharArray(n)
                        var pos = 0
                        while (pos < n) {
                            val bytes = input.read(body, pos, n - pos)
                            check(bytes > 0)
                            pos += bytes
                        }
                        client.getOutputStream().write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"ok\":true}".toByteArray())
                        header.joinToString("\n") + "\n" + String(body)
                    }
                }
                val packet = JSONObject().put("packet", "fixture")
                assertTrue(PeerLanSignal.exchange(target, packet, 2000).getBoolean("ok"))
                val request = reply.get(3, TimeUnit.SECONDS)
                assertTrue(request.startsWith("POST /api/rabilink/peer/receive HTTP/1.0\n"))
                assertFalse(request.contains("Token", ignoreCase = true))
                assertTrue(request.endsWith(packet.toString()))
            }
        } finally { executor.shutdownNow() }
    }

    @Test fun onlyConfirmedRemoteActivityIsLiveAndTheClockCanExpireItWithoutAnEvent() {
        val rows = JSONArray().put(JSONObject().put("key", "row").put("state", "running").put("observedAt", 5000))
        val entries = listOf(MobileAgentPreview("pc", "Computer", 5000, rows))
        assertFalse(MobileAgentPreview.home(entries, null, emptySet(), 6000).getJSONObject(0).getBoolean("live"))
        assertTrue(MobileAgentPreview.home(entries, null, setOf("pc"), 64999).getJSONObject(0).getBoolean("live"))
        assertEquals(0, MobileAgentPreview.home(entries, null, setOf("pc"), 65000).length())
        assertEquals(0, MobileAgentPreview.home(entries, null, setOf("pc"), 4999).length())
        assertFalse(rows.getJSONObject(0).has("live"))
    }
}
