package com.rabi.link

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.*
import android.text.util.Linkify
import android.view.Gravity
import android.view.View
import android.widget.*
import com.rabi.link.RabiMobileUi as Ui
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.task.list.items.TaskListItemMarker
import org.commonmark.node.*

/** A selectable text run between each independently scrollable code block or table. */
internal class MobileMarkdownView(context: Context, private val sizeSp: Float, private val color: Int) :
    LinearLayout(context) {
    private var bound: String? = null
    private var summary = false
    private var clipped = false
    private fun dp(value: Int) = Ui.dp(context, value)

    init {
        orientation = VERTICAL
    }

    fun bind(source: String, compact: Boolean = false, truncated: Boolean = false) {
        if (source == bound && compact == summary && truncated == clipped) return
        bound = source
        summary = compact
        clipped = truncated
        removeAllViews()
        if (source.isEmpty()) return
        val root = MobileMarkdown.parse(if (compact) MobileMarkdown.preview(source, 320) else source)
        val run = SpannableStringBuilder()
        fun flush() {
            if (run.isEmpty()) return
            block(label(run))
            run.clear()
            run.clearSpans()
        }
        root?.children()?.forEach { node ->
            when {
                !compact && node is FencedCodeBlock -> {
                    flush()
                    code(node.info.orEmpty().substringBefore(' '), node.literal, clipped && node.next == null)
                }
                !compact && node is IndentedCodeBlock -> {
                    flush()
                    code("", node.literal, clipped && node.next == null)
                }
                !compact && node is TableBlock && node.children().flatMap { it.children() }
                    .flatMap { it.children() }.take(201).count() <= 200 -> {
                    flush()
                    table(node)
                }
                !compact && node is ThematicBreak -> {
                    flush()
                    block(Ui.insetDivider(context, 0, 0), LayoutParams.MATCH_PARENT, dp(1))
                }
                else -> {
                    if (run.isNotEmpty()) {
                        run.append(if (compact) " " else "\n")
                        if (!compact) run.append("\n", RelativeSizeSpan(0.4f), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    }
                    run.render(node)
                }
            }
        }
        flush()
        if (childCount == 0) block(label(source))
    }

    private fun block(view: View, width: Int = -2, height: Int = -2) {
        addView(view, LayoutParams(width, height).apply { if (childCount > 0) topMargin = dp(8) })
    }

    private fun label(value: CharSequence) = TextView(context).apply {
        setTextColor(color)
        setLinkTextColor(Ui.secondary)
        textSize = sizeSp
        breakStrategy = Layout.BREAK_STRATEGY_SIMPLE
        setLineSpacing(0f, 1.15f)
        if (summary) {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        setTextIsSelectable(true)
        text = value
        // Android dispatches taps on existing ClickableSpans in selectable text with this flag.
        // Set it *after* assigning text: only our validated spans should be clickable.
        if (value is Spanned && value.getSpans(0, value.length, ClickableSpan::class.java).isNotEmpty()) {
            autoLinkMask = Linkify.WEB_URLS
        }
    }

    private fun scroll(content: View) = HorizontalScrollView(context).apply {
        isHorizontalScrollBarEnabled = true
        addView(content)
    }

    private fun code(language: String, literal: String, partial: Boolean) {
        val box = LinearLayout(context).apply {
            orientation = VERTICAL
            background = Ui.panel(context, Ui.background, Ui.border, 10)
            addView(LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10), 0, 0, 0)
                addView(Ui.note(context, language.take(30).ifBlank { "代码" }).apply {
                    maxLines = 1
                    ellipsize = TextUtils.TruncateAt.END
                }, LayoutParams(0, -2, 1f))
                addView(Ui.compactAction(context, if (partial) "复制片段" else "复制代码") { copy(context, literal) })
            }, LayoutParams(-1, -2))
            addView(scroll(label(literal.removeSuffix("\n")).apply {
                typeface = Typeface.MONOSPACE
                textSize = sizeSp * 0.92f
                setPadding(dp(10), 0, dp(10), dp(10))
            }))
        }
        block(box, LayoutParams.MATCH_PARENT)
    }

    private fun table(table: TableBlock) {
        val grid = TableLayout(context).apply {
            setBackgroundColor(Ui.border)
            setPadding(dp(1), dp(1), 0, 0)
        }
        for (row in table.children().flatMap { it.children() }) {
            val line = TableRow(context)
            for (cell in row.children().filterIsInstance<TableCell>()) {
                val value = SpannableStringBuilder().apply { render(cell) }
                line.addView(label(value).apply {
                    maxWidth = dp(220)
                    setPadding(dp(10), dp(7), dp(10), dp(7))
                    setBackgroundColor(if (cell.isHeader) Ui.accentSurface else Ui.surface)
                    if (cell.isHeader) setTypeface(typeface, Typeface.BOLD)
                    gravity = when (cell.alignment) {
                        TableCell.Alignment.CENTER -> Gravity.CENTER_HORIZONTAL
                        TableCell.Alignment.RIGHT -> Gravity.END
                        else -> Gravity.START
                    } or Gravity.CENTER_VERTICAL
                }, TableRow.LayoutParams(-2, -1).apply { setMargins(0, 0, dp(1), dp(1)) })
            }
            grid.addView(line)
        }
        block(scroll(grid))
    }

    private fun SpannableStringBuilder.render(node: Node, depth: Int = 0) {
        if (depth > 48) {
            append("…")
            return
        }
        val start = length
        fun span(style: Any) {
            if (length > start) setSpan(style, start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        fun contents(separator: String = "") {
            for (child in node.children()) {
                if (child.previous != null) append(separator)
                render(child, depth + 1)
            }
        }
        val line = if (summary) " " else "\n"
        when (node) {
            is Text -> append(node.literal)
            is HtmlInline -> append(node.literal)
            is HtmlBlock -> append(node.literal.trimEnd('\n'))
            is SoftLineBreak, is HardLineBreak -> append(line)
            is Heading -> {
                contents()
                span(StyleSpan(Typeface.BOLD))
                if (!summary) span(RelativeSizeSpan(when (node.level) { 1 -> 1.3f; 2 -> 1.2f; else -> 1.1f }))
            }
            is StrongEmphasis -> { contents(); span(StyleSpan(Typeface.BOLD)) }
            is Emphasis -> { contents(); span(StyleSpan(Typeface.ITALIC)) }
            is Strikethrough -> { contents(); span(StrikethroughSpan()) }
            is Code, is IndentedCodeBlock, is FencedCodeBlock -> {
                append(when (node) {
                    is Code -> node.literal
                    is IndentedCodeBlock -> node.literal.trimEnd('\n')
                    else -> (node as FencedCodeBlock).literal.trimEnd('\n')
                })
                span(TypefaceSpan("monospace"))
                span(BackgroundColorSpan(Ui.background))
                span(ForegroundColorSpan(Ui.secondary))
            }
            is Link, is Image -> {
                val url = MobileMarkdown.webLink(if (node is Link) node.destination else (node as Image).destination)
                if (node is Image) append(if (node.firstChild != null) "图片 · " else "图片")
                contents()
                if (url != null) {
                    if (length == start) append(url)
                    span(object : ClickableSpan() {
                        override fun onClick(widget: View) {
                            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
                            runCatching { widget.context.startActivity(intent) }.onFailure {
                                Toast.makeText(widget.context, "无法打开链接", Toast.LENGTH_SHORT).show()
                            }
                        }
                    })
                }
            }
            is BlockQuote -> {
                contents(line)
                if (!summary) span(QuoteSpan(Ui.accentBorder, dp(3), dp(9)))
            }
            is ListBlock -> {
                var number = (node as? OrderedList)?.markerStartNumber
                for (item in node.children()) {
                    if (item.previous != null) append(line)
                    val marker = item.firstChild as? TaskListItemMarker
                    append(when {
                        marker != null -> if (marker.isChecked) "☑  " else "☐  "
                        number != null -> "$number.  "
                        else -> "•  "
                    })
                    number = number?.plus(1)
                    render(item, depth + 1)
                }
                if (!summary && node.parent is ListItem) span(LeadingMarginSpan.Standard(dp(16)))
            }
            is TaskListItemMarker -> Unit
            is ListItem -> {
                // The GFM marker is a sibling of the first paragraph, not a separate line.
                for (part in node.children().filterNot { it is TaskListItemMarker }) {
                    if (length > start) append(line)
                    render(part, depth + 1)
                }
            }
            is TableBlock, is org.commonmark.ext.gfm.tables.TableHead,
            is org.commonmark.ext.gfm.tables.TableBody -> contents(line)
            is org.commonmark.ext.gfm.tables.TableRow -> contents("  │  ")
            is ThematicBreak -> append("—")
            else -> contents()
        }
    }

    companion object {
        fun copy(context: Context, text: String) {
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Rabi", text))
            if (android.os.Build.VERSION.SDK_INT < 33) Toast.makeText(context, "已复制", Toast.LENGTH_SHORT).show()
        }
    }
}
