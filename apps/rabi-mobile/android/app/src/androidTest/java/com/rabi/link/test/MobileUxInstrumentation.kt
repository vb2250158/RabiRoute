package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import android.webkit.WebView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import com.rabi.link.MainActivity
import com.rabi.link.RabiAppearanceActivity
import com.rabi.link.RabiChatStore
import com.rabi.link.RabiComputerDirectoryCache
import com.rabi.link.RabiConversationListUi
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteInfo
import org.json.JSONObject
import org.json.JSONArray
import java.time.LocalDate
import java.time.ZoneId

/** UI acceptance without sending messages or changing connections. */
class MobileUxInstrumentation : Instrumentation() {
    private var chatTimelineOnly = false
    private var chatStatusOnly = false
    private var questionsOnly = false
    private var conversationRowOnly = false
    private var agentDirectoryCacheOnly = false
    private var emulatorFixture = false
    private var chatTheme: String? = null
    private var webTimeoutSeconds = 3L

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        chatTimelineOnly = arguments.getString("chatTimelineOnly") == "true"
        chatStatusOnly = arguments.getString("chatStatusOnly") == "true"
        questionsOnly = arguments.getString("questionsOnly") == "true"
        conversationRowOnly = arguments.getString("conversationRowOnly") == "true"
        agentDirectoryCacheOnly = arguments.getString("agentDirectoryCacheOnly") == "true"
        emulatorFixture = arguments.getString("emulatorFixture") == "true"
        chatTheme = arguments.getString("chatTheme")
        webTimeoutSeconds = arguments.getString("webTimeoutSeconds")?.toLongOrNull()?.coerceIn(3L, 30L) ?: 3L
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
        if (agentDirectoryCacheOnly) return runAgentDirectoryCacheOnly()
        if (questionsOnly) return runQuestionsOnly()
        if (chatStatusOnly) return runChatStatusOnly()
        if (chatTimelineOnly) return runChatTimelineOnly()
        if (conversationRowOnly) return runConversationRowOnly()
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
                val guidance = MainActivity::class.java.getDeclaredField("status").apply { isAccessible = true }.get(main) as TextView
                check(!guidance.isShown)
                clickAction(main,"连接与电脑")
                check(guidance.isShown)
                clickAction(main,"连接与电脑")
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
                awaitDocument(main)
                if (webCheck(main, "viewport.scrollHeight > viewport.clientHeight + 300")) {
                    evaluate(main, "viewport.scrollTop = 0")
                    runOnMainSync {
                        MainActivity::class.java.getDeclaredMethod("renderChat").apply { isAccessible = true }.invoke(main)
                    }
                    check(webCheck(main, "viewport.scrollTop === 0")) { "Refresh moved the history reader to the bottom" }
                    result.putString("chatScroll","PASS: real conversation refresh preserves the top reading position")
                    screenshot("chat-history")
                } else result.putString("chatScroll","NOT_COVERED: available history fits on screen")
            } else result.putString("chatScroll","NOT_COVERED: no already-read conversation with sufficient history")

            runOnMainSync { main.finish() }
            activity = null
            checkConversationRow(result)
        } catch(error: Throwable) {
            result.putString("error",error.stackTraceToString())
            code = Activity.RESULT_CANCELED
        } finally {
            runOnMainSync { activity?.finish() }
        }
        finish(code,result)
    }

    private fun runAgentDirectoryCacheOnly() {
        val result = Bundle()
        var activity: Activity? = null
        val code = runCatching {
            requireFixturePackage()
            MobileCallInstrumentation.Fixture().use { fixture ->
                RabiLinkRelaySettings.saveAuthenticated(targetContext, fixture.base, "test-token", "cache-fixture")
                val relay = RabiLinkRelaySettings.load(targetContext)
                val cached = RabiLinkPc("fixture-pc", "", "Cached Computer", "", "", true, "", JSONObject())
                RabiComputerDirectoryCache.save(targetContext, relay, listOf(cached))
                val release = CountDownLatch(1)
                fixture.releaseDirectory = release
                val main = startActivitySync(Intent(targetContext, MainActivity::class.java)
                    .putExtra("open_settings", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
                activity = main
                runOnMainSync {
                    MainActivity::class.java.getDeclaredMethod("showAgentServices").apply { isAccessible = true }.invoke(main)
                }
                awaitVisibleText(main, "Cached Computer")
                runOnMainSync {
                    check(texts(main).any { it.isShown && it.text == "状态未确认" })
                    check(texts(main).none { it.isShown && it.text == "正在读取电脑列表…" })
                }
                release.countDown()
                awaitVisibleText(main, "Test Computer")
                check(RabiComputerDirectoryCache.read(targetContext, relay)?.single()?.name == "Test Computer")

                fixture.directoryName = "Renamed Computer"
                targetContext.sendBroadcast(Intent("com.rabi.link.computers.DIRECTORY_CHANGED")
                    .setPackage(targetContext.packageName))
                awaitVisibleText(main, "Renamed Computer")

                fixture.rejectDirectory = true
                runOnMainSync { clickAction(main, "刷新电脑列表") }
                awaitVisibleText(main, "暂时无法更新电脑列表。")
                awaitVisibleText(main, "Renamed Computer")

                runOnMainSync {
                    MainActivity::class.java.getDeclaredMethod("showPcHistory", Boolean::class.javaPrimitiveType)
                        .apply { isAccessible = true }.invoke(main, false)
                    val history = texts(main).first { it.isShown && it.text == "消息记录" }
                    check((history.parent as View).performClick())
                }
                val deadline = SystemClock.uptimeMillis() + 8_000L
                var cachedHistoryComputer = false
                do {
                    cachedHistoryComputer = uiAutomation.rootInActiveWindow
                        ?.findAccessibilityNodeInfosByText("Renamed Computer（状态未确认）")?.isNotEmpty() == true
                    if (!cachedHistoryComputer) SystemClock.sleep(30)
                } while (!cachedHistoryComputer && SystemClock.uptimeMillis() < deadline)
                check(cachedHistoryComputer) { "The PC history picker did not render the shared disk cache" }
                result.putString("agentDirectory", "PASS: cached first, event refresh, disk update, and failure retention")
                result.putString("pcHistory", "PASS: offline picker reads the shared persisted directory")
            }
        }.fold(onSuccess = { Activity.RESULT_OK }, onFailure = {
            result.putString("error", it.stackTraceToString())
            Activity.RESULT_CANCELED
        })
        runOnMainSync { activity?.finish() }
        finish(code, result)
    }

    private fun awaitVisibleText(activity: Activity, label: String) {
        val deadline = SystemClock.uptimeMillis() + 8_000L
        do {
            var visible = false
            runOnMainSync { visible = texts(activity).any { it.isShown && it.text == label } }
            if (visible) return
            SystemClock.sleep(30)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Never displayed: $label")
    }

    private fun evaluate(activity: Activity, expression: String): String {
        val complete = CountDownLatch(1)
        var answer = ""
        runOnMainSync {
            val web = views(activity.window.decorView).filterIsInstance<WebView>().first()
            web.evaluateJavascript(expression) { response -> answer = response; complete.countDown() }
        }
        check(complete.await(webTimeoutSeconds, TimeUnit.SECONDS)) { "Timed out reading the bundled mobile UI" }
        return answer
    }

    private fun webCheck(activity: Activity, expression: String): Boolean = evaluate(activity, expression) == "true"

    private fun awaitDocument(activity: Activity) {
        val deadline = SystemClock.uptimeMillis() + 8_000L
        do {
            if (webCheck(activity, "Boolean(document.querySelector('.row'))")) return
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Bundled chat rows never appeared")
    }

    private fun requireFixturePackage() {
        val explicitlyIsolated = emulatorFixture && android.os.Build.HARDWARE in setOf("ranchu", "goldfish") &&
            RabiLinkRelaySettings.accountId(targetContext).isBlank()
        check(targetContext.packageName.endsWith(".assistantacceptance") || explicitlyIsolated) {
            "Use the isolated acceptance APK or an empty emulator with emulatorFixture=true"
        }
    }

    private fun runConversationRowOnly() {
        val result = Bundle()
        val code = runCatching { checkConversationRow(result) }.fold(
            onSuccess = { Activity.RESULT_OK },
            onFailure = { result.putString("error", it.stackTraceToString()); Activity.RESULT_CANCELED },
        )
        finish(code, result)
    }

    private fun checkConversationRow(result: Bundle) {
        val activity = startActivitySync(Intent(targetContext, RabiAppearanceActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            val strings = mutableListOf<String>()
            runOnMainSync {
                val ui = RabiConversationListUi(activity)
                val row = ui.row("测试角色", "最近一条消息", "17:00", "测试电脑 · 路线", ui.avatar("测试角色", 48), 3, {}, {},
                    sourceComputer = "测试电脑", pinned = true)
                activity.setContentView(row)
                strings.addAll(views(row).filterIsInstance<TextView>().map { it.text.toString() })
            }
            check(strings == listOf("测试角色", "测试电脑", "最近一条消息", "17:00", "3"))
            waitForIdleSync()
            screenshot("conversation-row", activity)
            result.putString("conversationRow", "PASS: pinned row shows persona, source computer, preview, timestamp and unread count")
        } finally {
            runOnMainSync { activity.finish() }
        }
    }

    private fun runChatStatusOnly() {
        val result = Bundle()
        var main: MainActivity? = null
        try {
            val activity = startActivitySync(Intent(targetContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
            main = activity
            runOnMainSync {
                val pc = RabiLinkPc("status-test-pc", "", "开发电脑", "", "", false, "", JSONObject())
                val route = RabiRouteInfo("status-test-route", "", "", "", false, false,
                    "status-test-role", "测试角色", emptyList(), emptyList(), "", "", false, "",
                    JSONObject().put("ownerWorkerId", pc.id))
                val relay = RabiLinkRelaySettings.load(activity)
                val type = MainActivity::class.java
                fun setField(name: String, value: Any) {
                    type.getDeclaredField(name).apply { isAccessible = true }.set(activity, value)
                }
                setField("availableRoutes", listOf(route))
                setField("routeComputers", relay to mapOf(pc.id to pc))
                setField("routesLoaded", true)
                setField("routeRequestAt", android.os.SystemClock.elapsedRealtime())
                type.getDeclaredMethod("showConversationDetail", String::class.java)
                    .apply { isAccessible = true }.invoke(activity, route.id)
                check(texts(activity).any { it.isShown && it.text.toString() == "离线 · 开发电脑 · 离线时无法查询" })
            }
            waitForIdleSync()
            screenshot("chat-persona-status", activity)
            result.putString("chatStatus", "PASS: the rendered persona chat uses a single three-field subtitle")
            finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("error", error.stackTraceToString())
            finish(Activity.RESULT_CANCELED, result)
        } finally {
            main?.let { activity -> runOnMainSync { activity.finish() } }
        }
    }

    private fun runQuestionsOnly() {
        val result = Bundle()
        var activity: Activity? = null
        val run = runCatching {
            requireFixturePackage()
            val saved = RabiLinkRelaySettings.load(targetContext)
            val savedAccount = RabiLinkRelaySettings.accountId(targetContext)
            check(!saved.configured || (saved.token == "test-token" && saved.baseUrl.startsWith("http://127.0.0.1:")))
            val suffix = System.nanoTime()
            val route = "question-acceptance-$suffix"
            MobileCallInstrumentation.Fixture(route).use { fixture ->
                RabiLinkRelaySettings.saveAuthenticated(targetContext, fixture.base, "test-token", "navigation-fixture")
                try {
                    val store = RabiChatStore(targetContext)
                    fun seed(id: String, prompt: String, label: String, alternate: String) {
                        store.appendQuestion(id, route, prompt, JSONObject().put("id", id)
                            .put("questionOptions", JSONArray()
                                .put(JSONObject().put("id", "stable").put("label", label))
                                .put(JSONObject().put("id", "alternate").put("label", alternate))))
                    }
                    seed("option-$suffix", "先验证哪个版本？", "使用稳定版", "使用最新版")
                    seed("written-$suffix", "接下来怎样验证？", "先走一遍主流程", "检查全部功能")
                    seed("skip-$suffix", "需要生成额外报告吗？", "生成", "稍后生成")
                    val retryQuestionId = "retry-$suffix"
                    val pendingQuestionId = "pending-$suffix"
                    seed(retryQuestionId, "重试原回答？", "保留原回答", "改用新回答")
                    seed(pendingQuestionId, "原回答是否已送达？", "等待原回执", "检查回执")
                    val pendingKey = "$route\u0000$pendingQuestionId\u0000$pendingQuestionId"
                    val pendingAnswer = "phone-question-${java.util.UUID.nameUUIDFromBytes(pendingKey.toByteArray(Charsets.UTF_8))}"
                    store.append(pendingAnswer, "user", "text", "等待原回执", "", "text/plain",
                        route, "", pendingAnswer, "unconfirmed", "")
                    val main = startActivitySync(Intent(targetContext, MainActivity::class.java)
                        .putExtra("open_settings", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
                    activity = main
                    waitForIdleSync()
                    runOnMainSync {
                        // This fixture opens a route directly and bypasses the authenticated entry that subscribes to receipt updates.
                        MainActivity::class.java.getDeclaredMethod("registerRuntime")
                            .apply { isAccessible = true }.invoke(main)
                        MainActivity::class.java.getDeclaredMethod("showConversationDetail", String::class.java)
                            .apply { isAccessible = true }.invoke(main, route)
                    }
                    val routeDeadline = SystemClock.uptimeMillis() + 5_000
                    while (SystemClock.uptimeMillis() < routeDeadline &&
                        com.rabi.link.RabiRouteMetadataCache.load(targetContext, RabiLinkRelaySettings.load(targetContext)).isEmpty()) {
                        SystemClock.sleep(50)
                    }
                    awaitDocument(main)
                    checkMessageNavigation(main, route)
                    result.putString("navigation", "PASS: Android message list and chat reuse their loaded documents; list layout, search and cached row survive navigation")
                    screenshot("agent-questions")
                    check(webCheck(main, """(() => {
                        const option = [...document.querySelectorAll(".choice")].find(node => node.textContent === "使用稳定版");
                        if (!option) return false;
                        option.click();
                        option.click();
                        return true;
                    })()"""))
                    awaitQuestionInput(fixture, "option-$suffix")
                    check(webCheck(main, """(() => {
                        const card = [...document.querySelectorAll(".bubble")].find(node => node.querySelector(".content")?.textContent === "接下来怎样验证？");
                        const input = card?.querySelector("input");
                        const actions = card?.querySelector(".question-actions");
                        if (!input || !actions) return false;
                        const [skip, send] = actions.children;
                        if (skip.textContent !== "跳过问题" || send.textContent !== "发送" || !send.disabled ||
                            actions.getBoundingClientRect().top < input.getBoundingClientRect().bottom ||
                            Math.abs(skip.offsetWidth - send.offsetWidth) > 1 || skip.offsetHeight !== send.offsetHeight) return false;
                        input.value = "Test both builds";
                        input.dispatchEvent(new Event("input"));
                        if (send.disabled) return false;
                        send.click();
                        return true;
                    })()"""))
                    awaitQuestionInput(fixture, "written-$suffix")
                    check(webCheck(main, """(() => {
                        const card = [...document.querySelectorAll(".bubble")].find(node => node.querySelector(".content")?.textContent === "需要生成额外报告吗？");
                        const skip = card?.querySelector(".question-actions button");
                        if (!skip) return false;
                        skip.click();
                        return true;
                    })()"""))
                    awaitQuestionInput(fixture, "skip-$suffix")
                    val selected = fixture.inputs.single { it.optString("questionId") == "option-$suffix" }
                    val written = fixture.inputs.single { it.optString("questionId") == "written-$suffix" }
                    val skipped = fixture.inputs.single { it.optString("questionId") == "skip-$suffix" }
                    check(selected.optString("questionOptionId") == "stable" && selected.optString("text") == "使用稳定版")
                    check(written.optString("questionOptionId").isEmpty() && written.optString("text") == "Test both builds")
                    check(skipped.optBoolean("questionSkipped") && skipped.optString("text").isEmpty() && skipped.optString("questionOptionId").isEmpty())
                    check(webCheck(main, """(() => {
                        const card = [...document.querySelectorAll(".bubble")].find(node => node.querySelector(".content")?.textContent === "原回答是否已送达？");
                        return card?.querySelector(".question .status")?.textContent === "送达待确认" && !card.querySelector(".question button");
                    })()"""))
                    fixture.inputRejectionStatus = "422 Unprocessable Entity"
                    fixture.rejectInputs = true
                    check(webCheck(main, """(() => {
                        const option = [...document.querySelectorAll(".choice")].find(node => node.textContent === "保留原回答");
                        if (!option) return false;
                        option.click();
                        return true;
                    })()"""))
                    val retryExpression = """[...document.querySelectorAll(".question button")].find(node => node.textContent === "重试提交回答")"""
                    val retryDeadline = SystemClock.uptimeMillis() + 8_000
                    var clicked = false
                    while (SystemClock.uptimeMillis() < retryDeadline && !clicked) {
                        clicked = webCheck(main, """(() => {
                            const retry = $retryExpression;
                            if (!retry || retry.disabled) return false;
                            retry.click();
                            return true;
                        })()""")
                        if (!clicked) SystemClock.sleep(50)
                    }
                    check(clicked) { "Failed answer did not offer its original retry" }
                    val originalAttempt = fixture.inputAttempts.first { it.optString("questionId") == retryQuestionId }
                    fixture.rejectInputs = false
                    awaitQuestionInput(fixture, retryQuestionId)
                    val retried = fixture.inputs.single { it.optString("questionId") == retryQuestionId }
                    check(retried.optString("clientMessageId") == originalAttempt.optString("clientMessageId"))
                    check(retried.optString("routeProfileId") == originalAttempt.optString("routeProfileId"))
                    check(retried.optString("questionOptionId") == "stable" && retried.optString("text") == "保留原回答")
                    result.putString("questions", "PASS: original answer identity and route preserved on retry; unconfirmed answer has no retry; options, text, skip and duplicate-click checks passed")
                } finally {
                    com.rabi.link.RabiConversationService.stop(targetContext)
                    if (savedAccount.isBlank()) RabiLinkRelaySettings.save(targetContext, saved.baseUrl, saved.token)
                    else RabiLinkRelaySettings.saveAuthenticated(targetContext, saved.baseUrl, saved.token, savedAccount)
                }
            }
        }
        runOnMainSync { activity?.finish() }
        run.exceptionOrNull()?.let { result.putString("error", it.stackTraceToString()) }
        finish(if (run.isSuccess) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
    }

    private fun checkMessageNavigation(main: MainActivity, route: String) {
        fun show(method: String, routeId: String? = null) {
            runOnMainSync {
                if (routeId == null) {
                    MainActivity::class.java.getDeclaredMethod(method).apply { isAccessible = true }.invoke(main)
                } else {
                    MainActivity::class.java.getDeclaredMethod(method, String::class.java)
                        .apply { isAccessible = true }.invoke(main, routeId)
                }
            }
        }
        fun webView(): WebView {
            var view: WebView? = null
            runOnMainSync { view = views(main.window.decorView).filterIsInstance<WebView>().single() }
            return checkNotNull(view)
        }
        val chat = webView()
        evaluate(main, "window.chatNavigationProbe = document.querySelector('.row')")
        runOnMainSync {
            // Supply the recently read catalogue. The question fixture only serves the
            // legacy route endpoint and does not proxy Manager reads.
            val row = RabiRouteInfo(
                id = route, name = "Test Persona", configName = "", routeName = "Test Persona",
                enabled = true, running = true, agentRoleId = "test-persona", personaDisplayName = "Test Persona",
                messageAdapters = listOf("rabilink"), agentAdapters = emptyList(), codexCwd = "", codexThreadName = "",
                avatarConfigured = false, avatarVersion = "",
                rawJson = JSONObject().put("ownerWorkerId", "fixture-pc").put("ownerComputerName", "Test Computer"),
            )
            MainActivity::class.java.getDeclaredField("availableRoutes").apply { isAccessible = true }.set(main, listOf(row))
        }
        show("showConversationList")
        awaitDocument(main)
        val list = webView()
        check(webCheck(main, """(() => {
            const row = document.querySelector('.row');
            return document.getElementById('navigation').hidden &&
                document.querySelector('.account-name').textContent === '已登录' &&
                [...document.querySelectorAll('.shortcut')].map(button => button.ariaLabel).join() === '设备,消息记录,语音助手' &&
                row.querySelector('.heading .source')?.textContent === 'Test Computer' &&
                row.querySelector('.preview') && row.getBoundingClientRect().height < 72;
        })()""")) { "The Android message list layout differs from the compact layout" }
        screenshot("message-list")
        evaluate(main, """search.value = 'Test Persona'; search.dispatchEvent(new Event('input'));
            window.listNavigationProbe = search;""")
        runOnMainSync {
            MainActivity::class.java.getDeclaredMethod("showSettings", com.rabi.link.RabiLinkRelayConfig::class.java)
                .apply { isAccessible = true }.invoke(main, RabiLinkRelaySettings.load(main))
        }
        show("showConversationList")
        check(webView() === list) { "Returning from settings replaced the conversation WebView" }
        check(webCheck(main, "window.listNavigationProbe === search")) { "Returning from settings loaded a new document" }
        check(webCheck(main, "search.value === 'Test Persona' && !!document.querySelector('.row')")) {
            "Returning from settings lost the search or its cached rows"
        }
        show("showConversationDetail", route)
        check(webView() === chat && webCheck(main, "Boolean(window.chatNavigationProbe && document.querySelector('.row'))")) {
            "Reopening the same chat reloaded its timeline"
        }
        show("showConversationList")
        check(webView() === list && webCheck(main, "window.listNavigationProbe === search && !!document.querySelector('.row')")) {
            "Returning from a chat reloaded the conversation list"
        }
        show("showConversationDetail", route)
    }

    private fun awaitQuestionInput(fixture: MobileCallInstrumentation.Fixture, id: String) {
        val deadline = SystemClock.uptimeMillis() + 12_000
        while (SystemClock.uptimeMillis() < deadline) {
            if (fixture.inputs.any { it.optString("questionId") == id }) return
            SystemClock.sleep(50)
        }
        error("Question answer did not reach the test Relay: " + fixture.inputAttempts.size)
    }

    private fun runChatTimelineOnly() {
        val result = Bundle()
        var activity: MainActivity? = null
        var previousTheme: String? = null
        val run = runCatching {
            requireFixturePackage()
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
        val pattern = if (historicalDay.year == today.year) "MM/dd" else "yyyy/MM/dd"
        val historicalDate = historicalDay.format(java.time.format.DateTimeFormatter.ofPattern(pattern, java.util.Locale.ROOT))
        val lastYearDay = today.withDayOfYear(1).minusDays(2)
        val lastYearStart = at(lastYearDay, 14, 5)
        val start = at(today, 15, 20)
        val pause = at(today, 16, 0)
        val minute = 60_000L
        val runId = System.nanoTime()
        fun add(text: String, time: Long, role: String = "assistant", state: String = "recorded") {
            val id = "$runId-$text"
            store.appendRecorded(id, role, "text", text, "", "", "$route-$runId", "", id, state, "", time)
        }
        add("这是去年的分镜。", lastYearStart)
        add("先记下这个镜头。", historicalStart)
        add("我补一张参考图。", historicalStart + minute, "user", "host_received")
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
        add("**检查图片** ![示例](data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAKAAAALAAAAAABAAEAAAICTAEAOw==)", pause + 17 * minute)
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
            // This isolated fixture opens chat directly without an account login.
            MainActivity::class.java.getDeclaredMethod("registerRuntime")
                .apply { isAccessible = true }.invoke(main)
        }
        waitForIdleSync()
        awaitDocument(main)
        val layoutChecks = """
            (() => {
                const rows = [...document.querySelectorAll(".row")];
                const labels = document.getElementById("thread").innerText;
                const has = text => labels.includes(text);
                const row = text => rows.find(item => item.querySelector(".content")?.textContent === text);
                const bubble = text => getComputedStyle(row(text).querySelector(".bubble"));
                const corners = text => [bubble(text).borderTopLeftRadius, bubble(text).borderTopRightRadius,
                    bubble(text).borderBottomRightRadius, bubble(text).borderBottomLeftRadius];
                const expected = [
                    "播放语音", "重播语音", "播放失败 · 重试", "等待播放…", "语音暂不可播放", "主机已接收", "送达待确认", "发送失败", "发送中"
                ];
                if (has("Agent-TTS.wav") || has("已送达") || !expected.every(has)) return "missing status " + expected.filter(x=>!has(x)).join(",");
                if (!Array.from(document.querySelectorAll(".separator")).some(node => node.textContent === "昨天 17:35")) return "dates " + [...document.querySelectorAll(".separator")].map(n=>n.textContent);
                if (!Array.from(document.querySelectorAll(".separator")).some(node => node.textContent.startsWith("$historicalDate "))) return "layout step 3";
                if (!document.querySelector(".content strong") || !document.querySelector(".content img[alt='示例']")) return ["media",typeof RabiChat, rows.length, [...document.querySelectorAll(".content")].find(n => n.textContent.includes("检查图片"))?.innerHTML.slice(0,250)];
                if (row("先看开头的三个镜头。").querySelector(".sender") || !row("我把分镜排好了。").querySelector(".sender")) return "sender";
                const first = corners("我把分镜排好了。");
                const mid = corners("先看开头的三个镜头。");
                const last = corners("第三镜的停顿可以再留半秒。");
                if (first[0] !== "14px" || first[3] !== "3px" || mid[0] !== mid[3] || last[0] !== "3px" || last[3] !== "14px") return [first,mid,last];
                if (bubble("第三镜的停顿可以再留半秒。").backgroundColor === bubble("好，我来改第三镜。").backgroundColor) return "layout step 5";
                if (new Set(corners("我再发一次附件。")).size !== 1 || new Set(corners("先把文字发给你。")).size !== 1) return "layout step 6";
                if (!row("开头先留一点空镜。\n第二句旁白出来时，再换到近景。") || viewport.scrollHeight <= viewport.clientHeight + 48) return [viewport.scrollHeight,viewport.clientHeight,rows.length];
                viewport.scrollTop = 0;
                return true;
            })()
        """.trimIndent()
        val layoutResult = evaluate(main, "try { " + layoutChecks + " } catch(err) { String(err) }")
        check(layoutResult == "true") { "Shared thread layout did not match the seeded conversation: $layoutResult" }
        val deliveredId = "$runId-我补一张参考图。"
        store.updateDelivery(deliveredId, "delivered", "")
        check(store.listForConversation("$route-$runId").single { it.id == deliveredId }.deliveryState == "delivered")
        val deadline = SystemClock.uptimeMillis() + 5_000L
        var receiptApplied = false
        while (!receiptApplied && SystemClock.uptimeMillis() < deadline) {
            receiptApplied = webCheck(main, """(() => {
                const labels = document.getElementById("thread").innerText;
                return !labels.includes("主机已接收") && !labels.includes("已送达") &&
                    labels.includes("送达待确认") && labels.includes("发送失败") && viewport.scrollTop === 0;
            })()""")
            if (!receiptApplied) SystemClock.sleep(50)
        }
        check(receiptApplied) { "Confirmed receipt did not clear the delivery footer while preserving scroll" }
        screenshot(chatTheme?.let { "chat-timeline-$it" } ?: "chat-timeline")
        evaluate(main, "viewport.scrollTop = viewport.scrollHeight")
        screenshot("chat-voice")
    }
}
