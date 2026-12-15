package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebView
import com.rabi.link.MainActivity
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.assistant.MobileAssistantActivity
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Verifies the real Android Activity/WebView/permission and SDK loop with generated test audio and a fake RabiLink endpoint. */
class MobileAssistantInstrumentation : Instrumentation() {
    private var canvasOnly = false
    private var asrSetupOnly = false
    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        canvasOnly = arguments.getString("canvasOnly") == "true"
        asrSetupOnly = arguments.getString("asrSetupOnly") == "true"
        start()
    }

    private fun descendants(view: View): List<View> =
        listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { descendants(view.getChildAt(it)) } else emptyList()

    private fun await(label: String, predicate: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 22_000
        while (SystemClock.uptimeMillis() < end) {
            if (predicate()) return
            SystemClock.sleep(180)
        }
        error("Timed out: " + label)
    }

    private fun eval(view: WebView, code: String): String {
        val done = CountDownLatch(1)
        var result = ""
        runOnMainSync {
            view.evaluateJavascript(code) { result = it; done.countDown() }
        }
        check(done.await(5, TimeUnit.SECONDS))
        return result
    }

    override fun onStart() {
        val report = Bundle()
        var result = Activity.RESULT_OK
        var host: Activity? = null
        var mobile: Activity? = null
        try {
            check(targetContext.packageName.endsWith(".assistantacceptance")) { "Isolated debug package required" }
            RabiLinkRelaySettings.saveAuthenticated(targetContext, "http://127.0.0.1:1", "assistant-fixture", "assistant-fixture-account")
            host = startActivitySync(Intent(targetContext, MainActivity::class.java)
                .putExtra("open_messages", true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            val monitor = addMonitor(MobileAssistantActivity::class.java.name, null, false)
            lateinit var workspace: WebView
            runOnMainSync { workspace = descendants(host!!.window.decorView).filterIsInstance<WebView>().first() }
            await("assistant navigation button") {
                eval(workspace, "Boolean(document.querySelector('#shortcuts button[aria-label=语音助手]'))") == "true"
            }
            eval(workspace, "document.querySelector('#shortcuts button[aria-label=语音助手]').click()")
            mobile = waitForMonitorWithTimeout(monitor, 10_000) ?: error("Assistant entry did not open")
            removeMonitor(monitor)
            lateinit var view: WebView
            runOnMainSync { view = descendants(mobile!!.window.decorView).filterIsInstance<WebView>().single() }
            await("unpaired connection hint") { eval(view, "document.getElementById('issue')?.textContent").contains("选择一台") }
            report.putString("entry", "passed")
            report.putString("unpaired", "passed")

            if (asrSetupOnly) {
                fun control(label: String) = uiAutomation.rootInActiveWindow
                    ?.findAccessibilityNodeInfosByText(label)?.firstOrNull { it.text?.toString() == label }
                eval(view, "document.getElementById('asrSettings').click()")
                fun assertFailure() {
                    await("ASR recovery actions") {
                        control("重新读取")?.isEnabled == true && control("连接设置")?.isEnabled == true &&
                            control("保存")?.isEnabled == false
                    }
                }
                assertFailure()
                check(control("重新读取")?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
                waitForIdleSync()
                assertFailure()
                val settings = addMonitor(MainActivity::class.java.name, null, false)
                check(control("连接设置")?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
                val opened = waitForMonitorWithTimeout(settings, 8000) ?: error("Connection settings did not open")
                check(opened.intent.getBooleanExtra("open_settings", false))
                removeMonitor(settings)
                runOnMainSync { opened.finish() }
                report.putString("asrSetup", "passed")
                return
            }

            if (canvasOnly) {
                uiAutomation.grantRuntimePermission(targetContext.packageName, android.Manifest.permission.RECORD_AUDIO)
                val fixture = Fixture(view, canvasOnly = true)
                runOnMainSync {
                    view.removeJavascriptInterface("RabiMobile")
                    view.addJavascriptInterface(fixture, "RabiMobile")
                    view.reload()
                }
                await("voice lobby ready") { eval(view, "document.querySelector('#start').disabled") == "false" }
                eval(view, "document.querySelector('#start').click()")
                verifyCanvas(view, fixture)
                report.putString("canvas", "PASS: shared drawing, inline history, zoom and close with original session and revision")
                return
            }

            runOnMainSync {
                val permission = android.Manifest.permission.RECORD_AUDIO
                if (targetContext.checkSelfPermission(permission) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    mobile!!.requestPermissions(arrayOf(permission), 20)
                }
                view.webChromeClient = object : WebChromeClient() {
                    override fun onPermissionRequest(request: PermissionRequest) {
                        if (request.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                            && targetContext.checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                            request.grant(request.resources)
                        } else request.deny()
                    }
                }
            }
            await("microphone permission dialog") {
                if (targetContext.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) return@await true
                val root = uiAutomation.rootInActiveWindow ?: return@await false
                val identities = listOf("com.android.permissioncontroller", "com.google.android.permissioncontroller")
                identities.flatMap { root.findAccessibilityNodeInfosByViewId(it + ":id/permission_allow_foreground_only_button") }
                    .firstOrNull()?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
            }

            val scripted = Fixture(view)
            runOnMainSync {
                view.removeJavascriptInterface("RabiMobile")
                view.addJavascriptInterface(scripted, "RabiMobile")
                view.reload()
            }
            await("RabiLink fixture ready") { eval(view, "document.querySelector('#start').disabled") == "false" }
            check(eval(view, "document.querySelector('#waveform').hidden") == "true")
            check(eval(view, "document.querySelector('#composer').hidden && !document.querySelector('#personaPicker').hidden") == "true")
            eval(view, "document.querySelector('#personaSelected').click(); document.querySelectorAll('#personaOptions button')[1].click()")
            await("selected persona becomes the start target") {
                eval(view, "document.querySelector('#personaSelected').textContent==='搭档' && !document.querySelector('#start').disabled") == "true"
            }
            check(eval(view, """
                (() => {
                    const dock = document.getElementById('backgroundDock');
                    if (dock.hidden || dock.open) return false;
                    dock.querySelector('summary').click();
                    window.mobileBackgroundTranscripts([{text:'后台成稿',time:Date.now()}]);
                    const text = document.getElementById('backgroundRows').textContent;
                    dock.querySelector('summary').click();
                    return text.includes('后台成稿') && !dock.open;
                })()
            """.trimIndent()) == "true")
            report.putString("backgroundTranscript", "passed")
            val inject = """
              (() => {
                const md = navigator.mediaDevices;
                const get = md.getUserMedia.bind(md);
                md.getUserMedia = async (...args) => {
                  const real = await get(...args);
                  const context = new AudioContext();
                  await context.resume();
                  const src = context.createOscillator();
                  const gain = context.createGain();
                  const destination = context.createMediaStreamDestination();
                  src.frequency.value=345;
                  gain.gain.value=0;
                  src.connect(gain);
                  gain.connect(destination);
                  src.start();
                  window.fixtureTone=() => {
                    gain.gain.value=0.25;
                    setTimeout(() => gain.gain.value=0,320);
                  };
                  window.fixtureRelease=() => {
                    real.getTracks().forEach(track=>track.stop());
                    destination.stream.getTracks().forEach(track=>track.stop());
                    void context.close();
                  };
                  return destination.stream;
                };
                document.querySelector('#start').click();
                return true;
              })()
            """.trimIndent()
            check(eval(view, inject) == "true")
            await("microphone listening") {
                eval(view, "Boolean(window.fixtureTone) && document.querySelector('#status').textContent==='正在聆听'") == "true"
            }
            report.putString("recordPermission", "android-dialog-granted")
            check(eval(view, "document.querySelector('#waveform').hidden") == "false")
            check(eval(view, "!document.querySelector('#composer').hidden && document.querySelector('#voiceLobby').hidden") == "true")
            eval(view, "window.fixtureTone()")
            try {
                await("first waveform/transcript/auto submit and playback") {
                    scripted.admissions.get() == 1 && scripted.synthesis.get() == 1 &&
                        eval(view, "!document.querySelector('#playing').hidden && Boolean(document.querySelector('mark'))") == "true"
                }
            } catch (error: Throwable) {
                report.putString("playbackState", "admitted=${scripted.admissions.get()}, synthesized=${scripted.synthesis.get()}, " +
                    eval(view, "document.querySelector('#issue').textContent"))
                throw error
            }
            eval(view, "window.fixtureTone()")
            await("second recognized turn interrupts previous playback") {
                scripted.admissions.get() == 2 && scripted.synthesis.get() == 2
            }
            await("second response rendered") { eval(view, "document.querySelector('#history').textContent").contains("测试回复二") }
            await("stop current playback control") { eval(view, "!document.querySelector('#interrupt').hidden") == "true" }
            eval(view, "document.querySelector('#interrupt').click()")
            await("stop current playback retains realtime recognition") {
                eval(view, "document.querySelector('#interrupt').hidden && !document.querySelector('#voiceActions').hidden") == "true"
            }
            check(scripted.sentObservation)
            report.putString("fixtureFullDuplex", "2 admitted, 2 playback requests")
            eval(view, "document.querySelector('#older').click()")
            await("older history") { eval(view, "document.querySelector('#history').textContent").contains("更早的消息") }
            eval(view, "document.querySelector('#mute').click()")
            check(eval(view, "document.querySelector('#mute').getAttribute('aria-pressed')") == "\"true\"")
            eval(view, """document.querySelector('#messageText').value = '手机文字'; document.querySelector('#messageText').dispatchEvent(new Event('input')); document.querySelector('#sendText').click()""")
            await("typed reply in the active chat") {
                scripted.textAdmissions.get() == 1 && eval(view, "document.querySelector('#history').textContent").contains("文字回复")
            }
            check(scripted.synthesis.get() == 2)
            eval(view, "document.querySelector('#clearContext').click(); document.querySelector('#keepContext').click()")
            check(!scripted.contextCleared)
            eval(view, "document.querySelector('#clearContext').click(); document.querySelector('#confirmClear').click()")
            await("confirmed clear of the shared session") {
                scripted.contextCleared && eval(view, "document.querySelector('#history').children.length") == "0"
            }
            report.putString("conversationParity", "older history, typed reply without playback, cancel and confirm context clear")
            eval(view, "window.fixtureRelease(); if (document.querySelector('#enabled').checked) document.querySelector('#enabled').click()")
            await("lobby restored after turning voice off") {
                eval(view, "document.querySelector('#composer').hidden && !document.querySelector('#voiceLobby').hidden") == "true"
            }
            eval(view, "document.querySelector('#back').click()")
            await("assistant exited") { mobile!!.isFinishing || mobile!!.isDestroyed }
            report.putString("exit", "passed")
        } catch (error: Throwable) {
            result = Activity.RESULT_CANCELED
            report.putString("error", error.stackTraceToString())
        } finally {
            runOnMainSync { mobile?.finish(); host?.finish() }
            finish(result, report)
        }
    }

    private fun verifyCanvas(view: WebView, fixture: Fixture) {
        val paintCheck = """
            (() => {
              const canvas = document.querySelector('#activeCanvas canvas');
              const pixels = canvas?.getContext('2d').getImageData(0,0,960,540).data;
              return canvas?.width === 960 && canvas?.height === 540 &&
                pixels?.some((value, index) => index % 4 === 1 && value > 100) &&
                document.querySelector('#history canvas') !== null;
            })()
        """.trimIndent()
        await("persistent and historical canvases painted") { eval(view, paintCheck) == "true" }
        eval(view, "document.querySelector('#activeCanvas button').click()")
        await("canvas zoom") { eval(view, "document.querySelector('#canvasZoom').open && document.querySelector('#canvasZoomDrawing').width === 960") == "true" }
        eval(view, "requestAnimationFrame(() => requestAnimationFrame(() => { window.fixtureCanvasFrameReady = true }))")
        await("canvas frame presented") { eval(view, "window.fixtureCanvasFrameReady === true") == "true" }
        val screenshot = uiAutomation.takeScreenshot() ?: error("Could not capture the rendered canvas")
        java.io.File(targetContext.cacheDir, "mobile-assistant-canvas.png").outputStream().use {
            screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        screenshot.recycle()
        eval(view, "document.querySelector('#canvasZoomClose').click()")
        check(eval(view, "document.querySelector('#canvasZoom').open") == "false")
        eval(view, "Array.from(document.querySelectorAll('#activeCanvas button')).find(button => button.textContent === '关闭').click()")
        await("original active canvas closed and snapshot retained") {
            fixture.canvasClosed &&
                eval(view, "document.querySelector('#activeCanvas').hidden && document.querySelectorAll('#history canvas').length === 2") == "true"
        }
    }

    class Fixture(private val view: WebView, private val canvasOnly: Boolean = false) {
        val admissions = AtomicInteger()
        val synthesis = AtomicInteger()
        private val transcripts = AtomicInteger()
        private val accepted = linkedMapOf<String, Int>()
        @Volatile var sentObservation = false
        @Volatile var canvasClosed = false
            private set

        private fun canvas(id: String, persistent: Boolean, visible: Boolean, revision: Int): JSONObject =
            JSONObject().put("revision", revision).put("visible", visible).put("persistent", persistent)
                .put("responseId", id).put("document", JSONObject("""
                    {"title":"流程与图表","description":"用同一份画布文档在手机上绘制。","nodes":[
                      {"kind":"rect","x":28,"y":60,"width":200,"height":90,"text":"输入"},
                      {"kind":"arrow","x":235,"y":70,"width":100,"height":64,"direction":"right"},
                      {"kind":"ellipse","x":345,"y":60,"width":220,"height":90,"text":"输出"},
                      {"kind":"chart","x":30,"y":180,"width":900,"height":320,"chartType":"bar","title":"示例数据","labels":["A","B","C"],"series":[{"name":"数量","values":[3,9,6]}]}
                    ]}
                """.trimIndent()))

        @Volatile private var voiceEnabled = true
        @Volatile var contextCleared = false
            private set
        val textAdmissions = AtomicInteger()
        @Volatile private var typedId: String? = null
        @Volatile private var personaId = "voice"
        private val sessionId get() = if (contextCleared) "new-fixture-session" else "fixture-session"
        @JavascriptInterface fun voiceEnabled() = voiceEnabled
        @JavascriptInterface fun setVoiceEnabled(enabled: Boolean) { voiceEnabled = enabled }
        @JavascriptInterface fun microphoneAvailable() = true
        @JavascriptInterface fun close() = view.post { (view.context as Activity).finish() }

        @JavascriptInterface fun send(id: String, operation: String, body: String) {
            val input = JSONObject(body)
            val output = when(operation) {
                "state" -> {
                    val personaLabel = if (personaId == "partner") "搭档" else "测试人格"
                    """{"sessionId":"$sessionId","settings":{"voiceEnabled":true},"capabilities":{"mobileVoiceSubmit":true,"mobileTextSubmit":true,"mobilePersonaSelection":true,"messageHistory":true,"contextManagement":true},"hostSettings":{"personaId":"$personaId","personaLabel":"$personaLabel","personas":[{"id":"voice","label":"测试人格"},{"id":"partner","label":"搭档"}],"asrSource":"host","asrModel":"fixture","ttsSource":"host","ttsModel":"fixture","voiceReady":true}}"""
                }
                "select-persona" -> {
                    check(input.getString("sessionId") == sessionId && input.getString("personaId") == "partner")
                    personaId = "partner"
                    """{"saved":true}"""
                }
                "asr" -> {
                    check(input.getString("sessionId") == "fixture-session" && input.getString("source") == "active")
                    val data = Base64.decode(input.getString("audio"), Base64.NO_WRAP)
                    check(data.size in 45..100000 && String(data,0,4) == "RIFF")
                    """{"text":"测试语音${transcripts.incrementAndGet()}","additions":{"emotion":"happy","age":"31","confidence":"0.9"}}"""
                }
                "submit" -> {
                    val requestId = input.getString("requestId")
                    check(input.getString("sessionId") == sessionId)
                    if (input.getString("action") == "mobile-text-submit") {
                        check(input.getString("text") == "手机文字")
                        typedId = requestId
                        textAdmissions.incrementAndGet()
                    } else {
                        check(input.getString("action") == "mobile-voice-submit")
                        val fields = input.getJSONObject("observation")
                        sentObservation = fields.getString("emotion") == "happy" && fields.getInt("age") == 31 &&
                            fields.getDouble("confidence") == 0.9
                        check(accepted.put(requestId, admissions.incrementAndGet()) == null)
                    }
                    JSONObject().put("accepted",true).put("sessionId",sessionId).put("requestId",requestId).toString()
                }
                "history" -> {
                    check(accepted.containsKey(input.getString("before")))
                    """{"sessionId":"$sessionId","hasMore":false,"messages":[{"id":"older","role":"assistant","text":"更早的消息"}]}"""
                }
                "clear-context" -> {
                    check(input.getString("sessionId") == sessionId && input.getBoolean("confirm"))
                    accepted.clear()
                    typedId = null
                    contextCleared = true
                    """{"sessionId":"$sessionId"}"""
                }
                "close-canvas" -> {
                    check(canvasOnly && input.getString("sessionId") == "fixture-session" && input.getInt("revision") == 2)
                    canvasClosed = true
                    canvas("chart-live", true, false, 3).toString()
                }
                "messages" -> if (canvasOnly) JSONObject().put("sessionId", "fixture-session")
                    .put("canvas", canvas("chart-live", true, !canvasClosed, if (canvasClosed) 3 else 2))
                    .put("messages", org.json.JSONArray(listOf(
                        JSONObject().put("id", "chart-history").put("role", "assistant").put("text", "")
                            .put("canvas", canvas("chart-history", false, false, 1)),
                        JSONObject().put("id", "chart-live").put("role", "assistant").put("text", "图形已绘制")
                            .put("canvas", canvas("chart-live", true, !canvasClosed, 2))
                    ))).toString()
                else JSONObject().put("sessionId",sessionId).put("hasMore",accepted.isNotEmpty())
                    .put("messages",org.json.JSONArray(accepted.entries.sortedBy { it.value }.flatMap { (request, index) ->
                        val answer = if(index == 1) "测试回复一。" else "测试回复二。"
                        listOf(JSONObject().put("id",request).put("role","user").put("text","测试语音${index}").put("status","completed"),
                            JSONObject().put("id","reply-${request}").put("role","assistant").put("text",answer).put("status","completed"))
                    } + listOfNotNull(typedId?.let { requestId -> JSONObject().put("id","reply-$requestId").put("role","assistant")
                        .put("text","文字回复").put("status","completed") }))).toString()
                "tts" -> {
                    synthesis.incrementAndGet()
                    val bytes = ByteBuffer.allocate(44 + 8 * 16000 * 2).order(ByteOrder.LITTLE_ENDIAN)
                    val length = bytes.capacity() - 44
                    bytes.put("RIFF".toByteArray()).putInt(length + 36).put("WAVEfmt ".toByteArray()).putInt(16)
                    bytes.putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
                    bytes.put("data".toByteArray()).putInt(length)
                    repeat(length/2) { bytes.putShort((kotlin.math.sin(it*0.13)*1000).toInt().toShort()) }
                    Base64.encodeToString(bytes.array(), Base64.NO_WRAP)
                }
                else -> error("Unexpected test operation")
            }
            view.post { view.evaluateJavascript("window.mobileReply(" + JSONObject.quote(id) + ",true," + JSONObject.quote(output) + ")", null) }
        }
    }
}
