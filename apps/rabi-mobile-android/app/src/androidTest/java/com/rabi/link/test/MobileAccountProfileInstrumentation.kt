package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.core.content.FileProvider
import com.rabi.link.MainActivity
import com.rabi.link.RabiLinkRelaySettings
import com.rabiroute.sdk.RabiRouteSdk
import java.io.File

/** Exercises the real profile UI against an isolated Relay account. */
class MobileAccountProfileInstrumentation : Instrumentation() {
    private lateinit var args: Bundle

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        args = arguments
        start()
    }

    override fun onStart() {
        val report = Bundle()
        try {
            val relay = requireNotNull(args.getString("relay"))
            val token = requireNotNull(args.getString("token"))
            val accountId = requireNotNull(args.getString("accountId"))
            val username = "mobile-profile-fixture"
            val sdk = RabiRouteSdk()
            RabiLinkRelaySettings.saveAuthenticated(targetContext, relay, token, accountId)
            val exports = File(targetContext.cacheDir, "recording-exports").apply { mkdirs() }
            val photo = File(exports, "account-profile-fixture.png")
            val bitmap = Bitmap.createBitmap(480, 320, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.BLUE)
            photo.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
            bitmap.recycle()
            val image = FileProvider.getUriForFile(targetContext, "${targetContext.packageName}.files", photo)
            startActivitySync(Intent(targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val picker = IntentFilter(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                addDataType("image/*")
            }
            val monitor = addMonitor(picker,
                ActivityResult(Activity.RESULT_OK, Intent().setData(image)), true)

            click(await("own avatar") { it.isClickable && it.contentDescription?.toString() == "$username 的头像" })
            awaitText("个人资料")
            awaitText("退出登录")
            val nickname = await("nickname field") { it.isEditable && it.isEnabled }
            check(nickname.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "移动端昵称")
            }))
            click(awaitText("更换头像"))
            val save = await("enabled save") { it.text?.toString() == "保存" && it.isEnabled }
            check(monitor.hits == 1)
            removeMonitor(monitor)
            val screenshot = File(targetContext.cacheDir, "mobile-account-profile.png")
            uiAutomation.takeScreenshot()?.let { shot ->
                screenshot.outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
                shot.recycle()
            }
            click(save)
            val avatar = await("updated avatar") { it.isClickable && it.contentDescription?.toString() == "移动端昵称 的头像" }
            val saved = sdk.getMobileAccount(relay, token)
            check(saved.id == accountId && saved.nickname == "移动端昵称" && !saved.avatarPng.isNullOrBlank())

            click(avatar)
            click(awaitText("退出登录"))
            click(awaitText("取消"))
            check(RabiLinkRelaySettings.accountId(targetContext) == accountId)
            click(awaitText("退出登录"))
            awaitText("退出后，这台手机上的 RabiLink 连接和全天记录会停止。")
            click(await("confirm logout") { it.text?.toString() == "退出登录" && it.isClickable })
            awaitText("登录")
            check(RabiLinkRelaySettings.accountId(targetContext).isEmpty())
            check(!RabiLinkRelaySettings.load(targetContext).configured)
            check(RabiLinkRelaySettings.computers(targetContext).isEmpty())
            report.putString("result", "PASS: profile, image selection, nickname, Relay readback, cancel and sign out")
            finish(Activity.RESULT_OK, report)
        } catch (failure: Throwable) {
            report.putString("failure", failure.stackTraceToString())
            finish(Activity.RESULT_CANCELED, report)
        }
    }

    private fun click(node: AccessibilityNodeInfo) = check(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))

    private fun awaitText(text: String) = await(text) { it.text?.toString() == text }

    private fun await(label: String, match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
        val deadline = SystemClock.elapsedRealtime() + 15000L
        while (SystemClock.elapsedRealtime() < deadline) {
            uiAutomation.rootInActiveWindow?.let { find(it, match) }?.let { return it }
            SystemClock.sleep(100)
        }
        error("Timed out waiting for $label")
    }

    private fun find(node: AccessibilityNodeInfo, match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        if (node.isVisibleToUser && match(node)) return node
        for (i in 0 until node.childCount) node.getChild(i)?.let { find(it, match) }?.let { return it }
        return null
    }
}
