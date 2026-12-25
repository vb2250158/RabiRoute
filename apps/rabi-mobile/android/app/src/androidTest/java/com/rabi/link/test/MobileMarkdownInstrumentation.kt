package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.text.Spanned
import android.text.style.ClickableSpan
import android.text.style.QuoteSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.TableLayout
import android.widget.TextView
import com.rabi.link.MobileMarkdownView
import com.rabi.link.MobileThreadHistory.Message
import com.rabi.link.MobileThreadHistory.Image
import com.rabi.link.MobileSessionImages
import com.rabi.link.MobileThreadView
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi as Ui
import java.io.File

/** Offline fixture. Theme changes are restricted to the isolated test app. */
class MobileMarkdownInstrumentation : Instrumentation() {
    private var writePreview = false
    private var sampleScreens = false
    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        writePreview = arguments.getString("preview") == "true"
        sampleScreens = arguments.getString("screens") == "true"
        start()
    }

    private fun views(view: View): List<View> = listOf(view) +
        if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()

    override fun onStart() {
        val answer = Bundle()
        var failure: Throwable? = null
        runOnMainSync {
            runCatching {
                if (targetContext.packageName == "com.rabi.link.assistantacceptance") {
                    val old = RabiMobileTheme.preference(targetContext)
                    try {
                        for (theme in listOf("light", "dark")) {
                            check(RabiMobileTheme.save(targetContext, theme))
                            verify()
                        }
                    } finally {
                        RabiMobileTheme.save(targetContext, old)
                    }
                } else verify()
            }.onFailure { failure = it }
        }
        if (failure == null) runCatching { verifyImages() }.onFailure { failure = it }
        if (failure != null) answer.putString("error", failure!!.stackTraceToString().take(1400))
        finish(if (failure == null) Activity.RESULT_OK else Activity.RESULT_CANCELED, answer)
    }

    private fun verifyImages() {
        val ctx = ContextThemeWrapper(targetContext, RabiMobileTheme.style())
        lateinit var chat: MobileThreadView
        fun layout() {
            chat.measure(View.MeasureSpec.makeMeasureSpec(Ui.dp(ctx, 390), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(Ui.dp(ctx, 610), View.MeasureSpec.EXACTLY))
            chat.layout(0, 0, chat.measuredWidth, chat.measuredHeight)
        }
        val colors = listOf(Ui.secondary, Ui.accentSurface, Ui.muted, Ui.inputSurface)
        val files = colors.mapIndexed { index, color ->
            if (sampleScreens) return@mapIndexed File(targetContext.cacheDir, "rr-preview-screen-$index.png").readBytes()
            val bitmap = Bitmap.createBitmap(480, 288, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            canvas.drawColor(color)
            val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                this.color = if (index % 2 == 0) Ui.surface else Ui.secondary
                textSize = 96f
                textAlign = android.graphics.Paint.Align.CENTER
            }
            canvas.drawText("0${index + 1}", 240f, 178f, paint)
            java.io.ByteArrayOutputStream().use { out ->
                check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
                bitmap.recycle()
                out.toByteArray()
            }
        }
        runOnMainSync {
            chat = MobileThreadView(ctx, "会话图片预览", "Codex", {}, {}, {}, {}, {}, {}, {}, true, {}, true) {
                files[it.toInt()]
            }
            chat.messages(listOf(
                Message("a", "user", "看看这张截图。", images = listOf(Image("0", ""))),
                Message("b", "progress", "", images = (1..3).map { Image(it.toString(), "") }),
                Message("c", "assistant", "已查看这三张截图。")
            ), false)
            layout()
        }
        repeat(60) {
            waitForIdleSync()
            var ready = false
            runOnMainSync {
                val pictures = views(chat).filterIsInstance<MobileSessionImages>()
                ready = pictures.flatMap(::views).filterIsInstance<ImageView>().count { it.drawable != null } == 4
                if (ready) {
                    layout()
                    val bitmap = Bitmap.createBitmap(chat.width, chat.height, Bitmap.Config.ARGB_8888)
                    chat.draw(Canvas(bitmap))
                    val thumbs = views(chat).filterIsInstance<MobileSessionImages>()
                        .flatMap(::views).filterIsInstance<ImageView>()
                    check(thumbs.size == 4)
                    check(thumbs.drop(1).map { it.height }.distinct().size == 1)
                    thumbs.forEachIndexed { index, thumb ->
                        val bounds = android.graphics.Rect(0, 0, thumb.width, thumb.height)
                        chat.offsetDescendantRectToMyCoords(thumb, bounds)
                        check(bounds.left >= 0 && bounds.right <= chat.width)
                        if (!sampleScreens) {
                            check(kotlin.math.abs(thumb.width - thumb.height * (5f / 3)) < 3)
                            val edge = Ui.dp(ctx, 3)
                            check(bitmap.getPixel(bounds.centerX(), bounds.top + edge) == colors[index])
                            check(bitmap.getPixel(bounds.centerX(), bounds.bottom - edge) == colors[index])
                            check(bitmap.getPixel(bounds.left + 1, bounds.top + 1) != colors[index])
                        }
                    }
                    if (writePreview) File(ctx.cacheDir, "rabi-md-preview-images.png").outputStream().use { out ->
                        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
                    }
                    if (writePreview) {
                        val preview = Bitmap.createBitmap(429, 671, Bitmap.Config.ARGB_8888)
                        val canvas = Canvas(preview)
                        canvas.scale(preview.width.toFloat() / chat.width, preview.height.toFloat() / chat.height)
                        chat.draw(canvas)
                        File(ctx.cacheDir, "rabi-md-preview-compact.png").outputStream().use { out ->
                            check(preview.compress(Bitmap.CompressFormat.PNG, 100, out))
                        }
                        preview.recycle()
                    }
                    bitmap.recycle()
                }
            }
            if (ready) return
            Thread.sleep(50)
        }
        error("Expected four image thumbnails")
    }

    private fun verify() {
        val ctx = ContextThemeWrapper(targetContext, RabiMobileTheme.style())
        fun dp(n: Int) = Ui.dp(ctx, n)
        val body = MobileMarkdownView(ctx, 16f, Ui.text).apply {
            setPadding(dp(12), dp(9), dp(12), dp(9))
            setBackgroundColor(Ui.surface)
        }
        fun capture(view: View, name: String) {
            if (!writePreview) return
            val image = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
            view.draw(Canvas(image))
            val theme = if (RabiMobileTheme.isDark()) "dark" else "light"
            File(ctx.cacheDir, "rabi-md-preview-$name-$theme.png").outputStream().use {
                check(image.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
            image.recycle()
        }
        val sample = """
            ## 手机端回归
            **消息已送达**，可查看 [操作指南](https://example.org/help)。
            > 进展与最终回复分开显示

            - [x] 核对 `回执`
            - [ ] 复查 ~~旧版~~ *新版*

            | 项目 | 结果 | 备注 |
            | --- | :---: | --- |
            | 历史记录 | **正常** | 能够继续加载更早的消息 |
            | 发送 | 通过 | 相同编号只收到一次 |

            ```kotlin
            val message = "Hello, Android! **literal**"
            println(message)
            ```

            [本地路径](file:///example.txt) 和 <b>原始文字</b>
        """.trimIndent()
        body.bind(sample)
        val children = views(body)
        val parts = children.filterIsInstance<TextView>().map { it.text }
        val displayed = parts.joinToString()
        check("**消息" !in displayed && "消息已送达" in displayed && "☑  核对" in displayed && "☐  复查" in displayed)
        check("**literal**" in displayed && "<b>原始文字</b>" in displayed && "复制代码" in displayed)
        val spans = parts.filterIsInstance<Spanned>().flatMap { it.getSpans(0, it.length, Any::class.java).toList() }
        check(spans.count { it is ClickableSpan } == 1)
        check(spans.any { it is StyleSpan } && spans.any { it is QuoteSpan } && spans.any { it is StrikethroughSpan })
        check(children.filterIsInstance<TableLayout>().single().childCount == 3)
        val scrolls = children.filterIsInstance<HorizontalScrollView>()
        check(scrolls.size == 2)
        for (width in listOf(248, 348)) {
            body.measure(View.MeasureSpec.makeMeasureSpec(dp(width), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
            body.layout(0, 0, body.measuredWidth, body.measuredHeight)
            check(scrolls.all { it.width <= body.width && it.height > 0 })
            if (width == 248) check(scrolls.all { it.canScrollHorizontally(1) })
            capture(body, width.toString())
        }
        body.bind(sample, compact = true)
        check(body.childCount == 1 && (body.getChildAt(0) as TextView).maxLines == 2)
        body.bind("下一条")
        check(body.childCount == 1 && (body.getChildAt(0) as TextView).text.toString() == "下一条")
        body.bind("")
        check(body.childCount == 0)
        body.bind("```kotlin\nval a = 1", truncated = true)
        check(views(body).filterIsInstance<TextView>().any { it.text.toString() == "复制片段" })

        val chat = MobileThreadView(ctx, "移动端消息验收", "Codex",
            {}, {}, {}, { error("no delivery") }, {}, {}, {}, true, {}, true)
        chat.messages(listOf(
            Message("a", "user", "帮我检查**发送记录**。"),
            Message("b", "progress", "", progress = listOf("正在核对 `回执`。", "已确认只送达 **1 次**。")),
            Message("c", "assistant", sample.substringBefore("\n\n[本地路径]")),
        ), false)
        fun layout() {
            chat.measure(View.MeasureSpec.makeMeasureSpec(dp(390), View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(dp(864), View.MeasureSpec.EXACTLY))
            chat.layout(0, 0, chat.measuredWidth, chat.measuredHeight)
        }
        layout()
        val updates = views(chat).filterIsInstance<TextView>().single { it.text.toString() == "2 条进展" }
        check(updates.performClick())
        layout()
        check(views(chat).filterIsInstance<TextView>().any { it.text.toString() == "已确认只送达 1 次。" })
        capture(chat, "390")
    }
}
