package com.rabi.link.assistant

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi
import com.rabi.link.RabiComputerDirectoryCache
import com.rabi.link.RabiConversationService
import com.rabi.link.agent.PhoneAgentController
import com.rabi.link.models.PhoneModelStore
import com.rabi.link.models.PhoneModelsActivity
import com.rabi.link.models.PhoneSpeech
import com.rabi.link.recording.AllDayRecordingSettings
import com.rabi.link.recording.AssistantSpeech
import com.rabi.link.recording.showRecordingSettings
import com.rabi.link.recording.AsrSettingsDialog
import com.rabi.link.recording.RabiRecordingHubActivity
import com.rabi.link.recording.RecordingSignal
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabi.link.transport.RabiSpeechTunnel
import com.rabi.link.mobileWorkers
import org.json.JSONObject
import org.json.JSONArray
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.function.Consumer

/** The foreground conversation borrows PCM from the mobile background transcription service. */
class MobileAssistantActivity : Activity() {
    private lateinit var browser: WebView
    private val executor = Executors.newFixedThreadPool(3)
    private val account by lazy { RabiLinkRelaySettings.load(this) }
    private val directory by lazy { VoiceComputerDirectory(this, account) }
    private val computerId by lazy {
        ResidentAssistant.selectedComputer(this)
    }
    private val transports by lazy { List(3) { RabiManagerHttpTransport(this) } }
    private val phoneModels by lazy { PhoneModelStore(applicationContext) }
    private val phoneSpeech get() = phoneModels.speech
    private val agentExecutor = Executors.newSingleThreadExecutor()
    @Volatile private var desktopState: JSONObject? = null
    private val agent by lazy {
        PhoneAgentController(this, computerId, phoneModels, ::sameSelectionScope, { inForeground && !closed },
            { desktopState ?: ResidentAssistant.current(account, computerId)?.state?.let(::JSONObject) },
            { role ->
                val response = transports[0].request(account.baseUrl, account.token, targetComputer(), "GET",
                    "/api/roles/$role/persona-document?file=persona.md", emptyMap(), ByteArray(0))
                check(response.statusCode == 200 && response.headers.entries.any {
                    it.key.equals("content-type", true) && it.value.startsWith("text/markdown", true)
                } && currentComputer())
                String(response.body, Charsets.UTF_8)
            }, callSession)
    }
    @Volatile private var offeredPhoneModels = emptySet<String>()
    private val recognitionExecutor = Executors.newSingleThreadExecutor()
    private val backgroundTranscription by lazy { MobileBackgroundTranscription(applicationContext) }
    private val recognitionLock = Any()
    @Volatile private var recognition: MobileRecognitionStream? = null
    @Volatile private var localWake: MobileWakeSession? = null
    @Volatile private var inForeground = false
    @Volatile private var closed = false
    private val direct = MobileDuplex(
        allowed = { inForeground && !closed && sameSelectionScope() && transcriptionEnabled() &&
            !runtime.getBoolean("callActive", false) },
        context = { agent.directContext(it) },
        newCall = { current, emit -> phoneModels.duplex.newCall(current, emit) },
        emit = { id, event, current ->
            val payload = JSONObject.quote(event.toString())
            runOnUiThread {
                if (current() && inForeground && !closed && ::browser.isInitialized && sameSelectionScope()) {
                    browser.evaluateJavascript("window.mobileDuplexEvent?.(" + JSONObject.quote(id) + ", JSON.parse(" + payload + "))", null)
                }
            }
        }
    )
    private val localSwitch by lazy { getSharedPreferences("mobile_assistant", MODE_PRIVATE) }
    private val callSession by lazy {
        if (intent.getStringExtra("voice_entry") == "agentCall")
            intent.getStringExtra("phone_session_id")?.takeIf {
                it.matches(Regex("phone-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))
            }.orEmpty()
        else null
    }
    // Only an explicit selection in the voice assistant can set its default conversation.
    private val voiceSessionKey by lazy { modelPreferenceKey("voiceSession") }
    private fun selectedVoiceSession() = localSwitch.getString(voiceSessionKey, "").orEmpty()
    private val runtime by lazy { getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE) }
    private val global by lazy { getSharedPreferences(MobileVoiceSettings.FILE, MODE_PRIVATE) }
    private val voiceChanged = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
        if (!closed && inForeground && ::browser.isInitialized) {
            val values = MobileVoiceSettings.snapshot(this)
            if (!values.optBoolean("global")) direct.close()
            browser.evaluateJavascript("window.mobileVoiceSettingsChanged?.(" +
                values.toString() + ")", null)
        }
    }
    private val recording by lazy { getSharedPreferences(AllDayRecordingSettings.PREFS, MODE_PRIVATE) }
    @Volatile private var pcmId: String? = null
    // Main-thread only. Wake detection and streaming never register a whole-utterance request.
    private var utteranceObserver: String? = null
    private var utteranceRequest: String? = null
    private val finalSpeech = AssistantSpeech.Listener { model, start, end, result ->
        val id = pcmId ?: return@Listener
        runOnUiThread {
            val selected = voiceModel("asr")
            if (closed || !inForeground || !transcriptionEnabled() || pcmId != id || !sameSelectionScope() ||
                selected?.optString("machine") != PhoneSpeech.MACHINE || selected.optString("model") != model ||
                result.optString("text").length !in 1..16_000) return@runOnUiThread
            browser.evaluateJavascript("window.mobileFinalSpeech?.(" + JSONObject.quote(id) + "," + start + "," + end +
                "," + JSONObject.quote(result.toString()) + ")", null)
        }
    }
    private val pcmSlots = Semaphore(16)
    private val pcm: Consumer<ByteArray> = Consumer { frame ->
        val id = pcmId ?: return@Consumer
        if (!pcmSlots.tryAcquire()) {
            stopPcm(id)
            runOnUiThread { if (!closed && inForeground) browser.evaluateJavascript("window.mobilePcmEnded?.(" + JSONObject.quote(id) + ")", null) }
            return@Consumer
        }
        val payload = Base64.encodeToString(frame, Base64.NO_WRAP)
        runOnUiThread {
            if (closed || !inForeground || pcmId != id) pcmSlots.release()
            else browser.evaluateJavascript("window.mobilePcmEvent?.(" + JSONObject.quote(id) + "," + JSONObject.quote(payload) + ")") { pcmSlots.release() }
        }
    }
    private val transcriptionChanged = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key in listOf("running", "autoResume", "mode", "allDayStatus", "actualAudioSource", "callActive")) notifyTranscription()
    }

    private fun transcriptionEnabled(): Boolean {
        val settings = AllDayRecordingSettings.load(this)
        return settings.isAssistantAudioTranscription() && (settings.running || settings.autoResume)
    }

    private fun notifyTranscription(error: String = "") {
        runOnUiThread {
            if (closed || !inForeground || !::browser.isInitialized) return@runOnUiThread
            if (!transcriptionEnabled() || runtime.getBoolean("callActive", false)) direct.close()
            browser.evaluateJavascript("window.mobileTranscriptionChanged?.(" + transcriptionEnabled() +
                "," + JSONObject.quote(runtime.getString("allDayStatus", "").orEmpty()) + "," + JSONObject.quote(error) +
                "," + !runtime.getBoolean("callActive", false) + ")", null)
        }
    }

    private fun setTranscription(enabled: Boolean) {
        if (!inForeground || closed) return
        if (enabled && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MIC_PERMISSION)
            return
        }
        if (!enabled) { direct.close(); stopPcm() }
        val error = runCatching {
            RabiConversationService.setAssistantTranscription(this, enabled)
            MobileVoiceSettings.change(this, enabled = enabled)
        }
            .exceptionOrNull()?.message.orEmpty()
        notifyTranscription(error)
    }

    private fun stopPcm(id: String? = null) {
        if (id != null && id != pcmId) return
        val previous = pcmId
        pcmId = null
        if (previous != null) runOnUiThread { endUtteranceMode(previous) }
        AssistantSpeech.release(finalSpeech)
        RabiConversationService.releaseAssistantPcm(pcm)
    }

    private fun canProjectUtterance(observer: String) = observer == pcmId && inForeground && !closed &&
        !runtime.getBoolean("callActive", false) && transcriptionEnabled() && sameSelectionScope()

    private fun endUtteranceMode(observer: String) {
        if (utteranceObserver != observer) return
        utteranceObserver = null
        utteranceRequest = null
        RabiConversationService.setAssistantUtterance(pcm, observer, false)
    }

    private fun projectUtterance(id: String, started: Boolean, text: String? = null) {
        val observer = utteranceObserver ?: return
        if (!started && id != utteranceRequest) return
        if (!canProjectUtterance(observer)) {
            endUtteranceMode(observer)
            return
        }
        // A microphone lease can be opened before the service has finished starting capture.
        if (started) RabiConversationService.setAssistantUtterance(pcm, observer, true)
        utteranceRequest = if (started) id else null
        RabiConversationService.assistantUtterance(pcm, observer, id, started, text?.takeIf { it.length <= 16_000 })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (RabiLinkRelaySettings.requireSignIn(this)) return
        // Freeze the selected computer for the life of this screen.
        directory
        computerId
        val theme = if (RabiMobileTheme.isDark()) "dark" else "light"
        browser = WebView(this).apply {
            setBackgroundColor(RabiMobileUi.surface)
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportMultipleWindows(false)
            settings.mediaPlaybackRequiresUserGesture = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    val path = request.url.path.orEmpty()
                    val asset = path.removePrefix("/assistant/")
                    if (request.method != "GET" || !trustedOrigin(request.url) || !path.startsWith("/assistant/") ||
                        request.url.query != null || !asset.matches(Regex("(?:sdk/)?[a-z0-9-]+\\.(?:html|css|js)"))) {
                        return missing()
                    }
                    val mime = when {
                        asset.endsWith(".css") -> "text/css"
                        asset.endsWith(".js") -> "text/javascript"
                        else -> "text/html"
                    }
                    return runCatching {
                        val stream = assets.open("mobile-assistant/" + asset)
                        val data = if (asset == "index.html") stream.bufferedReader().use {
                            it.readText().replaceFirst("<html ", "<html data-theme=\"$theme\" ").byteInputStream()
                        } else stream
                        WebResourceResponse(mime, "UTF-8", data)
                    }.getOrElse { missing() }
                }
            }
            addJavascriptInterface(Backend(), "RabiMobile")
        }
        setContentView(browser)
        browser.loadUrl("https://" + ASSET_HOST + "/assistant/index.html")
    }

    override fun onResume() {
        super.onResume()
        if (!::browser.isInitialized || RabiLinkRelaySettings.requireSignIn(this)) return
        inForeground = true
        runtime.registerOnSharedPreferenceChangeListener(transcriptionChanged)
        recording.registerOnSharedPreferenceChangeListener(transcriptionChanged)
        global.registerOnSharedPreferenceChangeListener(voiceChanged)
        voiceChanged.onSharedPreferenceChanged(global, null)
        if (transcriptionEnabled()) {
            RabiConversationService.resumeRecordingFromForeground(this)
            // Warm the disk index before the first wake, off the UI and microphone threads.
            backgroundTranscription.readRecent { }
        }
        notifyTranscription()
        browser.evaluateJavascript("window.mobileVisible?.()", null)
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (!::browser.isInitialized) { super.onBackPressed(); return }
        browser.evaluateJavascript("window.mobileBack?.()") { handled ->
            if (handled != "true" && !closed && !isFinishing) finish()
        }
    }

    override fun onStop() {
        inForeground = false
        direct.close()
        runtime.unregisterOnSharedPreferenceChangeListener(transcriptionChanged)
        recording.unregisterOnSharedPreferenceChangeListener(transcriptionChanged)
        global.unregisterOnSharedPreferenceChangeListener(voiceChanged)
        stopPcm()
        stopLocalWake()
        stopRecognition()
        if (::browser.isInitialized) browser.evaluateJavascript("window.mobileHidden?.()", null)
        super.onStop()
    }

    override fun onDestroy() {
        closed = true
        direct.close()
        backgroundTranscription.close()
        stopPcm()
        transports.forEach { it.close() }
        stopLocalWake()
        stopRecognition()
        recognitionExecutor.shutdownNow()
        agentExecutor.shutdownNow()
        executor.shutdownNow()
        if (::browser.isInitialized) {
            browser.removeJavascriptInterface("RabiMobile")
            browser.destroy()
        }
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode != MIC_PERMISSION) return
        if (inForeground && results.singleOrNull() == PackageManager.PERMISSION_GRANTED) setTranscription(true)
        else notifyTranscription("请授予麦克风权限后再开启语音助手")
    }

    private fun trustedOrigin(uri: Uri): Boolean =
        uri.scheme == "https" && uri.encodedAuthority == ASSET_HOST

    private fun missing() = WebResourceResponse(
        "text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0))
    )

    private fun currentComputer() = account == RabiLinkRelaySettings.load(this) &&
        RabiLinkRelaySettings.computers(this)
            .any { it.workerId == computerId && RabiLinkRelaySettings.isActive(this, it) }

    private fun targetComputer(): com.rabiroute.sdk.RabiLinkPc {
        check(account.configured && !computerId.isNullOrBlank()) { "MOBILE_COMPUTER_REQUIRED" }
        check(currentComputer()) { "MOBILE_COMPUTER_CHANGED" }
        ResidentAssistant.current(account, computerId)?.worker?.let { return it }
        return mobileWorkers.read(account).workers
            .singleOrNull { it.id == computerId } ?: error("MOBILE_COMPUTER_UNAVAILABLE")
    }

    private fun stopRecognition(id: String? = null) {
        synchronized(recognitionLock) {
            val active = recognition ?: return
            if (id != null && active.id != id) return
            recognition = null
            active.close()
        }
    }

    private fun startRecognition(id: String, sessionId: String): Boolean {
        if (!inForeground || closed || !id.matches(Regex("[a-zA-Z0-9-]{1,80}")) ||
            !sessionId.matches(Regex("[a-zA-Z0-9._:-]{1,128}"))) return false
        synchronized(recognitionLock) {
            if (recognition != null || localWake != null) return false
            val activate = MobileRecognitionStream(id) { value -> recognitionEvent(id, value) }
            recognition = activate
            recognitionExecutor.execute {
                try {
                    if (recognition !== activate) return@execute
                    val endpoint = RabiSpeechTunnel(applicationContext, account, targetComputer(), "manager")
                    activate.run(endpoint, "/api/voice-assistant/mobile-asr?sessionId=" + Uri.encode(sessionId)) {
                        !closed && inForeground && recognition === activate && currentComputer()
                    }
                } catch (error: Exception) {
                    val code = error.message.orEmpty().takeIf { it.matches(Regex("[A-Z][A-Z0-9_]{1,100}")) }
                    recognitionEvent(id, JSONObject().put("type", "error").put("code", code ?: "MOBILE_STREAM_FAILED"))
                } finally {
                    stopRecognition(id)
                }
            }
        }
        return true
    }

    private fun recognitionEvent(id: String, payload: JSONObject) {
        runOnUiThread {
            if (!closed && inForeground) browser.evaluateJavascript("window.mobileRecognitionEvent?.(" +
                JSONObject.quote(id) + "," + JSONObject.quote(payload.toString()) + ")", null)
        }
    }

    private fun startLocalWake(id: String, model: String, hash: String, keywords: String, count: Int): Boolean {
        if (!inForeground || closed || !id.matches(Regex("[a-zA-Z0-9-]{1,80}")) ||
            !MobileWakeSession.supports(model, hash) || !MobileWakeSession.validKeywords(keywords, count)) return false
        synchronized(recognitionLock) {
            if (recognition != null || localWake != null) return false
            val activation = MobileWakeSession(id, applicationContext, keywords, count) { payload ->
                runOnUiThread {
                    if (!closed && inForeground && localWake?.id == id) browser.evaluateJavascript("window.mobileWakeEvent?.(" +
                        JSONObject.quote(id) + "," + JSONObject.quote(payload.toString()) + ")", null)
                }
            }
            localWake = activation
            recognitionExecutor.execute(activation::run)
        }
        return true
    }

    private fun stopLocalWake(id: String? = null) {
        synchronized(recognitionLock) {
            val active = localWake ?: return
            if (id != null && active.id != id) return
            localWake = null
            active.close()
        }
    }

    private fun sameSelectionScope() = directory.current() && ResidentAssistant.selectedComputer(this) == computerId

    private fun request(id: String, operation: String, body: JSONObject) {
        val targetSession = callSession
        if (targetSession != null) {
            check(targetSession.isNotEmpty()) { "ASSISTANT_CONTEXT_CHANGED" }
            when (operation) {
                "agent-select", "agent-state", "agent-messages", "agent-history", "agent-submit" ->
                    check(body.optString("sessionId") == targetSession && !body.optBoolean("keepDirect")) {
                        "ASSISTANT_CONTEXT_CHANGED"
                    }
                "phone-models", "model-machines-cached", "model-machines", "models", "model-asr", "model-tts" -> Unit
                else -> error("MOBILE_REQUEST_INVALID")
            }
        }
        if (operation.startsWith("agent-")) {
            check(sameSelectionScope()) { "MOBILE_COMPUTER_CHANGED" }
            if (direct.active && operation in setOf("agent-submit","agent-create","agent-select","agent-duplex","agent-model"))
                error("PHONE_AGENT_BUSY")
            if (operation == "agent-submit" && body.optString("action") == "mobile-voice-submit")
                check(inForeground && transcriptionEnabled()) { "ASSISTANT_VOICE_DISABLED" }
            if (operation == "agent-duplex" && agent.active() != selectedVoiceSession()) {
                // A phone text session opened elsewhere must not become this call's context.
                agent.request("agent-select", JSONObject().put("sessionId", ""))
            }
            val result = agent.request(operation, body)
            if (targetSession == null) when (operation) {
                "agent-info" -> if (result.optString("active") != selectedVoiceSession()) {
                    result.put("active", "").put("direct", false)
                }
                "agent-create", "agent-select", "agent-duplex" ->
                    localSwitch.edit().putString(voiceSessionKey, result.getString("active")).apply()
            }
            resolve(id, true, result.toString())
            return
        }
        if (operation == "phone-models") {
            check(sameSelectionScope()) { "MOBILE_COMPUTER_CHANGED" }
            val models = try { phoneSpeech.models() } catch (_: Exception) { error("PHONE_MODELS_UNAVAILABLE") }
            check(sameSelectionScope()) { "MOBILE_COMPUTER_CHANGED" }
            offeredPhoneModels = buildSet {
                for (i in 0 until models.length()) {
                    val model = models.getJSONObject(i)
                    if (model.getBoolean("available")) add(model.getString("capability") + ":" + model.getString("id"))
                }
            }
            resolve(id, true, models.toString())
            return
        }
        if (operation == "model-machines-cached" || operation == "model-machines") {
            val workers = if (operation == "model-machines-cached") directory.preview()
                else RabiComputerDirectoryCache.display(directory.refresh().workers)
            check(directory.current()) { "MOBILE_COMPUTER_CHANGED" }
            resolve(id, true, JSONArray(workers.map {
                JSONObject().put("id", it.id).put("name", it.name).put("online", it.online).put("asr", it.asr)
            }).toString())
            return
        }
        if (operation == "wake-transcripts") {
            require(inForeground && transcriptionEnabled() && sameSelectionScope())
            val before = body.getLong("before")
            require(before in (System.currentTimeMillis() - 120_000)..System.currentTimeMillis())
            val saved = com.rabi.link.recording.RabiAudioRecordRepository.wakeTranscripts(applicationContext, before)
            check(inForeground && transcriptionEnabled() && sameSelectionScope())
            resolve(id, true, saved.toString())
            return
        }
        val revision = MobileVoiceSettings.revision
        val resident = if (currentComputer()) ResidentAssistant.current(account, computerId) else null
        if (operation == "state" && resident != null) {
            val snapshot = resident.refresh(body.optBoolean("force"))
            check(currentComputer()) { "MOBILE_COMPUTER_CHANGED" }
            desktopState = JSONObject(snapshot)
            resolve(id, true, snapshot)
            return
        }
        val modelKind = when (operation) { "model-asr" -> "asr"; "model-tts" -> "tts"; else -> null }
        val choice = modelKind?.let { voiceModel(it) }
        if (modelKind != null && (choice == null || body.remove("machine") != choice.getString("machine") ||
                body.remove("selectedModel") != choice.getString("model"))) error("MOBILE_MODEL_CHANGED")
        val machine = if (operation == "models") body.getString("machine") else choice?.getString("machine")
        if (machine == PhoneSpeech.MACHINE && modelKind != null) {
            val selected = checkNotNull(choice).getString("model")
            fun assertSelected() {
                val active = voiceModel(modelKind)
                check(inForeground && !closed && transcriptionEnabled() && sameSelectionScope() &&
                    active != null && active.optString("machine") == PhoneSpeech.MACHINE && active.optString("model") == selected) {
                    "MOBILE_MODEL_CHANGED"
                }
            }
            assertSelected()
            val recognized = if (modelKind == "asr") {
                val wave = Base64.decode(body.getString("audio"), Base64.NO_WRAP)
                require(wave.size in 44..2_100_000)
                phoneSpeech.transcribe(selected, wave.inputStream(), wave.size.toLong())
            } else null
            val result = recognized?.toString()
                ?: Base64.encodeToString(phoneSpeech.synthesize(selected, body.getString("input")), Base64.NO_WRAP)
            assertSelected()
            resolve(id, true, result, recognized?.opt("text") as? String)
            return
        }
        val target = if (machine == null) targetComputer() else {
            require(machine.length in 1..200)
            val state = if (operation == "models") directory.refresh() else {
                check(currentComputer()) { "MOBILE_COMPUTER_CHANGED" }
                mobileWorkers.read(account)
            }
            state.workers.singleOrNull { it.id == machine } ?: error("MOBILE_COMPUTER_UNAVAILABLE")
        }
        val (path, bytes, contentType, lane) = when (operation) {
            "models" -> Request("/api/speech/models?computeDeviceId=")
            "state" -> Request("/api/voice-assistant/state?view=mobile")
            "messages" -> Request("/api/voice-assistant/messages?view=mobile")
            "select-persona" -> {
                val sessionId = body.getString("sessionId")
                val personaId = body.getString("personaId")
                require(body.length() == 2 && sessionId.length in 1..128 && personaId.length in 1..128) { "MOBILE_REQUEST_INVALID" }
                val command = JSONObject().put("action", "persona-select").put("sessionId", sessionId).put("personaId", personaId)
                Request("/api/voice-assistant/command", command.toString().toByteArray(Charsets.UTF_8), "application/json")
            }
            "close-canvas" -> {
                val sessionId = body.getString("sessionId")
                val revision = body.getLong("revision")
                require(sessionId.length in 1..128 && revision >= 0) { "MOBILE_REQUEST_INVALID" }
                val command = JSONObject().put("action", "canvas-close").put("sessionId", sessionId).put("revision", revision)
                Request("/api/voice-assistant/command", command.toString().toByteArray(Charsets.UTF_8), "application/json")
            }
            "submit" -> {
                val active = agent.active()
                check((active.isNotEmpty() && active != selectedVoiceSession()) ||
                    (active.isEmpty() && !agent.direct())) { "ASSISTANT_CONTEXT_CHANGED" }
                check(body.optString("action") in listOf("mobile-voice-submit", "mobile-text-submit") &&
                    body.optString("requestId").isNotBlank())
                Request("/api/voice-assistant/command", body.toString().toByteArray(Charsets.UTF_8), "application/json")
            }
            "history" -> {
                val before = body.getString("before")
                require(before.length in 1..256) { "MOBILE_REQUEST_INVALID" }
                val command = JSONObject().put("action", "message-history").put("before", before)
                    .put("sessionId", body.getString("sessionId")).put("view", "mobile")
                Request("/api/voice-assistant/command", command.toString().toByteArray(Charsets.UTF_8), "application/json")
            }
            "clear-context" -> {
                val sessionId = body.getString("sessionId")
                require(sessionId.length in 1..128 && body.optBoolean("confirm")) { "MOBILE_REQUEST_INVALID" }
                val command = JSONObject().put("action", "clear-context").put("sessionId", sessionId).put("confirm", true)
                Request("/api/voice-assistant/command", command.toString().toByteArray(Charsets.UTF_8), "application/json")
            }
            "asr" -> {
                val sessionId = body.getString("sessionId")
                val source = body.getString("source")
                require(sessionId.length in 1..128 && source in listOf("active", "local"))
                val pcm = Base64.decode(body.getString("audio"), Base64.NO_WRAP)
                require(pcm.size in 44..2_100_000)
                Request("/api/voice-assistant/mobile-transcribe?sessionId=" + Uri.encode(sessionId) + "&source=" + source,
                    pcm, "audio/wav", lane = 1)
            }
            "model-asr" -> {
                val model = checkNotNull(choice).getString("model")
                val pcm = Base64.decode(body.getString("audio"), Base64.NO_WRAP)
                require(pcm.size in 44..2_100_000)
                val boundary = "rabi-mobile-" + UUID.randomUUID()
                val output = ByteArrayOutputStream()
                output.write(("--$boundary\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n$model\r\n" +
                    "--$boundary\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\nverbose_json\r\n" +
                    "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n" +
                    "Content-Type: audio/wav\r\n\r\n").toByteArray(Charsets.UTF_8))
                output.write(pcm)
                output.write("\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8))
                Request("/api/speech/asr?computeDeviceId=", output.toByteArray(), "multipart/form-data; boundary=$boundary", lane = 1)
            }
            "tts", "model-tts" -> {
                body.put("play", false).put("responseFormat", "wav")
                if (operation == "model-tts") body.put("model", checkNotNull(choice).getString("model")).put("voice", "default")
                val compute = if (operation == "model-tts") "?computeDeviceId=" else
                    body.remove("computeDeviceId")?.toString()?.let { "?computeDeviceId=" + Uri.encode(it) }.orEmpty()
                Request("/api/speech/tts" + compute, body.toString().toByteArray(Charsets.UTF_8), "application/json", lane = 2)
            }
            "assistant-tts" -> {
                val sessionId = body.opt("sessionId") as? String
                val responseId = body.opt("responseId") as? String
                val input = body.opt("input") as? String
                check(body.length() == 3 && sessionId != null && sessionId.length in 1..128 &&
                    responseId != null && responseId.length in 1..256 && input != null &&
                    input.isNotBlank() && input.length <= 16_000) { "MOBILE_ASSISTANT_TTS_REQUEST_INVALID" }
                Request("/api/voice-assistant/mobile-tts", body.toString().toByteArray(Charsets.UTF_8), "application/json", lane = 2)
            }
            else -> error("MOBILE_REQUEST_INVALID")
        }
        val method = if (bytes.isEmpty()) "GET" else "POST"
        val headers = if (contentType.isEmpty()) emptyMap() else mapOf("content-type" to contentType)
        val transport = if (resident != null && lane == 0 && machine == null) resident.transport else transports[lane]
        // A pinned model accepts the same multipart stream as background transcription.
        // Keep the assistant-specific session/source endpoint for non-overridden recognition.
        val response = if (operation == "model-asr") {
            transport.transcribe(account.baseUrl, account.token, target, contentType, bytes.inputStream(), bytes.size.toLong())
        } else transport.request(account.baseUrl, account.token, target, method, path, headers, bytes)
        if (operation == "models") check(directory.current()) { "MOBILE_COMPUTER_CHANGED" }
        if ((operation == "tts" || operation == "model-tts" || operation == "assistant-tts") && response.statusCode in 200..299) {
            val responseType = response.headers.entries.firstOrNull { it.key.equals("content-type", ignoreCase = true) }?.value.orEmpty()
            val validAudio = if (operation == "assistant-tts") {
                responseType.substringBefore(';').trim().equals("audio/wav", ignoreCase = true) &&
                    response.body.size >= 44 && String(response.body, 0, 4, Charsets.US_ASCII) == "RIFF" &&
                    String(response.body, 8, 4, Charsets.US_ASCII) == "WAVE"
            } else responseType.startsWith("audio/") || responseType.startsWith("application/octet-stream")
            check(validAudio) { "MOBILE_AUDIO_RESPONSE_INVALID" }
            resolve(id, true, Base64.encodeToString(response.body, Base64.NO_WRAP))
            return
        }
        val text = String(response.body, Charsets.UTF_8)
        val document = runCatching { JSONObject(text) }.getOrNull()
        val directAsr = operation == "asr" || operation == "model-asr"
        if (response.statusCode !in 200..299 || !directAsr && document?.optInt("code", -1) != 0) {
            val code = document?.optString("message").orEmpty()
            error(code.takeIf { it.matches(Regex("[A-Z][A-Z0-9_]{1,100}")) } ?: "MOBILE_ASSISTANT_HTTP_" + response.statusCode)
        }
        if (operation == "state") {
            check(currentComputer()) { "MOBILE_COMPUTER_CHANGED" }
            desktopState = document!!.getJSONObject("data")
            MobileVoiceSettings.received(this, account, computerId, revision, document.getJSONObject("data")) {
                !closed && inForeground
            }
        }
        resolve(id, true, if (directAsr) text else document!!.get("data").toString(),
            if (directAsr) document?.opt("text") as? String else null)
    }

    private data class Request(val path: String, val body: ByteArray = ByteArray(0), val contentType: String = "", val lane: Int = 0)
    private fun modelPreferenceKey(kind: String): String =
        ResidentAssistant.modelKey(account, computerId, kind)

    private fun voiceModel(kind: String): JSONObject? {
        val raw = localSwitch.getString(modelPreferenceKey(kind), null) ?: return null
        return runCatching { JSONObject(raw) }.getOrNull()
    }

    private fun resolve(id: String, success: Boolean, payload: String, recognized: String? = null) {
        runOnUiThread {
            if (id == utteranceRequest) projectUtterance(id, false, recognized)
            if (!closed) browser.evaluateJavascript(
                "window.mobileReply?.(" + JSONObject.quote(id) + "," + success + "," + JSONObject.quote(payload) + ")", null
            )
        }
    }

    private inner class Backend {
        @JavascriptInterface fun send(id: String, operation: String, payload: String) {
            if (closed || !id.matches(Regex("[a-zA-Z0-9-]{1,80}"))) return
            val isAsr = operation == "asr" || operation == "model-asr"
            val limit = if (isAsr) 2_850_000 else 30_000
            if (payload.length > limit) {
                resolve(id, false, "MOBILE_REQUEST_TOO_LARGE")
                return
            }
            if (isAsr) runOnUiThread { projectUtterance(id, true) }
            val revision = direct.epoch
            val isDirect = operation.startsWith("direct-")
            val queue = if (isDirect || operation.startsWith("agent-") || operation == "phone-models") agentExecutor else executor
            queue.execute {
                try {
                    if (isDirect) {
                        check(callSession == null) { "MOBILE_REQUEST_INVALID" }
                        val result = direct.command(operation, JSONObject(payload), revision) {
                            stopPcm()
                            stopLocalWake()
                            stopRecognition()
                        }
                        resolve(id, true, result.toString())
                    } else request(id, operation, JSONObject(payload))
                } catch (error: Exception) {
                    val code = error.message.orEmpty().takeIf { it.matches(Regex("[A-Z][A-Z0-9_]{1,100}")) }
                    resolve(id, false, code ?: when {
                        isDirect -> "PHONE_DUPLEX_UNAVAILABLE"
                        operation.startsWith("agent-") -> "PHONE_AGENT_UNAVAILABLE"
                        operation == "state" -> ResidentAssistant.connectionFailure(error)
                        else -> "MOBILE_COMPUTER_REQUEST_FAILED"
                    })
                }
            }
        }

        @JavascriptInterface fun recognitionStart(id: String, sessionId: String): Boolean =
            direct.startSimulated { startRecognition(id, sessionId) }

        @JavascriptInterface fun recognitionPcm(id: String, sequence: Int, audio: String, providerReady: Boolean): Boolean {
            if (!inForeground || audio.length > 4300) return false
            val active = recognition?.takeIf { it.id == id } ?: return false
            val bytes = runCatching { Base64.decode(audio, Base64.NO_WRAP) }.getOrNull() ?: return false
            return active.offer(sequence, bytes, providerReady)
        }

        @JavascriptInterface fun recognitionCancel(id: String) = stopRecognition(id)

        @JavascriptInterface fun wakeSupported(model: String, hash: String): Boolean = MobileWakeSession.supports(model, hash)

        @JavascriptInterface fun wakeStart(id: String, model: String, hash: String, keywords: String, count: Int): Boolean =
            direct.startSimulated { startLocalWake(id, model, hash, keywords, count) }

        @JavascriptInterface fun wakePcm(id: String, after: Double, audio: String): Boolean {
            if (!inForeground || audio.length > 2732 || after !in 1.0..9_007_199_254_740_991.0 || after != after.toLong().toDouble()) return false
            val active = localWake?.takeIf { it.id == id } ?: return false
            val bytes = runCatching { Base64.decode(audio, Base64.NO_WRAP) }.getOrNull() ?: return false
            return active.offer(after.toLong(), bytes)
        }

        @JavascriptInterface fun wakeCancel(id: String) = stopLocalWake(id)

        @JavascriptInterface fun microphoneAvailable(): Boolean {
            return transcriptionEnabled() && !runtime.getBoolean("callActive", false)
        }

        @JavascriptInterface fun voiceEnabled(): Boolean = transcriptionEnabled()
        @JavascriptInterface fun voiceEntry(): String = intent.getStringExtra("voice_entry").orEmpty()
        @JavascriptInterface fun phoneSession(): String = callSession.orEmpty()
        @JavascriptInterface fun stopDirect() = direct.close()
        @JavascriptInterface fun voiceSettings(): String = MobileVoiceSettings.snapshot(applicationContext).toString()
        @JavascriptInterface fun setWakeContextLimit(limit: Int) {
            runOnUiThread {
                if (inForeground && !closed && limit in 0..32) MobileVoiceSettings.change(this@MobileAssistantActivity, limit = limit)
            }
        }

        @JavascriptInterface fun setVoiceEnabled(enabled: Boolean) {
            runOnUiThread { setTranscription(enabled) }
        }

        @JavascriptInterface fun phoneTranscriptWake() = true
        @JavascriptInterface fun observePcm(id: String): Boolean = direct.startSimulated {
            if (!inForeground || closed || !microphoneAvailable() || !id.matches(Regex("[a-zA-Z0-9-]{1,80}")))
                return@startSimulated false
            pcmId = id
            AssistantSpeech.observe(finalSpeech)
            RabiConversationService.observeAssistantPcm(pcm)
            true
        }

        @JavascriptInterface fun utteranceMode(id: String, active: Boolean) {
            runOnUiThread {
                if (active && canProjectUtterance(id)) {
                    utteranceObserver = id
                    RabiConversationService.setAssistantUtterance(pcm, id, true)
                } else endUtteranceMode(id)
            }
        }

        @JavascriptInterface fun releasePcm(id: String) = stopPcm(id)
        @JavascriptInterface fun cachedAssistantState(): String {
            if (callSession != null || !currentComputer()) return ""
            val session = ResidentAssistant.current(account, computerId) ?: return ""
            return session.state?.let { JSONObject().put("state", JSONObject(it)).put("error", session.error).toString() }.orEmpty()
        }
        @JavascriptInterface fun transcriptionStatus(): String = runtime.getString("allDayStatus", "").orEmpty()
        @JavascriptInterface fun assistantSegmentOpen() = inForeground && com.rabi.link.RabiConversationService.assistantSegmentOpen()
        @JavascriptInterface fun backgroundTranscriptionPhase(): String {
            if (!inForeground || runtime.getBoolean("callActive", false)) return "paused"
            val settings = AllDayRecordingSettings.load(applicationContext)
            if (!settings.running || !settings.isAssistantAudioTranscription()) return "paused"
            if (RecordingSignal.freshFrameAge(settings.windowStartedAt, runtime.getLong("captureLastReceivedAt", 0),
                    System.currentTimeMillis(), maxAgeMs = 3500L) == null) return "paused"
            return com.rabi.link.modules.rokid.RabiEventAsrUploader.status(applicationContext, RabiLinkRelaySettings.load(applicationContext))
        }
        @JavascriptInterface fun readBackgroundTranscripts() {
            if (!inForeground) return
            backgroundTranscription.readRecent { payload ->
                runOnUiThread {
                    if (!closed && inForeground && account == RabiLinkRelaySettings.load(applicationContext))
                        browser.evaluateJavascript("window.mobileBackgroundTranscripts?.(JSON.parse(" + JSONObject.quote(payload) + "))", null)
                }
            }
        }
        @JavascriptInterface fun openRecordingSettings() = runOnUiThread {
            if (!closed && inForeground && !isFinishing && !isDestroyed) showRecordingSettings()
        }
        @JavascriptInterface fun openRecordingHistory() = runOnUiThread {
            startActivity(Intent(this@MobileAssistantActivity, RabiRecordingHubActivity::class.java))
        }
        @JavascriptInterface fun openAsrSettings() = runOnUiThread {
            if (closed || !inForeground || !directory.current()) return@runOnUiThread
            AsrSettingsDialog.show(this@MobileAssistantActivity, voiceModel("asr") != null) {
                if (!closed && inForeground) browser.evaluateJavascript("window.mobileOpenAsrModel?.()", null)
            }
        }

        @JavascriptInterface fun addSpeechModel(kind: String) = runOnUiThread {
            if (inForeground && !closed && directory.current() && kind in setOf("asr","tts","realtime"))
                startActivity(Intent(this@MobileAssistantActivity, PhoneModelsActivity::class.java).putExtra("voice_category",kind))
        }

        @JavascriptInterface fun openPhoneModels() = runOnUiThread {
            if (inForeground && !closed && directory.current())
                startActivity(Intent(this@MobileAssistantActivity, PhoneModelsActivity::class.java))
        }

        @JavascriptInterface fun selectedModel(kind: String): String =
            if (kind in listOf("asr", "tts")) voiceModel(kind)?.let {
                JSONObject().put("machine", it.getString("machine")).put("model", it.getString("model")).toString()
            }.orEmpty() else ""

        @JavascriptInterface fun selectModel(kind: String, machine: String, model: String): Boolean {
            val phone = machine == PhoneSpeech.MACHINE
            if (!inForeground || closed || !sameSelectionScope() || kind !in listOf("asr", "tts") ||
                (phone && "$kind:$model" !in offeredPhoneModels) || (!phone && machine.isNotBlank() && computerId == null) ||
                machine.length > 200 || model.length > 200 || model.contains(Regex("[\\x00-\\x1f\\x7f]")) ||
                machine.isBlank() != model.isBlank()) return false
            val key = modelPreferenceKey(kind)
            return localSwitch.edit().apply {
                if (machine.isBlank()) remove(key) else {
                    val selection = JSONObject().put("machine", machine).put("model", model)
                    if (phone && kind == "asr") {
                        val previous = voiceModel(kind)
                        val wasPhone = previous?.optString("machine") == PhoneSpeech.MACHINE
                        val now = System.currentTimeMillis()
                        selection.put("selectedAt", if (wasPhone) previous?.optLong("selectedAt", now) else now)
                        selection.put("previousComputer", if (wasPhone) previous?.optJSONObject("previousComputer") else previous)
                    }
                    putString(key, selection.toString())
                }
            }.commit()
        }

        @JavascriptInterface fun close() = runOnUiThread { finish() }
    }

    private companion object {
        const val ASSET_HOST = "appassets.androidplatform.net"
        const val MIC_PERMISSION = 401
    }
}
