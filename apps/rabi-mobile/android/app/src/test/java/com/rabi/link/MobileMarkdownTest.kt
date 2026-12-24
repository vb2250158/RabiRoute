package com.rabi.link

import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.node.*
import org.junit.Assert.*
import org.junit.Test

class MobileMarkdownTest {
    private fun parse(text: String): List<Node> {
        fun Node.descendants(): List<Node> = listOf(this) + children().flatMap { it.descendants() }
        return requireNotNull(MobileMarkdown.parse(text)).descendants()
    }

    @Test fun nativeChatAndProgressUseGfmWithBreaksAndLiteralCode() {
        val nodes = parse("""
            ## 本轮结果
            **完成**，~~待办~~
            阅读 [文档](https://example.org/help)

            > *引用* 和 `inline()`

            3. 测试
            4. 完成

            - [x] 已运行
            - [ ] 复核

            | 状态 | 比例 |
            | --- | ---: |
            | 通过 | 100% |

            ```kotlin
            val text = "**literal**"
            ```
        """.trimIndent())
        assertEquals(2, nodes.filterIsInstance<Heading>().single().level)
        assertTrue(nodes.any { it is StrongEmphasis } && nodes.any { it is Strikethrough })
        assertTrue(nodes.any { it is SoftLineBreak } && nodes.any { it is TableBlock })
        assertTrue(nodes.any { it is BlockQuote } && nodes.any { it is Emphasis })
        assertEquals("inline()", nodes.filterIsInstance<Code>().single().literal)
        assertEquals("https://example.org/help", nodes.filterIsInstance<Link>().single().destination)
        assertEquals(3, nodes.filterIsInstance<OrderedList>().single().markerStartNumber)
        assertEquals(listOf(true, false), nodes.filterIsInstance<TaskListItemMarker>().map { it.isChecked })
        assertEquals("val text = \"**literal**\"\n", nodes.filterIsInstance<FencedCodeBlock>().single().literal)
    }

    @Test fun onlyAbsoluteWebLinksMayOpen() {
        val url = "https://example.org/a?q=1#b"
        assertEquals(url, MobileMarkdown.webLink(url))
        assertEquals(url, parse("链接 $url").filterIsInstance<Link>().single().destination)
        listOf("https://", "/relative", "file:///tmp/a", "javascript:alert(1)", "data:image/png;base64,AAA",
            "intent://example.org", "http://a\\@b", "https://fake@host", "https://x/a b", "mailto:a@example.org",
            "https://x:88888", "https://x/\n").forEach { assertNull(it, MobileMarkdown.webLink(it)) }
    }

    @Test fun previewPreservesSourceAndCompleteEmoji() {
        val text = "标题\r\n第二行\n第三行"
        assertEquals(text, MobileMarkdown.preview(text))
        assertEquals("标题\r\n第二行", MobileMarkdown.preview(text, lines = 2))
        assertEquals("A", MobileMarkdown.preview("A🙂B", chars = 2))
        assertEquals("A🙂", MobileMarkdown.preview("A🙂B", chars = 3))
    }

    @Test fun roleListKeepsReadableTextWithoutTheMarkdownDestination() {
        assertEquals("本轮结果 已完成 见 说明", MobileMarkdown.inboxText("## 本轮结果\n**已完成** 见 [说明](https://example.org/help)"))
        assertEquals("文件名 a_b.c", MobileMarkdown.inboxText("文件名 `a_b.c`"))
        assertEquals("图示", MobileMarkdown.inboxText("![图示](https://example.org/image.png)"))
        assertEquals("我发了一个表情 [鼓掌]", MobileMarkdown.inboxText("我发了一个表情 [鼓掌]"))
    }

    @Test fun unfinishedFencesRemainReadableAndLargeLogsBypassParsing() {
        val block = parse("```sql\nselect 1").filterIsInstance<FencedCodeBlock>().single()
        assertEquals("select 1\n", block.literal)
        assertNull(MobileMarkdown.parse("a".repeat(65_537)))
    }
}
