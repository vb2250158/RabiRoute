package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import com.rabi.link.MainActivity
import com.rabi.link.RabiAppearanceActivity
import com.rabi.link.RabiChatStore
import com.rabi.link.RabiConversationListUi
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date

/** UI acceptance without sending messages or changing connections. */
class MobileUxInstrumentation : Instrumentation() {
    private var chatTimelineOnly = false
    private var chatTheme: String? = null

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        chatTimelineOnly = arguments.getString("chatTimelineOnly") == "true"
        chatTheme = arguments.getString("chatTheme")
        start()
    }
    private fun views(view: View): List<View> = listOf(view) +
        if(view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
    private fun texts(activity: Activity) = views(activity.window.decorView).filterIsInstance<TextView>()
    private fun clickAction(activity: Activity, description: String) {
        views(activity.window.decorView).first { it.isClickable && it.contentDescription?.toString() == description }.performClick()
    }
    private fun screenshot(name: String, activity: Activity? = null) {
        var activityBitmap: Bitmap? = null
        if (activity != null) runOnMainSync {
            val content = activity.findViewById<View>(android.R.id.content)
            activityBitmap = Bitmap.createBitmap(content.width, content.height, Bitmap.Config.ARGB_8888)
                .also { content.draw(Canvas(it)) }
        }
        (activityBitmap ?: uiAutomation.takeScreenshot())?.let { bitmap ->
            java.io.File(targetContext.cacheDir,"mobile-ux-$name.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it)
            }
            bitmap.recycle()
        }
    }
    override fun onStart() {
        if (chatTimelineOnly) return runChatTimelineOnly()
        val result = Bundle()
        var code = Activity.RESULT_OK
        var activity: Activity? = null
        try {
            activity = startActivitySync(Intent(targetContext,MainActivity::class.java)
                .putExtra("open_settings",true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            waitForIdleSync()
            val main = activity as MainActivity
            runOnMainSync {
                check(texts(main).any { it.text.toString() == "连接与电脑" })
                clickAction(main,"语音与消息")
                check(texts(main).any { it.isShown && it.text.toString() == "自动播放语音回复" })
                check(texts(main).any { it.isShown && it.text.toString() == "主动联系偏好" })
                check(texts(main).filter { it.text.toString() == "语音模型" }.none { it.isShown })
                clickAction(main,"声音与存储高级设置")
                check(texts(main).any { it.isShown && it.text.toString() == "语音模型" })
                clickAction(main,"声音与存储高级设置")
            }
            screenshot("settings")
            result.putString("settings","PASS: daily controls visible; model/storage advanced controls expand and collapse")

            // Existing read conversations exercise refresh without modifying message contents or sending anything.
            val store = RabiChatStore(targetContext)
            val route = store.summaries().entries.firstOrNull {
                it.value.unread == 0 && store.listForConversation(it.key).size >= 12
            }?.key
            if(route != null) {
                runOnMainSync {
                    MainActivity::class.java.getDeclaredMethod("showConversationDetail",String::class.java)
                        .apply { isAccessible = true }.invoke(main,route)
                }
                waitForIdleSync()
                var scroll: ScrollView? = null
                var hasHistory = false
                runOnMainSync {
                    scroll = views(main.window.decorView).filterIsInstance<ScrollView>().first()
                    hasHistory = scroll!!.getChildAt(0).height > scroll!!.height + 300
                    if(hasHistory) scroll!!.scrollTo(0,0)
                }
                waitForIdleSync()
                if(hasHistory) {
                    runOnMainSync {
                        MainActivity::class.java.getDeclaredField("chatSignature").apply { isAccessible = true }.set(main,"force-refresh-for-test")
                        MainActivity::class.java.getDeclaredMethod("renderChat").apply { isAccessible = true }.invoke(main)
                    }
                    waitForIdleSync()
                    runOnMainSync { check(scroll!!.scrollY == 0) { "Refresh moved the history reader to the bottom" } }
                    result.putString("chatScroll","PASS: real conversation refresh preserves the top reading position")
                    screenshot("chat-history")
                } else result.putString("chatScroll","NOT_COVERED: available history fits on screen")
            } else result.putString("chatScroll","NOT_COVERED: no already-read conversation with sufficient history")

            runOnMainSync { main.finish() }
            activity = startActivitySync(Intent(targetContext,RabiAppearanceActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            runOnMainSync {
                val ui = RabiConversationListUi(activity!!)
                val row = ui.row("测试角色","最近一条消息","17:00","测试电脑",ui.avatar("测试角色",48),3,{}, {},"置顶")
                activity!!.setContentView(row)
                val strings = views(row).filterIsInstance<TextView>().map { it.text.toString() }
                check(strings.containsAll(listOf("测试角色","最近一条消息","17:00","置顶","3")))
                check(RabiMobileUi.dp(activity!!,48) > 0)
            }
            waitForIdleSync()
            screenshot("conversation-row")
            result.putString("conversationRow","PASS: pinned row retains preview, timestamp and unread count")
        } catch(error: Throwable) {
            result.putString("error",error.stackTraceToString())
            code = Activity.RESULT_CANCELED
        } finally {
            runOnMainSync { activity?.finish() }
        }
        finish(code,result)
    }

    private fun runChatTimelineOnly() {
        val result = Bundle()
        var activity: MainActivity? = null
        var previousTheme: String? = null
        val run = runCatching {
            check(targetContext.packageName.endsWith(".assistantacceptance")) { "Use the isolated acceptance APK" }
            chatTheme?.let {
                previousTheme = RabiMobileTheme.preference(targetContext)
                check(RabiMobileTheme.save(targetContext, it))
            }
            val main = startActivitySync(Intent(targetContext, MainActivity::class.java)
                .putExtra("open_settings", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
            activity = main
            waitForIdleSync()
            checkChatTimeline(main)
            result.putString("chatTimeline", "PASS: joined corners and spacing, bubble contrast, multiline text, delivery boundaries, timestamps and history scroll")
        }
        runOnMainSync { activity?.finish() }
        previousTheme?.let { RabiMobileTheme.save(targetContext, it) }
        run.exceptionOrNull()?.let { result.putString("error", it.stackTraceToString()) }
        finish(if (run.isSuccess) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
    }

    private fun checkChatTimeline(main: MainActivity) {
        val route = "acceptance-chat-timeline"
        val store = RabiChatStore(targetContext)
        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        fun at(day: LocalDate, hour: Int, minute: Int) = day.atTime(hour, minute).atZone(zone).toInstant().toEpochMilli()
        val historicalDay = today.minusDays(2)
        val historicalStart = at(historicalDay, 15, 20)
        val historicalDate = if (historicalDay.year == today.year) "${historicalDay.monthValue}月${historicalDay.dayOfMonth}日"
            else "${historicalDay.year}年${historicalDay.monthValue}月${historicalDay.dayOfMonth}日"
        val start = at(today, 15, 20)
        val pause = at(today, 16, 0)
        val minute = 60_000L
        val runId = System.nanoTime()
        fun add(text: String, time: Long, role: String = "assistant", state: String = "recorded") {
            val id = "$runId-$text"
            store.appendRecorded(id, role, "text", text, "", "", "$route-$runId", "", id, state, "", time)
        }
        add("先记下这个镜头。", historicalStart)
        add("我补一张参考图。", historicalStart + minute, "user", "sent")
        add("等一下再回看。", historicalStart + 31 * minute)
        add("明天继续看这份草稿。", at(today.minusDays(1), 17, 35))
        add("我把分镜排好了。", start)
        add("先看开头的三个镜头。", start + minute)
        add("第三镜的停顿可以再留半秒。", start + 2 * minute)
        add("好，我来改第三镜。", start + 3 * minute, "user", "sent")
        add("改完一起看一遍。", start + 4 * minute, "user", "sent")
        add("我再发一次附件。", pause, "user", "failed")
        add("先把文字发给你。", pause + minute, "user", "queued")
        repeat(14) { index ->
            val text = if (index == 0) "开头先留一点空镜。\n第二句旁白出来时，再换到近景。" else "补充第 ${index + 1} 条分镜笔记。"
            add(text, pause + (index + 2) * minute)
        }
        val captions = listOf("这是语音回复的正文。", "这段已经播过了。", "这段播放失败了。", "这段等待播放。", "")
        for ((index, playback) in listOf("ready", "played", "failed", "queued", "").withIndex()) {
            val id = "$runId-voice-$index"
            val path = if (playback.isEmpty()) "" else java.io.File(targetContext.cacheDir, "$id.wav").path
            store.appendRecorded(id, "assistant", "tts", captions[index], "Agent-TTS.wav", "audio/wav",
                "$route-$runId", path, id, "recorded", "", pause + (47 + index) * minute)
            if (playback.isNotEmpty()) store.updatePlayback(id, playback, if (playback == "failed") "音频文件暂不可读" else "")
        }

        runOnMainSync {
            MainActivity::class.java.getDeclaredMethod("showConversationDetail", String::class.java)
                .apply { isAccessible = true }.invoke(main, "$route-$runId")
        }
        waitForIdleSync()
        var scroll: ScrollView? = null
        var layoutCheck: Result<Unit>? = null
        runOnMainSync { layoutCheck = runCatching {
            val chatScroll = views(main.window.decorView).filterIsInstance<ScrollView>().first()
            scroll = chatScroll
            chatScroll.scrollTo(0, 0)
            val chat = chatScroll.getChildAt(0) as LinearLayout
            val chatTexts = views(chat).filterIsInstance<TextView>()
            val labels = chatTexts.map { it.text.toString() }
            check("语音回复" !in labels && "Agent-TTS.wav" !in labels)
            val voiceControls = listOf("播放语音", "重播语音", "播放失败 · 重试", "等待播放…")
            for (label in voiceControls) {
                val action = chatTexts.single { it.text.toString() == label }
                check(action is android.widget.Button && action.isEnabled)
            }
            check(labels.count { it == captions.first() } == 1)
            for (caption in captions.filter(String::isNotBlank)) {
                val body = chatTexts.single { it.text.toString() == caption }
                val layout = checkNotNull(body.layout)
                check(layout.height <= body.height - body.compoundPaddingTop - body.compoundPaddingBottom) {
                    "The voice control must leave the full caption visible"
                }
            }
            check(labels.count { it == "语音暂不可播放" } == 1)
            val clock = android.text.format.DateFormat.getTimeFormat(main)
            val historicalClock = "$historicalDate ${clock.format(Date(historicalStart))}"
            check(labels.count { it == historicalClock } == 1)
            check(labels.contains("$historicalDate ${clock.format(Date(historicalStart + minute))} · 已交给 Rabi PC"))
            check(labels.count { it == "$historicalDate ${clock.format(Date(historicalStart + 31 * minute))}" } == 1)
            check(labels.containsAll(listOf("昨天", "今天", clock.format(Date(pause)), "发送失败", "重试", "查看原因")))
            check(labels.count { it.contains("已交给 Rabi PC") } == 2)
            check(labels.any { it.endsWith("等待发送") })
            check(labels.contains(clock.format(Date(start + 2 * minute))))
            check(!labels.contains(clock.format(Date(start + minute))))

            fun textView(text: String) = chatTexts.first { it.text.toString() == text }
            fun bubble(text: String) = textView(text).parent as View
            fun background(text: String) = bubble(text).background as GradientDrawable
            fun corners(text: String) = background(text).cornerRadii!!
            fun rowBounds(text: String) = (bubble(text).parent.parent as View)
            val first = corners("我把分镜排好了。")
            val middle = corners("先看开头的三个镜头。")
            val last = corners("第三镜的停顿可以再留半秒。")
            check(first[0] == RabiMobileUi.dp(main, 14).toFloat() && first[6] == RabiMobileUi.dp(main, 3).toFloat())
            check(middle[0] == middle[6] && last[0] < last[6])
            val firstRow = rowBounds("我把分镜排好了。")
            val nextRow = rowBounds("先看开头的三个镜头。")
            check(nextRow.top - firstRow.bottom == RabiMobileUi.dp(main, 2))
            val incoming = "第三镜的停顿可以再留半秒。"
            val outgoing = "好，我来改第三镜。"
            check(background(incoming).color!!.defaultColor != background(outgoing).color!!.defaultColor)
            for (body in listOf(incoming, outgoing)) {
                val text = textView(body)
                val fill = background(body).color!!.defaultColor
                check(ColorUtils.calculateContrast(text.currentTextColor, fill) >= 4.5)
                check(ColorUtils.calculateContrast(text.linkTextColors.defaultColor, fill) >= 4.5)
            }
            check(textView("开头先留一点空镜。\n第二句旁白出来时，再换到近景。").lineCount >= 2)
            val outgoingFirst = corners("好，我来改第三镜。")
            val outgoingLast = corners("改完一起看一遍。")
            check(outgoingFirst[2] > outgoingFirst[4] && outgoingLast[2] < outgoingLast[4])
            check(corners("我再发一次附件。").distinct().size == 1)
            check(corners("先把文字发给你。").distinct().size == 1)
            val failedBubble = bubble("我再发一次附件。")
            val recoveryActions = chatTexts.first { it.text.toString() == "重试" }.parent as View
            check(recoveryActions.right == failedBubble.right) { "Recovery actions must align with the failed bubble" }
            check(chat.height > chatScroll.height + RabiMobileUi.dp(main, 48)) { "Fixture must scroll" }
            MainActivity::class.java.getDeclaredField("chatSignature").apply { isAccessible = true }
                .set(main, "force-refresh-for-timeline-test")
            MainActivity::class.java.getDeclaredMethod("renderChat").apply { isAccessible = true }.invoke(main)
        } }
        checkNotNull(layoutCheck).getOrThrow()
        waitForIdleSync()
        check(scroll?.scrollY == 0) { "Chat refresh moved the history reader away from the top" }
        screenshot(chatTheme?.let { "chat-timeline-$it" } ?: "chat-timeline", main)
        runOnMainSync { scroll?.fullScroll(View.FOCUS_DOWN) }
        waitForIdleSync()
        screenshot("chat-voice", main)
    }
}
