package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.PixelCopy
import android.widget.TextView
import android.webkit.WebView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import com.rabi.link.transport.newPeerFactory
import com.rabi.link.MainActivity
import com.rabi.link.MobileAgentSync
import com.rabi.link.MobilePlatform
import com.rabi.link.RabiRouteMetadataCache
import com.rabi.link.agent.PhoneAgentController
import com.rabiroute.sdk.RabiRouteSdk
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
    private var webRtcStartupOnly = false
    private var emulatorFixture = false
    private var chatTheme: String? = null
    private var webTimeoutSeconds = 3L
    private var platformFixture: Bundle? = null

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        if (arguments.getString("platformParity") == "true") platformFixture = arguments
        chatTimelineOnly = arguments.getString("chatTimelineOnly") == "true"
        chatStatusOnly = arguments.getString("chatStatusOnly") == "true"
        questionsOnly = arguments.getString("questionsOnly") == "true"
        conversationRowOnly = arguments.getString("conversationRowOnly") == "true"
        agentDirectoryCacheOnly = arguments.getString("agentDirectoryCacheOnly") == "true"
        webRtcStartupOnly = arguments.getString("webRtcStartupOnly") == "true"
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
    private fun checkOnMain(block: () -> Unit) {
        var failure: Throwable? = null
        runOnMainSync { failure = runCatching(block).exceptionOrNull() }
        failure?.let { throw it }
    }
    private fun screenshot(name: String, activity: Activity): Long {
        val start = SystemClock.uptimeMillis()
        val done = CountDownLatch(1)
        var result = PixelCopy.ERROR_UNKNOWN
        lateinit var bitmap: Bitmap
        checkOnMain {
            val content = activity.findViewById<View>(android.R.id.content)
            val web = views(content).filterIsInstance<WebView>().firstOrNull { it.isShown }
            if (web != null) {
                for (parent in generateSequence<View>(web) { it.parent as? View }) {
                    check(parent.alpha == 1f) { "Transparent frame while opening $name" }
                }
            }
            // A DOM query can succeed before the WebView's rendered pixels reach the window.
            fun capture() {
                content.viewTreeObserver.registerFrameCommitCallback {
                    val xy = IntArray(2)
                    content.getLocationInWindow(xy)
                    val bounds = Rect(xy[0], xy[1], xy[0] + content.width, xy[1] + content.height)
                    bitmap = Bitmap.createBitmap(bounds.width(), bounds.height(), Bitmap.Config.ARGB_8888)
                    PixelCopy.request(activity.window, bounds, bitmap, { code ->
                        result = code
                        done.countDown()
                    }, Handler(Looper.getMainLooper()))
                }
                content.invalidate()
            }
            if (web == null) capture() else web.postVisualStateCallback(start, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) = capture()
            })
        }
        check(done.await(webTimeoutSeconds, TimeUnit.SECONDS)) { "No frame for $name" }
        val presented = SystemClock.uptimeMillis()
        try {
            check(result == PixelCopy.SUCCESS) { "Unable to read $name ($result)" }
            java.io.File(targetContext.cacheDir,"mobile-ux-$name.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it)
            }
        } finally {
            bitmap.recycle()
        }
        return presented
    }
    private fun launchMain(openSettings: Boolean = true): MainActivity {
        if (targetContext.packageName != "com.rabi.link.assistantacceptance") {
            return startActivitySync(Intent(targetContext, MainActivity::class.java)
                .putExtra("open_settings", openSettings).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        }
        // Some devices block a background instrumentation process from launching its first activity.
        // Use the shell only for the isolated test package and bound the wait for its first window.
        val monitor = addMonitor(MainActivity::class.java.name, null, false)
        try {
            val command = "am start -n com.rabi.link.assistantacceptance/com.rabi.link.MainActivity --ez open_settings $openSettings"
            android.os.ParcelFileDescriptor.AutoCloseInputStream(uiAutomation.executeShellCommand(command)).use { it.readBytes() }
            val main = waitForMonitorWithTimeout(monitor, 10_000) as? MainActivity
                ?: error("Timed out launching isolated mobile activity")
            waitForIdleSync()
            return main
        } finally {
            removeMonitor(monitor)
        }
    }

    override fun onStart() {
        platformFixture?.let { return runPlatformParity(it) }
        if (webRtcStartupOnly) return runWebRtcStartup()
        if (agentDirectoryCacheOnly) return runAgentDirectoryCacheOnly()
        if (questionsOnly) return runQuestionsOnly()
        if (chatStatusOnly) return runChatStatusOnly()
        if (chatTimelineOnly) return runChatTimelineOnly()
        if (conversationRowOnly) return runConversationRowOnly()
        val result = Bundle()
        var code = Activity.RESULT_OK
        var activity: Activity? = null
        try {
            activity = launchMain()
            waitForIdleSync()
            val main = activity
            checkOnMain {
                check(texts(main).any { it.text.toString() == "连接与电脑" })
                val guidance = MainActivity::class.java.getDeclaredField("status").apply { isAccessible = true }.get(main) as TextView
                check(!guidance.isShown)
                clickAction(main,"连接与电脑")
                check(guidance.isShown)
                clickAction(main,"连接与电脑")
                clickAction(main,"消息与播报")
                check(texts(main).any { it.isShown && it.text.toString() == "自动播放语音回复" })
                check(texts(main).any { it.isShown && it.text.toString() == "主动联系偏好" })
                check(texts(main).filter { it.text.toString() == "语音模型" }.none { it.isShown })
                clickAction(main,"声音与存储高级设置")
                check(texts(main).any { it.isShown && it.text.toString() == "语音模型" })
                clickAction(main,"声音与存储高级设置")
            }
            screenshot("settings", main)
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
                    screenshot("chat-history", main)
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

    /** Exercise the actual native library without opening a connection or recording audio. */
    private fun runWebRtcStartup() {
        val result = Bundle()
        val pool = Executors.newFixedThreadPool(4)
        val run = runCatching {
            check(targetContext.packageName == "com.rabi.link.assistantacceptance")
            repeat(3) {
                val barrier = CountDownLatch(4)
                val factories = List(4) {
                    pool.submit {
                        barrier.countDown()
                        check(barrier.await(10, TimeUnit.SECONDS))
                        newPeerFactory(targetContext).dispose()
                    }
                }
                factories.forEach { it.get(30, TimeUnit.SECONDS) }
            }
        }
        pool.shutdownNow()
        result.putString("webRtcStartup", run.exceptionOrNull()?.javaClass?.simpleName ?: "12 passed")
        finish(if (run.isSuccess) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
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
                RabiComputerDirectoryCache.forgetPresence(RabiComputerDirectoryCache.scope(targetContext, relay))
                val release = CountDownLatch(1)
                fixture.releaseDirectory = release
                val main = launchMain()
                activity = main
                runOnMainSync {
                    MainActivity::class.java.getDeclaredMethod("navigateWorkspace", String::class.java)
                        .apply { isAccessible = true }.invoke(main, "devices")
                }
                awaitDeviceText(main, "Cached Computer", "待确认")
                release.countDown()
                awaitDeviceText(main, "Test Computer", "在线")
                check(RabiComputerDirectoryCache.read(targetContext, relay)?.single()?.name == "Test Computer")

                fixture.directoryName = "Renamed Computer"
                MobileAgentSync.rosterChanged(null)
                targetContext.sendBroadcast(Intent("com.rabi.link.computers.DIRECTORY_CHANGED")
                    .setPackage(targetContext.packageName))
                awaitDeviceText(main, "Renamed Computer", "在线")

                fixture.rejectDirectory = true
                evaluate(main, "document.querySelector('#dashboard-head [aria-label=刷新设备]').click()")
                awaitDeviceText(main, "暂时无法更新电脑列表。", "Renamed Computer", "待确认")
                check(webCheck(main, "!document.querySelector('#dashboard .device-state.online')"))
                screenshot("device-retry", main)

                val opened = SystemClock.uptimeMillis()
                checkOnMain {
                    MainActivity::class.java.getDeclaredMethod("showAgentServices").apply { isAccessible = true }.invoke(main)
                }
                val readyBy = opened + 8_000L
                while (!webCheck(main, "document.querySelector('#sessions')?.innerText.includes('暂时无法更新电脑列表')")) {
                    check(SystemClock.uptimeMillis() < readyBy) { "Agent page did not inherit the directory status" }
                    SystemClock.sleep(30)
                }
                result.putLong("agentFrameMs", screenshot("agent-retry", main) - opened)
                check(webCheck(main, """(() => {
                    const retry = document.querySelector('#feed .blank .tools button, #notice button');
                    const box = retry?.getBoundingClientRect();
                    return !!box && box.height >= 44 && box.bottom <= innerHeight && box.top >= 0;
                })()""")) { "The Agent retry button is not fully visible" }

                checkOnMain {
                    MainActivity::class.java.getDeclaredMethod("showPcHistory", Boolean::class.javaPrimitiveType)
                        .apply { isAccessible = true }.invoke(main, false)
                    val history = texts(main).first { it.isShown && it.text == "消息记录" }
                    check((history.parent as View).performClick())
                }
                val deadline = SystemClock.uptimeMillis() + 8_000L
                var cachedHistoryComputer: Boolean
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

    private fun awaitDeviceText(activity: Activity, vararg labels: String) {
        val deadline = SystemClock.uptimeMillis() + 8_000L
        val expression = "${JSONArray(labels.toList())}.every(s=>document.querySelector('#dashboard')?.innerText.includes(s))"
        do {
            if (webCheck(activity, expression)) return
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Missing device state: ${labels.toList()}")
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

    private fun runPlatformParity(arguments: Bundle) {
        val result = Bundle()
        val code = runCatching {
            check(targetContext.packageName == "com.rabi.link.assistantacceptance")
            check(!RabiLinkRelaySettings.load(targetContext).configured)
            val url = requireNotNull(arguments.getString("server"))
            check(url.matches(Regex("http://127[.]0[.]0[.]1:[0-9]+")))
            val sdk = RabiRouteSdk()
            val account = sdk.getMobileAccountApplications(url, requireNotNull(arguments.getString("username")),
                requireNotNull(arguments.getString("password")))
            val app = account.applications.single()
            val state = sdk.getMobileState(url, app.token)
            check(state.appId == app.id && state.ownerAccountId == account.accountId)
            RabiLinkRelaySettings.saveAuthenticated(targetContext, url, app.token, account.accountId)
            seedPlatformContent()
            val main = launchMain(openSettings = false)
            val menu = MobilePlatform.load(targetContext)
            fun select(label: String) = checkOnMain {
                val tab = views(main.window.decorView).single {
                    it.isShown && it.isClickable && it.contentDescription?.toString()?.substringBefore('，') == label
                }
                check(tab.performClick())
            }
            fun document(text: String) {
                val deadline = SystemClock.uptimeMillis() + 12_000
                while (SystemClock.uptimeMillis() < deadline) {
                    if (webCheck(main, "document.body?.innerText.includes('$text')")) return
                    SystemClock.sleep(100)
                }
                screenshot("platform-missing", main)
                error("Missing visible content: $text")
            }
            fun capture(name: String) {
                waitForIdleSync()
                SystemClock.sleep(450)
                screenshot("platform-$name", main)
            }
            try {
                check(state.workers.any { it.id == "example-pc" }) { "Register the sample computer before the test" }
                document("全部功能")
                capture("home")
                check(webCheck(main, """(() => {
                    const all = [...document.querySelectorAll('button.quick')].find(b => b.innerText.includes('全部功能'));
                    if (!all) return false;
                    all.click(); return true;
                })()"""))
                document("工作区")
                document("健康数据")
                document("共享手机屏幕")
                capture("all")
                for ((title, entry) in listOf("本机 Agent" to "phoneSessions", "工作区" to "phoneFiles")) {
                    val monitor = addMonitor(com.rabi.link.agent.PhoneAgentActivity::class.java.name, null, false)
                    try {
                        check(webCheck(main, """(() => {
                            const button = [...document.querySelectorAll('#dashboard button')].find(b => b.innerText.includes('$title'));
                            if (!button) return false;
                            button.click(); return true;
                        })()"""))
                        val local = checkNotNull(waitForMonitorWithTimeout(monitor, 10000)) { "Could not open $entry" }
                        check(local.intent.getStringExtra("agent_entry") == entry)
                        runOnMainSync { local.finish() }
                        waitForIdleSync()
                    } finally {
                        removeMonitor(monitor)
                    }
                }
                checkOnMain { main.onBackPressed() }
                document("全部功能")
                select("消息")
                document("旅行清单")
                capture("messages")
                select("Agent")
                document("周末")
                capture("agent")
                select("设置")
                checkOnMain {
                    val labels = texts(main).map { it.text.toString() }
                    for (group in menu.settings) {
                        check(group.title in labels)
                        for (item in group.items) check(item.label in labels) { item.id }
                    }
                }
                capture("settings")
                checkOnMain {
                    clickAction(main, "连接与电脑")
                    check(texts(main).any { it.isShown && it.text.toString() == url })
                    clickAction(main, "连接与电脑")
                    clickAction(main, "全部功能")
                }
                document("工作区")
                checkOnMain { main.onBackPressed() }
                checkOnMain { check(texts(main).any { it.isShown && it.text == "连接与电脑" }) }
                result.putString("platform", "PASS: verified test account, home, all, messages, Agent, settings, connection and back")
            } finally {
                runOnMainSync { main.finish() }
            }
        }.fold(onSuccess = { Activity.RESULT_OK }, onFailure = {
            result.putString("error", it.stackTraceToString())
            Activity.RESULT_CANCELED
        })
        finish(code, result)
    }

    private fun seedPlatformContent() {
        val store = RabiChatStore(targetContext)
        val routes = JSONArray()
        val chats = listOf("小川" to "明天下午三点方便吗？", "星遥" to "今天的笔记已经同步。",
            "月见" to "旅行清单已经整理好了，出发前再一起过一遍。")
        for ((index, chat) in chats.withIndex()) {
            val id = "example-$index"
            routes.put(JSONObject().put("id", id).put("name", chat.first).put("agentRoleId", id)
                .put("personaDisplayName", chat.first).put("enabled", true).put("running", true)
                .put("chatAvailable", true).put("messageAdapters", JSONArray(listOf("rabilink")))
                .put("ownerWorkerId", "example-pc").put("ownerComputerName", "工作电脑"))
            store.append("$id-reply", "assistant", "text", chat.second, "", "", id)
        }
        RabiRouteMetadataCache.save(targetContext, RabiLinkRelaySettings.load(targetContext),
            RabiRouteMetadataCache.decode(routes.toString()))
        val phone = PhoneAgentController.storage(targetContext)
        val model = JSONObject().put("available", true).put("id", "sample").put("name", "示例").put("service", "本机")
        for (topic in listOf("整理本周的会议纪要", "规划周末的骑行路线")) {
            val id = phone.create("", "", "本机 Agent", "", JSONObject(), model, true, java.util.UUID.randomUUID().toString())
            val turn = checkNotNull(phone.start(id, java.util.UUID.randomUUID().toString(), topic))
            phone.finish(turn, "done", "已整理好，随时可以查看。")
        }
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
        val activity = if (targetContext.packageName == "com.rabi.link.assistantacceptance") launchMain()
            else startActivitySync(Intent(targetContext, RabiAppearanceActivity::class.java)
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
        val fixture = MobileCallInstrumentation.Fixture()
        try {
            requireFixturePackage()
            fixture.directoryName = "开发电脑"
            fixture.directoryOnline = false
            RabiLinkRelaySettings.saveAuthenticated(targetContext, fixture.base, "test-token", "status-fixture")
            val activity = launchMain()
            main = activity
            val deadline = SystemClock.uptimeMillis() + 8_000L
            var offline = false
            while (!offline && SystemClock.uptimeMillis() < deadline) {
                runOnMainSync { offline = MobileAgentSync.snapshot()?.roster?.get("fixture-pc")?.online == false }
                if (!offline) SystemClock.sleep(50)
            }
            check(offline) { "The offline PC was missing from the live directory" }
            checkOnMain {
                val route = RabiRouteInfo("status-test-route", "", "", "", false, false,
                    "status-test-role", "测试角色", emptyList(), emptyList(), "", "", false, "",
                    JSONObject().put("ownerWorkerId", "fixture-pc"))
                val type = MainActivity::class.java
                fun setField(name: String, value: Any) {
                    type.getDeclaredField(name).apply { isAccessible = true }.set(activity, value)
                }
                type.getDeclaredMethod("prepareMessageViews").apply { isAccessible = true }.invoke(activity)
                setField("availableRoutes", listOf(route))
                setField("routesLoaded", true)
                setField("routeRequestAt", android.os.SystemClock.elapsedRealtime())
                type.getDeclaredMethod("showConversationDetail", String::class.java)
                    .apply { isAccessible = true }.invoke(activity, route.id)
                val subtitle = type.getDeclaredField("chatHeaderStatus").apply { isAccessible = true }.get(activity) as TextView
                check(subtitle.isShown && subtitle.text.toString() == "离线 · 开发电脑 · 离线时无法查询") {
                    "Offline chat header: ${subtitle.text}"
                }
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
            fixture.close()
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
                    val main = launchMain()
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
                    screenshot("agent-questions", main)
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
        show("navigateWorkspace", "messages")
        awaitDocument(main)
        val list = webView()
        val layout = evaluate(main, """(() => {
            const row = document.querySelector('.row');
            const height = row.getBoundingClientRect().height;
            const shortcuts = [...document.querySelectorAll('#shortcuts .shortcut')].map(button=>button.getAttribute('aria-label')).join();
            const links = [...document.querySelectorAll('#message-short .message-link span')].map(node=>node.textContent).join();
            if (!document.getElementById('navigation').hidden || document.getElementById('messages').hidden) return "navigation";
            if (shortcuts !== "消息记录,发起聊天" || links !== "语音助手,角色聊天,消息记录") return [shortcuts,links];
            if (row.querySelector('.summary .source')?.textContent !== 'Test Computer') return "computer";
            const expected = parseFloat(getComputedStyle(row.querySelector('.open')).minHeight);
            if (!row.querySelector('.preview') || expected !== 74 || Math.abs(height - expected) > 1) return ["row",height,expected];
            return true;
        })()""")
        check(layout == "true") { "The Android message list layout differs: $layout" }
        screenshot("message-list", main)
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
            val main = launchMain()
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
                const token = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
                const outer = token("--layout-radius-card"), tail = token("--layout-space-tight");
                if (first[0] !== tail || first[3] !== "3px" || mid[0] !== "3px" || mid[3] !== "3px" ||
                    last[0] !== "3px" || last[3] !== outer) return [first,mid,last,outer,tail];
                if (bubble("第三镜的停顿可以再留半秒。").backgroundColor === bubble("好，我来改第三镜。").backgroundColor) return "layout step 5";
                for (const text of ["我再发一次附件。","先把文字发给你。"]) {
                    if (corners(text).join() !== [outer,tail,outer,outer].join()) return ["delivery boundary", corners(text)];
                }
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
        screenshot(chatTheme?.let { "chat-timeline-$it" } ?: "chat-timeline", main)
        evaluate(main, "viewport.scrollTop = viewport.scrollHeight")
        screenshot("chat-voice", main)
    }
}
