package com.rabi.link.test

import android.app.Instrumentation
import android.app.Activity
import android.os.Bundle
import com.rabi.link.modules.rokid.*
import com.rabi.link.protocol.GlassWidgets
import com.rabi.link.protocol.GlassCard
import org.json.JSONObject
import org.json.JSONArray
import java.time.LocalDateTime

/** Run twice on a fresh mobileAssistantAcceptance install. Never target the user's app. */
class GlassCardInstrumentation : Instrumentation() {
    override fun onCreate(arguments:Bundle) {super.onCreate(arguments); start()}
    override fun onStart(){
        val result=Bundle()
        try {
            val c=targetContext
            check(c.packageName=="com.rabi.link.assistantacceptance")
            val json="""{"format":"rabi-glass-v1","id":"workday","version":1,"name":"下班倒计时","until":"18:00","title":"{time} · 下班","text":"还剩 {minutesLeft} 分","rules":[{"when":"minutesLeft == 0","text":"到点了"},{"when":"minutesLeft <= 10","text":"还有 {minutesLeft} 分，收尾"}]}"""
            val fence = "`".repeat(3)
            val program = GlassCardProgram.parse("组件已生成\n" + fence + "rabi-glass\n" + json + "\n" + fence)
            val power=GlassCardProgram.parse("""{"format":"rabi-glass-v1","id":"power","version":1,"name":"电量","title":"手机 {phoneBattery}%","text":"眼镜 {glassBattery}%","progress":"glassBattery"}""")
            if(GlassCardStore.read(c).cards.isEmpty()){
                GlassCardStore.change(c){it.install(program,null).install(power,null)}
                val rows=GlassWidgets.layout("""[{"k":"clock","x":2,"y":40},{"k":"card","id":"card-1","x":24,"y":120},{"k":"card","id":"card-2","x":0,"y":240}]""")
                check(GlassWidgetLink.save(c,rows.toString()))
                result.putString("phase","installed-two")
            } else {
                val upgraded = GlassCardProgram.parse(JSONObject(json).put("title","更新 {time}").put("version",2).toString())
                GlassCardStore.change(c){it.install(upgraded,program.json)}
                result.putString("phase","cold-read-and-upgrade")
            }
            val lib=GlassCardStore.read(c)
            val previews=JSONArray(GlassCardInstaller.cards(c))
            check(previews.length()==2)
            val current=GlassWidgets.layout(GlassWidgetLink.layout(c))
            val app=GlassAppUpdate()
            check(app.ready(23,"0.3.12") && app.compatibleLayout(current).length()==1)
            check(!app.ready(24,"0.3.13") && app.compatibleLayout(current).length()==3)
            val feed=GlassCardFeed()
            feed.bind(current)
            val lens=GlassCard.Session()
            val values=GlassCardProgram.Inputs(LocalDateTime.of(2026,12,22,17,52),43,84,false)
            feed.publish(lib,values) {frame->lens.receive(frame.getString("id"),frame)}
            check(lens.count()==2 && lens.get("card-2").progress==84)
            check(lens.get("card-1").text=="还有 8 分，收尾")
            if(lib.cards["card-1"]!!.version==2) check(lens.get("card-1").title=="更新 17:52")
            check(runCatching{GlassCardStore.change(c){it.remove("card-2",power.json,current)}}.isFailure)
            feed.acknowledge(lens.acknowledgements())
            feed.publish(lib,values){error("Duplicate frame")}
            result.putString("cards","PASS")
            finish(Activity.RESULT_OK,result)
        } catch(e:Throwable){
            result.putString("error",e.stackTraceToString().take(950))
            finish(Activity.RESULT_CANCELED,result)
        }
    }
}
