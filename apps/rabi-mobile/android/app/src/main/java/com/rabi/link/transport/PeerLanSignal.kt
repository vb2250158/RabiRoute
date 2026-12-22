package com.rabi.link.transport

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.URI
import java.util.Collections

/** Only the encrypted peer-rpc packet is sent to the LAN listener. Never forward Relay headers. */
internal object PeerLanSignal {
    // The signed peer reply can include a base64-wrapped RTC description (up to 60 KB).
    private const val MAX_RESPONSE = 96 * 1024
    private const val PATH = "/api/rabilink/peer/receive"

    data class Network(val address: Int, val prefix: Int) {
        fun contains(ip: Int): Boolean = prefix in 8..32 &&
            (ip xor address) ushr (32 - prefix) == 0
    }

    private fun bits(value: ByteArray) = value.fold(0) { n, b -> (n shl 8) or (b.toInt() and 255) }

    private fun networks(): List<Network> = runCatching {
        Collections.list(NetworkInterface.getNetworkInterfaces()).flatMap { network ->
            network.interfaceAddresses.mapNotNull { local ->
                val ip = local.address as? Inet4Address ?: return@mapNotNull null
                Network(bits(ip.address), local.networkPrefixLength.toInt())
            }
        }
    }.getOrDefault(emptyList())

    data class Address(val uri: URI, val ip: InetAddress, val local: Boolean)

    fun candidates(urls: JSONArray?, networks: List<Network> = networks()): List<Address> {
        if (urls == null) return emptyList()
        return (0 until minOf(urls.length(), 64)).mapNotNull { index ->
            val url = runCatching { URI(urls.optString(index)) }.getOrNull() ?: return@mapNotNull null
            if (url.scheme != "http" || url.userInfo != null || url.port !in 1..65535 ||
                url.rawPath !in listOf("", "/") || url.rawQuery != null || url.rawFragment != null) return@mapNotNull null
            val parts = url.host?.split('.') ?: return@mapNotNull null
            if (parts.size != 4) return@mapNotNull null
            val bytes = ByteArray(4) { i ->
                val n = parts[i].toIntOrNull() ?: return@mapNotNull null
                if (n !in 0..255 || n.toString() != parts[i]) return@mapNotNull null
                n.toByte()
            }
            val ip = InetAddress.getByAddress(bytes)
            if (!ip.isSiteLocalAddress && !ip.isLinkLocalAddress) return@mapNotNull null
            Address(url, ip, networks.any { it.contains(bits(bytes)) })
        }.distinctBy { it.uri.rawAuthority }.sortedByDescending { it.local }.take(4)
    }

    // A private, fixed-path transport, like the encrypted WebSocket on the same port.
    // HTTP/1.0 with Connection: close gives the Node listener a single close-delimited reply.
    fun exchange(address: Address, packet: JSONObject, timeoutMs: Int): JSONObject {
        val body = packet.toString().toByteArray()
        val head = "POST $PATH HTTP/1.0\r\nHost: " + address.uri.rawAuthority +
            "\r\nContent-Type: application/json\r\nContent-Length: " + body.size + "\r\nConnection: close\r\n\r\n"
        val deadline = System.nanoTime() + timeoutMs * 1_000_000L
        val bytes = ByteArrayOutputStream()
        Socket().use { socket ->
            socket.connect(InetSocketAddress(address.ip, address.uri.port), timeoutMs)
            socket.getOutputStream().write(head.toByteArray(Charsets.US_ASCII) + body)
            val input = socket.getInputStream()
            val buffer = ByteArray(2048)
            while (true) {
                val left = (deadline - System.nanoTime()) / 1_000_000
                if (left <= 0L) throw java.net.SocketTimeoutException("Peer signal timed out")
                socket.soTimeout = left.toInt()
                val n = input.read(buffer)
                if (n < 0) break
                if (bytes.size() + n > MAX_RESPONSE) throw IOException("Peer signal response too large")
                bytes.write(buffer, 0, n)
            }
        }
        val reply = bytes.toString("UTF-8")
        val split = reply.indexOf("\r\n\r\n")
        if (split < 0 || !(reply.startsWith("HTTP/1.1 200 ") || reply.startsWith("HTTP/1.0 200 "))) {
            throw IOException("Peer signal unavailable")
        }
        return JSONObject(reply.substring(split + 4))
    }
}
