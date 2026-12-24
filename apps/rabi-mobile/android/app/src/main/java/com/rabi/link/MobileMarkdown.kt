package com.rabi.link

import org.commonmark.ext.autolink.AutolinkExtension
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.ext.task.list.items.TaskListItemsExtension
import org.commonmark.node.*
import org.commonmark.parser.Parser
import java.net.URI

/** Parse message content only. No HTML renderer, embedded browser or automatic resource requests. */
internal object MobileMarkdown {
    private val parser = Parser.builder().extensions(listOf(
        TablesExtension.create(), StrikethroughExtension.create(),
        TaskListItemsExtension.create(), AutolinkExtension.create(),
    )).build()

    fun parse(source: String): Node? {
        // A full history entry can be several MB of logs. Keep it readable as selectable text.
        if (source.length > 65_536) return null
        return try {
            parser.parse(source)
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: StackOverflowError) {
            // Third-party parser extensions can recurse on deeply nested, untrusted messages.
            null
        }
    }

    fun webLink(destination: String): String? {
        if (!destination.startsWith("https://", true) && !destination.startsWith("http://", true)) return null
        val uri = runCatching { URI(destination) }.getOrNull() ?: return null
        return destination.takeIf { !uri.host.isNullOrEmpty() && uri.rawUserInfo == null && uri.port <= 65535 }
    }

    // Parse before shortening so a link or emphasis delimiter beyond the first line is still paired.
    fun inboxText(source: String): String {
        val prefix = preview(source, 1024, 48)
        if (prefix.none { it in "*_`~#[]<>|\r\n" }) return prefix
        val root = parse(prefix) ?: return prefix
        val text = StringBuilder()
        fun visit(node: Node, depth: Int) {
            if (depth > 48 || text.length > 160) return
            when (node) {
                is Text -> text.append(node.literal)
                is Code -> text.append(node.literal)
                is FencedCodeBlock -> text.append(node.literal)
                is IndentedCodeBlock -> text.append(node.literal)
                is HtmlInline -> text.append(node.literal)
                is HtmlBlock -> text.append(node.literal)
                is HardLineBreak, is SoftLineBreak -> text.append(' ')
                is Image -> if (node.firstChild == null) text.append("[图片]") else node.children().forEach { visit(it, depth + 1) }
                else -> {
                    if (node is Block || node is org.commonmark.ext.gfm.tables.TableCell) text.append(' ')
                    node.children().forEach { visit(it, depth + 1) }
                }
            }
        }
        visit(root, 0)
        return text.toString().trim().replace(Regex("\\s+"), " ").ifEmpty { prefix }
    }

    fun preview(source: String, chars: Int = 1400, lines: Int = 32): String {
        val end = minOf(chars, source.length)
        var remaining = lines
        for (i in 0 until end) {
            if (source[i] == '\n' && --remaining == 0) return source.substring(0, i)
        }
        if (end == source.length) return source
        return source.substring(0, if (end > 0 && source[end - 1].isHighSurrogate()) end - 1 else end)
    }
}

internal fun Node.children(): Sequence<Node> = generateSequence(firstChild) { it.next }
