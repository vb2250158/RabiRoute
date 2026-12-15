package com.rabi.link.test

import android.app.Activity
import android.app.ActivityOptions
import android.app.Instrumentation
import android.content.Intent
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.media.ImageReader
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.assistant.MobileAssistantActivity
import com.rabiroute.sdk.RabiRouteSdk
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Read-only acceptance on a signed-in phone. No switch, priority or recording setting is changed. */
class VoiceDirectoryInstrumentation : Instrumentation() {
    override fun onCreate(arguments: Bundle?) { super.onCreate(arguments); start() }

    override fun onStart() {
        val result = Bundle()
        var code = Activity.RESULT_CANCELED
        val frames = HandlerThread("voice-directory-frames").apply { start() }
        val reader = ImageReader.newInstance(1080, 2160, PixelFormat.RGBA_8888, 3)
        reader.setOnImageAvailableListener({ it.acquireLatestImage()?.close() }, Handler(frames.looper))
        val display = targetContext.getSystemService(DisplayManager::class.java)
            .createVirtualDisplay("Voice directory test", 1080, 2160, 420, reader.surface,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY)
        var activity: Activity? = null
        try {
            val relay = RabiLinkRelaySettings.load(targetContext)
            check(relay.configured) { "No signed-in connection" }
            val options = ActivityOptions.makeBasic().setLaunchDisplayId(display.display.displayId)
            val host = startActivitySync(Intent(targetContext, MobileAssistantActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_MULTIPLE_TASK), options.toBundle())
            activity = host
            check(host.display?.displayId == display.display.displayId)
            fun web(view: View): WebView? {
                if (view is WebView) return view
                if (view is ViewGroup) for (i in 0 until view.childCount) web(view.getChildAt(i))?.let { return it }
                return null
            }
            lateinit var browser: WebView
            runOnMainSync { browser = checkNotNull(web(host.window.decorView)) }
            fun eval(js: String): String {
                val ready = CountDownLatch(1)
                var value = ""
                runOnMainSync { browser.evaluateJavascript(js) { value = it; ready.countDown() } }
                check(ready.await(4, TimeUnit.SECONDS))
                return value
            }
            fun await(js: String) {
                val deadline = SystemClock.elapsedRealtime() + 25_000
                while (eval(js) != "true") {
                    check(SystemClock.elapsedRealtime() < deadline) { "Timed out checking $js" }
                    SystemClock.sleep(200)
                }
            }
            await("!!document.querySelector('#computers')")
            await("!document.querySelector('#refresh.refreshing') && document.querySelector('#computerCount').textContent.includes('/')")
            val directory = RabiRouteSdk().getMobileState(relay.baseUrl, relay.token)
            val expected = directory.workers.distinctBy { it.id }
            val count = eval("document.querySelectorAll('#computers li').length").toInt()
            val online = eval("document.querySelectorAll('#computers .online').length").toInt()
            val asr = eval("document.querySelectorAll('#computers .asr.yes').length").toInt()
            result.putInt("computers", count)
            result.putInt("online", online)
            result.putInt("providers", asr)
            check(count == expected.size && online == expected.count { it.online })
            check(asr == expected.count { pc ->
                val caps = pc.rawJson.optJSONArray("capabilities")
                caps != null && (0 until caps.length()).any { caps.optString(it) == "asr" }
            })
            if (count > 0) {
                eval("document.querySelector('#computers summary').click()")
                await("!!document.querySelector('#computers details[open]')")
            }
            eval("document.querySelector('#settingsButton').click();document.querySelector('#modelSettings summary').click()")
            await("document.querySelectorAll('#modelMachines .pc').length === $count")
            check(eval("document.querySelectorAll('#modelMachines button:disabled').length") == (count - online).toString())
            result.putString("result", "PASS")
            code = Activity.RESULT_OK
        } catch (error: Throwable) {
            result.putString("failure", error.javaClass.simpleName + " at " + error.stackTrace.firstOrNull())
        } finally {
            activity?.let { host -> runOnMainSync { host.finishAndRemoveTask() } }
            display.release()
            reader.close()
            frames.quitSafely()
            finish(code, result)
        }
    }
}
