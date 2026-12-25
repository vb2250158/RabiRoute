package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.graphics.drawable.BitmapDrawable
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.MotionEvent
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import com.rabi.link.MainActivity
import com.rabi.link.RabiConversationTarget
import com.rabi.link.RabiChatStore
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.RabiMobileApplication
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiRouteMetadataCache
import com.rabi.link.recording.RabiRecordingHubActivity
import com.rabi.link.recording.AllDayRecordingSettings
import com.rabi.link.recording.TargetWorkerIdentity
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Exercises the installed Android UI against a disposable Relay account. */
class MobileLoginInstrumentation : Instrumentation() {
    private lateinit var arguments: Bundle

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        this.arguments = arguments
        start()
    }

    private fun views(view: View): List<View> = listOf(view) +
        if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()

    private fun launch(openRoute: Boolean = false, openMessages: Boolean = false): Activity {
        check(targetContext.packageName == "com.rabi.link.assistantacceptance")
        // Match MobileUxInstrumentation's explicit foreground launch on devices that block
        // activities started by a background test process. Only fixed test extras go to the shell.
        val monitor = addMonitor(MainActivity::class.java.name, null, false)
        try {
            val command = "am start -n com.rabi.link.assistantacceptance/com.rabi.link.MainActivity" + when {
                openRoute -> " --es route_profile_id fixture-route"
                openMessages -> " --ez open_messages true"
                else -> ""
            }
            android.os.ParcelFileDescriptor.AutoCloseInputStream(uiAutomation.executeShellCommand(command)).use { it.readBytes() }
            val activity = waitForMonitorWithTimeout(monitor, 15_000) ?: error("Could not open the isolated mobile app")
            waitForIdleSync()
            return activity
        } finally {
            removeMonitor(monitor)
        }
    }

    private fun await(label: String, predicate: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 15_000
        while (SystemClock.uptimeMillis() < deadline) {
            var finished = false
            runOnMainSync { finished = predicate() }
            if (finished) return
            SystemClock.sleep(70)
        }
        error("Timed out: $label")
    }

    private fun assertLogin(activity: Activity, expectedServer: String? = null) {
        runOnMainSync {
            val nodes = views(activity.window.decorView)
            check(nodes.filterIsInstance<TextView>().any { it.isShown && it.text == "RabiLink" })
            check(nodes.filterIsInstance<TextView>().any { it.isShown && it.text == "让 Agent 连接我们的一切。" })
            check(nodes.none { it.isShown && it.contentDescription?.toString()?.substringBefore('，') in setOf("首页", "记录", "消息", "设置") })
            if (expectedServer != null) check(serverField(nodes).text.toString() == expectedServer)
        }
    }

    private fun serverField(nodes: List<View>) = nodes.filterIsInstance<EditText>().single { it.hint == "HTTPS 服务器地址" }

    private fun captureLogin(activity: Activity, name: String) {
        if (arguments.getString("captureLogin") != "true") return
        waitForIdleSync()
        runOnMainSync {
            val root = activity.window.decorView
            val picture = Bitmap.createBitmap(root.width, root.height, Bitmap.Config.ARGB_8888)
            root.draw(android.graphics.Canvas(picture))
            File(targetContext.cacheDir, "$name.png").outputStream().use {
                check(picture.compress(Bitmap.CompressFormat.PNG, 100, it))
            }
            picture.recycle()
        }
    }

    private fun checkLoginForm(activity: Activity, server: String) {
        lateinit var nodes: List<View>
        runOnMainSync { nodes = views(activity.window.decorView) }
        val field = serverField(nodes)
        val settings = nodes.filterIsInstance<Button>().single { it.text == "服务器设置" }
        captureLogin(activity, "login")
        runOnMainSync {
            check(!field.isShown && settings.performClick())
        }
        await("server editor expanded") { field.isShown && field.width > 0 }
        captureLogin(activity, "login-expanded")
        runOnMainSync {
            val password = nodes.filterIsInstance<EditText>().single { it.hint == "密码" }
            val eye = nodes.single { it.contentDescription == "显示密码" }
            password.setText("fixture")
            check(password.transformationMethod != null && eye.performClick() && password.transformationMethod == null)
            check(eye.performClick() && password.transformationMethod != null)
            field.setText(server)
            check(password.text.isEmpty())
            check(settings.performClick() && !field.isShown && settings.text == "自定义服务器")
            check(settings.performClick() && field.text.toString() == server)
            check(nodes.filterIsInstance<Button>().single { it.text == "恢复默认" }.performClick())
            check(field.text.toString() == "https://rabiroute.cottongame.com")
            check(settings.performClick() && !field.isShown)
        }
    }

    private fun checkRejectedSession(server: String, accountId: String) {
        RabiLinkRelaySettings.saveAuthenticated(targetContext, server, "expired-fixture-token", accountId)
        launch()
        val application = targetContext.applicationContext as RabiMobileApplication
        await("revoked session returned to login") {
            val current = application.resumedActivity ?: return@await false
            views(current.window.decorView).filterIsInstance<TextView>().any { it.isShown && it.text == "当前连接已失效，请重新登录。" }
        }
        assertLogin(checkNotNull(application.resumedActivity), server)
        check(RabiLinkRelaySettings.accountId(targetContext).isBlank() && !RabiLinkRelaySettings.load(targetContext).configured)
        check(RabiLinkRelaySettings.computers(targetContext).isEmpty())
    }

    private fun verifyRecordingNavigation(messages: Activity) {
        fun click(activity: Activity, label: String) = runOnMainSync {
            val action = views(activity.window.decorView).single {
                it.isShown && it.isClickable && (it.contentDescription == label || (it as? Button)?.text == label)
            }
            check(action.performClick()) { "Could not open $label" }
        }
        fun openFromMessages(label: String, title: String): Activity {
            val monitor = addMonitor(RabiRecordingHubActivity::class.java.name, null, false)
            click(messages, label)
            val activity = checkNotNull(waitForMonitorWithTimeout(monitor, 15_000))
            await(title) { views(activity.window.decorView).filterIsInstance<TextView>().any { it.isShown && it.text == title } }
            return activity
        }
        runOnMainSync {
            val descriptions = views(messages.window.decorView).filter { it.isShown }.map { it.contentDescription?.toString() }
            check("消息，已选择" in descriptions)
            check("记录" !in descriptions)
            check("消息记录" in descriptions && "语音助手" in descriptions)
            check(descriptions.indexOf("设备") >= 0 && descriptions.indexOf("设备") + 1 == descriptions.indexOf("消息记录"))
            check("全天记录" !in descriptions)
        }
        val toolbarDevices = openFromMessages("设备", "设备")
        click(toolbarDevices, "返回")
        await("returned to Messages from Devices") {
            toolbarDevices.isDestroyed && messages.hasWindowFocus()
        }
        click(messages, "消息记录")
        await("message history opens from the Messages toolbar") {
            val nodes = views(messages.window.decorView).filter { it.isShown }
            nodes.filterIsInstance<TextView>().any { it.text == "消息记录" } &&
                nodes.none { it is com.rabi.link.recording.RecordingTimeRuler }
        }
        click(messages, "全天记录")
        await("PC timeline under All-day recording") {
            val nodes = views(messages.window.decorView).filter { it.isShown }
            nodes.filterIsInstance<TextView>().any { it.text == "全天记录" } &&
                nodes.any { it is com.rabi.link.recording.RecordingTimeRuler }
        }
        val capture = openFromMessages("本机采集", "本机采集")
        await("capture action in the local capture page") {
            val nodes = views(capture.window.decorView).filter { it.isShown }
            if (AllDayRecordingSettings.load(targetContext).isAssistantAudioTranscription()) {
                nodes.filterIsInstance<TextView>().any { it.text == "语音助手" }
            } else {
                nodes.any { it.contentDescription == "开始或暂停记录" }
            }
        }
        click(capture, "返回")
        await("returned to the PC timeline") { capture.isDestroyed && messages.hasWindowFocus() }
        click(messages, "返回消息记录")
        await("returned to message history") {
            views(messages.window.decorView).filterIsInstance<TextView>().any { it.isShown && it.text == "消息记录" }
        }

        click(messages, "设置")
        val devices = openFromMessages("设备", "设备")
        click(devices, "返回")
        await("returned to settings from devices") {
            devices.isDestroyed && views(messages.window.decorView).any { it.isShown && it.contentDescription == "设置，已选择" }
        }
    }

    private fun submit(activity: Activity, server: String, username: String, password: String) {
        runOnMainSync {
            val nodes = views(activity.window.decorView)
            val inputs = nodes.filterIsInstance<EditText>()
            check(inputs.size == 3)
            val field = serverField(nodes)
            if (!field.isShown) nodes.filterIsInstance<Button>().single { it.text == "服务器设置" || it.text == "自定义服务器" }.performClick()
            field.setText(server)
            inputs.single { it.hint == "账号" }.setText(username)
            inputs.single { it.hint == "密码" }.setText(password)
            check(nodes.filterIsInstance<Button>().single { it.text == "登录" }.performClick())
        }
    }

    private fun screenshot(name: String) {
        waitForIdleSync()
        val bitmap = checkNotNull(uiAutomation.takeScreenshot())
        File(targetContext.cacheDir, "$name.png").outputStream().use {
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
        bitmap.recycle()
    }

    private fun verifyAccountStatus(activity: Activity) {
        fun statusView(label: String) = views(activity.window.decorView).find {
            it.isShown && it.contentDescription == "我的状态，$label，点按修改"
        }
        await("online account status") { statusView("在线") != null }
        runOnMainSync { check(statusView("在线")?.performClick() == true) }
        val deadline = SystemClock.uptimeMillis() + 5_000L
        var selected = false
        while (!selected && SystemClock.uptimeMillis() < deadline) {
            val choice = uiAutomation.rootInActiveWindow?.findAccessibilityNodeInfosByText("忙碌")
                ?.firstOrNull { it.text?.toString() == "忙碌" }
            if (choice != null) {
                val bounds = Rect()
                choice.getBoundsInScreen(bounds)
                if (!bounds.isEmpty) {
                    val now = SystemClock.uptimeMillis()
                    val down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, bounds.exactCenterX(), bounds.exactCenterY(), 0)
                    val up = MotionEvent.obtain(now, now, MotionEvent.ACTION_UP, bounds.exactCenterX(), bounds.exactCenterY(), 0)
                    try { sendPointerSync(down); sendPointerSync(up) }
                    finally { down.recycle(); up.recycle() }
                    selected = true
                }
            }
            if (!selected) SystemClock.sleep(100)
        }
        check(selected) { "Could not choose Busy in the status picker" }
        await("server-confirmed busy account status") { statusView("忙碌")?.isEnabled == true }
        val relay = RabiLinkRelaySettings.load(targetContext)
        check(com.rabiroute.sdk.RabiRouteSdk().getMobileAccount(relay.baseUrl, relay.token).status ==
            com.rabiroute.sdk.RabiLinkMobileAccountStatus.BUSY)
    }

    private fun verifyChatScreens(nickname: String) {
        val examples = listOf(
            Triple("moon", "月见", "我把旅行清单整理好了，出发前再一起过一遍。"),
            Triple("river", "小川", "明天下午三点方便吗？"),
            Triple("cloud", "青云", "文件已收到，我晚点看看。"),
            Triple("star", "星遥", "今天的笔记已经同步。"),
            Triple("garden", "庭雪", "好呀，周末见。"),
        )
        val routes = JSONArray()
        val store = RabiChatStore(targetContext)
        for ((index, example) in examples.withIndex()) {
            val (id, name, preview) = example
            routes.put(JSONObject().put("id", id).put("name", name).put("agentRoleId", id)
                .put("personaDisplayName", name).put("enabled", true).put("running", true)
                .put("chatAvailable", true).put("messageAdapters", JSONArray(listOf("rabilink")))
                .put("ownerWorkerId", if (index % 2 == 0) "legacy-pc" else "other-pc")
                .put("ownerComputerName", if (index % 2 == 0) "测试电脑 A" else "测试电脑 B"))
            if (id == "moon") {
                store.append("$id-hello", "user", "text", "帮我看看出发前还要准备什么。", "", "", id)
                store.append("$id-note", "user", "text", "记得把相机也加进去。", "", "", id)
            }
            store.append("$id-reply", "assistant", "text", preview, "", "", id)
        }
        store.setPinned("moon", true)
        RabiRouteMetadataCache.save(targetContext, RabiLinkRelaySettings.load(targetContext),
            RabiRouteMetadataCache.decode(routes.toString()))
        val activity = launch(openMessages = true)
        fun currentViews() = views(activity.window.decorView).filter { it.isShown }
        fun hasAccountAvatar() = currentViews().filterIsInstance<ImageView>().any {
            it.contentDescription == "$nickname 的头像" && it.drawable is BitmapDrawable
        }
        await("nickname and account avatar in list") {
            currentViews().filterIsInstance<TextView>().any { it.text == nickname } && hasAccountAvatar()
        }
        verifyAccountStatus(activity)
        await("conversations from both computers") {
            listOf("月见", "小川").all { name -> currentViews().any { it.contentDescription?.startsWith("$name，") == true } }
        }
        screenshot("chat-list")
        runOnMainSync {
            currentViews().filterIsInstance<EditText>().single().setText("月见")
            check(currentViews().none { it.contentDescription?.startsWith("小川，") == true })
            currentViews().first { it.isClickable && it.contentDescription?.startsWith("月见，") == true }.performClick()
        }
        await("conversation header, bubbles and composer") {
            currentViews().filterIsInstance<TextView>().any { it.text == "月见" } &&
                currentViews().filterIsInstance<TextView>().any { it.text.toString() == examples[0].third } &&
                currentViews().any { it.contentDescription == "发送消息" } &&
                currentViews().any { it.contentDescription == "选择图片" } &&
                currentViews().any { it.contentDescription == "添加附件" } && hasAccountAvatar()
        }
        screenshot("chat-detail")
        check(store.unreadCount("moon") == 0 && store.unreadCount("river") > 0)
        runOnMainSync {
            val send = currentViews().first { it.contentDescription == "发送消息" }
            check(!send.isEnabled)
            val composer = currentViews().filterIsInstance<EditText>().single()
            composer.setText("测试草稿")
            check(send.isEnabled && store.draft("moon") == "测试草稿")
            currentViews().first { it.contentDescription == "返回" }.performClick()
        }
        await("list restored with account identity") {
            currentViews().filterIsInstance<TextView>().any { it.text == nickname } && hasAccountAvatar() &&
                currentViews().any { it.contentDescription == "我的状态，忙碌，点按修改" } &&
                currentViews().filterIsInstance<EditText>().singleOrNull()?.text?.toString() == "月见"
        }
        runOnMainSync {
            currentViews().filterIsInstance<EditText>().single().setText("小川")
            currentViews().first { it.isClickable && it.contentDescription?.startsWith("小川，") == true }.performClick()
        }
        val outbound = "模拟器跨电脑投递"
        runOnMainSync {
            currentViews().filterIsInstance<EditText>().single().setText(outbound)
            check(currentViews().first { it.contentDescription == "发送消息" }.performClick())
        }
        await("message accepted for the other PC") {
            store.listForConversation("river").any { it.text == outbound && it.deliveryState == "sent" }
        }
        runOnMainSync { activity.finish() }
    }

    override fun onStart() {
        val result = Bundle()
        try {
            check(targetContext.packageName.endsWith(".assistantacceptance")) { "Isolated debug package required" }
            val server = checkNotNull(arguments.getString("server"))
            val username = checkNotNull(arguments.getString("username"))
            val password = checkNotNull(arguments.getString("password"))
            val accountId = checkNotNull(arguments.getString("accountId"))
            val token = checkNotNull(arguments.getString("token"))
            check(!RabiLinkRelaySettings.load(targetContext).configured) { "The isolated test installation must start empty" }

            val theme = RabiMobileTheme.preference(targetContext)
            check(RabiMobileTheme.save(targetContext, "light"))
            val fresh = launch()
            assertLogin(fresh, "https://rabiroute.cottongame.com")
            checkLoginForm(fresh, server)
            val notification = Intent(targetContext, MainActivity::class.java).putExtra("route_profile_id", "fixture-route")
            runOnMainSync { fresh.startActivity(notification) }
            waitForIdleSync()
            assertLogin(fresh)
            check(RabiMobileTheme.save(targetContext, "dark"))
            val loginMonitor = addMonitor(MainActivity::class.java.name, null, false)
            // Open the real recording activity while the app is still visible. Finish the
            // caller so only a new login activity created by the recording gate can pass.
            val redirected = try {
                runOnMainSync {
                    fresh.startActivity(Intent(fresh, RabiRecordingHubActivity::class.java))
                    fresh.finish()
                }
                waitForMonitorWithTimeout(loginMonitor, 15_000) ?: error("Recording shortcut did not return to login")
            } finally {
                removeMonitor(loginMonitor)
            }
            check(redirected !== fresh && redirected.intent.flags and Intent.FLAG_ACTIVITY_CLEAR_TOP != 0)
            await("recording shortcut redirected to a new login") {
                fresh.isDestroyed && (targetContext.applicationContext as RabiMobileApplication).resumedActivity === redirected
            }
            assertLogin(redirected)
            check(RabiMobileTheme.isDark())
            captureLogin(redirected, "login-dark")
            runOnMainSync { redirected.finish() }
            await("redirected login closed") { redirected.isDestroyed }
            check(RabiMobileTheme.save(targetContext, theme))
            result.putString("loginGate", "PASS: fresh launch, light/dark, server disclosure and reset, password visibility, message link and recording shortcut")

            val login = launch(openRoute = true)
            submit(login, server, username, "incorrect-fixture-password")
            await("wrong password rejected") {
                views(login.window.decorView).filterIsInstance<TextView>().any { it.text == "账号或密码不正确。" }
            }
            assertLogin(login, server)
            check(RabiLinkRelaySettings.accountId(targetContext).isBlank())
            submit(login, server, username, password)
            await("correct password opened original message link") {
                RabiConversationTarget.load(targetContext) == "fixture-route" &&
                    views(login.window.decorView).any { it.isShown && it.contentDescription == "返回" }
            }
            check(RabiLinkRelaySettings.accountId(targetContext) == accountId)
            check(RabiLinkRelaySettings.load(targetContext).token == token)
            result.putString("credentials", "PASS: wrong password remained gated and correct password restored the requested conversation")
            runOnMainSync { login.finish() }
            await("conversation closed") { login.isDestroyed }

            RabiLinkRelaySettings.save(targetContext, server, "expired-fixture-token")
            val expired = launch(openRoute = true)
            await("invalid legacy token rejected") {
                views(expired.window.decorView).filterIsInstance<TextView>().any { it.text == "旧连接已失效，请用账号和密码登录。" }
            }
            assertLogin(expired, server)
            check(RabiLinkRelaySettings.accountId(targetContext).isBlank())
            runOnMainSync { expired.finish() }
            await("expired login closed") { expired.isDestroyed }

            RabiLinkRelaySettings.save(targetContext, server, token)
            TargetWorkerIdentity.save(targetContext, server, token, "legacy-pc")
            val saved = RabiLinkRelaySettings.load(targetContext)
            val restored = launch()
            await("the legacy account opened Home") {
                views(restored.window.decorView).any { it.isShown && it.contentDescription == "首页，已选择" }
            }
            check(RabiLinkRelaySettings.accountId(targetContext) == accountId)
            check(RabiLinkRelaySettings.load(targetContext) == saved)
            check(TargetWorkerIdentity.load(targetContext, server, token) == "legacy-pc")
            if (arguments.getString("loginOnly") == "true") {
                runOnMainSync { restored.finish() }
                await("restored app closed") { restored.isDestroyed }
                RabiLinkRelaySettings.signOut(targetContext)
                val signedOut = launch()
                assertLogin(signedOut, server)
                runOnMainSync { signedOut.finish() }
                await("signed-out app closed") { signedOut.isDestroyed }
                RabiLinkRelaySettings.saveAuthenticated(targetContext, server, "", accountId)
                val incomplete = launch()
                assertLogin(incomplete, server)
                runOnMainSync { incomplete.finish() }
                await("incomplete account closed") { incomplete.isDestroyed }
                RabiLinkRelaySettings.saveAuthenticated(targetContext, "http://127.0.0.1:1", "offline-fixture-token", accountId)
                val offline = launch()
                await("verified offline session opened Home") {
                    views(offline.window.decorView).any { it.isShown && it.contentDescription == "首页，已选择" }
                }
                check(RabiLinkRelaySettings.accountId(targetContext) == accountId)
                runOnMainSync { offline.finish() }
                await("offline app closed") { offline.isDestroyed }
                checkRejectedSession(server, accountId)
                result.putString("sessions", "PASS: default server, custom server, legacy verification, sign-out, offline, incomplete and revoked sessions")
                finish(Activity.RESULT_OK, result)
                return
            }
            runOnMainSync {
                views(restored.window.decorView).first { it.isShown && it.contentDescription == "消息" }.performClick()
            }
            verifyRecordingNavigation(restored)
            runOnMainSync { restored.finish() }
            result.putString("legacy", "PASS: expired token remained gated and valid token opened Messages with the original account and connection")
            result.putString("recordingNavigation", "PASS: Devices is left of history and opens directly from Messages and Settings")
            arguments.getString("expectedNickname")?.let { nickname ->
                await("restored app closed") { restored.isDestroyed }
                verifyChatScreens(nickname)
                result.putString("chatUi", "PASS: Relay nickname, avatar and saved status, conversations on two computers, chat and back to list")
            }
            finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("error", error.stackTraceToString())
            finish(Activity.RESULT_CANCELED, result)
        }
    }
}
