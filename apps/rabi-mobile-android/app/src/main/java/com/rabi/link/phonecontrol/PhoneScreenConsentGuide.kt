package com.rabi.link.phonecontrol

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.rabi.link.R
import com.rabi.link.RabiMobileApplication
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

object PhoneScreenConsentGuide {
    private const val CHANNEL = "remote_screen_consent"
    private const val NOTICE_ID = 3910
    private const val NOTICE_DURATION_MS = 60_000L

    @JvmStatic
    fun request(context: Context, guard: Runnable): String {
        val app = context.applicationContext as RabiMobileApplication
        val request = FutureTask {
            guard.run()
            show(app)
        }
        app.mainExecutor.execute(request)
        try {
            return request.get(3, TimeUnit.SECONDS)
        } catch (error: ExecutionException) {
            throw (error.cause ?: error)
        } catch (error: TimeoutException) {
            return "guide-unconfirmed"
        } finally {
            request.cancel(false)
        }
    }

    private fun show(app: RabiMobileApplication): String {
        if (PhoneScreenShareService.current() != null) return "sharing"
        val guide = Intent(app, PhoneScreenShareActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val foreground = app.resumedActivity
        if (foreground != null && !foreground.isFinishing && foreground.hasWindowFocus() &&
            !app.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
            if (foreground !is PhoneScreenShareActivity) foreground.startActivity(guide)
            return "guide-opened"
        }

        val notifications = app.getSystemService(NotificationManager::class.java)
        notifications.createNotificationChannel(NotificationChannel(CHANNEL, "远程控制请求", NotificationManager.IMPORTANCE_HIGH))
        if (!notifications.areNotificationsEnabled() ||
            notifications.getNotificationChannel(CHANNEL).importance == NotificationManager.IMPORTANCE_NONE) {
            return "notifications-disabled"
        }
        val openGuide = PendingIntent.getActivity(app, NOTICE_ID, guide, PendingIntent.FLAG_IMMUTABLE)
        notifications.notify(NOTICE_ID, Notification.Builder(app, CHANNEL)
            .setSmallIcon(R.drawable.rabiroute_icon)
            .setContentTitle("手机远程控制请求")
            .setContentText("点此打开屏幕共享引导")
            .setContentIntent(openGuide)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setTimeoutAfter(NOTICE_DURATION_MS)
            .build())
        return "notification-posted"
    }

    internal fun dismiss(context: Context) {
        context.getSystemService(NotificationManager::class.java).cancel(NOTICE_ID)
    }
}
