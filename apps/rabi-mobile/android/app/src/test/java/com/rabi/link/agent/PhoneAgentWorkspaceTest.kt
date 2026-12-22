package com.rabi.link.agent

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

class PhoneAgentWorkspaceTest {
    @get:Rule val folder = TemporaryFolder()
    private val workspace get() = File(folder.root, "workspace")
    private val files get() = PhoneAgentWorkspaceFiles(PhoneAgentPrivateSkills(workspace))

    @Test fun skillsResolveByExactProjectPathAndNeverReplaceAnotherBundle() {
        val body = "---\nname: first\n---\n先核对原文。"
        assertEquals(0, files.skills().length())
        val saved = files.saveSkill("校对", body)
        val id = saved.getString("id")
        assertEquals("skills/校对/SKILL.md", id)
        assertEquals(body, files.skill(id))
        assertThrows(IllegalArgumentException::class.java) { files.saveSkill("校对", "更改") }
        assertEquals(body, files.skill(id))
        val roots = listOf(".agents/skills/校对", ".codex/skills/校对")
        for (dir in roots) {
            val entry = File(workspace, "$dir/SKILL.md")
            entry.parentFile!!.mkdirs()
            entry.writeText(dir)
            assertEquals(dir, files.skill("$dir/SKILL.md"))
        }
        File(workspace, "SKILL.md").writeText("当前目录")
        File(workspace, "skills/empty").mkdirs()
        File(workspace, "skills/wrong/SKILL.md").mkdirs()
        val rows = files.skills()
        assertEquals(setOf(id, "SKILL.md", ".agents/skills/校对/SKILL.md", ".codex/skills/校对/SKILL.md"),
            (0 until rows.length()).map { rows.getJSONObject(it).getString("id") }.toSet())
        assertEquals(4, (0 until rows.length()).map { rows.getJSONObject(it).getString("name") }.toSet().size)
        assertEquals("当前目录", files.skill("SKILL.md"))
        File(workspace, id).writeText("新版本")
        assertEquals("新版本", files.skill(id))
    }

    @Test fun missingSkillAndRevokedSubfolderDoNotInvalidateNeighborOrRetargetAnotherRoot() {
        val id = files.saveSkill("first", "工作区 A").getString("id")
        val second = PhoneAgentWorkspaceFiles(PhoneAgentPrivateSkills(folder.newFolder("second")))
        assertThrows(IllegalArgumentException::class.java) { second.skill(id) }
        second.saveSkill("first", "工作区 B")
        assertEquals("工作区 A", files.skill(id))
        assertEquals("工作区 B", second.skill(id))
        val disk = PhoneAgentPrivateSkills(workspace)
        val denied = PhoneAgentWorkspaceFiles(object : PhoneAgentWorkspaceFiles.Tree by disk {
            override fun children(parent: String): List<PhoneAgentWorkspaceFiles.Entry> {
                if (File(parent).name == "first") throw SecurityException()
                return disk.children(parent)
            }
        })
        assertThrows(SecurityException::class.java) { denied.skills() }
        files.saveSkill("second", "可读取")
        val options = denied.skills()
        assertEquals(1, options.length())
        assertEquals("可读取", denied.skill(options.getJSONObject(0).getString("id")))
    }

    @Test fun rejectsParentReferencesInvalidTextAndSkillLinks() {
        for (name in listOf("", ".", "..", "../file", "sub/dir", "sub\\dir", "a\u0000b")) {
            assertThrows(IllegalArgumentException::class.java) { files.saveSkill(name, "说明") }
            assertThrows(IllegalArgumentException::class.java) { files.skill("skills/$name/SKILL.md") }
        }
        for (id in listOf("../SKILL.md", "content://another", "skills/demo/other.txt", "other/name/SKILL.md"))
            assertThrows(IllegalArgumentException::class.java) { files.skill(id) }
        assertThrows(IllegalArgumentException::class.java) { files.saveSkill("empty", " ") }
        assertThrows(IllegalArgumentException::class.java) { files.saveSkill("huge", "中".repeat(50_000)) }
        val outside = folder.newFolder("elsewhere")
        val target = File(outside, "SKILL.md").apply { writeText("outside") }
        val link = File(workspace, "skills")
        workspace.mkdirs()
        if (runCatching { Files.createSymbolicLink(link.toPath(), outside.toPath()) }.isSuccess) {
            assertEquals(0, files.skills().length())
            assertThrows(IllegalArgumentException::class.java) { files.saveSkill("new", "write") }
            assertFalse(File(outside, "new").exists())
            assertEquals("outside", target.readText())
        }
    }

    @Test fun unknownStreamSizeIsBoundedAndUtf8IsRequired() {
        fun text(raw: ByteArray) = raw.inputStream().use { PhoneAgentWorkspaceFiles.readText(it) }
        assertEquals(128 * 1024, text(ByteArray(128 * 1024) { 65 }).length)
        assertThrows(IllegalArgumentException::class.java) { text(ByteArray(128 * 1024 + 1)) }
        assertThrows(IllegalArgumentException::class.java) { text(byteArrayOf(0xc3.toByte())) }
    }

    @Test fun scopedDocumentOperationsRequireExactNamesAndConfirmedReplacement() {
        workspace.mkdirs()
        files.writeDocument("计划.md", "今天", false)
        assertEquals("今天", files.readDocument("计划.md"))
        assertEquals("计划.md", files.documents().getJSONObject(0).getString("name"))
        val error = assertThrows(IllegalStateException::class.java) { files.writeDocument("计划.md", "明天", false) }
        assertEquals("PHONE_AGENT_FILE_EXISTS", error.message)
        files.writeDocument("计划.md", "新", true)
        assertEquals("新", files.readDocument("计划.md"))
        for (name in listOf("../fake.md", "/secret.txt", "sub/note.csv", ".env", "tools.exe", "C:\\note.md")) {
            assertThrows(IllegalArgumentException::class.java) { files.readDocument(name) }
            assertThrows(IllegalArgumentException::class.java) { files.writeDocument(name, "x", true) }
        }
        val tree = PhoneAgentPrivateSkills(workspace)
        val duplicates = PhoneAgentWorkspaceFiles(object : PhoneAgentWorkspaceFiles.Tree by tree {
            override fun children(parent: String) = tree.children(parent) + tree.children(parent)
        })
        assertThrows(IllegalArgumentException::class.java) { duplicates.writeDocument("计划.md", "修改", true) }
        assertEquals("新", files.readDocument("计划.md"))
    }
}
