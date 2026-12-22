package com.rabi.link.agent

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import com.rabi.link.agent.PhoneAgentWorkspaceFiles.Entry
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.security.MessageDigest

/** Resolve an opaque session directory against the signed-in account's system picker grants. Call on IO. */
internal class PhoneAgentWorkspace(context: Context, private val store: PhoneAgentStore) {
    private val resolver = context.applicationContext.contentResolver
    private val preferences = context.getSharedPreferences(
        "phone-agent-trees-" + requireNotNull(store.workspace.parentFile).name, Context.MODE_PRIVATE
    )

    /** Only pass the tree URI and flags from ACTION_OPEN_DOCUMENT_TREE, never a WebView-supplied URI. */
    fun grant(uri: Uri, flags: Int): JSONObject = access {
        val take = flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        require(uri.scheme == ContentResolver.SCHEME_CONTENT && DocumentsContract.isTreeUri(uri) &&
            take and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0) { "请选择可读取的目录。" }
        val directory = PhoneAgentDocumentTree(resolver, uri)
        val item = directory.info(directory.root)
        require(item.directory) { "请选择目录。" }
        resolver.takePersistableUriPermission(uri, take)
        val grant = resolver.persistedUriPermissions.firstOrNull { it.uri == uri && it.isReadPermission }
        require(grant != null) { "未能保存目录权限，请重新选择目录。" }
        val id = MessageDigest.getInstance("SHA-256").digest(uri.toString().toByteArray())
            .joinToString("") { "%02x".format(it) }
        val saved = JSONObject().put("uri", uri.toString()).put("name", item.name)
        require(preferences.edit().putString(id, saved.toString()).commit()) { "未能保存工作目录。" }
        option(id, item.name, grant.isWritePermission)
    }

    private fun option(id: String, name: String, writable: Boolean) =
        JSONObject().put("id", id).put("name", name).put("writable", writable)

    fun directories(): JSONArray = access {
        val grants = resolver.persistedUriPermissions.filter { it.isReadPermission }.associateBy { it.uri.toString() }
        JSONArray().apply {
            for ((id, value) in preferences.all) {
                val saved = runCatching { JSONObject(value as String) }.getOrNull() ?: continue
                val grant = grants[saved.optString("uri")] ?: continue
                put(option(id, saved.optString("name"), grant.isWritePermission))
            }
        }
    }

    private fun files(workspace: String, write: Boolean = false): PhoneAgentWorkspaceFiles {
        if (workspace.isEmpty()) return PhoneAgentWorkspaceFiles(PhoneAgentPrivateSkills(store.workspace))
        val record = preferences.getString(workspace, null)
        val grant = record?.let { JSONObject(it).getString("uri") }?.let { uri ->
            resolver.persistedUriPermissions.firstOrNull { it.uri.toString() == uri && it.isReadPermission }
        }
        require(grant != null) { "工作目录权限已失效，请重新选择目录。" }
        require(!write || grant.isWritePermission) { "工作目录只允许读取，请重新授权写入。" }
        return PhoneAgentWorkspaceFiles(PhoneAgentDocumentTree(resolver, grant.uri))
    }

    fun documents(workspace: String): JSONArray = access {
        if (workspace.isEmpty()) store.documents() else files(workspace).documents()
    }

    fun readDocument(workspace: String, name: String): String = access {
        if (workspace.isEmpty()) store.readDocument(name) else files(workspace).readDocument(name)
    }

    fun writeDocument(workspace: String, name: String, text: String, replace: Boolean) = access {
        if (workspace.isEmpty()) store.writeDocument(name, text, replace)
        else files(workspace, true).writeDocument(name, text, replace)
    }

    fun skills(workspace: String): JSONArray = access { files(workspace).skills() }

    fun skill(workspace: String, id: String): String = access { files(workspace).skill(id) }

    fun saveSkill(workspace: String, name: String, text: String): JSONObject = access {
        files(workspace, true).saveSkill(name.trim(), text)
    }

    /** Import the user-selected document immediately, without keeping a grant to its source. */
    fun importSkill(workspace: String, name: String, uri: Uri): JSONObject = access {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT) { "请选择 Skill 文本文件。" }
        val input = requireNotNull(resolver.openInputStream(uri)) { "无法打开 Skill 文件。" }
        saveSkill(workspace, name, input.use { PhoneAgentWorkspaceFiles.readText(it) })
    }

    private inline fun <T> access(action: () -> T): T = try {
        action()
    } catch (_: SecurityException) {
        throw IllegalArgumentException("目录权限已失效，请重新选择目录。")
    } catch (_: IOException) {
        throw IllegalArgumentException("无法读写工作目录，请检查文件和目录权限。")
    }
}

/** Traverse only IDs returned under this tree. No raw path concatenation or provider-wide URI access. */
private class PhoneAgentDocumentTree(private val resolver: ContentResolver, private val tree: Uri) :
    PhoneAgentWorkspaceFiles.Tree {
    override val root: String = DocumentsContract.getTreeDocumentId(tree)
    private val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME,
        Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)

    private fun document(id: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    private fun query(uri: Uri): List<Entry> {
        val result = mutableListOf<Entry>()
        requireNotNull(resolver.query(uri, columns, null, null, null)) { "无法读取工作目录。" }.use { cursor ->
            require(!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING)) { "工作目录正在加载，请稍后重试。" }
            require(cursor.extras.getString(DocumentsContract.EXTRA_ERROR).isNullOrBlank()) { "工作目录未能完整加载，请刷新。" }
            while (cursor.moveToNext()) {
                val id = cursor.getString(0) ?: continue
                val name = cursor.getString(1) ?: continue
                result.add(Entry(id, name, cursor.getString(2) == Document.MIME_TYPE_DIR,
                    if (cursor.isNull(3)) 0 else cursor.getLong(3), if (cursor.isNull(4)) 0 else cursor.getLong(4)))
            }
        }
        return result
    }

    fun info(id: String) = requireNotNull(query(document(id)).singleOrNull { it.id == id }) { "目录或文件已变更，请刷新。" }

    override fun children(parent: String) = query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent))

    override fun create(parent: String, name: String, directory: Boolean): String {
        val mime = if (directory) Document.MIME_TYPE_DIR else when (name.substringAfterLast('.').lowercase()) {
            "md" -> "text/markdown"
            "csv" -> "text/csv"
            "json" -> "application/json"
            else -> "text/plain"
        }
        val uri = requireNotNull(DocumentsContract.createDocument(resolver, document(parent), mime, name)) {
            "无法创建文件或目录。"
        }
        val id = DocumentsContract.getDocumentId(uri)
        val created = info(id)
        require(created.name == name && created.directory == directory) { "系统返回的文件名有变，请刷新工作目录。" }
        return id
    }

    override fun read(id: String) = requireNotNull(resolver.openInputStream(document(id))) { "无法打开文件。" }
        .use { PhoneAgentWorkspaceFiles.readText(it) }

    override fun write(id: String, text: String) {
        fun writeText(value: String) {
            requireNotNull(resolver.openOutputStream(document(id), "wt")) { "无法写入文件。" }
                .use { it.write(value.toByteArray()) }
            require(read(id) == value) { "未能确认文件内容，请检查工作目录。" }
        }
        val original = read(id)
        try {
            writeText(text)
        } catch (failure: Exception) {
            // Restore a truncated document only if no other writer has supplied different content.
            val current = runCatching { read(id) }.getOrNull()
            if (current != null && current != original && current != text && text.startsWith(current))
                writeText(original)
            throw failure
        }
    }
}
