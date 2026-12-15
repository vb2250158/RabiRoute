package com.rabi.link.modules.rokid

import android.app.Activity
import android.content.Intent
import com.rokid.sprite.aiapp.externalapp.auth.AuthorizationHelper

/** One foreground fallback per service outage. Bluetooth and install failures are separate. */
internal class CompanionWakeGate {
    private var pending = false
    private var attempted = false
    private var lastLaunch: Long? = null

    fun unavailable() { if (!attempted) pending = true }
    fun reset() { pending = false; attempted = false }

    fun take(now:Long, foreground:Boolean, enabled:Boolean, serviceReady:Boolean):Boolean {
        if (!enabled || serviceReady) { reset(); return false }
        if (!pending || attempted || !foreground) return false
        if (lastLaunch?.let { now-it < 60000L } == true) return false
        pending = false
        attempted = true
        lastLaunch = now
        return true
    }
}

/** Resolve only the companion selected by the active CXR-L SDK. */
internal object RokidCompanion {
    fun packageName(global:Boolean) =
        if (global) "com.rokid.sprite.global.aiapp" else "com.rokid.sprite.aiapp"

    fun open(activity:Activity):String {
        val target = packageName(AuthorizationHelper.isConnectHiRokid())
        val intent = activity.packageManager.getLaunchIntentForPackage(target)
            ?: return "请先安装或启用乐奇 App"
        if (intent.component?.packageName != target) return "无法打开乐奇 App"
        return try {
            activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            "正在启动乐奇 App…"
        } catch (_: RuntimeException) {
            "请打开乐奇 App 后重试"
        }
    }
}
