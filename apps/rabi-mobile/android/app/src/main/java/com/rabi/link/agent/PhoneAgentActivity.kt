package com.rabi.link.agent

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.view.View
import com.rabi.link.MobileWorkspaceView
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.assistant.MobileAssistantActivity
import com.rabi.link.models.PhoneModelsActivity
import com.rabi.link.phonecontrol.PhoneScreenShareActivity
import org.json.JSONObject
import java.util.concurrent.Executors

/** The bundled task UI has no microphone, voice settings or assistant bridge. */
class PhoneAgentActivity : Activity() {
    internal companion object {
        @Volatile private var resumed = java.lang.ref.WeakReference<PhoneAgentActivity>(null)
        fun visibleTools(id: String) = resumed.get()?.takeIf {
            it.visible && !it.isFinishing && it.selected == id && it.current()
        }?.tasks?.tools
    }
    private val relay by lazy { RabiLinkRelaySettings.load(this) }
    private val account by lazy { RabiLinkRelaySettings.accountId(this) }
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var page: MobileWorkspaceView
    @Volatile private var visible = false
    private var returning = false
    private var picker: JSONObject? = null
    @Volatile private var selected = ""
    private val tasks by lazy { PhoneAgentTasks(this, ::current) { visible && !isFinishing } }

    private fun current() = account.isNotBlank() && account == RabiLinkRelaySettings.accountId(this) &&
        relay == RabiLinkRelaySettings.load(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!current()) { finish(); return }
        page = MobileWorkspaceView(this, MobileWorkspaceView.Surface.PHONE, ::action).apply {
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        }
        setContentView(page)
        val resume = savedInstanceState?.getString("session").orEmpty()
        page.render(JSONObject().put("entry", if (resume.isEmpty()) intent.getStringExtra("agent_entry") else "phoneSession")
            .put("sessionId", resume.ifEmpty { intent.getStringExtra("phone_session_id").orEmpty() })
            .put("draft", if (resume.isEmpty()) intent.getStringExtra("phone_draft").orEmpty() else ""))
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("session", selected)
        super.onSaveInstanceState(outState)
    }

    override fun onResume() {
        super.onResume()
        if (!current()) { finish(); return }
        visible = true
        resumed = java.lang.ref.WeakReference(this)
        if (returning) page.evaluateJavascript("window.phoneResume?.()", null)
        returning = true
    }

    override fun onPause() {
        visible = false
        super.onPause()
    }

    override fun onDestroy() {
        if (::page.isInitialized) page.release()
        worker.shutdown()
        super.onDestroy()
    }

    @Deprecated("Delegate hardware Back to the bundled task page")
    override fun onBackPressed() {
        page.evaluateJavascript("window.phoneBack?.()") { if (it != "true") finish() }
    }

    private fun action(body: JSONObject): Boolean {
        if (!current()) { finish(); return true }
        if (!visible) {
            reply(body, Result.failure(IllegalArgumentException("页面已离开，请核对会话。")))
            return true
        }
        val operation = body.optString("action")
        when (operation) {
            "close" -> finish()
            "models" -> startActivity(Intent(this, PhoneModelsActivity::class.java))
            "control" -> startActivity(Intent(this, PhoneScreenShareActivity::class.java))
            "call" -> if (selected.isNotBlank() && body.optString("sessionId") == selected) {
                startActivity(Intent(this, MobileAssistantActivity::class.java)
                    .putExtra("voice_entry", "agentCall").putExtra("phone_session_id", selected))
            }
            "chooseDirectory", "importSkill" -> {
                if (picker != null) return false
                val intent = if (operation == "chooseDirectory") Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
                else Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                picker = body
                runCatching { startActivityForResult(intent, 71) }.onFailure {
                    picker = null
                    reply(body, Result.failure(IllegalArgumentException("无法打开系统文件选择器。")))
                }
            }
            else -> execute(body) { tasks.request(operation, body) }
        }
        return true
    }

    @Deprecated("System file picker result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 71) return
        val request = picker ?: return
        picker = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) {
            reply(request, Result.failure(IllegalArgumentException("已取消选择。")))
            return
        }
        execute(request) {
            if (request.getString("action") == "chooseDirectory") tasks.workspace.grant(uri, data.flags)
            else tasks.workspace.importSkill(request.optString("workspace"), request.getString("name"), uri)
        }
    }

    private fun execute(body: JSONObject, work: () -> JSONObject) {
        worker.execute {
            val result = runCatching { check(current()); work() }
            runOnUiThread { reply(body, result) }
        }
    }

    private fun reply(body: JSONObject, result: Result<JSONObject>) {
        if (isDestroyed || isFinishing) return
        if (!current()) { finish(); return }
        val id = JSONObject.quote(body.optString("requestId"))
        val value = result.fold({ payload ->
            if (body.optString("action") in setOf("create","select")) selected = payload.getString("id")
            if (body.optString("action") == "create") setResult(RESULT_OK)
            payload.toString()
        }, { error ->
            val reason = when (error.message) {
                "PHONE_AGENT_BUSY" -> "本机 Agent 正在处理任务，请稍后再试。"
                "PHONE_AGENT_ROLE_CHANGED" -> "暂时无法载入人格，请重新选择。"
                "ASSISTANT_CONTEXT_CHANGED" -> "当前会话已切换，请重新打开原会话。"
                "PHONE_AGENT_MODEL_MISSING" -> "请选择可用的文本模型。"
                "PHONE_AGENT_CONFLICT" -> "本次请求与原记录不同，请先核对会话。"
                else -> if (error is IllegalArgumentException && error.message?.any { it in '一'..'龥' } == true)
                    error.message.orEmpty().take(180) else "操作未完成，请检查当前会话和设置。"
            }
            JSONObject.quote(reason)
        })
        page.evaluateJavascript("window.phoneReply($id," + result.isSuccess + "," + value + ")", null)
    }
}
