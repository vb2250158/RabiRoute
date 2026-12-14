package com.rabi.link.transport

import com.rabiroute.sdk.RabiLinkPc
import java.net.ServerSocket
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.net.InetSocketAddress
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RelaySpeechUploadTest {
    @Test fun sendsOneBinaryRequestToTheSelectedPcWithoutJsonEncoding() {
        val server = ServerSocket().apply { bind(InetSocketAddress("127.0.0.1", 0)) }
        val audio = ByteArray(1_920_000) { it.toByte() }
        val received = FutureTask {
            server.accept().use { socket ->
                socket.soTimeout = 5000
                val input = socket.getInputStream().buffered()
                fun line(): String = buildString {
                    while (length < 8192) {
                        val value = input.read()
                        check(value >= 0)
                        if (value == 10) return@buildString
                        if (value != 13) append(value.toChar())
                    }
                    error("HTTP header too long")
                }
                val path = line()
                val fields = generateSequence { line().takeIf(String::isNotEmpty) }
                    .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
                val bytes = ByteArray(fields.getValue("content-length").toInt())
                java.io.DataInputStream(input).readFully(bytes)
                socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray())
                assertEquals("POST /api/rabilink/speech/v1/audio/transcriptions HTTP/1.1", path)
                assertEquals("fixture", fields["x-rabilink-portable-target"])
                assertEquals("fixture", fields["x-rabilink-expected-worker-id"])
                assertEquals("multipart/form-data; boundary=unit", fields["content-type"])
                assertArrayEquals(audio, bytes)
            }
        }
        Thread(received).start()
        try {
            val target = RabiLinkPc("fixture", "", "Test PC", "", "", true, "", JSONObject())
            val response = RabiBufferedManagerTransport().transcribe("http://127.0.0.1:${server.localPort}",
                "unit", target, "multipart/form-data; boundary=unit", audio.inputStream(), audio.size.toLong(), 5000)
            assertEquals(200, response.statusCode)
            assertEquals("{}", String(response.body))
            received.get(5, TimeUnit.SECONDS)
        } finally {
            server.close()
        }
    }
}
