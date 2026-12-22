package com.rabi.link.agent

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardCopyOption
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** The Android app owns these sessions. No desktop worker ID can serve as a phone session ID. */
internal class PhoneAgentStore(private val root: File, private val key: () -> SecretKey) {
    internal val workspace = File(root, "workspace")
    private val index = File(root, "sessions.bin")
    private var cachedIndex: JSONObject? = null
    internal var indexChanged: (() -> Unit)? = null
    private var cachedSession: JSONObject? = null
    private val openRequests = mutableSetOf<String>()

    private fun read(file: File): JSONObject {
        val data = file.readBytes()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data, 0, 12))
        cipher.updateAAD((root.name + "/" + file.name).toByteArray())
        return JSONObject(String(cipher.doFinal(data, 12, data.size - 12), Charsets.UTF_8))
    }

    private fun put(file: File, value: JSONObject) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD((root.name + "/" + file.name).toByteArray())
        atomicWrite(file, cipher.iv + cipher.doFinal(value.toString().toByteArray()))
    }

    @Synchronized fun mcpRecords(): JSONArray = File(root, "mcp.bin").let {
        if (Files.notExists(it.toPath())) JSONArray() else read(it).getJSONArray("services")
    }

    @Synchronized fun saveMcpRecords(rows: JSONArray) =
        put(File(root, "mcp.bin"), JSONObject().put("services", rows))

    private fun atomicWrite(file: File, bytes: ByteArray) {
        val dir = checkNotNull(file.parentFile)
        check(dir.mkdirs() || dir.isDirectory)
        val temporary = File.createTempFile("writing-", ".tmp", dir)
        try {
            FileOutputStream(temporary).use { it.write(bytes); it.fd.sync() }
            Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
        } finally {
            Files.deleteIfExists(temporary.toPath())
        }
    }

    private fun catalog(): JSONObject = cachedIndex ?: (if (index.isFile) read(index) else
        JSONObject().put("active", "").put("last", "").put("sessions", JSONArray())).also { cachedIndex = it }

    private fun saveIndex(next: JSONObject) {
        put(index, next)
        cachedIndex = next
        indexChanged?.invoke()
    }

    private fun sessionFile(id: String): File {
        require(id.matches(Regex("phone-[0-9a-f-]{36}")))
        return File(root, "$id.bin")
    }

    private fun session(id: String): JSONObject {
        cachedSession?.let { if (it.getString("id") == id) return it }
        val record = read(sessionFile(id))
        check(record.getString("id") == id)
        // A killed process cannot safely repeat a provider request or a phone gesture.
        if (record.has("pending")) {
            val lost = pendingIds(record).filterNot(openRequests::contains)
            for (request in lost)
                finishRows(record, request, "interrupted", "应用已重新启动。请先确认上次任务的结果。")
            if (lost.isNotEmpty()) put(sessionFile(id), record)
        }
        cachedSession = record
        return record
    }

    private fun save(record: JSONObject) {
        put(sessionFile(record.getString("id")), record)
        cachedSession = record
    }

    private fun summary(record: JSONObject) = JSONObject().apply {
        put("workspace", record.optString("workspace"))
        put("skills", record.optJSONArray("skills") ?: JSONArray())
        put("mcp", record.optString("mcp"))
        for (key in listOf("id","role","worker","name","title","model","provider","created","updated"))
            put(key, record.get(key))
        put("permissions", PhoneAgentPermissions.read(record))
        val rows = record.getJSONArray("messages")
        val last = rows.optJSONObject(rows.length() - 1)
        val busy = record.has("pending")
        put("busy", busy)
        put("status", if (busy) "generating" else last?.optString("status", "idle") ?: "idle")
        val latest = if (busy) (rows.length() - 2 downTo 0 step 2).asSequence()
            .map(rows::getJSONObject).firstOrNull { it.optString("status") == "pending" } else last
        put("preview", latest?.optString("text").orEmpty().trim().take(160))
    }

    private fun promote(record: JSONObject, activate: Boolean, keepDirect: Boolean = false) {
        val current = catalog()
        val id = record.getString("id")
        val list = JSONArray().put(summary(record))
        val old = current.getJSONArray("sessions")
        for (i in 0 until old.length()) if (old.getJSONObject(i).getString("id") != id) list.put(old.getJSONObject(i))
        val next = directory()
        if (activate && !keepDirect) next.put("direct", false)
        saveIndex(next.put("active", if (activate) id else current.getString("active"))
            .put("last", if (activate) id else current.getString("last")).put("sessions", list))
    }

    @Synchronized fun directory(): JSONObject = JSONObject(catalog().toString()).also { result ->
        val rows = result.getJSONArray("sessions")
        for (i in 0 until rows.length()) {
            val item = rows.getJSONObject(i)
            if (!item.has("permissions")) item.put("permissions", PhoneAgentPermissions.resolve(null))
        }
    }
    @Synchronized fun activityDirectory(): JSONObject {
        val rows = directory().getJSONArray("sessions")
        var recovered = false
        for (i in 0 until rows.length()) {
            val item = rows.getJSONObject(i)
            if (!item.has("status") || item.optBoolean("busy") && openRequests.isEmpty()) {
                val record = session(item.getString("id"))
                rows.put(i, summary(record))
                recovered = true
            }
        }
        if (recovered) saveIndex(directory().put("sessions", rows))
        return JSONObject().put("sessions", rows)
    }

    @Synchronized fun setDirect(enabled: Boolean, config: JSONObject? = null): JSONObject {
        check(!busy()) { "PHONE_AGENT_BUSY" }
        val next = directory().put("direct", enabled)
        if (config != null) next.put("duplex", config)
        saveIndex(next)
        return JSONObject().put("active", active()).put("direct", enabled)
    }

    @Synchronized fun voiceOptions(): JSONObject {
        val source = catalog()
        return JSONObject().put("active", source.getString("active"))
            .put("direct", source.optBoolean("direct"))
            .put("duplex", source.optJSONObject("duplex")?.let { JSONObject(it.toString()) })
    }

    @Synchronized fun roleInstructions(id: String, role: String): String {
        val record = selected(id)
        check(record.getString("role") == role) { "ASSISTANT_CONTEXT_CHANGED" }
        return record.getString("instructions")
    }

    @Synchronized fun active(): String = catalog().getString("active")
    @Synchronized fun busy() = openRequests.isNotEmpty()
    @Synchronized fun existing(worker: String, role: String): String? {
        // Unbound conversations are identified only by their session ID.
        if (role.isEmpty()) return null
        val rows = catalog().getJSONArray("sessions")
        for (i in 0 until rows.length()) {
            val item = rows.getJSONObject(i)
            if (item.getString("role") == role && item.getString("worker") == worker) return item.getString("id")
        }
        return null
    }

    @Synchronized fun select(id: String, keepDirect: Boolean = false): String {
        check(!busy()) { "PHONE_AGENT_BUSY" }
        check(!keepDirect || catalog().optBoolean("direct")) { "ASSISTANT_CONTEXT_CHANGED" }
        if (id.isEmpty()) saveIndex(directory().put("active", "").put("direct", keepDirect))
        else promote(session(id), true, keepDirect)
        return id
    }

    @Synchronized fun create(worker: String, role: String, name: String, instructions: String,
                             audio: JSONObject, model: JSONObject, force: Boolean, request: String,
                             permissions: JSONObject? = null, workspace: String = "",
                             skills: JSONArray = JSONArray(), mcp: String = ""): String {
        check(!busy()) { "PHONE_AGENT_BUSY" }
        if (!force) existing(worker, role)?.let { return select(it) }
        if (role.isEmpty()) require(worker.isEmpty() && instructions.isEmpty() && audio.length() == 0)
        else require(role.isNotBlank() && instructions.isNotBlank() && instructions.length <= 256 * 1024)
        require(model.getBoolean("available"))
        val access = PhoneAgentPermissions.resolve(permissions)
        val id = "phone-" + UUID.fromString(request)
        if (sessionFile(id).exists()) {
            val old = session(id)
            check(old.getString("worker") == worker && old.getString("role") == role &&
                old.optString("workspace") == workspace && old.optString("mcp") == mcp &&
                (old.optJSONArray("skills") ?: JSONArray()).toString() == skills.toString() &&
                old.getString("model") == model.getString("id")) { "PHONE_AGENT_CONFLICT" }
            if (permissions != null) {
                val saved = PhoneAgentPermissions.read(old)
                check(access.keys().asSequence().all { access.get(it) == saved.get(it) }) { "PHONE_AGENT_CONFLICT" }
            }
            return select(id)
        }
        val now = System.currentTimeMillis()
        val record = JSONObject().put("id", id).put("role", role).put("worker", worker)
            .put("workspace", workspace).put("skills", JSONArray(skills.toString())).put("mcp", mcp)
            .put("permissions", access)
            .put("name", name).put("instructions", instructions).put("title", "新会话")
            .put("audio", audio).put("model", model.getString("id")).put("provider", modelLabel(model))
            .put("created", now).put("updated", now).put("messages", JSONArray())
        save(record)
        promote(record, true)
        return id
    }

    private fun modelLabel(model: JSONObject) = model.getString("service") + " · " + model.getString("name")

    /** Commit all task options together so a rejected change cannot leave partial access. */
    @Synchronized fun configure(id: String, model: JSONObject, workspace: String, skills: JSONArray,
                                mcp: String, permissions: JSONObject) {
        check(!busy()) { "PHONE_AGENT_BUSY" }
        require(model.getBoolean("available"))
        val record = JSONObject(selected(id).toString())
        record.put("model", model.getString("id")).put("provider", modelLabel(model))
            .put("workspace", workspace).put("skills", JSONArray(skills.toString())).put("mcp", mcp)
            .put("permissions", PhoneAgentPermissions.resolve(permissions, PhoneAgentPermissions.read(record)))
        save(record)
        promote(record, true)
    }

    @Synchronized fun changePermissions(id: String, permissions: JSONObject) {
        check(!busy()) { "PHONE_AGENT_BUSY" }
        val record = JSONObject(selected(id).toString())
        record.put("permissions", PhoneAgentPermissions.resolve(permissions, PhoneAgentPermissions.read(record)))
        save(record)
        promote(record, false)
    }

    @Synchronized fun toolDenial(id: String, name: String): String? =
        PhoneAgentPermissions.denial(PhoneAgentPermissions.read(session(id)), name)

    @Synchronized fun changeModel(id: String, model: JSONObject) {
        check(!busy()) { "PHONE_AGENT_BUSY" }
        check(model.getBoolean("available"))
        val record = JSONObject(selected(id).toString()).put("model", model.getString("id")).put("provider", modelLabel(model))
        save(record)
        promote(record, true)
    }

    private fun selected(id: String): JSONObject {
        check(id.isNotBlank() && active() == id) { "ASSISTANT_CONTEXT_CHANGED" }
        return session(id)
    }

    @Synchronized fun profile(id: String): JSONObject {
        val record = selected(id)
        return summary(record).put("audio", record.getJSONObject("audio")).put("busy", record.has("pending"))
    }

    @Synchronized fun messages(id: String, before: String = ""): JSONObject {
        val record = selected(id)
        val rows = record.getJSONArray("messages")
        val end = if (before.isEmpty()) rows.length() else
            (0 until rows.length()).firstOrNull { rows.getJSONObject(it).getString("id") == before }
                ?: error("ASSISTANT_CONTEXT_CHANGED")
        val start = (end - 40).coerceAtLeast(0)
        val page = JSONArray()
        for (i in start until end) page.put(rows.getJSONObject(i))
        val activity = JSONObject().put("status", if (record.has("pending")) "thinking" else "idle")
        return JSONObject().put("sessionId", id).put("hasMore", start > 0).put("messages", page).put("activity", activity)
    }

    class Turn(val id: String, val request: String, val model: String, val instructions: String, val text: String, val source: String)

    @Synchronized fun start(id: String, request: String, text: String, call: Boolean = false): Turn? {
        require(request.matches(Regex("[a-zA-Z0-9_-]{1,96}")) && text.isNotBlank() && text.length <= 16_000)
        val original = selected(id)
        val rows = original.getJSONArray("messages")
        for (i in rows.length()-1 downTo 0) {
            val row = rows.getJSONObject(i)
            if (row.getString("id") == request) {
                check(row.getString("role") == "user" && row.getString("text") == text &&
                    row.optString("source") == (if (call) "call" else "")) { "PHONE_AGENT_CONFLICT" }
                return null
            }
        }
        check(call || (!busy() && !original.has("pending"))) { "PHONE_AGENT_BUSY" }
        return append(JSONObject(original.toString()), request, text, if (call) "call" else "")
    }

    // A queued message can use the preceding task's answer once that task finishes.
    @Synchronized fun history(turn: Turn): JSONArray {
        val rows = selected(turn.id).getJSONArray("messages")
        val end = (rows.length() - 2 downTo 0 step 2).first { rows.getJSONObject(it).getString("id") == turn.request }
        val history = JSONArray()
        var characters = 0
        var first = end
        while (first >= 2 && end - first < 32) {
            val pair = rows.getJSONObject(first-1).getString("text").length + rows.getJSONObject(first-2).getString("text").length
            if (characters + pair > 24_000) break
            characters += pair
            first -= 2
        }
        for (i in first until end) {
            val row = rows.getJSONObject(i)
            if (row.optString("status") == "completed") history.put(JSONObject()
                .put("role", row.getString("role")).put("text", row.getString("text")).put("source", row.opt("source")))
        }
        return history
    }

    /** Save the voice reply and the new task input together, always in the originating thread. */
    @Synchronized fun sendToTask(call: Turn, text: String): Turn {
        require(call.source == "call" && text.isNotBlank() && text.length <= 12_000)
        val record = JSONObject(selected(call.id).toString())
        val request = "call-" + UUID.nameUUIDFromBytes(call.request.toByteArray())
        val rows = record.getJSONArray("messages")
        check((0 until rows.length()).none { rows.getJSONObject(it).getString("id") == request }) { "PHONE_AGENT_CONFLICT" }
        finishRows(record, call.request, "completed", "已发给当前会话，手机 Agent 会接着处理。")
        val task = append(record, request, text, "callAgent")
        openRequests.remove(call.request)
        return task
    }

    private fun append(record: JSONObject, request: String, text: String, source: String): Turn {
        val id = record.getString("id")
        if (record.getJSONArray("messages").length() == 0) record.put("title", text.replace(Regex("\\s+"), " ").take(36))
        val now = System.currentTimeMillis()
        val messages = record.getJSONArray("messages")
        messages.put(JSONObject().put("id", request).put("role", "user").put("text", text)
            .put("source", source.ifEmpty { null }).put("status", "pending").put("time", now))
        messages.put(JSONObject().put("id", "reply-$request").put("role", "assistant").put("text", "")
            .put("source", if (source == "call") "callAgent" else "phoneAgent").put("status", "generating"))
        record.put("pending", request).put("updated", now)
        save(record)
        try { promote(record, false) } catch (_: Exception) { /* The session file is authoritative. */ }
        openRequests.add(request)
        return Turn(id, request, record.getString("model"), record.getString("instructions"), text, source)
    }

    private fun pendingIds(record: JSONObject): List<String> {
        val rows = record.getJSONArray("messages")
        return (0 until rows.length() step 2).mapNotNull {
            rows.getJSONObject(it).takeIf { row -> row.optString("status") == "pending" }?.getString("id")
        }
    }

    private fun finishRows(record: JSONObject, request: String, state: String, text: String) {
        val rows = record.getJSONArray("messages")
        val i = (rows.length() - 2 downTo 0 step 2).first {
            val row = rows.getJSONObject(it)
            row.getString("id") == request && row.getString("status") == "pending"
        }
        rows.getJSONObject(i).put("status", state)
        rows.getJSONObject(i + 1).put("text", text).put("status", state).put("time", System.currentTimeMillis())
        record.put("updated", System.currentTimeMillis())
        record.put("pending", pendingIds(record).lastOrNull())
    }

    @Synchronized fun finish(turn: Turn, state: String, text: String) {
        try {
            val record = JSONObject(session(turn.id).toString())
            finishRows(record, turn.request, state, text)
            save(record)
            runCatching { promote(record, false) }
        } catch (failure: Exception) {
            cachedSession = null
            throw failure
        } finally {
            openRequests.remove(turn.request)
        }
    }

    private fun document(name: String): File {
        require(name.matches(Regex("[\\p{L}\\p{N}_ -][\\p{L}\\p{N}_. -]{0,90}\\.(txt|md|json|csv)")))
        val file = File(workspace, name)
        require(!Files.isSymbolicLink(workspace.toPath()) && !Files.isSymbolicLink(file.toPath()) &&
            file.canonicalFile.parentFile == workspace.canonicalFile)
        return file
    }

    @Synchronized fun documents(): JSONArray {
        val list = JSONArray()
        workspace.listFiles()?.filter { Files.isRegularFile(it.toPath(), LinkOption.NOFOLLOW_LINKS) && !it.name.endsWith(".tmp") }
            ?.sortedByDescending { it.lastModified() }?.forEach {
                list.put(JSONObject().put("name", it.name).put("bytes", it.length()).put("updated", it.lastModified()))
            }
        return list
    }

    @Synchronized fun readDocument(name: String): String {
        val file = document(name)
        require(file.isFile && file.length() <= 128 * 1024)
        return file.readText()
    }

    @Synchronized fun writeDocument(name: String, text: String, replace: Boolean) {
        val file = document(name)
        require(text.isNotBlank() && text.toByteArray().size <= 128 * 1024)
        check(!file.exists() || replace) { "PHONE_AGENT_FILE_EXISTS" }
        atomicWrite(file, text.toByteArray())
    }
}
