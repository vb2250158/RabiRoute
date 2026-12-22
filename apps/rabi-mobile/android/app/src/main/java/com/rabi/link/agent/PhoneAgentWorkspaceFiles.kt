package com.rabi.link.agent

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardOpenOption

/** Document IDs come exclusively from the provider. Model input is only a display name. */
internal class PhoneAgentWorkspaceFiles(private val tree: Tree) {
    data class Entry(val id: String, val name: String, val directory: Boolean, val bytes: Long = 0, val updated: Long = 0)

    interface Tree {
        val root: String
        fun children(parent: String): List<Entry>
        fun create(parent: String, name: String, directory: Boolean): String
        fun read(id: String): String
        fun write(id: String, text: String)
    }

    companion object {
        private const val MAX_BYTES = 128 * 1024
        private val fileName = Regex("[\\p{L}\\p{N}_ -][\\p{L}\\p{N}_. -]{0,90}\\.(txt|md|json|csv)", RegexOption.IGNORE_CASE)
        private val roots = listOf("skills", ".agents/skills", ".codex/skills")
        private const val SKILL = "SKILL.md"

        // Providers may omit the size or supply a pipe instead of a seekable file.
        fun readText(input: InputStream): String {
            val bytes = ByteArrayOutputStream()
            val chunk = ByteArray(8192)
            while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                require(bytes.size() + count <= MAX_BYTES) { "文件超过 128 KiB，无法读取。" }
                bytes.write(chunk, 0, count)
            }
            return try {
                bytes.toByteArray().decodeToString(throwOnInvalidSequence = true)
            } catch (_: java.nio.charset.CharacterCodingException) {
                throw IllegalArgumentException("请选择 UTF-8 文本文件。")
            }
        }

        private fun validSkill(name: String) = name.isNotBlank() && name == name.trim() &&
            name != "." && name != ".." && name.none { it == '/' || it == '\\' || it.isISOControl() }
    }

    private fun List<Entry>.named(name: String): Entry? {
        val matches = filter { it.name == name }
        require(matches.size <= 1) { "目录中存在同名文件，请先重命名。" }
        return matches.firstOrNull()
    }

    fun documents() = JSONArray().apply {
        tree.children(tree.root).filter { !it.directory && fileName.matches(it.name) }
            .sortedByDescending { it.updated }.forEach {
                put(JSONObject().put("name", it.name).put("bytes", it.bytes).put("updated", it.updated))
            }
    }

    fun readDocument(name: String): String {
        require(fileName.matches(name)) { "请选择工作目录下的 txt、md、json 或 csv 文件。" }
        val entry = tree.children(tree.root).named(name)
        require(entry != null && !entry.directory) { "文件不存在，请刷新工作目录。" }
        return tree.read(entry.id)
    }

    fun writeDocument(name: String, text: String, replace: Boolean) {
        require(fileName.matches(name)) { "请使用 txt、md、json 或 csv 文件名。" }
        validateText(text)
        val entry = tree.children(tree.root).named(name)
        check(entry == null || replace) { "PHONE_AGENT_FILE_EXISTS" }
        require(entry?.directory != true) { "工作目录里已有同名文件夹。" }
        val id = entry?.id ?: tree.create(tree.root, name, false)
        tree.write(id, text)
    }

    private fun validateText(text: String) {
        require(text.isNotBlank() && text.toByteArray().size <= MAX_BYTES) { "请提供非空文本，最多 128 KiB。" }
    }

    private fun option(id: String, name: String) = JSONObject().put("id", id).put("name", name)

    /** Discover only conventional Skill directories. Never scan a whole selected drive recursively. */
    fun skills(): JSONArray {
        val options = JSONArray()
        var failure: Exception? = null
        val top = tree.children(tree.root)
        if (top.count { it.name == SKILL && !it.directory } == 1) options.put(option(SKILL, SKILL))
        for (path in roots) {
            val folders = try {
                val parent = if ('/' in path) {
                    val shared = top.named(path.substringBefore('/'))?.takeIf { it.directory } ?: continue
                    tree.children(shared.id)
                } else top
                val folder = parent.named("skills")?.takeIf { it.directory } ?: continue
                tree.children(folder.id)
            } catch (error: Exception) {
                failure = error
                continue
            }
            for (folder in folders) {
                if (!folder.directory || !validSkill(folder.name)) continue
                val entry = try { tree.children(folder.id).named(SKILL) } catch (error: Exception) {
                    failure = error
                    continue
                }
                if (entry != null && !entry.directory)
                    options.put(option(path + "/" + folder.name + "/" + SKILL, folder.name))
            }
        }
        // Keep independent bundles available, but never represent a failed scan as an empty directory.
        if (options.length() == 0 && failure != null) throw failure
        val rows = (0 until options.length()).map(options::getJSONObject)
        val repeated = rows.groupingBy { it.getString("name") }.eachCount()
        for (row in rows) {
            val name = row.getString("name")
            if (repeated.getValue(name) > 1) row.put("name", name + " · " + row.getString("id").substringBeforeLast("/"))
        }
        return options
    }

    fun skill(id: String): String {
        val parts = id.split('/')
        require(id == SKILL || (parts.size in 3..4 && parts.last() == SKILL &&
            parts.dropLast(2).joinToString("/") in roots && validSkill(parts[parts.lastIndex - 1]))) {
            "请选择工作目录中的 Skill。"
        }
        var parent = tree.root
        for ((index, part) in parts.withIndex()) {
            val entry = tree.children(parent).named(part)
            require(entry != null && entry.directory == (index < parts.lastIndex)) { "找不到这个 Skill，请重新选择。" }
            parent = entry.id
        }
        return tree.read(parent).also { require(it.isNotBlank()) { "Skill 内容为空。" } }
    }

    fun saveSkill(name: String, text: String): JSONObject {
        require(validSkill(name)) { "请输入不含路径分隔符的 Skill 名称。" }
        validateText(text)
        fun folder(parent: String, child: String): String {
            val entry = tree.children(parent).named(child)
            require(entry?.directory != false) { "已有同名文件，请换一个名称。" }
            return entry?.id ?: tree.create(parent, child, true)
        }
        val dir = folder(folder(tree.root, "skills"), name)
        require(tree.children(dir).named(SKILL) == null) { "已有同名 Skill，请换一个名称。" }
        tree.write(tree.create(dir, SKILL, false), text)
        return option("skills/$name/$SKILL", name)
    }
}

/** Private workspace ordinary files stay with PhoneAgentStore. Only Skill bundles use this tree. */
internal class PhoneAgentPrivateSkills(directory: File) : PhoneAgentWorkspaceFiles.Tree {
    override val root = directory.absolutePath

    override fun children(parent: String): List<PhoneAgentWorkspaceFiles.Entry> {
        val folder = File(parent)
        require(!Files.isSymbolicLink(folder.toPath()))
        if (!folder.exists() && parent == root) return emptyList()
        return requireNotNull(folder.listFiles()) { "无法读取工作目录。" }.mapNotNull { file ->
            val path = file.toPath()
            val dir = Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)
            if (!dir && !Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) null
            else PhoneAgentWorkspaceFiles.Entry(file.absolutePath, file.name, dir)
        }
    }

    override fun create(parent: String, name: String, directory: Boolean): String {
        val folder = File(parent)
        require(!Files.isSymbolicLink(folder.toPath()) && (folder.isDirectory || parent == root && folder.mkdirs()))
        val file = File(folder, name)
        require(file.canonicalFile.parentFile == folder.canonicalFile &&
            (if (directory) file.mkdir() else file.createNewFile())) { "无法创建 Skill，请检查名称。" }
        return file.absolutePath
    }

    override fun read(id: String) = Files.newInputStream(File(id).toPath(), LinkOption.NOFOLLOW_LINKS)
        .use { PhoneAgentWorkspaceFiles.readText(it) }

    override fun write(id: String, text: String) {
        Files.newOutputStream(File(id).toPath(), StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING,
            LinkOption.NOFOLLOW_LINKS).use { it.write(text.toByteArray()) }
    }
}
