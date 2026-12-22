package com.rabi.link.transport

import android.content.Context
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.RabiMobileDeviceIdentity
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID

/** A single authenticated, reusable speech connection. Connect retries never replay a business request. */
class RabiSpeechTunnel @JvmOverloads constructor(private val context: Context, private val relay: RabiLinkRelayConfig, private val worker: RabiLinkPc, private val service: String = "speech",private val delegation: RabiTunnelDeviceDelegation? = null) : AutoCloseable {
    private val timeouts = ScopedManagerTimeouts(context, relay, worker.id)
    private val device = delegation?.sourceDeviceId ?: RabiMobileDeviceIdentity.load(context)
    private val prefs = context.getSharedPreferences("rabi_speech_tunnel",Context.MODE_PRIVATE)
    private val seed = delegation?.seed ?: synchronized(RabiSpeechTunnel::class.java) {
        prefs.getString("identitySeed",null)?.let { TunnelCrypto.unb64(it) } ?: ByteArray(32).also {
            SecureRandom().nextBytes(it); check(prefs.edit().putString("identitySeed",TunnelCrypto.b64(it)).commit())
        }
    }
    private val crypto = TunnelCrypto(seed,device,UUID.randomUUID().toString())
    @Volatile private var disposed = false
    private var generation = ""
    private var delegatedEpoch = ""
    @Volatile private var channel: TunnelChannel? = null
    private var cipher: TunnelCrypto.SessionCipher? = null
    var transport: String = ""; private set
    internal val delegatedManagerGeneration: String? get()=delegation?.grant()?.managerGeneration
    internal class PeerDescriptionUnavailable(val status: Int, cause: Throwable? = null) :
        IllegalStateException("Peer description unavailable ($status)", cause)

    private fun signal(capability: String,operation: String,input: JSONObject,
                       local: PeerLanSignal.Address? = null): JSONObject {
        val id = UUID.randomUUID().toString()
        val request = JSONObject().put("requestId",id).put("targetDeviceId",worker.id).put("expiresAt",System.currentTimeMillis()+60_000)
            .put("capability",capability).put("operation",operation).put("input",input)
        if(generation.isNotBlank()) request.put("generation",generation)
        val encrypted = TunnelCrypto.peerPacket(request,relay.token)
        val packet = if (local == null) proxySignal(encrypted, capability, operation) else {
            // RTC and relay offers also wait for the PC to negotiate a connection. The
            // short interface probe deadline only applies to discovery and bootstrap.
            val budget = when (input.optString("kind")) {
                "p2p", "relay" -> timeouts.get("android.tunnel.signal", 15_000).coerceAtMost(8_000)
                else -> timeouts.get("android.tunnel.lanConnect", 700)
            }
            PeerLanSignal.exchange(local, encrypted, budget.toInt())
        }
        val response=TunnelCrypto.openPeer(packet,relay.token); val identity=response.getJSONObject("identity")
        check(response.getString("requestId")==id && identity.getString("deviceId")==worker.id)
        check(generation.isBlank() || generation==identity.getString("generation")) { "Peer generation changed" }
        check(response.optBoolean("ok")) { response.optString("error","Peer handshake denied") }
        generation=identity.getString("generation")
        return response.getJSONObject("data")
    }

    private fun proxySignal(encrypted: JSONObject, capability: String, operation: String): JSONObject {
        val payload = JSONObject().put("targetDeviceId",worker.id).put("packet",encrypted)
        val connection = URL(relay.baseUrl.trimEnd('/')+"/api/rabilink/peer/proxy").openConnection() as HttpURLConnection
        return try {
            connection.requestMethod="POST"; connection.connectTimeout=timeouts.get("android.tunnel.connect",5000).toInt(); connection.readTimeout=timeouts.get("android.tunnel.signal",15000).toInt(); connection.setRequestProperty("X-Rabi-Timeout-Ms",connection.readTimeout.toString()); connection.instanceFollowRedirects=false
            connection.setRequestProperty("X-RabiLink-Token",relay.token); connection.setRequestProperty("Content-Type","application/json")
            val bytes=payload.toString().toByteArray(); connection.doOutput=true; connection.setFixedLengthStreamingMode(bytes.size); connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            if (capability == "system" && operation == "describe" && status in listOf(400, 408, 502, 503, 504))
                throw PeerDescriptionUnavailable(status)
            check(status == 200) { "RabiLink handshake unavailable (HTTP $status)" }
            JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } catch (timeout: java.net.SocketTimeoutException) {
            if (capability != "system" || operation != "describe") throw timeout
            throw PeerDescriptionUnavailable(408, timeout)
        } finally { connection.disconnect() }
    }

    @Synchronized fun connect() {
        check(!disposed) { "Tunnel disposed" }
        if(channel?.closed==false) {delegation?.grant();delegation?.assertLease(delegatedEpoch);return}
        disconnect(); generation=""
        val scope=TunnelCrypto.hex(MessageDigest.getInstance("SHA-256").digest((relay.baseUrl+"\n"+relay.token+"\n"+worker.id).toByteArray()))
        val trusted=prefs.getString(scope,null)?.trimEnd()?.plus("\n")
        var key=trusted ?: ""
        val delegatedGrant=delegation?.grant()
        if(delegatedGrant!=null) {
            require(delegation!!.targetDeviceId==worker.id)
            check(trusted==null || trusted==delegatedGrant.publicKey) {"Peer identity changed"}
            key=delegatedGrant.publicKey;delegatedEpoch=delegatedGrant.epoch
            if(trusted==null) check(prefs.edit().putString(scope,key.trimEnd()).commit())
        }
        fun establish(candidate: TunnelChannel,kind: String,timeout: Long) {
            try {
                delegation?.assertLease(delegatedEpoch)
                val handshake=crypto.handshake(worker.id,key,delegatedGrant?.generation)
                candidate.send(handshake.hello.toByteArray())
                val established=handshake.accept(candidate.read(timeout))
                check(!disposed) { "Tunnel disposed" };delegation?.assertLease(delegatedEpoch)
                channel=candidate; cipher=established; transport=kind
                if(disposed) { disconnect(); error("Tunnel disposed") }
            } catch(error: Throwable) { candidate.close(); throw error }
        }
        val addresses = PeerLanSignal.candidates(worker.rawJson.optJSONArray("peerUrls"))
        fun tryLan(candidates: List<PeerLanSignal.Address>): Boolean {
            val deadline = System.nanoTime() + timeouts.get("android.tunnel.lanDiscovery",2000)*1_000_000
            for (address in candidates) {
                check(!disposed)
                val remaining = (deadline-System.nanoTime())/1_000_000
                if (remaining <= 0) break
                val wait = minOf(remaining,timeouts.get("android.tunnel.lanConnect",700))
                val url = "ws://${address.uri.rawAuthority}/api/rabilink/peer/tunnel/socket?source=$device"
                try {
                    establish(TunnelChannel.websocket(url,emptyMap(),wait), "lan", wait)
                    return true
                } catch (cancelled: InterruptedException) {
                    throw cancelled
                } catch (_: Exception) { /* Another advertised interface may still be reachable. */ }
            }
            return false
        }
        val local = addresses.filter { it.local }
        val pinned = delegatedGrant != null || trusted != null &&
            (service == "speech" || prefs.getBoolean("grant:$scope:$service",false))
        if (pinned && tryLan(local.ifEmpty { addresses })) return
        // A restarted PC may still know our public key but needs a new generation's
        // application bootstrap. Authenticate its encrypted description over the LAN.
        // Only discovery may try another address. Never replay a dispatched bootstrap.
        val peer = if (delegatedGrant != null) null else local.firstOrNull { address ->
            check(!disposed)
            try {
                signal("system","describe",JSONObject(),address)
                true
            } catch (_: java.io.IOException) { false }
        }
        check(!disposed)
        if (peer == null) {
            if (pinned && local.isNotEmpty() && tryLan(addresses.filterNot { it.local })) return
            signal("system","describe",JSONObject())
        }
        val identity=if(delegatedGrant==null)signal("transport","tunnel",crypto.bootstrap(worker.id,service),peer) else JSONObject().put("publicKey",delegatedGrant.publicKey)
        key=identity.getString("publicKey")
        check(trusted==null || trusted==key) { "Peer identity changed (${trusted?.length}/${key.length}; ${TunnelCrypto.hex(MessageDigest.getInstance("SHA-256").digest(key.toByteArray())).take(16)})" }
        if(trusted==null) check(prefs.edit().putString(scope,key.trimEnd()).commit())
        check(prefs.edit().putBoolean("grant:$scope:$service",true).commit())
        if (tryLan(if (peer == null) addresses else listOf(peer))) return
        // Keep using the same verified signalling path when an account PC does not
        // list the phone as a LAN WebSocket host. RTC still authenticates both ends.
        check(!disposed)
        try {
            establish(TunnelChannel.rtc(context, timeouts::get, localOnly = peer != null) { offer ->
                check(!disposed)
                val input = JSONObject().put("kind", "p2p").put("source", device).put("sdp", offer)
                signal("transport", "tunnel", input, peer).getString("sdp")
            }, "p2p", timeouts.get("android.tunnel.handshake", 5000))
            return
        } catch (cancelled: InterruptedException) {
            throw cancelled
        } catch (_: Exception) { /* A new relay room is the last transport option. */ }
        check(!disposed)
        val room=UUID.randomUUID().toString()
        signal("transport","tunnel",JSONObject().put("kind","relay").put("source",device).put("room",room),peer)
        val base=URI(relay.baseUrl)
        establish(TunnelChannel.websocket("${if(base.scheme=="https") "wss" else "ws"}://${base.rawAuthority}/api/rabilink/tunnel/socket?room=$room",mapOf("X-RabiLink-Token" to relay.token,"X-Rabi-Timeout-Ms" to timeouts.get("android.tunnel.idle",65000).toString()),timeouts.get("android.tunnel.connect",5000)),"relay",timeouts.get("android.tunnel.handshake",5000))
    }

    data class Response(val status: Int,val body: ByteArray,val headers: JSONObject = JSONObject())
    @Synchronized fun request(method: String,path: String,contentType: String,body: ByteArray,timeoutMs: Long=190_000): Response =
        requestHttp(method,path,JSONObject().put("content-type",contentType),body,timeouts.get("android.tunnel.request",timeoutMs))

    /** Generic service HTTP; connect fallback never retries a dispatched request. */
    @Synchronized fun requestHttp(method: String,path: String,headers: JSONObject,body: ByteArray,timeoutMs: Long=timeouts.get("android.tunnel.request",190_000)): Response =
        requestStream(method, path, headers, body.inputStream(), timeoutMs)

    @Synchronized internal fun requestStream(method: String, path: String, headers: JSONObject, body: java.io.InputStream, timeoutMs: Long): Response {
        require(method.matches(Regex("[A-Z]{1,20}")) && method != "CONNECT" && method != "TRACE")
        require(path.startsWith("/") && !path.startsWith("//") && !path.contains('\\') && !path.contains('\r') && !path.contains('\n'))
        connect()
        val link=channel ?: error("No tunnel"); val encryption=cipher ?: error("No cipher")
        val id=UUID.randomUUID().toString(); var credit=65536; var status=0; var ended=false; var responseHeaders=JSONObject()
        val output=ByteArrayOutputStream(); val deadline=System.nanoTime()+timeoutMs*1_000_000
        fun send(frame: JSONObject) { delegation?.assertLease(delegatedEpoch);link.send(encryption.encode(frame)) }
        fun pump() {
            val remaining=(deadline-System.nanoTime())/1_000_000; check(remaining>0) { "Speech request timed out" }
            val frame=encryption.decode(link.read(remaining));delegation?.assertLease(delegatedEpoch); val kind=frame.getString("type")
            if(kind=="ping") { send(JSONObject().put("type","pong").put("id",frame.getString("id"))); return }
            if(frame.optString("id")!=id) return
            when(kind) {
                "window" -> { val bytes=frame.getInt("bytes"); require(bytes>0 && credit+bytes<=65536); credit+=bytes }
                "head" -> { val head=frame.getJSONObject("head"); status=head.getInt("status"); responseHeaders=head.optJSONObject("headers") ?: JSONObject() }
                "data" -> {
                    val bytes=TunnelCrypto.unb64(frame.getString("data")); require(bytes.size<=12000 && output.size()+bytes.size<=8*1024*1024)
                    output.write(bytes); send(JSONObject().put("type","window").put("id",id).put("bytes",bytes.size))
                }
                "end" -> ended=true
                "reset" -> error("Speech request rejected")
                else -> error("Invalid tunnel frame")
            }
        }
        try {
            send(JSONObject().put("type","open").put("id",id).put("request",JSONObject().put("service",service).put("method",method).put("path",path).put("headers",headers)))
            val buffer = ByteArray(12000)
            while (!ended) {
                val count = body.read(buffer)
                if (count < 0) break
                var offset = 0
                while (offset < count && !ended) {
                    while (credit == 0 && !ended) pump()
                    if (ended) break
                    val size = minOf(credit, count - offset)
                    credit -= size
                    send(JSONObject().put("type","data").put("id",id).put("data",TunnelCrypto.b64(buffer.copyOfRange(offset,offset + size))))
                    offset += size
                }
            }
            if (!ended) send(JSONObject().put("type","end").put("id",id))
            while(!ended) pump()
            delegation?.assertLease(delegatedEpoch);check(status in 100..599); return Response(status,output.toByteArray(),responseHeaders)
        } catch(error: Throwable) { close(); throw error }
    }
    private fun disconnect() { channel?.close(); channel=null; cipher=null; transport="" }
    /** Dedicated streaming requests preserve raw bytes, including upgraded WebSocket frames. */
    @Synchronized internal fun streamHttp(method:String,path:String,headers:JSONObject,input:java.io.InputStream,upgrade:Boolean,
                                          onHead:(Int,JSONObject)->Unit,onData:(ByteArray)->Unit,timeoutMs:Long=86400000) {
        require(method.matches(Regex("[A-Z]{1,20}")) && method !in listOf("CONNECT","TRACE"))
        require(path.startsWith("/") && !path.startsWith("//") && !path.contains('\\') && !path.contains('\r') && !path.contains('\n'))
        connect();val link=channel ?: error("No tunnel");val encryption=cipher ?: error("No cipher")
        val guard={check(!disposed);delegation?.grant();delegation?.assertLease(delegatedEpoch);Unit}
        try{TunnelHttpExchange({guard();link.send(encryption.encode(it))},{timeout->link.poll(timeout)?.let(encryption::decode)},guard,timeouts.get("android.tunnel.close",1000))
            .run(service,method,path,headers,input,upgrade,onHead,onData,timeouts.get("android.tunnel.stream",timeoutMs))}catch(error:Throwable){close();throw error}
    }
    override fun close() { disposed=true; disconnect();delegation?.close() }
}
