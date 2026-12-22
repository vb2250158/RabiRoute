package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import com.rabi.link.modules.rokid.RokidGlassesActivity
import com.rabi.link.protocol.GlassWidgets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Run only on the isolated AVD. Edits a local layout, never starts a hardware session. */
class GlassWidgetInstrumentation : Instrumentation() {
    override fun onCreate(arguments: Bundle) { super.onCreate(arguments); start() }
    private lateinit var editor: WebView

    private fun eval(source: String): String {
        val done = CountDownLatch(1)
        var result = ""
        runOnMainSync { editor.evaluateJavascript(source) { result = it; done.countDown() } }
        check(done.await(10, TimeUnit.SECONDS)) { "No widget page response" }
        return result
    }

    override fun onStart() {
        val result = Bundle()
        var code = Activity.RESULT_OK
        var activity: Activity? = null
        val prefs = targetContext.getSharedPreferences("rokid_probe",0)
        val previous = prefs.getString("widgetLayout",null)
        try {
            check(!prefs.getBoolean("widgetEnabled",false))
            prefs.edit().remove("widgetLayout").commit()
            activity = startActivitySync(Intent(targetContext,RokidGlassesActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            editor = activity.findViewById<android.view.ViewGroup>(android.R.id.content).getChildAt(0) as WebView
            val limit = android.os.SystemClock.elapsedRealtime()+30000
            while(eval("typeof pick")!="\"function\"") {
                check(android.os.SystemClock.elapsedRealtime()<limit) { "Editor not ready" }
                Thread.sleep(200)
            }
            check(eval("""document.querySelectorAll('#library .tile:not([data-id^="card-"])').length""") == GlassWidgets.KEYS.size.toString())
            check(eval("items.every(i=>i.size===24 && i.seconds===5) && !document.querySelector('#canvas').innerHTML.includes('NaN')")=="true")
            check(eval("""
                (() => {
                    pick('agent');
                    const before=snapshot(), undoDepth=historyList.length;
                    $('showHelp').click();
                    if (!$('widgetHelp').open || $('helpTitle').textContent!=='Agent 动态') return false;
                    leave();
                    if ($('widgetHelp').open || selected!=='agent') return false;
                    $('showHelp').click();
                    $('dismissHelp').click();
                    return !$('widgetHelp').open && snapshot()===before && historyList.length===undoDepth
                        && selected==='agent' && !$('detail').hidden && $('save').disabled;
                })()
            """.trimIndent())=="true")
            check(eval("pick('clock');document.getElementById('save').click();items.length")=="4")
            check(GlassWidgets.layout(prefs.getString("widgetLayout","")!!).length()==4)
            check(eval("document.getElementById('remove').click();items.length")=="3")
            check(eval("document.getElementById('undo').click();items.length")=="4")
            check(eval("pick('agent');document.querySelector('[data-val=\"28\"]').click();items[0].size")=="28")
            check(eval("document.getElementById('save').click();JSON.parse(GlassEditor.load())[0].size")=="28")
            check(!prefs.getBoolean("widgetEnabled",false))
            Thread.sleep(700)
            val image = uiAutomation.takeScreenshot()
            targetContext.openFileOutput("widget-test.png",0).use { image.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) }
            result.putString("widgets","PASS")
        } catch (failure:Throwable) {
            code = Activity.RESULT_CANCELED
            result.putString("error",failure.stackTraceToString().take(1000))
        } finally {
            prefs.edit().putString("widgetLayout",previous).commit()
            runOnMainSync { activity?.finish() }
            finish(code,result)
        }
    }
}
