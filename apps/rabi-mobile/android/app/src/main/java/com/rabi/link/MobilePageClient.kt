package com.rabi.link

import android.content.Context
import android.util.Log
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CancellationException

/** A page pins the first verified pair even when an older role only supplied a worker ID. */
internal class MobilePageTarget(private val id: String, private val guid: String) {
    private var bound: Pair<String, String>? = null

    @Synchronized fun select(workers: List<RabiLinkPc>): RabiLinkPc {
        val pc = workers.singleOrNull { it.id == id || (guid.isBlank() && it.guid == id) }
        if (id.isBlank() || pc == null || pc.id.isBlank() || pc.guid.isBlank() ||
            guid.isNotBlank() && pc.guid != guid || bound?.let { it.first != pc.id || it.second != pc.guid } == true)
            throw MobilePageFailure("电脑已变化，请返回后重新选择。", 409, targetChanged = true)
        if (!pc.online) throw MobilePageFailure("电脑已离线，连接恢复后可以刷新。")
        bound = pc.id to pc.guid
        return pc
    }
}

/** Messages are local. A proxy error can contain an HTML page, credentials or unrelated logs. */
internal class MobilePageFailure(
    message: String, val status: Int = 0, val uncertain: Boolean = false, val targetChanged: Boolean = false
) : IOException(message)

internal class MobilePageClient(
    context: Context, val relay: RabiLinkRelayConfig, val workerId: String, val workerGuid: String, val scope: String
) : AutoCloseable {
    private val app = context.applicationContext
    private val account = RabiLinkRelaySettings.accountId(app)
    private val validScope = relay.configured && RabiComputerDirectoryCache.scope(app, relay) == scope
    private val target = MobilePageTarget(workerId, workerGuid)
    private val transport = RabiManagerHttpTransport(app)
    @Volatile private var closed = false

    fun current() = !closed && validScope && RabiLinkRelaySettings.load(app) == relay &&
        RabiLinkRelaySettings.accountId(app) == account

    private fun checkConnection() {
        if (!current()) throw MobilePageFailure("连接已切换，请返回后重新打开。")
    }

    /** IO only. Chat, avatars and these pages share the same bounded roster read. */
    fun computer(): RabiLinkPc {
        checkConnection()
        val roster = mobileWorkers.read(relay)
        checkConnection()
        return target.select(roster.workers)
    }

    fun request(path: String, method: String = "GET", body: JSONObject? = null,
                operationId: String? = null, ifMatch: String? = null): JSONObject {
        val pc = computer()
        val result = exchange(transport, relay, pc, path, method, body, operationId, ifMatch, ::current)
        if (BuildConfig.DEBUG) Log.d("MobilePage", "$method via=${result.first.transport} HTTP ${result.first.statusCode}" +
            (operationId?.let { " operationId=$it" } ?: ""))
        return result.second
    }

    override fun close() {
        closed = true
        transport.close()
    }

    companion object {
        /** A write that lost its receipt must not be repeated by a page refresh. */
        internal fun exchange(transport: RabiLinkManagerHttpTransport, relay: RabiLinkRelayConfig, pc: RabiLinkPc,
                              path: String, method: String, body: JSONObject?, operationId: String?, ifMatch: String?,
                              current: () -> Boolean): Pair<RabiLinkManagerHttpResponse, JSONObject> {
            val write = method != "GET"
            require(!write || !operationId.isNullOrBlank())
            require(write || body == null && operationId == null && ifMatch == null)
            val headers = mutableMapOf("accept" to "application/json")
            if (body != null) headers["content-type"] = "application/json"
            if (operationId != null) headers["idempotency-key"] = operationId
            if (ifMatch != null) headers["if-match"] = ifMatch
            val payload = body?.toString()?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
            fun pending() = MobilePageFailure("保存结果待确认，请刷新核对后再操作。", uncertain = true)
            if (!current()) throw CancellationException("Connection changed")
            val reply = try {
                transport.request(relay.baseUrl, relay.token, pc, method, path, headers, payload)
            } catch (error: CancellationException) {
                throw error
            } catch (_: Exception) {
                throw if (write) pending() else MobilePageFailure("暂时无法连接电脑，请稍后重试。")
            }
            if (!current()) throw CancellationException("Connection changed")
            val status = reply.statusCode
            val envelope = runCatching { JSONObject(String(reply.body, Charsets.UTF_8)) }.getOrNull()
            if (write && (status == 202 || status >= 500 || envelope?.optBoolean("uncertain") == true ||
                    status in 200..299 && envelope == null)) throw pending()
            if (status !in 200..299 || envelope == null || envelope.optBoolean("uncertain") ||
                !envelope.isNull("code") && envelope.optInt("code", -1) != 0 || !envelope.optBoolean("ok", true)) {
                val reason = when (status) {
                    401, 403 -> "当前连接没有访问权限，请检查电脑上的授权。"
                    404 -> "电脑上找不到这个项目或功能。"
                    409, 412 -> "电脑上的内容已变化，请先核对最新版本。"
                    413 -> "内容过大，请缩减后再试。"
                    else -> if (write) "电脑未接受这次修改，请检查内容。" else "暂时无法读取数据，请稍后重试。"
                }
                throw MobilePageFailure(reason, status)
            }
            return reply to envelope
        }
    }
}
