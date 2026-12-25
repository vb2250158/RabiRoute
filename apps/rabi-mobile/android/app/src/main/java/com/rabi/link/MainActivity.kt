package com.rabi.link

import com.rabi.link.modules.rokid.GlassWidgetLink

import android.app.Activity
import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Bitmap
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.*
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import java.io.File
import java.util.Locale
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkAccountApplication
import com.rabiroute.sdk.RabiLinkAccountApplications
import com.rabiroute.sdk.RabiLinkMobileAccount
import com.rabiroute.sdk.RabiLinkMobileAccountStatus
import com.rabiroute.sdk.RabiInstance
import com.rabiroute.sdk.RabiRouteInfo
import com.rabiroute.sdk.RabiRouteSdk
import com.rabi.link.modules.conversation.RabiPhoneAudioCapture
import org.json.JSONObject

/** Phone companion: glasses backend and Relay transport, not a duplicate Rabi PC configuration UI. */
class MainActivity : Activity() {
    private val requestPhoneMedia = 9032
    private val requestNotifications = 9033
    private val requestAccountAvatar = 9034
    private val requestPersonaAvatar = 9035
    private val requestPersonaSettings = 9036
    private val managerTransport = lazy { com.rabi.link.transport.RabiManagerHttpTransport(applicationContext) }
    private val sdk by lazy { RabiRouteSdk(managerTransport = managerTransport.value) }
    private val discoverySdk = RabiRouteSdk(timeoutMs = 160, discoveryTimeout = { key, fallback -> com.rabi.link.transport.ScopedManagerTimeouts.active(this).get(key,fallback) })
    private val discoveredManagers = mutableListOf<RabiInstance>()
    private lateinit var relayUrl: EditText
    private lateinit var relayToken: EditText
    private lateinit var relayUrlHelp: TextView
    private lateinit var relayTokenHelp: TextView
    private lateinit var status: TextView
    private lateinit var connectButton: Button
    private lateinit var discoveredPcAction: Button
    private lateinit var runtimeStatus: TextView
    private lateinit var runtimeTranscript: TextView
    private lateinit var runtimeReply: TextView
    private lateinit var runtimeCaptureHealth: TextView
    private lateinit var runtimeMode: TextView
    private lateinit var runtimeConnection: TextView
    private lateinit var runtimeRoute: TextView
    private lateinit var runtimeGlasses: TextView
    private lateinit var runtimeQueue: TextView
    private lateinit var runtimeError: TextView
    private val runtimeHandler = Handler(Looper.getMainLooper())
    private lateinit var proactivityPreference: RadioGroup
    private lateinit var autoPlayAgentVoice: Switch
    private lateinit var ttsModel: EditText
    private lateinit var ttsVoice: EditText
    private lateinit var audioRetentionHours: EditText
    private lateinit var audioReserveFreeMb: EditText
    private enum class Screen { LOGIN, CONVERSATIONS, CHAT, HISTORY, AGENT_SERVICES, SETTINGS, CONFIG_ASSISTANT }
    private var pcHistory: RabiPcHistoryView? = null
    private data class ConversationRow(
        val id: String,
        val title: String,
        val chatAvailable: Boolean,
        val running: Boolean,
        val latest: RabiChatStore.Message?,
        val unread: Int,
        val route: RabiRouteInfo? = null,
        val pinned: Boolean = false,
    )
    private data class AvatarTarget(
        val routeId: String,
        val image: ImageView,
        val status: TextView?,
    )
    private data class WorkspaceAvatarKey(val role: String, val workerId: String, val version: String)
    private class WorkspaceAvatar(val key: WorkspaceAvatarKey, val ticket: Long) {
        var requestedAt: Long? = null
        var uri: String? = null
    }

    private var busy = false
    private var showingSettings = false
    private var screen = Screen.LOGIN
        set(value) {
            if (field == Screen.CHAT && value != Screen.CHAT) roleProgress.pause()
            if (field == Screen.CONVERSATIONS && value != field) trackHomeVoice()
            field = value
        }
    private val dashboard by lazy { MobileDashboard(this) }
    private val workspaceTrail = ArrayList<String>()
    private val workspaceChildren = setOf("devices", "all", "roles", "custom", "search")
    private var workspacePage = "home"
    private var visibleHome: JSONObject? = null
    private var homeVoiceDeadline = 0L
    private val expireHomeFrame = Runnable {
        homeVoiceDeadline = 0L
        refreshHomeVoice()
    }
    private var agentUpdates: AutoCloseable? = null
    private lateinit var loginView: RabiMobileLoginView
    private var loginBusy = false
    private var pendingEntryState: Bundle? = null
    private var resumed = false
    private var settingsReturnScreen = Screen.CONVERSATIONS
    private var activeRouteId = ""
    private var mediaTargetRouteId = ""
    private var listScrollY = 0
    private var conversationQuery = ""
    private var mobileThread: MobileWorkspaceView? = null
    private var chatRows = emptyMap<String, RabiChatStore.Message>()
    private class ChatRead(val thread: MobileWorkspaceView, val routeId: String, val scope: Triple<String, String, String>) {
        var refreshPending = false
    }
    private val chatReader = java.util.concurrent.Executors.newSingleThreadExecutor()
    @Volatile private var chatRead: ChatRead? = null
    private var chatSendHint: View? = null
    private var chatSentRevision = 0
    private var chatLatestId = ""
    private var chatAvatar: Pair<android.graphics.Bitmap, String?>? = null
    private val submittingQuestionAnswers = mutableSetOf<String>()
    private val questionDrafts = mutableMapOf<String, String>()
    private var lastReadChatSignature = ""
    private var pendingCallRouteId = ""
    private var mobileWorkspace: MobileWorkspaceView? = null
    private var hasPresentedContent = false
    private var messageViewScope: Triple<String, String, String>? = null
    private var retainedThread: Pair<String, MobileWorkspaceView>? = null
    private var workspaceRows = emptyMap<String, ConversationRow>()
    private var workspaceSummaries: Map<String, RabiChatStore.Summary>? = null
    private val workspaceAvatars = mutableMapOf<String, WorkspaceAvatar>()
    private var nextAvatarTicket = 0L
    private var workspaceAccountAvatar: Pair<android.graphics.Bitmap, String?>? = null
    private var callPanel: LinearLayout? = null
    private var chatHeaderAvatar: ImageView? = null
    private var personaOpening = false
    private var personaHome: RabiPersonaHomeDialog? = null
    private var personaHomeRoute: RabiRouteInfo? = null
    private var personaHomeConnection: RabiLinkRelayConfig? = null
    private var chatHeaderName: TextView? = null
    private var chatHeaderStatus: TextView? = null
    private var accountProfile: MobileAccountSnapshot? = null
    private var accountProfileScope: Pair<String, String>? = null
    private var accountProfileConnection: RabiLinkRelayConfig? = null
    private var accountRequestAt = 0L
    private var accountRequestVersion = 0
    private var pendingAccountStatus: RabiLinkMobileAccountStatus? = null
    private var accountProfileEditor: RabiMobileAccountDialog? = null
    private var accountProfileSaving = false
    private var accountRefreshPending = false
    private var availableRoutes: List<RabiRouteInfo> = emptyList()
    private var routeComputers: Pair<RabiLinkRelayConfig, Map<String, RabiLinkPc>>? = null
    private val chatAgentActivity = RabiChatAgentActivity()
    private val roleProgress = RoleProgressController(this, { managerTransport.value })
    private data class RouteCatalogRequest(val relay: RabiLinkRelayConfig, val accountId: String)
    @Volatile private var routeRequest: RouteCatalogRequest? = null
    private var routeRequestAt = 0L
    private var routeRefreshPending = false
    private var routesLoaded = false
    private var routeLoadFailed = false
    private var routeLoadMessage = "正在读取 Rabi PC 上的聊天角色…"
    private var runtimeReceiverRegistered = false
    private val refreshFromChatStore = Runnable {
        when (screen) {
            Screen.CHAT -> renderChat()
            Screen.CONVERSATIONS -> renderConversationList()
            else -> Unit
        }
    }
    private var mobileAgents: MobileAgentServices? = null
    private var agentLaunchPending = false
    private val requestAgentServices = 1042
    private val requestPhoneTask = 1043
    private val refreshComputerCatalog = Runnable {
        when (screen) {
            Screen.CHAT, Screen.CONVERSATIONS -> loadRouteTargets(force = true)
            Screen.HISTORY -> pcHistory?.refreshDirectory(invalidated = true)
            else -> Unit
        }
    }
    private val avatarTargets = mutableMapOf<String, MutableList<AvatarTarget>>()
    private val runtimeReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                RabiConversationService.ACTION_ACCOUNT_PROFILE_CHANGED -> {
                    if (screen == Screen.CONVERSATIONS || screen == Screen.CHAT) {
                        refreshAccountProfile(force = true)
                    }
                }
                RabiConversationService.ACTION_COMPUTER_DIRECTORY_CHANGED -> {
                    if (screen == Screen.CONVERSATIONS || screen == Screen.CHAT || screen == Screen.HISTORY) {
                        runtimeHandler.removeCallbacks(refreshComputerCatalog)
                        runtimeHandler.postDelayed(refreshComputerCatalog, 350L)
                    }
                }
                RabiConversationService.ACTION_RELAY_EVENTS_READY -> {
                    val relay = RabiLinkRelaySettings.load(this@MainActivity)
                    if (relay.configured &&
                        intent.getStringExtra(RabiConversationService.EXTRA_ACCOUNT_SCOPE) == AiuiGlassesClient.accountScope(relay)) {
                        when (screen) {
                            Screen.CHAT, Screen.CONVERSATIONS -> {
                                if (routeComputers?.first != relay || routeLoadFailed) loadRouteTargets(force = routeRequest == null)
                                if (screen == Screen.CHAT) loadChatAgentActivity(refresh = true)
                            }
                            Screen.HISTORY -> {
                                pcHistory?.refreshVisibleLedger(invalidated = true)
                                refreshComputerCatalog.run()
                            }
                            else -> Unit
                        }
                    }
                }
                RabiConversationService.ACTION_ROUTE_AGENT_ACTIVITY_CHANGED -> updateChatAgentActivity(intent)
                RabiConversationService.ACTION_PC_HISTORY_INVALIDATED -> {
                    if (screen == Screen.HISTORY) pcHistory?.refreshForHistoryInvalidation(RabiPcHistory.CatalogInvalidation(
                        intent.getStringExtra(RabiConversationService.EXTRA_ACCOUNT_SCOPE).orEmpty(),
                        intent.getStringExtra(RabiConversationService.EXTRA_ACTIVITY_WORKER_ID).orEmpty(),
                        intent.getStringExtra(RabiConversationService.EXTRA_HISTORY_WORKER_GUID).orEmpty(),
                    ))
                }
                RabiPersonaAvatarEvents.ACTION_CHANGED ->
                    refreshPersonaAvatar(intent.getStringExtra(RabiPersonaAvatarEvents.EXTRA_ROLE_ID).orEmpty())
                Intent.ACTION_DATE_CHANGED, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED ->
                    if (screen == Screen.CHAT) renderChat()
                RabiChatStore.ACTION_CHANGED -> {
                    workspaceSummaries = null
                    val changedId = intent.getStringExtra(RabiChatStore.EXTRA_CONVERSATION_ID)
                    val activeChatChanged = screen == Screen.CHAT &&
                        !intent.getBooleanExtra(RabiChatStore.EXTRA_LIST_STATE_ONLY, false) &&
                        (changedId == null || changedId == activeRouteId)
                    if (screen == Screen.CONVERSATIONS || activeChatChanged) {
                        runtimeHandler.removeCallbacks(refreshFromChatStore)
                        runtimeHandler.post(refreshFromChatStore)
                    }
                }
                else -> {
                    refreshConversationRuntime()
                    renderCallPanel()
                    refreshHomeVoice()
                }
            }
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        pendingEntryState = state
        if (RabiLinkRelaySettings.accountId(this).isBlank()) {
            showLogin(message = if (intent.getBooleanExtra("login_expired", false)) "当前连接已失效，请重新登录。" else "")
        } else openAuthenticatedEntry()
    }

    private fun showLogin(restore: Boolean = true, message: String = "") {
        screen = Screen.LOGIN
        unregisterRuntime()
        retainedSettings = null
        mobileAgents?.release()
        mobileAgents = null
        releaseMessageViews()
        pcHistory?.close(); pcHistory = null
        val saved = RabiLinkRelaySettings.load(this)
        loginView = RabiMobileLoginView(this, saved.baseUrl, ::signIn) { restoreLegacyConnection() }
        super.setContentView(loginView)
        loginView.update(message, busy = false, allowRetry = saved.configured)
        if (restore && saved.configured) restoreLegacyConnection()
    }

    private fun restoreLegacyConnection() {
        val saved = RabiLinkRelaySettings.load(this)
        if (!saved.configured) return
        runLogin("正在验证旧版连接…", "旧连接已失效，请用账号和密码登录。", {
            sdk.getMobileState(saved.baseUrl, saved.token).also {
                check(it.appId.isNotBlank() && it.ownerAccountId.isNotBlank()) { "服务器未返回旧连接所属账号" }
            }
        }) { state ->
            RabiLinkRelaySettings.confirmExisting(this, saved, state.ownerAccountId)
            RabiComputerDirectoryCache.save(this, saved, state.workers)
            if (resumed) openAuthenticatedEntry()
        }
    }

    private fun signIn(url: String, username: String, password: String) {
        if (url.isBlank() || username.isBlank() || password.isBlank()) {
            loginView.update("请填写服务器地址、账号和密码。", false, RabiLinkRelaySettings.load(this).configured)
            return
        }
        runLogin("正在登录…", "账号或密码不正确。", { sdk.getMobileAccountApplications(url, username, password) }) { account ->
            loginView.clearPassword()
            val apps = account.applications
            when (apps.size) {
                0 -> loginView.update("此账号没有可连接的应用。请在 RabiLink 管理页创建或启用应用后重试。",
                    false, RabiLinkRelaySettings.load(this).configured)
                1 -> openAccountApplication(url, account, apps.single())
                else -> android.app.AlertDialog.Builder(this).setTitle("选择要连接的应用")
                    .setItems(apps.map { it.name }.toTypedArray()) { _, index ->
                        openAccountApplication(url, account, apps[index])
                    }.setNegativeButton("取消", null).show()
            }
        }
    }

    private fun openAccountApplication(url: String, account: RabiLinkAccountApplications, app: RabiLinkAccountApplication) {
        val accountId = account.accountId
        runLogin("正在验证应用连接…", "所选应用已失效，请重新登录。", {
            sdk.getMobileState(url, app.token).also {
                check(it.appId == app.id && it.ownerAccountId == accountId) { "服务器未确认所选应用属于当前账号" }
            }
        }) { state ->
            state.selectedWorker?.let {
                com.rabi.link.recording.TargetWorkerIdentity.save(this, url, app.token, it.id)
                RabiLinkRelaySettings.rememberComputer(this, it.name, it.id, url, app.token)
            }
            RabiLinkRelaySettings.saveAuthenticated(this, url, app.token, accountId)
            RabiComputerDirectoryCache.save(this, RabiLinkRelaySettings.load(this), state.workers)
            if (account.username.isNotBlank() && RabiMobileAccountCache.load(this, url, accountId) == null) {
                RabiMobileAccountCache.save(this, url, RabiLinkMobileAccount(accountId, account.username, "", null))
            }
            RabiConversationServiceState.setRestoreEnabled(this, true)
            if (resumed) openAuthenticatedEntry()
        }
    }

    private fun <T> runLogin(message: String, authFailure: String, work: () -> T, success: (T) -> Unit) {
        if (loginBusy) return
        loginBusy = true
        val canRetry = RabiLinkRelaySettings.load(this).configured
        loginView.update(message, busy = true, allowRetry = false)
        val reportError: (Throwable) -> Unit = { error ->
            loginBusy = false
            if (!isFinishing && !isDestroyed && screen == Screen.LOGIN) {
                val detail = when {
                    error is RabiHttpException && error.statusCode in listOf(401, 403) -> authFailure
                    error is RabiHttpException -> "服务器暂时无法完成登录（HTTP ${error.statusCode}），请核对地址后重试。"
                    error is java.net.URISyntaxException -> "请填写有效的 RabiLink 服务器地址。"
                    error is java.io.IOException -> "暂时无法连接服务器，请检查网络和地址后重试。"
                    else -> error.message ?: "登录未完成，请重试。"
                }
                loginView.update(detail, busy = false, allowRetry = canRetry)
            }
        }
        runAsync(work, { result ->
            loginBusy = false
            if (!isFinishing && !isDestroyed) {
                loginView.update("", busy = false, allowRetry = canRetry)
                runCatching { success(result) }.onFailure(reportError)
            }
        }, error = reportError)
    }

    private fun openAuthenticatedEntry() {
        MobileWorkspaceView.warm(this, MobileWorkspaceView.Surface.WORKSPACE)
        GlassWidgetLink.start(this)
        val state = pendingEntryState
        pendingEntryState = null
        if (RabiConversationServiceState.shouldRestore(this)) {
            // Starting a message connection does not start capture.
            runCatching { RabiConversationService.start(this) }.onFailure {
                android.util.Log.w("RabiMobile", "Message transport could not start", it)
            }
        }
        val saved = RabiLinkRelaySettings.load(this)
        activeRouteId = intentRoute(intent).ifBlank { state?.getString("active_route_id").orEmpty() }
        pendingCallRouteId = state?.getString("pending_call_route_id").orEmpty()
        listScrollY = state?.getInt("conversation_list_scroll_y", 0) ?: 0
        conversationQuery = state?.getString("conversation_query").orEmpty()
        val restored = runCatching { Screen.valueOf(state?.getString("screen").orEmpty()) }.getOrNull()
        workspacePage = state?.getString("workspace_page") ?: if (intent.getBooleanExtra("open_messages", false)) "messages" else "home"
        workspaceTrail.clear()
        state?.getStringArrayList("workspace_trail")?.let { workspaceTrail.addAll(it) }
        when {
            intent.getBooleanExtra("open_settings", false) -> showSettings(saved)
            restored == Screen.SETTINGS -> showSettings(saved)
            restored == Screen.HISTORY -> showPcHistory()
            restored == Screen.AGENT_SERVICES -> showAgentServices()
            activeRouteId.isNotBlank() -> showConversationDetail(activeRouteId)
            else -> showConversationList()
        }
        if (resumed) registerRuntime()
        MobileWorkspaceView.warm(this, MobileWorkspaceView.Surface.AGENT)
        MobileWorkspaceView.warm(this, MobileWorkspaceView.Surface.THREAD)
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), requestNotifications)
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (screen == Screen.LOGIN) return
        val routeProfileId = intentRoute(intent)
        when {
            routeProfileId.isNotBlank() -> showConversationDetail(routeProfileId)
            intent?.getBooleanExtra("open_settings", false) == true -> showSettings()
            intent?.getBooleanExtra("open_messages", false) == true -> navigateWorkspace("messages")
        }
    }

    private fun intentRoute(intent: Intent?): String = intent?.getStringExtra("route_profile_id")?.trim().orEmpty()

    private val workspaceContent by lazy { FrameLayout(this) }
    private val workspaceNavigation by lazy {
        RabiBottomNavigation(this, ::navigateWorkspace)
    }
    private val workspaceShell by lazy {
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(workspaceContent, LinearLayout.LayoutParams(-1, 0, 1f))
            addView(workspaceNavigation, LinearLayout.LayoutParams(-1, -2))
        }
    }

    override fun setContentView(view: View) {
        val shell = workspaceShell
        if (workspaceContent.getChildAt(0) !== view) {
            // The outgoing screen is detached synchronously so it can never keep serving input,
            // and so a retained WebView stays the only live instance of its document.
            workspaceContent.removeAllViews()
            (view.parent as? android.view.ViewGroup)?.removeView(view)
            workspaceContent.addView(view, FrameLayout.LayoutParams(-1, -1))
            if (hasPresentedContent) RabiMotion.enter(view, this)
            hasPresentedContent = true
        }
        val showNavigation = screen != Screen.CHAT && (screen != Screen.CONVERSATIONS || workspacePage !in workspaceChildren)
        if (showNavigation) {
            val selectedTab = when (screen) {
                Screen.SETTINGS, Screen.CONFIG_ASSISTANT -> "settings"
                Screen.AGENT_SERVICES -> "agent-services"
                Screen.CONVERSATIONS -> workspacePage
                else -> "messages"
            }
            workspaceNavigation.select(selectedTab, animate = workspaceNavigation.isShown)
        }
        workspaceNavigation.visibility = if (showNavigation) View.VISIBLE else View.GONE
        if (shell.parent == null) super.setContentView(shell)
    }

    private fun refreshAccountProfile(force: Boolean = false) {
        val relay = RabiLinkRelaySettings.load(this)
        val id = RabiLinkRelaySettings.accountId(this)
        if (!relay.configured || id.isBlank()) return
        val scope = relay.baseUrl to id
        if (accountProfileScope != scope || accountProfileConnection != relay) {
            accountProfileScope = scope
            accountProfileConnection = relay
            accountProfile = null
            accountRequestAt = 0L
            pendingAccountStatus = null
            accountProfileSaving = false
            accountRefreshPending = false
        }
        if (pendingAccountStatus != null || accountProfileSaving) {
            accountRefreshPending = accountRefreshPending || force
            return
        }
        val now = android.os.SystemClock.elapsedRealtime()
        if (!force && accountRequestAt != 0L && now - accountRequestAt < 60_000L) return
        accountRequestAt = now
        val version = ++accountRequestVersion
        val previous = accountProfile
        fun current() = !isDestroyed && !isFinishing && accountRequestVersion == version &&
            accountProfileScope == scope && RabiLinkRelaySettings.accountId(this) == id && RabiLinkRelaySettings.load(this) == relay
        fun show(snapshot: MobileAccountSnapshot) {
            if (!current()) return
            if (accountProfile?.profile != snapshot.profile) {
                accountProfile = snapshot
                drawAccountProfile()
            }
        }
        runAsync({
            val cached = if (previous == null) RabiMobileAccountCache.load(applicationContext, scope.first, id) else null
            if (cached != null) {
                val snapshot = RabiMobileAccountCache.snapshot(cached)
                runOnUiThread { show(snapshot) }
            }
            val profile = sdk.getMobileAccount(relay.baseUrl, relay.token)
            if (profile.id != id) return@runAsync null
            if (previous != null && previous.profile.avatarPng == profile.avatarPng) previous.copy(profile = profile)
            else RabiMobileAccountCache.snapshot(profile)
        }, { snapshot ->
            if (current()) {
                if (snapshot == null) return@runAsync endSession(expired = true)
                RabiMobileAccountCache.save(this, scope.first, snapshot.profile)
                show(snapshot)
            }
        }, error = { error ->
            if (current()) {
                if (error.isLoginRejected()) endSession(expired = true)
                else accountProfileEditor?.showReadError()
            }
        })
    }

    private fun drawAccountProfile() {
        accountProfile?.let { accountProfileEditor?.update(it) }
        if (screen == Screen.SETTINGS) renderSettingsAccount()
        if (screen == Screen.CONVERSATIONS) renderConversationList()
        if (screen == Screen.CHAT) renderChat()
    }

    private fun openAccountProfile() {
        if (accountProfileEditor != null || RabiLinkRelaySettings.accountId(this).isBlank()) return
        lateinit var editor: RabiMobileAccountDialog
        editor = RabiMobileAccountDialog(this, ::pickAccountAvatar,
            { nickname, avatar -> saveAccountProfile(editor, nickname, avatar) },
            ::confirmAccountLogout,
            { if (accountProfileEditor === editor) accountProfileEditor = null })
        accountProfileEditor = editor
        editor.show()
        refreshAccountProfile(force = accountProfile == null || accountProfile?.profile?.id != RabiLinkRelaySettings.accountId(this))
    }

    private fun pickAccountAvatar() {
        val editor = accountProfileEditor ?: return
        editor.setChoosing(true)
        try {
            startActivityForResult(Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/*"
            }, requestAccountAvatar)
        } catch (_: android.content.ActivityNotFoundException) {
            editor.setChoosing(false, error = "手机上没有可用的图片选择器。")
        }
    }

    private fun saveAccountProfile(editor: RabiMobileAccountDialog, nickname: String?, avatar: Bitmap?) {
        val previous = accountProfile ?: return
        val relay = RabiLinkRelaySettings.load(this)
        val id = previous.profile.id
        if (pendingAccountStatus != null || accountProfileSaving) {
            editor.setSaving(false, "正在保存状态，请稍候再保存资料。")
            return
        }
        if (id != RabiLinkRelaySettings.accountId(this) || accountProfileConnection != relay) return
        val version = ++accountRequestVersion
        accountProfileSaving = true
        editor.setSaving(true)
        drawAccountProfile()
        fun current() = !isDestroyed && !isFinishing && version == accountRequestVersion &&
            RabiLinkRelaySettings.accountId(this) == id && RabiLinkRelaySettings.load(this) == relay
        runAsync({
            val encoded = avatar?.let {
                val bytes = java.io.ByteArrayOutputStream()
                check(it.compress(Bitmap.CompressFormat.PNG, 100, bytes)) { "Avatar PNG encoding failed" }
                android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP)
            }
            val saved = sdk.updateMobileAccountProfile(relay.baseUrl, relay.token, id, nickname, encoded)
            when {
                avatar != null -> MobileAccountSnapshot(saved, avatar)
                previous.profile.avatarPng == saved.avatarPng -> previous.copy(profile = saved)
                else -> RabiMobileAccountCache.snapshot(saved)
            }
        }, { saved ->
            if (current()) {
                accountProfileSaving = false
                accountProfile = saved
                RabiMobileAccountCache.save(this, relay.baseUrl, saved.profile)
                accountProfileEditor = null
                editor.dismiss()
                drawAccountProfile()
                if (accountRefreshPending) {
                    accountRefreshPending = false
                    refreshAccountProfile(force = true)
                }
            }
        }, error = { error ->
            if (current()) {
                accountProfileSaving = false
                accountRefreshPending = false
                val detail = when ((error as? RabiHttpException)?.statusCode) {
                    404, 405 -> "更新 RabiLink 服务器后可保存个人资料。"
                    401, 403, 409 -> "当前登录已失效，请退出后重新登录。"
                    else -> "暂时无法确认保存结果，请检查网络后重试。"
                }
                editor.setSaving(false, detail)
                drawAccountProfile()
                refreshAccountProfile(force = true)
            }
        })
    }

    private fun confirmAccountLogout() {
        AlertDialog.Builder(this).setTitle("退出登录")
            .setMessage("退出后，这台手机上的 RabiLink 连接和全天记录会停止。")
            .setNegativeButton("取消", null)
            .setPositiveButton("退出登录") { _, _ -> endSession(expired = false) }
            .show()
    }

    private fun Throwable.isLoginRejected() = this is RabiHttpException && (statusCode == 401 || statusCode == 403)

    private fun endSession(expired: Boolean) {
        GlassWidgetLink.shutdown()
        RabiLinkRelaySettings.signOut(this)
        RabiConversationService.stop(this)
        accountProfileEditor?.dismiss()
        startActivity(Intent(this, MainActivity::class.java)
            .putExtra("login_expired", expired)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        finish()
    }

    private fun accountStatusLabel(status: RabiLinkMobileAccountStatus): String = when (status) {
        RabiLinkMobileAccountStatus.ONLINE -> "在线"
        RabiLinkMobileAccountStatus.AWAY -> "离开"
        RabiLinkMobileAccountStatus.BUSY -> "忙碌"
        RabiLinkMobileAccountStatus.DO_NOT_DISTURB -> "请勿打扰"
    }

    private fun accountStatusColor(status: RabiLinkMobileAccountStatus): Int = when (status) {
        RabiLinkMobileAccountStatus.ONLINE -> Color.rgb(33, 172, 105)
        RabiLinkMobileAccountStatus.AWAY -> Color.rgb(188, 130, 27)
        RabiLinkMobileAccountStatus.BUSY -> Color.rgb(220, 105, 54)
        RabiLinkMobileAccountStatus.DO_NOT_DISTURB -> Color.rgb(221, 77, 104)
    }

    private fun chooseAccountStatus() {
        val current = accountProfile?.profile?.status ?: return
        if (pendingAccountStatus != null || accountProfileSaving) return
        val choices = RabiLinkMobileAccountStatus.entries
        android.app.AlertDialog.Builder(this)
            .setTitle("我的状态")
            .setSingleChoiceItems(choices.map(::accountStatusLabel).toTypedArray(), choices.indexOf(current)) { dialog, index ->
                dialog.dismiss()
                if (choices[index] != current) saveAccountStatus(choices[index])
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun saveAccountStatus(status: RabiLinkMobileAccountStatus) {
        val snapshot = accountProfile ?: return
        val relay = RabiLinkRelaySettings.load(this)
        val id = snapshot.profile.id
        if (id != RabiLinkRelaySettings.accountId(this) || accountProfileScope != (relay.baseUrl to id)) return
        val version = ++accountRequestVersion
        pendingAccountStatus = status
        drawAccountProfile()
        fun current() = !isDestroyed && !isFinishing && version == accountRequestVersion &&
            RabiLinkRelaySettings.accountId(this) == id && RabiLinkRelaySettings.load(this) == relay
        runAsync({ sdk.setMobileAccountStatus(relay.baseUrl, relay.token, id, status) }, { saved ->
            if (current()) {
                pendingAccountStatus = null
                val updated = snapshot.profile.copy(status = saved)
                accountProfile = snapshot.copy(profile = updated)
                RabiMobileAccountCache.save(this, relay.baseUrl, updated)
                drawAccountProfile()
                if (accountRefreshPending) {
                    accountRefreshPending = false
                    refreshAccountProfile(force = true)
                }
            }
        }, error = {
            if (current()) {
                pendingAccountStatus = null
                accountRefreshPending = false
                toast("暂未确认状态已保存，正在读取服务器状态")
                refreshAccountProfile(force = true)
            }
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("screen", screen.name)
        outState.putString("workspace_page", workspacePage)
        outState.putStringArrayList("workspace_trail", ArrayList(workspaceTrail))
        outState.putString("active_route_id", activeRouteId)
        outState.putInt("conversation_list_scroll_y", listScrollY)
        outState.putString("conversation_query", conversationQuery)
        outState.putString("pending_call_route_id", pendingCallRouteId)
        super.onSaveInstanceState(outState)
    }

    override fun onBackPressed() {
        if (screen == Screen.SETTINGS && settingsPage?.closeSearch() == true) return
        if (screen == Screen.SETTINGS &&
            (intent.hasExtra("computer_id") || intent.getBooleanExtra("relay_settings",false))) {
            finish()
            return
        }
        when (screen) {
            Screen.CHAT -> showConversationList()
            Screen.HISTORY -> if (pcHistory?.closeTimeline() != true) showConversationList()
            Screen.AGENT_SERVICES -> mobileAgents?.back { showConversationList() } ?: showConversationList()
            Screen.SETTINGS -> when {
                settingsReturnScreen == Screen.CHAT && activeRouteId.isNotBlank() -> showConversationDetail(activeRouteId)
                settingsReturnScreen == Screen.HISTORY -> showPcHistory()
                settingsReturnScreen == Screen.AGENT_SERVICES -> showAgentServices()
                else -> showConversationList()
            }
            Screen.CONFIG_ASSISTANT -> showSettings()
            Screen.CONVERSATIONS -> if (workspacePage != "home") navigateWorkspace("back") else super.onBackPressed()
            Screen.LOGIN -> super.onBackPressed()
        }
    }

    private fun showAgentServices() {
        screen = Screen.AGENT_SERVICES
        showingSettings = false
        pendingCallRouteId = ""
        chatAgentActivity.select(null)
        val page = agentPage()
        setContentView(page.view)
        page.resume()
    }

    private fun agentPage(): MobileAgentServices {
        val relay = RabiLinkRelaySettings.load(this)
        return mobileAgents?.takeIf { it.current() } ?: run {
            mobileAgents?.release()
            MobileAgentServices(this, relay, managerTransport.value,
                showing = { resumed && screen == Screen.AGENT_SERVICES },
                openSettings = { showSettings() },
                openPhone = { entry, id, draft ->
                    startActivityForResult(Intent(this, com.rabi.link.agent.PhoneAgentActivity::class.java)
                        .putExtra("agent_entry", entry)
                        .putExtra("phone_session_id", id)
                        .putExtra("phone_draft", draft), requestPhoneTask)
                },
                openThread = { owner, thread, title ->
                    if (!agentLaunchPending) {
                        agentLaunchPending = true
                        runCatching {
                            startActivityForResult(MobileThreadActivity.intent(this, relay, owner, thread, title),
                                requestAgentServices)
                        }.onFailure {
                            agentLaunchPending = false
                            toast("暂时无法打开会话，请重试。")
                        }
                    }
                },
                openTools = { pc, destination, days ->
                    if (!agentLaunchPending && pc.guid.isNotBlank()) {
                        agentLaunchPending = true
                        runCatching {
                            startActivityForResult(MobileAgentToolsActivity.intent(this, relay, pc, destination, days),
                                requestAgentServices)
                        }.onFailure {
                            agentLaunchPending = false
                            toast("暂时无法打开 Agent 工具，请重试。")
                        }
                    }
                }
            ).also { mobileAgents = it }
        }
    }

    // Build the first Agent document after the current screen has drawn. No new network owner.
    private var agentPagePending = false
    private fun prepareAgentPage() {
        if (agentPagePending || mobileAgents?.current() == true || screen == Screen.LOGIN ||
            screen == Screen.AGENT_SERVICES || getSystemService(android.app.ActivityManager::class.java)?.isLowRamDevice == true) return
        agentPagePending = true
        workspaceShell.postOnAnimation {
            Looper.myQueue().addIdleHandler {
                agentPagePending = false
                if (resumed && !isFinishing && !isDestroyed && screen != Screen.LOGIN && screen != Screen.AGENT_SERVICES &&
                    MobileAgentSync.snapshot() != null) agentPage().prepare()
                false
            }
        }
    }

    private fun showSettings(savedConnection: RabiLinkRelayConfig = RabiLinkRelaySettings.load(this)) {
        pendingCallRouteId = ""
        val saved = savedConnection
        if (screen != Screen.SETTINGS && screen != Screen.LOGIN) settingsReturnScreen = screen
        screen = Screen.SETTINGS
        showingSettings = true
        avatarTargets.clear()
        mobileThread = null
        val scope = saved to RabiLinkRelaySettings.accountId(this)
        val existing = retainedSettings?.takeIf { it.first == scope }?.second
        val page = existing ?: buildSettingsPage(saved).also { retainedSettings = scope to it }
        setContentView(page)
        refreshSettingsPage()
        refreshConversationRuntime()
        if (existing != null && !intent.hasExtra("computer_id")) return
        if (saved.baseUrl.isNotBlank()) {
            relayUrl.setText(saved.baseUrl)
            setUrlHelp("已填入上次验证过的服务器地址。App 会自动重新检查它是否可用。", RabiGuidanceTone.SUCCESS)
        }
        if (saved.token.isNotBlank()) {
            relayToken.setText(saved.token)
            setTokenHelp("已安全保存登录码。这里不会显示明文，也不会把它写入日志。", RabiGuidanceTone.SUCCESS)
        }
        loadConversationSettings()
        // Explicit pairing still verifies the entered credentials and selection. Browsing
        // settings uses the service's signed-in roster without rewriting the connection.
        if (!saved.configured || intent.hasExtra("computer_id")) autoPrepareSetup(saved)
        else showGuidance(RabiSetupGuidance("已保存当前连接", "可直接选择电脑，或检查登录状态。", ""))
    }

    private fun showPcHistory(openList: Boolean = false) {
        screen = Screen.HISTORY
        showingSettings = false
        activeRouteId = ""
        pendingCallRouteId = ""
        val connection = RabiLinkRelaySettings.load(this)
        val history = pcHistory?.takeIf { it.connection == connection }?.also { it.refreshDirectory() } ?: run {
            pcHistory?.close()
            RabiPcHistoryView(this, connection, ::showConversationList) { openRecordingPage("records") }.also { pcHistory = it }
        }
        if (openList) history.openMessageHistory()
        (history.root.parent as? android.view.ViewGroup)?.removeView(history.root)
        setContentView(history.root)
        history.root.post {
            if (screen == Screen.HISTORY && pcHistory === history) history.refreshVisibleLedger()
        }
    }

    private fun openVoice(entry: String = "assistant") {
        startActivity(Intent(this, com.rabi.link.assistant.MobileAssistantActivity::class.java)
            .putExtra("voice_entry", entry))
    }

    private fun navigateWorkspace(key: String) {
        when (key) {
            "assistant", "voiceSettings", "voiceTask" -> return openVoice(key)
            "settings" -> {
                if (screen != Screen.SETTINGS) showSettings()
                return
            }
            "agent-services" -> {
                if (screen != Screen.AGENT_SERVICES) showAgentServices()
                return
            }
            "back" -> {
                val previous = workspaceTrail.removeLastOrNull() ?: "home"
                if (previous == "settings") {
                    workspacePage = workspaceTrail.removeLastOrNull() ?: "home"
                    val original = settingsReturnScreen
                    showSettings()
                    settingsReturnScreen = original
                    return
                }
                workspacePage = previous
            }
            "home", "messages" -> {
                workspacePage = key
                workspaceTrail.clear()
            }
            in workspaceChildren -> {
                if (key == workspacePage && screen == Screen.CONVERSATIONS) return
                workspaceTrail.add(workspacePage)
                if (screen == Screen.SETTINGS) workspaceTrail.add("settings")
                workspacePage = key
            }
            else -> return
        }
        if (screen != Screen.CONVERSATIONS || mobileWorkspace == null) return showConversationList()
        setContentView(requireNotNull(mobileWorkspace))
        renderConversationList()
        if (workspacePage == "devices") MobileAgentSync.snapshot()?.foreground()
    }

    private fun currentWorkers(relay: RabiLinkRelayConfig): Map<String, RabiLinkPc>? {
        val model = MobileAgentSync.snapshot()?.takeIf { it.relay == relay }
        if (model?.receivedRelay == true) return model.roster
        return routeComputers?.takeIf { it.first == relay }?.second
    }

    private fun openDeviceSessions(request: JSONObject) {
        if (workspacePage != "devices" || agentLaunchPending) return
        val relay = RabiLinkRelaySettings.load(this)
        val computer = currentWorkers(relay)?.get(request.optString("id"))
        if (!relay.configured || RabiLinkRelaySettings.accountId(this).isBlank() ||
            computer == null || !computer.online || computer.guid.isNullOrBlank() || computer.guid != request.optString("guid")) {
            toast("电脑状态已变化，正在刷新。")
            MobileAgentSync.snapshot()?.refreshRoster(invalidated = true) ?: loadRouteTargets(force = true)
            return
        }
        agentPage().selectComputer(computer)
        showAgentServices()
    }

    private fun showConversationList() {
        prepareMessageViews()
        chatRead = null
        chatAgentActivity.select(null)
        if (screen == Screen.CHAT) currentFocus?.let { focused ->
            getSystemService(android.view.inputmethod.InputMethodManager::class.java)
                .hideSoftInputFromWindow(focused.windowToken, 0)
        }
        mobileThread?.evaluateJavascript("window.closeMobileThreadTools?.()", null)
        pendingCallRouteId = ""
        screen = Screen.CONVERSATIONS
        showingSettings = false
        activeRouteId = ""
        avatarTargets.clear()
        chatHeaderAvatar = null
        chatHeaderName = null
        chatHeaderStatus = null
        mobileThread = null
        val root = mobileWorkspace ?: MobileWorkspaceView(this, MobileWorkspaceView.Surface.WORKSPACE) { message ->
            handleWorkspaceAction(message)
            true
        }.also { mobileWorkspace = it }
        setContentView(root)
        refreshAccountProfile()
        val hasContent = root.hasContent
        if (!hasContent) renderConversationList()
        root.post {
            if (screen == Screen.CONVERSATIONS && mobileWorkspace === root) {
                if (hasContent) renderConversationList()
                loadRouteTargets()
            }
        }
    }

    private fun prepareMessageViews() {
        val relay = RabiLinkRelaySettings.load(this)
        val scope = Triple(relay.baseUrl, relay.token, RabiLinkRelaySettings.accountId(this))
        if (messageViewScope == scope) return
        if (messageViewScope != null) {
            workspaceTrail.clear()
            workspacePage = "home"
            conversationQuery = ""
            listScrollY = 0
        }
        releaseMessageViews()
        messageViewScope = scope
    }

    private fun releaseMessageViews() {
        roleProgress.reset()
        trackHomeVoice()
        chatRead = null
        mobileWorkspace?.release()
        retainedThread?.second?.release()
        mobileWorkspace = null
        retainedThread = null
        mobileThread = null
        messageViewScope = null
        workspaceNavigation.unread(0)
        workspaceRows = emptyMap()
        workspaceSummaries = null
        workspaceAvatars.clear()
        workspaceAccountAvatar = null
        availableRoutes = emptyList()
        routeComputers = null
        displayedRoster = null
        displayedDirectoryNotice = ""
        routeRequest = null
        routeRefreshPending = false
        routesLoaded = false
        routeLoadFailed = false
        routeLoadMessage = ""
    }

    private fun handleWorkspaceAction(message: JSONObject) {
        if (screen != Screen.CONVERSATIONS) return
        val row = workspaceRows[message.optString("id")]
        when (message.optString("action")) {
            "avatar" -> row?.let { loadVisibleAvatar(it.id, message.optLong("ticket", -1)) }
            "open" -> row?.let { showConversationDetail(it.id) }
            "actions" -> row?.let(::showConversationActions)
            "account" -> openAccountProfile()
            "status" -> if (!accountProfileSaving && pendingAccountStatus == null) chooseAccountStatus()
            "settings" -> showSettings()
            "widgets" -> startActivity(Intent(this, com.rabi.link.modules.rokid.RokidGlassesActivity::class.java))
            "navigate" -> navigateWorkspace(message.optString("page"))
            "devices" -> navigateWorkspace("devices")
            "manageDevices" -> chooseComputer()
            "addDevice" -> com.rabi.link.recording.RabiRecordingHubActivity.showAddDevice(this)
            "wearable" -> startActivity(Intent(this, com.rabi.link.modules.wearable.WearableHealthSettingsActivity::class.java))
            "recordDevices" -> openRecordingPage("devices")
            "records" -> openRecordingPage("records")
            "history" -> showPcHistory(openList = true)
            "openAgentServices" -> openDeviceSessions(message)
            "assistant", "voiceTask", "voiceSettings" -> openVoice(message.getString("action"))
            "models" -> startActivity(Intent(this, com.rabi.link.models.PhoneModelsActivity::class.java))
            "location" -> startActivity(Intent(this, com.rabi.link.location.LocationSettingsActivity::class.java))
            "saveHome" -> if (workspacePage == "custom") message.optJSONObject("options")?.let {
                dashboard.save(it)
                navigateWorkspace("back")
            }
            "appearance" -> startActivity(Intent(this, RabiAppearanceActivity::class.java))
            "reload" -> {
                val sync = MobileAgentSync.snapshot()
                if (workspacePage == "devices" && sync != null) {
                    sync.refreshRoster(invalidated = true, recheck = false)
                } else {
                    mobileWorkers.invalidate()
                    loadRouteTargets(force = true)
                }
            }
            "retry" -> renderConversationList()
            "query" -> {
                conversationQuery = message.optString("value")
                listScrollY = 0
            }
            "scroll" -> listScrollY = message.optInt("y").coerceAtLeast(0)
        }
    }

    private fun showConversationDetail(routeProfileId: String) {
        val routeId = routeProfileId.trim()
        if (routeId.isBlank()) return showConversationList()
        prepareMessageViews()
        val retained = retainedThread?.takeIf { it.first == routeId }?.second
        screen = Screen.CHAT
        showingSettings = false
        activeRouteId = routeId
        dashboard.remember(routeId)
        chatAgentActivity.select(null)
        chatRead = null
        lastReadChatSignature = ""
        if (retained == null) {
            chatRows = emptyMap()
            chatLatestId = ""
            chatSentRevision = 0
        }
        chatAvatar = null
        chatHeaderAvatar = null
        avatarTargets.clear()
        RabiConversationTarget.save(this, routeId)
        val route = availableRoutes.firstOrNull { it.id == routeId }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(RabiMobileUi.background) }
        val header = appBar(routeTitle(routeId), routeStatus(route), "返回", avatarRoute = route,
            openPersona = { openPersonaSettings(routeId) }) { showConversationList() } as LinearLayout
        header.addView(roleProgress.createSwitch { updateRoleProgress() }, LinearLayout.LayoutParams(-2, -2))
        header.addView(RabiMobileUi.iconAction(this, R.drawable.ic_ui_phone, "语音通话") { beginCall(routeId) }, LinearLayout.LayoutParams(dp(48), dp(48)))
        root.addView(header)
        root.addView(RabiMobileUi.insetDivider(this, 0), LinearLayout.LayoutParams(-1, 1))
        callPanel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(12), dp(16), dp(12)); setBackgroundColor(RabiMobileUi.surface) }
        root.addView(callPanel)
        renderCallPanel()
        val thread = retained ?: MobileWorkspaceView(this, MobileWorkspaceView.Surface.THREAD) { message ->
            if (activeRouteId != routeId || screen != Screen.CHAT) false else handleThreadAction(message)
        }
        (thread.parent as? android.view.ViewGroup)?.removeView(thread)
        mobileThread = thread
        roleProgress.attach(thread, routeId)
        root.addView(roleProgress.notice, LinearLayout.LayoutParams(-1, -2))
        root.addView(thread, LinearLayout.LayoutParams(-1, 0, 1f))
        chatSendHint = RabiMobileUi.guidance(this, RabiSetupGuidance(
            "这个角色当前不能发送消息",
            "这个会话的历史消息仍可查看。",
            "打开设置里的远程配置，启用该角色的 RabiLink 消息端。",
            RabiGuidanceTone.WARNING,
        )).apply { setOnClickListener { showSettings() } }.also(root::addView)
        setContentView(root)
        if (retained == null) {
            retainedThread?.second?.release()
            retainedThread = routeId to thread
        }
        root.isFocusableInTouchMode = true
        root.requestFocus()
        refreshAccountProfile()
        renderChat()
        loadRouteTargets()
        loadChatAgentActivity()
        syncSelectedRoleChat()
    }

    private fun updateRoleProgress() {
        if (!resumed || screen != Screen.CHAT || !roleProgress.enabled) return
        val relay = RabiLinkRelaySettings.load(this)
        if (messageViewScope != Triple(relay.baseUrl, relay.token, RabiLinkRelaySettings.accountId(this))) {
            roleProgress.reset()
            return
        }
        val route = availableRoutes.firstOrNull { it.id == activeRouteId }
        val worker = route?.let { currentWorkers(relay)?.get(it.rawJson.optString("ownerWorkerId")) }
        roleProgress.update(relay, route?.agentRoleId.orEmpty(), worker, chatRows[chatLatestId], routesLoaded)
    }

    private fun syncSelectedRoleChat() {
        if (!resumed || screen != Screen.CHAT) return
        updateRoleProgress()
        val route = availableRoutes.firstOrNull { it.id == activeRouteId } ?: return
        val relay = RabiLinkRelaySettings.load(this)
        val worker = currentWorkers(relay)
            ?.get(route.rawJson.optString("ownerWorkerId")) ?: return
        if (worker.online) runAsync({ RoleChatCache.sync(this, relay, worker, route) }, {}, error = {})
    }

    private fun showConfigurationAssistant() {
        screen = Screen.CONFIG_ASSISTANT
        showingSettings = false
        avatarTargets.clear()
        val routeId = RabiConversationTarget.load(this).ifBlank {
            availableRoutes.firstOrNull(::isRouteChatCapable)?.id.orEmpty()
        }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(RabiMobileUi.background) }
        root.addView(appBar("配置助手", "独立于普通聊天", "返回") { showSettings() })
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(16), dp(16), dp(28))
            addView(RabiMobileUi.guidance(this@MainActivity, RabiSetupGuidance(
                "先描述你想检查或调整什么",
                "配置请求会交给 ${if (routeId.isBlank()) "当前 Rabi PC" else routeTitle(routeId)}；删除、停止、覆盖和外部动作仍需经过 Rabi PC 安全门。",
                "如果你知道具体字段，优先回到设置在对应输入框中修改；这里适合不知道字段名时求助。",
                RabiGuidanceTone.INFO,
            )), full(0, 0, 0, 12))
            val request = input("例如：帮我检查为什么手机收不到夜雨的回复").apply {
                setSingleLine(false); minLines = 4; maxLines = 8
                gravity = Gravity.TOP or Gravity.START
                setPadding(dp(14), dp(12), dp(14), dp(12))
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            }
            addView(label("配置请求")); addView(request, full(0, 0, 0, 6))
            addView(RabiMobileUi.fieldHelp(this@MainActivity,
                "请写清“想达到什么结果”和“现在看到什么失败”。助手不会绕过确认，也不会把失败说成成功。"), full(0, 0, 0, 8))
            addView(primary("交给 Rabi 检查") {
                val text = request.text.toString().trim()
                if (text.isBlank()) return@primary toast("请先描述要检查的配置")
                if (routeId.isBlank()) return@primary toast("还没有可用聊天角色，请先在远程配置中启用 RabiLink 消息端")
                if (!confirmChatDestination(routeId)) return@primary
                RabiConversationService.sendConfigurationRequest(this@MainActivity, text, routeId)
                request.text.clear()
                toast("配置请求已进入安全队列；结果会回到对应会话")
            }, full(0, 4, 0, 8))
            addView(secondary("我知道字段，打开远程配置") { openRemoteConfig() }, full(0, 0, 0, 0))
        }
        root.addView(ScrollView(this).apply { addView(content) }, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
    }

    private fun beginCall(routeId: String) {
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            pendingCallRouteId = routeId
            requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), 7451)
            return
        }
        val route = availableRoutes.firstOrNull { it.id == routeId }
        if (!routesLoaded || routeLoadFailed) {
            pendingCallRouteId = routeId
            toast("正在确认通话连接…"); loadRouteTargets(force = routeLoadFailed); return
        }
        if (route == null || !isRouteChatCapable(route)) {
            pendingCallRouteId = ""
            toast("当前会话暂不支持通话，请检查电脑连接与消息设置"); return
        }
        val worker = route.rawJson.optString("ownerWorkerId")
        if (worker.isBlank() || route.rawJson.optInt("voiceCallProtocol") != 1) {
            toast("这台电脑尚未提供语音通话能力，请更新并检查会话详情"); return
        }
        RabiConversationService.startVoiceCall(this, worker, routeId)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != 7451) return
        val routeId = pendingCallRouteId
        pendingCallRouteId = ""
        if (grantResults.firstOrNull() == android.content.pm.PackageManager.PERMISSION_GRANTED &&
            screen == Screen.CHAT && routeId.isNotBlank() && routeId == activeRouteId) beginCall(routeId)
        else if (grantResults.firstOrNull() != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            android.app.AlertDialog.Builder(this).setTitle("通话需要麦克风权限")
                .setMessage("允许麦克风后才能说话；文字聊天仍可使用。")
                .setPositiveButton("应用权限") { _, _ -> startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName"))) }
                .setNegativeButton("取消",null).show()
        }
    }

    private fun renderCallPanel() {
        val panel = callPanel ?: return
        panel.removeAllViews()
        val runtime = getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE)
        val state = runtime.getString("callState", "ended").orEmpty()
        val route = runtime.getString("callRouteId", "").orEmpty()
        val active = runtime.getBoolean("callActive", false)
        panel.visibility = if (route == activeRouteId && (active || state == "error")) View.VISIBLE else View.GONE
        if (panel.visibility != View.VISIBLE) return
        panel.addView(TextView(this).apply {
            text = when(state) {
                "listening" -> "可以说话了"
                "waiting" -> "正在等待回复"
                "speaking" -> "正在播报 · 请等播报结束再说话"
                "muted" -> "麦克风已静音"
                "offline" -> "连接已断开 · 录音仍保留"
                "error" -> "通话遇到问题"
                else -> "正在连接"
            }
            textSize = 18f; typeface = Typeface.DEFAULT_BOLD; setTextColor(RabiMobileUi.text)
        })
        panel.addView(TextView(this).apply {
            text = if(state == "error") runtime.getString("callStatus", "请检查电脑连接后重试")
                else "轮流说话，播报时暂不收音。通话录音会保存；挂断后已送出的任务仍可能继续。"
            textSize = 12f; setTextColor(RabiMobileUi.muted); setPadding(0, dp(6), 0, dp(8))
        })
        if (active) panel.addView(row().apply {
            addView(secondary(if (runtime.getBoolean("callMuted", false)) "取消静音" else "静音") { RabiConversationService.muteVoiceCall(this@MainActivity) }, LinearLayout.LayoutParams(0, dp(48), 1f))
            addView(secondary("挂断") { RabiConversationService.endVoiceCall(this@MainActivity) }, LinearLayout.LayoutParams(0, dp(48), 1f).apply { setMargins(dp(8), 0, 0, 0) })
        })
        else if(state == "error") panel.addView(secondary("重新连接通话") { beginCall(activeRouteId) })
    }

    private fun appBar(title: String, subtitle: String, leading: String? = null, trailing: String? = null,
        avatarRoute: RabiRouteInfo? = null, openPersona: (() -> Unit)? = null, action: () -> Unit): View =
        LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(8), dp(12), dp(8)); setBackgroundColor(RabiMobileUi.surface)
            if (leading != null) addView(RabiMobileUi.iconAction(this@MainActivity, R.drawable.ic_ui_back, leading, action = action), LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                if (openPersona != null) {
                    val avatar = RabiConversationListUi(this@MainActivity).avatar(title, 36)
                    chatHeaderAvatar = avatar
                    if (avatarRoute != null) bindPersonaAvatar(avatarRoute, avatar, null)
                    addView(avatar, LinearLayout.LayoutParams(dp(36), dp(36)).apply { marginEnd = dp(10) })
                }
                addView(LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(TextView(this@MainActivity).apply {
                        text = title; textSize = 18f; typeface = Typeface.DEFAULT_BOLD; setTextColor(RabiMobileUi.text)
                        maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
                        if (openPersona != null) chatHeaderName = this
                    })
                    if (subtitle.isNotBlank()) addView(TextView(this@MainActivity).apply {
                        text = subtitle; textSize = 12f; maxLines = 1
                        ellipsize = if (openPersona != null) android.text.TextUtils.TruncateAt.MIDDLE
                            else android.text.TextUtils.TruncateAt.END
                        setTextColor(RabiMobileUi.muted)
                        if (openPersona != null) chatHeaderStatus = this
                    })
                }, LinearLayout.LayoutParams(0, -2, 1f))
                if (openPersona != null) {
                    addView(RabiMobileUi.icon(this@MainActivity, R.drawable.ic_ui_chevron, RabiMobileUi.muted),
                        LinearLayout.LayoutParams(dp(16), dp(16)).apply { marginStart = dp(4) })
                    minimumHeight = dp(48)
                    foreground = android.graphics.drawable.RippleDrawable(
                        android.content.res.ColorStateList.valueOf(RabiMobileUi.accentBorder), null,
                        android.graphics.drawable.ColorDrawable(android.graphics.Color.WHITE))
                    androidx.core.view.ViewCompat.setAccessibilityDelegate(this, object : androidx.core.view.AccessibilityDelegateCompat() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: androidx.core.view.accessibility.AccessibilityNodeInfoCompat) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            info.className = Button::class.java.name
                            info.addAction(androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat(
                                android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK, "打开角色配置"))
                        }
                    })
                    setOnClickListener { openPersona() }
                }
            }, LinearLayout.LayoutParams(0, -2, 1f))
            if (trailing != null) addView(RabiMobileUi.compactAction(this@MainActivity, trailing, action), LinearLayout.LayoutParams(-2, dp(48)))
        }

    private fun loadRouteTargets(force: Boolean = false) {
        val relay = RabiLinkRelaySettings.load(this)
        if (!relay.configured) return
        val request = RouteCatalogRequest(relay, RabiLinkRelaySettings.accountId(this))
        if (routeRequest == request) {
            if (force) routeRefreshPending = true
            return
        }
        val now = android.os.SystemClock.elapsedRealtime()
        if (!force && routesLoaded && now - routeRequestAt < 15_000L) return
        routeRequest = request
        routeRefreshPending = false
        routeRequestAt = now
        val previous = availableRoutes
        val readPreview = previous.isEmpty() && !routesLoaded
        fun matchesConnection() = RabiLinkRelaySettings.load(this) == relay &&
            RabiLinkRelaySettings.accountId(this) == request.accountId
        runAsync({
            val baseline = if (readPreview) RabiRouteMetadataCache.load(this, relay) else previous
            if (readPreview && baseline.isNotEmpty()) runOnUiThread {
                if (isDestroyed || routeRequest !== request || !matchesConnection()) return@runOnUiThread
                availableRoutes = baseline
                if (screen == Screen.CONVERSATIONS) renderConversationList()
                if (screen == Screen.CHAT) {
                    chatHeaderName?.text = routeTitle(activeRouteId)
                    chatHeaderStatus?.text = routeStatus(baseline.firstOrNull { it.id == activeRouteId })
                    renderChat()
                }
            }
            val workers = try {
                mobileWorkers.read(relay).workers
            } catch (error: com.rabiroute.sdk.RabiHttpException) {
                if (error.statusCode in listOf(401, 403) && routeRequest === request && matchesConnection()) {
                    RabiComputerDirectoryCache.clear(this, relay)
                }
                throw error
            }
            val byId = workers.associateBy { it.id }
            // Device presence and a cached chat header need only the authenticated roster.
            runOnUiThread {
                if (isDestroyed || routeRequest !== request || !matchesConnection()) return@runOnUiThread
                routeComputers = relay to byId
                if (screen == Screen.CHAT) loadChatAgentActivity()
                if (screen == Screen.CONVERSATIONS && workspacePage == "devices") renderConversationList()
            }
            val online = workers.filter { it.online }
            val pool = java.util.concurrent.Executors.newFixedThreadPool(online.size.coerceIn(1, 4))
            val catalogs = linkedMapOf<String, List<RabiRouteInfo>>()
            var latest = baseline
            try {
                val arrived = java.util.concurrent.ExecutorCompletionService<Pair<String, List<RabiRouteInfo>>>(pool)
                online.forEach { worker ->
                    arrived.submit(java.util.concurrent.Callable {
                        worker.id to sdk.getMobileRouteCatalog(relay.baseUrl, relay.token, worker).routes
                    })
                }
                repeat(online.size) { index ->
                    val (id, fresh) = try { arrived.take().get() }
                        catch (_: java.util.concurrent.ExecutionException) { return@repeat }
                    catalogs[id] = fresh
                    if (index == online.lastIndex || routeRequest !== request || !matchesConnection()) return@repeat
                    // Use the same route identity allocation for the incremental and final catalogues.
                    val partial = RabiConversationRules.mergeComputerCatalogs(latest, workers, catalogs)
                    latest = partial
                    runOnUiThread {
                        if (isDestroyed || routeRequest !== request || !matchesConnection()) return@runOnUiThread
                        availableRoutes = partial
                        if (screen == Screen.CONVERSATIONS) renderConversationList()
                        if (screen == Screen.CHAT) {
                            chatHeaderName?.text = routeTitle(activeRouteId)
                            loadChatAgentActivity()
                        }
                    }
                }
            } finally { pool.shutdown() }
            val catalogUnavailable = online.isNotEmpty() && catalogs.isEmpty()
            val routes = if (catalogUnavailable) baseline else RabiConversationRules.mergeComputerCatalogs(latest, workers, catalogs)
            if (!catalogUnavailable && routeRequest === request && matchesConnection()) {
                RabiRouteMetadataCache.save(applicationContext, relay, routes)
            }
            Triple(routes, byId, catalogUnavailable)
        }, { (routes, workers, catalogUnavailable) ->
            if (routeRequest !== request) return@runAsync
            routeRequest = null
            if (isDestroyed || !matchesConnection()) return@runAsync
            routesLoaded = true; routeLoadFailed = catalogUnavailable
            if (catalogUnavailable) routeLoadMessage = "暂时无法更新电脑上的聊天角色，已保留本机数据。"
            routeComputers = relay to workers
            // The PC catalog includes personas without a configured mobile chat route.
            // Listing a persona does not enable or alter its chat configuration.
            availableRoutes = routes
            if (!catalogUnavailable) syncAiuiChatHistory()
            if (screen == Screen.CONVERSATIONS) renderConversationList()
            if (screen == Screen.CHAT) {
                val route = routes.firstOrNull { it.id == activeRouteId }
                chatHeaderName?.text = routeTitle(activeRouteId)
                chatHeaderStatus?.text = routeStatus(route)
                loadChatAgentActivity()
                syncSelectedRoleChat()
                if (route != null) chatHeaderAvatar?.let { avatar ->
                    val oldTarget = avatarTargets[route.agentRoleId]?.any { it.image === avatar } == true
                    bindPersonaAvatar(route, avatar, null, register = !oldTarget)
                }
                renderChat()
            }
            if(!catalogUnavailable && screen == Screen.CHAT && pendingCallRouteId.isNotBlank() && pendingCallRouteId == activeRouteId) {
                val pending = pendingCallRouteId
                pendingCallRouteId = ""
                beginCall(pending)
            }
        }, complete = {
            if (!isDestroyed && resumed && routeRequest == null && matchesConnection() &&
                (screen == Screen.CONVERSATIONS || screen == Screen.CHAT) && routeRefreshPending) {
                loadRouteTargets(force = true)
            }
        }, error = { error ->
            if (routeRequest !== request) return@runAsync
            routeRequest = null
            if (isDestroyed || !matchesConnection()) return@runAsync
            routesLoaded = true; routeLoadFailed = true
            routeComputers = null
            chatAgentActivity.select(null)
            if (error.isLoginRejected()) return@runAsync endSession(expired = true)
            routeLoadMessage = "暂时无法更新电脑上的聊天角色，已保留本机数据。"
            if (screen == Screen.CONVERSATIONS) renderConversationList()
            if (screen == Screen.CHAT) {
                chatHeaderStatus?.text = routeStatus(availableRoutes.firstOrNull { it.id == activeRouteId })
                renderChat()
            }
        })
    }

    private fun onAgentChanged() {
        if (!resumed || isFinishing || isDestroyed) return
        mobileAgents?.changed()
        if (screen == Screen.SETTINGS) showConnectionSummary()
        val sync = MobileAgentSync.snapshot()
        val roster = sync?.roster
        val notice = sync?.notice.orEmpty()
        val changed = displayedRoster !== roster
        if (changed || displayedDirectoryNotice != notice) {
            displayedRoster = roster
            displayedDirectoryNotice = notice
            if (screen == Screen.CONVERSATIONS && workspacePage == "devices") renderConversationList()
            if (changed && screen == Screen.CHAT) loadChatAgentActivity()
        }
        val snapshot = visibleHome ?: return
        if (screen != Screen.CONVERSATIONS || workspacePage != "home") return
        val next = sync?.home ?: org.json.JSONArray()
        if (snapshot.optJSONArray("agentActivity")?.toString() != next.toString()) {
            mobileWorkspace?.render(snapshot.put("agentActivity", next))
        }
    }

    // Only the visible home owns a deadline. A new frame extends it without repainting the list.
    private fun trackHomeVoice(snapshot: JSONObject? = null, deadline: Long = 0L) {
        visibleHome = snapshot
        if (deadline == homeVoiceDeadline) return
        runtimeHandler.removeCallbacks(expireHomeFrame)
        homeVoiceDeadline = deadline
        if (deadline > 0L) {
            runtimeHandler.postDelayed(expireHomeFrame, (deadline - System.currentTimeMillis()).coerceAtLeast(0L))
        }
    }

    private fun refreshHomeVoice() {
        val snapshot = visibleHome ?: return
        if (!resumed || isFinishing || isDestroyed || screen != Screen.CONVERSATIONS || workspacePage != "home") {
            return trackHomeVoice()
        }
        val status = dashboard.voice(RabiLinkRelaySettings.load(this))
        trackHomeVoice(snapshot, status.frameExpiresAt)
        val voice = status.json()
        if (snapshot.optJSONObject("voice")?.toString() != voice.toString()) {
            // Reuse this screen's data without requesting the Agent directory or loading avatars.
            mobileWorkspace?.render(snapshot.put("voice", voice))
        }
    }

    private fun renderConversationList() {
        // A catalog request can finish after the assistant covers this Activity.
        // registerRuntime renders the latest catalog when the list resumes.
        if (!resumed || isFinishing || isDestroyed || screen != Screen.CONVERSATIONS) return
        val workspace = mobileWorkspace ?: return
        val relay = RabiLinkRelaySettings.load(this)
        fun action(id: String, name: String, detail: String = "") =
            JSONObject().put("action", id).put("label", name).put("detail", detail)
        fun status(title: String, detail: String, id: String, caption: String) =
            JSONObject().put("title", title).put("detail", detail).put("action", id).put("actionLabel", caption)

        val shortcuts = org.json.JSONArray()
        val account = action("account", accountProfile?.profile?.displayName?.ifBlank { "已登录" } ?: "已登录")
        accountProfile?.avatar?.let { bitmap ->
            val cached = workspaceAccountAvatar?.takeIf { it.first === bitmap }
                ?: (bitmap to MobileWorkspaceView.avatarUri(bitmap)).also { workspaceAccountAvatar = it }
            cached.second?.let { account.put("avatar", it) }
        }
        shortcuts.put(account)
        (pendingAccountStatus ?: accountProfile?.profile?.status)?.let {
            shortcuts.put(action("status", accountStatusLabel(it))
                .put("color", String.format(Locale.ROOT, "#%06x", accountStatusColor(it) and 0xFFFFFF)))
        }
        shortcuts.put(action("devices", "设备")).put(action("history", "消息记录")).put(action("assistant", "语音助手"))
        val settings = org.json.JSONArray()
            .put(action("settings", "连接与电脑", if (relay.configured) "已配置" else "尚未连接"))
            .put(action("appearance", "皮肤与外观"))
            .put(action("devices", "记录设备"))
            .put(action("widgets", "眼镜小组件", GlassWidgetLink.status(this)))
        val snapshot = JSONObject()
            .put("query", conversationQuery)
            .put("scrollY", listScrollY)
            .put("nativeNavigation", true)
            .put("shortcuts", shortcuts)
            .put("settings", settings)
        val sync = MobileAgentSync.snapshot()?.takeIf { it.relay == relay }
        displayedRoster = sync?.roster
        displayedDirectoryNotice = sync?.notice.orEmpty()
        if (workspacePage == "devices") snapshot.put("directoryNotice", displayedDirectoryNotice)
        val workers = currentWorkers(relay)
        val loadingDirectory = workers == null && displayedDirectoryNotice.isEmpty() &&
            (routeRequest != null || sync?.receivedRelay == false)
        val voice = dashboard.populate(snapshot, workspacePage, relay, workers, loadingDirectory)
        if (workspacePage == "home") trackHomeVoice(snapshot, voice.frameExpiresAt) else trackHomeVoice()
        if (workspacePage == "home" && relay.configured) {
            snapshot.put("agentActivity", sync?.home ?: org.json.JSONArray())
        }
        fun showEmpty(empty: JSONObject) {
            workspaceNavigation.unread(0)
            workspaceRows = emptyMap()
            workspaceAvatars.clear()
            workspace.render(snapshot.put("conversations", org.json.JSONArray()).put("status", empty))
        }
        if (!relay.configured) {
            showEmpty(status("尚未连接 Rabi", "连接后即可查看会话。", "settings", "前往设置"))
            return
        }
        if (!routesLoaded && availableRoutes.isEmpty()) {
            // The first catalogue read has not returned yet; the shared surface shows a skeleton instead of a blank list.
            showEmpty(status("正在加载会话", routeLoadMessage, "reload", "重新加载").put("loading", true))
            return
        }
        val summaries = try {
            workspaceSummaries ?: RabiChatStore(this).summaries().also { workspaceSummaries = it }
        } catch (error: Exception) {
            showEmpty(status("无法读取会话状态", "本机消息或置顶状态读取失败。", "retry", "重试"))
            return
        }
        val activity = RabiConversationRules.lastActivityByConversation(
            availableRoutes, summaries.mapValues { it.value.latest?.createdAt ?: 0L },
        )
        val rows = RabiConversationRules.personaConversations(availableRoutes).map { route ->
            val summary = summaries[route.id]
            ConversationRow(route.id, personaTitle(route), isRouteChatCapable(route), route.running,
                summary?.latest, summary?.unread ?: 0, route, summary?.pinned ?: false)
        }.sortedWith(compareByDescending<ConversationRow> { activity[it.id] ?: 0L }.thenBy { it.title }.thenBy { it.id })
        if (rows.isEmpty()) {
            showEmpty(if (routeLoadFailed) status("还没能读取聊天角色", routeLoadMessage, "reload", "重新加载")
                else status("PC 上还没有角色", "已连接的 Rabi PC 暂无聊天角色。", "settings", "打开设置"))
            return
        }
        workspaceRows = rows.associateBy { it.id }
        workspaceNavigation.unread(rows.sumOf { it.unread })
        workspaceAvatars.keys.retainAll(workspaceRows.keys)
        val conversations = org.json.JSONArray()
        for (row in rows) {
            chatActivityTarget(row.route, relay)?.let { GlassWidgetLink.route(it.accountScope, it.workerId, it.routeId, row.title, row.route?.agentRoleId.orEmpty()) }
            val result = JSONObject().put("id", row.id).put("title", row.title)
                .put("destination", conversationDestination(row)).put("preview", preview(row.latest))
                .put("time", row.latest?.createdAt ?: 0L).put("unread", row.unread)
                .put("pinned", row.pinned).put("actions", true)
                .put("source", RabiConversationRules.personaComputerName(row.route))
            row.route?.let { describeAvatar(it, relay, result) }
            conversations.put(result)
        }
        workspace.render(snapshot.put("conversations", conversations))
    }

    private fun describeAvatar(route: RabiRouteInfo, relay: RabiLinkRelayConfig, row: JSONObject) {
        val role = route.agentRoleId.trim()
        val configured = route.avatarConfigured || getSharedPreferences("rabi_persona_avatars", MODE_PRIVATE)
            .getBoolean("configured:$role", false)
        val version = personaAvatarVersion(route)
        val worker = personaSourceWorkerId(route)
            .ifBlank { com.rabi.link.recording.TargetWorkerIdentity.load(this, relay.baseUrl, relay.token) }
        if (!configured || role.isEmpty() || version.isEmpty() || worker.isEmpty()) {
            workspaceAvatars.remove(route.id)
            return
        }
        val key = WorkspaceAvatarKey(role, worker, version)
        val entry = workspaceAvatars[route.id]?.takeIf { it.key == key }
            ?: WorkspaceAvatar(key, ++nextAvatarTicket).also { workspaceAvatars[route.id] = it }
        if (entry.uri != null) row.put("avatar", entry.uri) else row.put("avatarTicket", entry.ticket)
    }

    // The bundled view sends only the identity of a visible placeholder. It cannot supply a URL or a role.
    private fun loadVisibleAvatar(routeId: String, ticket: Long) {
        val workspace = mobileWorkspace ?: return
        val entry = workspaceAvatars[routeId]?.takeIf { it.ticket == ticket && it.uri == null } ?: return
        val now = android.os.SystemClock.elapsedRealtime()
        if (!resumed || entry.requestedAt?.let { now - it < 30_000L } == true) return
        val relay = RabiLinkRelaySettings.load(this)
        if (messageViewScope != Triple(relay.baseUrl, relay.token, RabiLinkRelaySettings.accountId(this))) return
        val (role, worker, version) = entry.key
        entry.requestedAt = now
        RabiPersonaAvatarCache.loadBitmap(this, "${relay.baseUrl}\u0000${relay.token}\u0000$worker", role, version,
            { readPersonaAvatar(relay, worker, role, version) }) { bitmap ->
            if (mobileWorkspace === workspace && workspaceAvatars[routeId] === entry) {
                val uri = MobileWorkspaceView.avatarUri(bitmap)
                if (entry.uri != uri) {
                    entry.uri = uri
                    if (resumed && screen == Screen.CONVERSATIONS) {
                        runtimeHandler.removeCallbacks(refreshFromChatStore)
                        runtimeHandler.post(refreshFromChatStore)
                    }
                }
            }
        }
    }

    private fun conversationDestination(item: ConversationRow): String {
        val computer = item.route?.rawJson?.optString("ownerComputerName").orEmpty().ifBlank { "电脑名称待更新" }
        val routeLabel = item.route?.routeName.orEmpty().ifBlank { item.route?.name.orEmpty() }
        return "$computer · $routeLabel"
    }

    private fun showConversationActions(item: ConversationRow) {
        val ui = RabiConversationListUi(this)
        val avatar = ui.avatar(item.title, 48)
        item.route?.let { bindPersonaAvatar(it, avatar, null, register = false) }
        fun update(action: (RabiChatStore) -> Unit) {
            try {
                action(RabiChatStore(this))
                listScrollY = 0
            } catch (error: Exception) { toast("会话状态保存失败，请重试") }
        }
        ui.actions(item.title, conversationDestination(item), avatar, item.pinned, item.unread,
            open = { showConversationDetail(item.id) },
            pin = { update { it.setPinned(item.id, !item.pinned) } },
            read = { update {
                if (item.unread > 0) {
                    it.markRead(item.id)
                    RabiConversationService.clearConversationNotification(this, item.id)
                } else it.markUnread(item.id)
            } },
            copy = {
                (getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager).setPrimaryClip(android.content.ClipData.newPlainText("会话 ID", item.id))
                toast("已复制会话 ID")
            })
    }

    private fun confirmChatDestination(routeId: String): Boolean {
        val route = availableRoutes.firstOrNull { it.id == routeId }
        if (route == null || route.rawJson.optString("ownerWorkerId").isBlank()) {
            toast("暂时无法确认会话所属电脑，请刷新后重试")
            return false
        }
        if (!isRouteChatCapable(route)) {
            toast("请在会话所属电脑上启用 RabiLink 消息端")
            return false
        }
        return true
    }

    private fun renderChat() {
        val thread = mobileThread ?: return
        val scope = messageViewScope ?: return
        if (!resumed || screen != Screen.CHAT || isFinishing || isDestroyed || chatReader.isShutdown) return
        val route = availableRoutes.firstOrNull { it.id == activeRouteId }
        val canSend = route?.let(::isRouteChatCapable) ?: !routesLoaded
        chatSendHint?.visibility = if (canSend) View.GONE else View.VISIBLE
        val pending = chatRead
        if (pending != null && pending.thread === thread && pending.routeId == activeRouteId && pending.scope == scope) {
            pending.refreshPending = true
            return
        }
        val request = ChatRead(thread, activeRouteId, scope)
        chatRead = request
        chatReader.execute {
            if (chatRead !== request) return@execute
            val result = runCatching { RabiChatStore(applicationContext).listForConversation(request.routeId) }
            runOnUiThread {
                if (chatRead !== request) return@runOnUiThread
                chatRead = null
                if (!resumed || isDestroyed || isFinishing || screen != Screen.CHAT || mobileThread !== request.thread ||
                    activeRouteId != request.routeId || messageViewScope != request.scope) return@runOnUiThread
                val relay = RabiLinkRelaySettings.load(this)
                if (Triple(relay.baseUrl, relay.token, RabiLinkRelaySettings.accountId(this)) != request.scope) return@runOnUiThread
                result.onSuccess { renderChatSnapshot(request.thread, it) }.onFailure {
                    android.util.Log.w("RabiMobile", "Conversation history read failed", it)
                }
                if (request.refreshPending) renderChat()
            }
        }
    }

    private fun renderChatSnapshot(thread: MobileWorkspaceView, messages: List<RabiChatStore.Message>) {
        val route = availableRoutes.firstOrNull { it.id == activeRouteId }
        val canSend = route?.let(::isRouteChatCapable) ?: !routesLoaded
        val store = RabiChatStore(this)
        chatRows = messages.associateBy { it.id }
        chatLatestId = messages.lastOrNull()?.id.orEmpty()
        updateRoleProgress()
        val answers = messages.filter { it.role == "user" }.associateBy { it.clientMessageId }
        submittingQuestionAnswers.removeAll(answers.keys)
        val rows = org.json.JSONArray()
        messages.forEach { message ->
            val row = JSONObject()
                .put("id", message.id).put("text", message.text)
                .put("role", message.role).put("time", message.createdAt)
                .put("delivery", message.deliveryState).put("label", messageKindLabel(message.kind))
            if (message.kind == "question" && message.questionId.isNotBlank()) {
                val answerId = questionAnswerId(message)
                val answer = answers[answerId]
                val mode = RabiConversationRules.questionAnswerMode(
                    message.questionAnswered, answer?.deliveryState, answerId in submittingQuestionAnswers,
                )
                row.put("label", "Agent 提问")
                val question = JSONObject().put("mode", mode)
                if (mode == "answer") {
                    question
                        .put("options", message.questionOptions ?: org.json.JSONArray())
                        .put("draft", questionDrafts[answerId].orEmpty())
                } else {
                    val status = when {
                        message.questionAnswered -> "已提交回答"
                        answer == null -> "正在提交回答"
                        else -> deliveryLabel(answer).ifBlank { "回答送达待确认" }
                    }
                    question.put("status", status).put("canRetry", mode == "retry")
                }
                row.put("question", question)
            }
            if (message.kind == "tts") {
                if (message.localPath.isNotBlank()) row.put("attachment", JSONObject()
                    .put("label", voiceReplyLabel(message)).put("action", "play"))
                else if (message.text.isBlank()) row.put("attachment", JSONObject().put("label", "语音暂不可播放"))
            } else if (message.fileName.isNotBlank() || message.localPath.isNotBlank()) {
                row.put("attachment", JSONObject().put("label", message.fileName.ifBlank { "打开附件" })
                    .put("action", if (message.localPath.isNotBlank()) "attachment" else "")
                    .put("preview", message.localPath.isNotBlank() && imageType(message) != null))
            }
            rows.put(row)
        }
        val self = JSONObject().put("title", accountProfile?.profile?.displayName?.ifBlank { "我" } ?: "我")
        accountProfile?.avatar?.let { bitmap ->
            val avatar = workspaceAccountAvatar?.takeIf { it.first === bitmap }
                ?: (bitmap to MobileWorkspaceView.avatarUri(bitmap)).also { workspaceAccountAvatar = it }
            self.put("image", avatar.second)
        }
        val peer = JSONObject().put("title", routeTitle(activeRouteId))
        (chatHeaderAvatar?.drawable as? android.graphics.drawable.BitmapDrawable)?.bitmap?.let { bitmap ->
            val avatar = chatAvatar?.takeIf { it.first === bitmap }
                ?: (bitmap to MobileWorkspaceView.avatarUri(bitmap)).also { chatAvatar = it }
            peer.put("image", avatar.second)
        }
        thread.render(JSONObject()
            .put("roleProgressScope", activeRouteId)
            .put("messages", rows)
            .put("draft", store.draft(activeRouteId))
            .put("canSend", canSend)
            .put("canPickImage", canSend)
            .put("canAttach", canSend)
            .put("canOpenProfile", RabiLinkRelaySettings.accountId(this).isNotBlank())
            .put("sentRevision", chatSentRevision)
            .put("self", self).put("peer", peer))
    }

    private fun handleThreadAction(event: JSONObject): Boolean {
        val value = event.optString("value")
        val id = event.optString("id")
        val message = chatRows[id]
        when (event.optString("action")) {
            "draft" -> if (value.length <= 16_000) RabiChatStore(this).saveDraft(activeRouteId, value)
            "chooseImage" -> pickPhoneMedia("image/*")
            "chooseAttachment" -> pickPhoneMedia("*/*")
            "send" -> {
                val text = value.trim()
                if (text.isEmpty() || text.length > 16_000 || !confirmChatDestination(activeRouteId)) return false
                try { RabiConversationService.sendText(this, text, activeRouteId) }
                catch (_: Exception) {
                    RabiMotion.haptic(this, RabiMotion.Haptic.ERROR)
                    toast("消息未能入队，草稿已保留"); return false
                }
                RabiChatStore(this).saveDraft(activeRouteId, "")
                chatSentRevision++
                RabiMotion.haptic(this, RabiMotion.Haptic.MEDIUM)
                renderChat()
            }
            "read" -> if (id == chatLatestId) markConversationRead()
            "profile" -> openAccountProfile()
            "delivery" -> message?.let(::showMessageDeliveryHelp)
            "preview" -> message?.let(::previewChatImage)
            "attachment" -> message?.takeIf { it.localPath.isNotBlank() && it.kind != "tts" }?.let(::openAttachment)
            "play" -> if (message?.kind == "tts" && message.localPath.isNotBlank()) {
                RabiConversationService.replayTts(this, message.id, message.localPath)
            }
            "link" -> {
                val uri = android.net.Uri.parse(value)
                if (uri.scheme in setOf("http", "https") && !uri.host.isNullOrEmpty()) {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
                }
            }
            "questionDraft", "questionAnswer", "questionRetry" -> {
                if (message?.kind != "question" || message.questionId.isBlank() || message.questionAnswered) return false
                val answerId = questionAnswerId(message)
                when (event.optString("action")) {
                    "questionDraft" -> {
                        if (value.length > 2000) return false
                        if (value.isEmpty()) questionDrafts.remove(answerId) else questionDrafts[answerId] = value
                    }
                    "questionRetry" -> {
                        val answer = chatRows[answerId] ?: return false
                        if (answer.role != "user" || answer.clientMessageId != answerId ||
                            answer.routeProfileId != message.routeProfileId) return false
                        return retryFailedMessage(answer)
                    }
                    else -> {
                        val skipped = event.optBoolean("skipped")
                        val answer = value.trim()
                        if (answerId in chatRows || (!skipped && answer.isEmpty()) ||
                            answer.length > 2000 || !submittingQuestionAnswers.add(answerId)) return false
                        try {
                            RabiConversationService.sendQuestionAnswer(this, answer, message.routeProfileId,
                                answerId, message.questionId, event.optString("optionId"), skipped)
                            questionDrafts.remove(answerId)
                            RabiMotion.haptic(this, RabiMotion.Haptic.MEDIUM)
                            renderChat()
                        } catch (_: Exception) {
                            submittingQuestionAnswers.remove(answerId)
                            RabiMotion.haptic(this, RabiMotion.Haptic.ERROR)
                            toast("回答未能发送，请重试")
                            return false
                        }
                    }
                }
            }
        }
        return true
    }

    private fun questionAnswerId(message: RabiChatStore.Message): String {
        val key = "${message.routeProfileId}\u0000${message.id}\u0000${message.questionId}"
        return "phone-question-${java.util.UUID.nameUUIDFromBytes(key.toByteArray(Charsets.UTF_8))}"
    }

    private fun markConversationRead() {
        if (activeRouteId.isBlank() || chatLatestId == lastReadChatSignature) return
        RabiChatStore(this).markRead(activeRouteId)
        RabiConversationService.clearConversationNotification(this, activeRouteId)
        lastReadChatSignature = chatLatestId
    }

    private fun currentComputerLabel(): String = RabiLinkRelaySettings.computers(this)
        .firstOrNull { RabiLinkRelaySettings.isActive(this,it) }?.let { "电脑 · ${it.name}" } ?: "选择连接的电脑"

    private fun chooseComputer() {
        if(!RabiLinkRelaySettings.load(this).configured) { showSettings(); return }
        RabiComputerPicker.show(this) {
            routesLoaded = false
            if(screen == Screen.SETTINGS) showSettings() else showConversationList()
        }
    }

    private fun personaTitle(route: RabiRouteInfo): String =
        RabiConversationRules.personaDisplayName(route.personaDisplayName, route.agentRoleId, route.name, route.configName, route.id)

    private fun openPersonaSettings(routeId: String) {
        if (personaHome != null) return
        val route = availableRoutes.firstOrNull { it.id == routeId }
        val relay = RabiLinkRelaySettings.load(this)
        val roleId = route?.agentRoleId?.trim().orEmpty()
        val workerId = route?.let(::personaSourceWorkerId).orEmpty()
        if (!relay.configured || roleId.isBlank() || workerId.isBlank()) {
            toast(if (!routesLoaded && relay.configured) "角色正在加载，请稍后再试。" else "此会话没有可打开的角色配置。")
            return
        }
        val current = route ?: return
        val home = RabiPersonaHomeDialog(this, routeTitle(routeId),
            RabiConversationRules.personaComputerName(current).ifBlank { "角色所在电脑" },
            open = { page -> openPersonaPage(current, relay, workerId, page) },
            pickAvatar = { pickPersonaAvatar() },
            dismissed = { personaHome = null; personaHomeRoute = null; personaHomeConnection = null })
        personaHome = home
        personaHomeRoute = current
        personaHomeConnection = relay
        bindPersonaAvatar(current, home.portrait, null, register = false)
        home.show()
        refreshHomePrimaryAgent(current, relay, workerId)
    }

    private fun openPersonaPage(route: RabiRouteInfo, relay: RabiLinkRelayConfig, workerId: String, page: RabiPersonaPage) {
        if (personaOpening) return
        val home = personaHome ?: return
        if (RabiLinkRelaySettings.load(this) != relay) {
            home.showStatus("当前连接已切换，请重新打开角色配置。", isError = true)
            return
        }
        if (activeRouteId != route.id || personaHomeRoute !== route) return
        val pc = currentWorkers(relay)?.values?.singleOrNull { it.id == workerId || it.guid == workerId }
        home.showStatus("")
        personaOpening = true
        runCatching {
            startActivityForResult(Intent(this, MobilePersonaActivity::class.java).apply {
                putExtra("scope", RabiComputerDirectoryCache.scope(this@MainActivity, relay))
                putExtra("worker", pc?.id ?: workerId)
                putExtra("workerGuid", pc?.guid.orEmpty())
                putExtra("role", route.agentRoleId.trim())
                putExtra("subtitle", listOf(routeTitle(route.id), pc?.name.orEmpty()).filter { it.isNotBlank() }.joinToString(" · "))
                putExtra("page", page.name)
            }, requestPersonaSettings)
        }.onFailure {
            personaOpening = false
            home.showStatus("暂时无法打开角色配置，请重试。", isError = true)
        }
    }

    private fun refreshHomePrimaryAgent(route: RabiRouteInfo, relay: RabiLinkRelayConfig, workerId: String) {
        val home = personaHome ?: return
        runAsync({
            val computer = resolvePersonaComputer(relay, workerId)
            val role = android.net.Uri.encode(route.agentRoleId.trim())
            val response = managerTransport.value.request(relay.baseUrl, relay.token, computer, "GET",
                "/api/roles/$role/configuration", mapOf("accept" to "application/json"), ByteArray(0))
            val data = checkPersonaReply(response)
            check(data.getString("roleId") == route.agentRoleId.trim())
            val routes = data.getJSONArray("routes")
            val wireId = route.rawJson.optString("wireRouteId").ifBlank { route.id }
            val linked = (0 until routes.length()).mapNotNull { routes.optJSONObject(it) }
            val primary = linked.firstOrNull { it.optString("id") == wireId } ?: linked.singleOrNull()
            val agent = primary?.optJSONObject("primaryAgent")
            agent?.optString("label").orEmpty() to agent?.optString("type").orEmpty()
        }, { (label, provider) ->
            if (!isDestroyed && personaHome === home) home.showPrimaryAgent(label, provider)
        }, error = { /* The shortcut still opens the role settings if its summary cannot load. */ })
    }

    private fun pickPersonaAvatar() {
        try {
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/*"
                putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/png", "image/jpeg", "image/webp", "image/gif"))
            }, requestPersonaAvatar)
        } catch (_: android.content.ActivityNotFoundException) {
            personaHome?.showStatus("找不到系统图片选择器。", isError = true)
        }
    }

    private fun savePersonaAvatar(uri: android.net.Uri) {
        val home = personaHome ?: return
        val route = personaHomeRoute ?: return
        val relay = personaHomeConnection ?: return
        if (RabiLinkRelaySettings.load(this) != relay) {
            home.showStatus("当前连接已切换，请重新打开角色配置。", isError = true)
            return
        }
        val roleId = route.agentRoleId.trim()
        val workerId = personaSourceWorkerId(route)
        home.setAvatarBusy(true)
        home.showStatus("")
        runAsync({
            val (contentType, bytes) = RabiPersonaAvatarUpload.read(applicationContext, uri)
            val computer = resolvePersonaComputer(relay, workerId)
            check(RabiLinkRelaySettings.load(this) == relay) { "当前连接已切换，请重新打开角色配置。" }
            val path = "/api/roles/${android.net.Uri.encode(roleId)}/avatar"
            val result = try {
                checkPersonaReply(managerTransport.value.request(relay.baseUrl, relay.token, computer, "PUT", path,
                    mapOf("content-type" to contentType, "accept" to "application/json"), bytes))
            } catch (error: RabiPersonaAvatarUpload.Rejected) {
                throw error
            } catch (_: Exception) {
                val saved = runCatching { readPersonaAvatar(relay, workerId, roleId, "") }.getOrNull()
                check(saved?.contentEquals(bytes) == true) { "头像保存结果待确认，请稍后重新打开角色配置查看。" }
                null
            }
            result?.optString("avatarUrl")?.let { android.net.Uri.parse(it).getQueryParameter("v") }
                ?: RabiPersonaAvatarUpload.version(bytes)
        }, { version ->
            if (!isDestroyed && RabiLinkRelaySettings.load(this) == relay) {
                getSharedPreferences("rabi_persona_avatars", MODE_PRIVATE).edit()
                    .putString("version:$roleId", version).putBoolean("configured:$roleId", true).apply()
                refreshPersonaAvatar(roleId)
                if (personaHome === home) {
                    bindPersonaAvatar(route, home.portrait, null, register = false)
                    home.showStatus("头像已更新。")
                }
            }
        }, complete = { if (personaHome === home) home.setAvatarBusy(false) }, error = {
            if (!isDestroyed && personaHome === home) home.showStatus(it.message ?: "暂时无法更换头像。", isError = true)
        })
    }

    private fun checkPersonaReply(response: com.rabiroute.sdk.RabiLinkManagerHttpResponse): JSONObject {
        val body = runCatching { JSONObject(response.body.toString(Charsets.UTF_8)) }.getOrNull()
        if (body?.optBoolean("uncertain") == true || response.statusCode >= 500) error("角色电脑尚未确认操作。")
        if (response.statusCode !in 200..299 || body?.optInt("code", -1) != 0) {
            throw RabiPersonaAvatarUpload.Rejected(body?.optString("message").orEmpty()
                .ifBlank { "角色电脑返回 HTTP ${response.statusCode}。" })
        }
        return body.getJSONObject("data")
    }

    private fun personaSourceWorkerId(route: RabiRouteInfo): String =
        route.rawJson.optString("personaSourceWorkerId").trim().ifBlank {
            route.rawJson.optString("ownerWorkerId").trim()
        }

    private fun personaAvatarVersion(route: RabiRouteInfo): String =
        getSharedPreferences("rabi_persona_avatars", MODE_PRIVATE).getString("version:${route.agentRoleId}", "").orEmpty()
            .ifBlank { route.avatarVersion }

    private fun resolvePersonaComputer(relay: RabiLinkRelayConfig, workerId: String): RabiLinkPc =
        mobileWorkers.read(relay).workers.singleOrNull { it.id == workerId || it.guid == workerId }
            ?: error("找不到角色所在的电脑，请检查该电脑的 RabiLink 连接。")

    private fun readPersonaAvatar(relay: RabiLinkRelayConfig, workerId: String, role: String, version: String): ByteArray {
        val worker = resolvePersonaComputer(relay, workerId)
        val path = "/api/roles/${android.net.Uri.encode(role)}/avatar?v=${android.net.Uri.encode(version)}"
        val reply = managerTransport.value.request(relay.baseUrl, relay.token, worker, "GET", path,
            mapOf("accept" to "image/*"), ByteArray(0))
        check(reply.statusCode in 200..299) { "Persona avatar HTTP ${reply.statusCode}" }
        return reply.body
    }

    private fun bindPersonaAvatar(route: RabiRouteInfo, image: ImageView, avatarStatus: TextView?, register: Boolean = true) {
        val role = route.agentRoleId.trim()
        val title = personaTitle(route)
        val avatarPreferences = getSharedPreferences("rabi_persona_avatars", MODE_PRIVATE)
        val configured = route.avatarConfigured || avatarPreferences.getBoolean("configured:$role", false)
        if (register && role.isNotBlank()) {
            avatarTargets.getOrPut(role) { mutableListOf() }
                .add(AvatarTarget(route.id, image, avatarStatus))
        }
        val version = personaAvatarVersion(route)
        val relay = RabiLinkRelaySettings.load(this)
        val workerId = personaSourceWorkerId(route)
            .ifBlank { com.rabi.link.recording.TargetWorkerIdentity.load(this, relay.baseUrl, relay.token) }
        if (!configured || role.isBlank() || version.isBlank() || !relay.configured || workerId.isBlank()) {
            image.tag = "unavailable\u0000$role\u0000$version"
            image.setImageResource(R.drawable.ic_persona_avatar_placeholder)
            image.contentDescription = RabiAvatarLoadRules.placeholderContentDescription(title, configured)
            avatarStatus?.text = RabiAvatarLoadRules.unavailableLabel(configured)
            if (image === chatHeaderAvatar) renderChat()
            return
        }
        val source = "${relay.baseUrl}\u0000${relay.token}\u0000$workerId"
        RabiPersonaAvatarCache.load(this, image, source, role, version, {
            readPersonaAvatar(relay, workerId, role, version)
        }) { state ->
            image.contentDescription = when (state) {
                RabiAvatarLoadRules.State.READY, RabiAvatarLoadRules.State.VALIDATING -> "$title 头像"
                RabiAvatarLoadRules.State.STALE -> "$title 头像（旧缓存）"
                RabiAvatarLoadRules.State.LOADING -> "$title 头像加载中"
                RabiAvatarLoadRules.State.UNAVAILABLE -> RabiAvatarLoadRules.placeholderContentDescription(title, configured = true)
            }
            if (image === chatHeaderAvatar) renderChat()
            avatarStatus?.text = when (state) {
                RabiAvatarLoadRules.State.LOADING -> "头像加载中"
                RabiAvatarLoadRules.State.VALIDATING -> "头像校验中"
                RabiAvatarLoadRules.State.READY -> ""
                RabiAvatarLoadRules.State.STALE -> "头像暂为旧缓存"
                RabiAvatarLoadRules.State.UNAVAILABLE -> RabiAvatarLoadRules.unavailableLabel(configured = true)
            }
        }
    }

    private fun refreshPersonaAvatar(changedRoleId: String) {
        if (screen == Screen.CONVERSATIONS) {
            val changedRoutes = availableRoutes.filter {
                RabiConversationRules.shouldRefreshAvatar(changedRoleId, it.agentRoleId)
            }.map { it.id }.toSet()
            workspaceAvatars.keys.removeAll(changedRoutes)
            renderConversationList()
        }
        val targets = avatarTargets.entries
            .filter { RabiConversationRules.shouldRefreshAvatar(changedRoleId, it.key) }
            .flatMap { it.value.toList() }
        targets.forEach { target ->
            val route = availableRoutes.firstOrNull { it.id == target.routeId } ?: return@forEach
            bindPersonaAvatar(route, target.image, target.status, register = false)
        }
    }

    private fun syncAiuiChatHistory() {
        val connection = RabiLinkRelaySettings.load(this)
        if (!connection.configured) return
        val client = AiuiGlassesClient(this, connection)
        val routeIds = availableRoutes.groupBy {
            personaSourceWorkerId(it) to it.agentRoleId
        }.mapNotNull { (source, routes) -> routes.singleOrNull()?.let { source to it.id } }.toMap()
        runAsync({ client.use { it.history(routeIds) } }, { messages ->
            val current = RabiLinkRelaySettings.load(this)
            if(current.baseUrl != connection.baseUrl || current.token != connection.token) return@runAsync
            val store = RabiChatStore(this)
            val titles = getSharedPreferences("aiui_history_titles:" + client.scope, MODE_PRIVATE).edit()
            for(message in messages) {
                val timestamp = runCatching { java.time.Instant.parse(message.receivedAt).toEpochMilli() }.getOrDefault(System.currentTimeMillis())
                store.appendRecorded(message.id,message.role,"aiui",message.text,"","text/plain",message.conversationId,"",message.id,"recorded","",timestamp)
                titles.putString(message.conversationId,message.name)
            }
            check(titles.commit())
        }, error = { if(screen == Screen.CHAT) Toast.makeText(this,"眼镜聊天记录暂未同步，已保留本机记录",Toast.LENGTH_SHORT).show() })
    }

    private fun routeTitle(routeId: String): String = availableRoutes.firstOrNull { it.id == routeId }?.let(::personaTitle)
        ?: getSharedPreferences("aiui_history_titles:"+AiuiGlassesClient.accountScope(RabiLinkRelaySettings.load(this)), MODE_PRIVATE).getString(routeId,null)
        ?: if (routeId == RabiConversationRules.LEGACY_CONVERSATION_ID) "Rabi（旧会话）" else "Rabi"

    private fun routeStatus(route: RabiRouteInfo?): String {
        if (route == null) return if (!routesLoaded) "正在确认角色状态…" else "历史会话 · 只读"
        val relay = RabiLinkRelaySettings.load(this)
        val computers = currentWorkers(relay).orEmpty()
        return RabiConversationRules.personaStatus(route, computers, chatAgentActivity.currentStatus(chatActivityTarget(route, relay)))
    }

    private fun chatActivityTarget(route: RabiRouteInfo?, relay: RabiLinkRelayConfig): RabiChatAgentActivity.Target? {
        if (!relay.configured || route == null || route.rawJson.optBoolean("isPersonaOnly")) return null
        val computers = currentWorkers(relay) ?: return null
        val worker = computers[route.rawJson.optString("ownerWorkerId")]?.takeIf { it.online } ?: return null
        return RabiChatAgentActivity.Target(AiuiGlassesClient.accountScope(relay), worker.id, RabiConversationRules.wireRouteId(route))
    }

    private fun updateChatAgentActivity(intent: Intent) {
        if (!resumed || screen != Screen.CHAT) return
        val route = availableRoutes.firstOrNull { it.id == activeRouteId }
        val target = chatActivityTarget(route, RabiLinkRelaySettings.load(this)) ?: return
        if (intent.getStringExtra(RabiConversationService.EXTRA_ACCOUNT_SCOPE) != target.accountScope ||
            intent.getStringExtra(RabiConversationService.EXTRA_ACTIVITY_WORKER_ID) != target.workerId ||
            intent.getStringExtra(RabiConversationService.EXTRA_ACTIVITY_ROUTE_ID) != target.routeId) return
        chatAgentActivity.select(target)
        if (chatAgentActivity.applyRecordedEvent(target, intent.getStringExtra(RabiConversationService.EXTRA_AGENT_ACTIVITY).orEmpty())) {
            chatHeaderStatus?.text = routeStatus(route)
        }
    }

    private fun loadChatAgentActivity(refresh: Boolean = false) {
        if (!resumed || screen != Screen.CHAT) return
        val header = chatHeaderStatus ?: return
        val route = availableRoutes.firstOrNull { it.id == activeRouteId }
        val relay = RabiLinkRelaySettings.load(this)
        val target = chatActivityTarget(route, relay)
        chatAgentActivity.select(target)
        header.text = routeStatus(route)
        val snapshot = chatAgentActivity.beginSnapshot(refresh) ?: return
        val worker = currentWorkers(relay)?.get(snapshot.target.workerId) ?: return
        fun update(status: String, complete: Boolean = true) {
            if (isDestroyed || !resumed || screen != Screen.CHAT || chatHeaderStatus !== header ||
                RabiLinkRelaySettings.load(this) != relay) return
            val current = availableRoutes.firstOrNull { it.id == activeRouteId }
            if (chatActivityTarget(current, relay) == snapshot.target && chatAgentActivity.applySnapshot(snapshot, status, complete)) {
                header.text = routeStatus(current)
            }
        }
        val timeout = Runnable { update("timeout", complete = false) }
        runtimeHandler.postDelayed(timeout, 15_000L)
        runAsync({
            sdk.getMobileRouteAgentActivity(relay.baseUrl, relay.token, worker, snapshot.target.routeId)
        }, { update(it) }, complete = {
            runtimeHandler.removeCallbacks(timeout)
        }, error = { error ->
            val status = when {
                error is RabiHttpException -> when (error.statusCode) {
                    401, 403 -> "manager_unauthorized"
                    404 -> if (error.errorCode == "ROUTE_NOT_FOUND") "route_missing" else "manager_upgrade"
                    408, 504 -> "timeout"
                    else -> "manager_unreachable"
                }
                generateSequence(error) { it.cause }.any {
                    it is java.net.SocketTimeoutException || it is java.util.concurrent.TimeoutException ||
                        Regex("timed out|timeout", RegexOption.IGNORE_CASE).containsMatchIn(it.message.orEmpty())
                } -> "timeout"
                else -> "manager_unreachable"
            }
            update(status)
        })
    }

    private fun isRouteChatCapable(route: RabiRouteInfo): Boolean {
        val advertised = route.rawJson.takeIf { it.has("chatAvailable") }?.optBoolean("chatAvailable")
        return RabiConversationRules.isChatCapable(
            route.enabled,
            route.messageAdapters,
            jsonStringList(route.rawJson.optJSONArray("messageAdaptersDisabled")),
            advertised,
        )
    }

    private fun jsonStringList(values: org.json.JSONArray?): List<String> =
        (0 until (values?.length() ?: 0)).mapNotNull { index ->
            values?.optString(index)?.trim()?.takeIf(String::isNotBlank)
        }

    private fun preview(message: RabiChatStore.Message?): String = when {
        message == null -> "还没有消息"
        message.text.isNotBlank() -> conversationListPreview(message.text)
        message.kind == "tts" -> "语音"
        message.fileName.isNotBlank() -> "${messageKindLabel(message.kind).ifBlank { "附件" }} · ${message.fileName}"
        else -> messageKindLabel(message.kind).ifBlank { "新消息" }
    }

    private fun deliveryLabel(message: RabiChatStore.Message): String =
        RabiConversationRules.deliveryStateLabel(message.deliveryState)

    private fun showMessageDeliveryHelp(message: RabiChatStore.Message) {
        val dialog = android.app.AlertDialog.Builder(this)
            .setTitle(deliveryLabel(message))
            .setMessage(RabiConversationRules.deliveryHelp(message.deliveryState, message.failure))
            .setNegativeButton("关闭", null)
        if (RabiConversationRules.canRetryDelivery(message.deliveryState)) {
            dialog.setPositiveButton("连接设置") { _, _ -> showSettings() }
            dialog.setNeutralButton("检查并重试") { _, _ -> retryFailedMessage(message) }
        }
        dialog.show()
    }

    private fun retryFailedMessage(message: RabiChatStore.Message): Boolean {
        if (!RabiConversationRules.canRetryDelivery(message.deliveryState)) return false
        return runCatching { RabiConversationService.retryMessage(this, message.clientMessageId, message.routeProfileId) }
            .onSuccess { toast("正在检查这条消息") }
            .onFailure { toast("重试未启动，请稍后再试") }
            .isSuccess
    }

    private fun messageKindLabel(kind: String): String = when (kind) {
        "aiui" -> "眼镜 AIUI"; "voice" -> "语音转写"; "image" -> "图片"; "video" -> "视频"
        "audio-file" -> "音频文件"; "file" -> "文件"; "configuration" -> "配置请求"; else -> ""
    }

    private fun voiceReplyLabel(message: RabiChatStore.Message): String = when (message.playbackState) {
        "queued" -> "等待播放…"
        "playing" -> "正在播放…"
        "played" -> "重播语音"
        "failed" -> "播放失败 · 重试"
        else -> "播放语音"
    }

    private fun imageType(message: RabiChatStore.Message): String? =
        listOf(message.contentType, java.net.URLConnection.guessContentTypeFromName(message.fileName))
            .firstOrNull { it in setOf("image/jpeg", "image/png", "image/gif", "image/webp", "image/avif") }

    // Only an attachment in the current conversation can supply preview bytes to the WebView.
    private fun previewChatImage(message: RabiChatStore.Message) {
        val thread = mobileThread ?: return
        val type = imageType(message) ?: return
        val scope = messageViewScope ?: return
        val relay = RabiLinkRelaySettings.load(this)
        val route = availableRoutes.firstOrNull { it.id == message.routeProfileId }
        val worker = currentWorkers(relay)?.get(route?.rawJson?.optString("ownerWorkerId"))
        runAsync({
            val path = message.localPath
            val uri = if (path.startsWith("content://")) android.net.Uri.parse(path) else {
                val file = if (RoleChatCache.isRemoteAttachment(path))
                    RoleChatCache.download(this, relay, requireNotNull(worker), path, message.fileName)
                else File(path)
                FileProvider.getUriForFile(this, "$packageName.files", file)
            }
            val limit = 4 * 1024 * 1024
            val bytes = requireNotNull(contentResolver.openInputStream(uri)).use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(16 * 1024)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    require(output.size() + count <= limit)
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            }
            require(bytes.isNotEmpty())
            android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
        }, { data ->
            if (thread === mobileThread && scope == messageViewScope && chatRows[message.id]?.localPath == message.localPath &&
                relay == RabiLinkRelaySettings.load(this)) {
                val id = JSONObject.quote(message.id)
                thread.evaluateJavascript("window.previewChatImage($id,'data:$type;base64,$data')", null)
            }
        }, error = { /* Keep the original attachment button available. */ })
    }

    private fun openAttachment(message: RabiChatStore.Message) {
        if (RoleChatCache.isRemoteAttachment(message.localPath)) {
            val relay = RabiLinkRelaySettings.load(this)
            val route = availableRoutes.firstOrNull { it.id == message.routeProfileId }
            val worker = currentWorkers(relay)?.get(route?.rawJson?.optString("ownerWorkerId"))
                ?: return toast("角色所在电脑暂时无法连接")
            runAsync({ RoleChatCache.download(this, relay, worker, message.localPath, message.fileName) }, { file ->
                if (RabiLinkRelaySettings.load(this) == relay) runCatching {
                    val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
                    val type = message.contentType.ifBlank { java.net.URLConnection.guessContentTypeFromName(message.fileName).orEmpty() }
                    openAttachmentUri(uri, type)
                }.onFailure { toast("没有可打开该文件的应用") }
            }, error = { toast("暂时无法下载附件") })
            return
        }
        try {
            val uri = if (message.localPath.startsWith("content://")) android.net.Uri.parse(message.localPath)
                else FileProvider.getUriForFile(this, "$packageName.files", File(message.localPath))
            openAttachmentUri(uri, message.contentType)
        } catch (error: Throwable) { toast("没有可打开该文件的应用：${error.message ?: "未知错误"}") }
    }

    private fun openAttachmentUri(uri: android.net.Uri, contentType: String) {
        runCatching {
            startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, contentType.ifBlank { "application/octet-stream" })
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
        }.onFailure { toast("没有可打开该文件的应用") }
    }

    private val settingsPage get() = workspaceContent.getChildAt(0) as? MobileSettingsPage
    private var retainedSettings: Pair<Pair<RabiLinkRelayConfig, String>, MobileSettingsPage>? = null
    private var displayedRoster: Map<String, RabiLinkPc>? = null
    private var displayedDirectoryNotice = ""

    private fun showConnectionSummary() {
        val page = settingsPage ?: return
        val session = MobileAgentSync.snapshot() ?: return
        val detail = session.roster?.let { online -> "${online.values.count { it.online }} 台电脑在线" }
            ?: session.notice.ifBlank { return }
        page.describe("连接与电脑", detail)
    }
    private var widgetSwitch: android.widget.Switch? = null

    private fun openWidgetSettings() {
        startActivity(Intent(this, com.rabi.link.modules.rokid.RokidGlassesActivity::class.java))
    }

    private fun widgetSettingsControl(): View {
        val control = RabiMobileUi.styleSwitch(this, android.widget.Switch(this))
        control.contentDescription = "使用眼镜"
        control.isChecked = GlassWidgetLink.enabled(this)
        control.setOnClickListener {
            GlassWidgetLink.enable(this, control.isChecked)
            if (control.isChecked && !GlassWidgetLink.authorized(this)) openWidgetSettings()
        }
        widgetSwitch = control
        return control
    }

    private fun renderSettingsAccount() {
        val relay = RabiLinkRelaySettings.load(this)
        val id = RabiLinkRelaySettings.accountId(this)
        val snapshot = accountProfile?.takeIf {
            id.isNotBlank() && it.profile.id == id && accountProfileConnection == relay &&
                accountProfileScope == (relay.baseUrl to id)
        }
        val status = snapshot?.let { pendingAccountStatus ?: it.profile.status }
        val detail = when {
            id.isBlank() -> "登录后管理头像与昵称"
            status != null -> "${accountStatusLabel(status)} · RabiLink 个人账号"
            else -> "RabiLink 个人账号"
        }
        settingsPage?.showAccount(snapshot?.profile?.displayName?.takeIf { it.isNotBlank() } ?: "个人账号",
            detail, snapshot?.avatar)
    }

    private fun refreshSettingsPage() {
        val page = settingsPage ?: return
        showConnectionSummary()
        widgetSwitch?.isChecked = GlassWidgetLink.enabled(this)
        val selected = resources.getStringArray(R.array.mobile_theme_ids).indexOf(RabiMobileTheme.preference(this))
        page.describe("皮肤与外观", resources.getStringArray(R.array.mobile_theme_names).getOrNull(selected).orEmpty())
        refreshAccountProfile()
        renderSettingsAccount()
    }

    private fun buildSettingsPage(saved: RabiLinkRelayConfig): MobileSettingsPage {
        val page = MobileSettingsPage(this) {
            if (RabiLinkRelaySettings.accountId(this).isBlank()) showLogin(restore = false) else openAccountProfile()
        }
        page.group("语音与对话")
        page.item("语音助手", R.drawable.ic_ui_voice, detail = "常驻转写、唤醒前文与语音模型",
            keywords = "语音设置 后台转写 唤醒词 投递 Agent 双工 录音 麦克风 识别 播报 ASR TTS") {
            openVoice("voiceSettings")
        }
        page.item("模型服务", R.drawable.ic_settings_box, SettingsTone.INFO, "在本机添加，或从电脑导入",
            keywords = "本机模型 模型库 语音识别 语音合成 ASR TTS API 双工") {
            startActivity(Intent(this, com.rabi.link.models.PhoneModelsActivity::class.java))
        }
        page.item("角色聊天", R.drawable.ic_settings_messages, SettingsTone.GREEN, keywords = "会话 人格") {
            navigateWorkspace("roles")
        }
        page.item("消息与播报", R.drawable.ic_ui_volume, detail = "主动联系与自动播放",
            keywords = "语音与消息 主动联系偏好 语音回复 声音 存储 TTS 音色 声线 保活",
            panel = conversationCard())

        page.group("外观与首页")
        page.item("皮肤与外观", R.drawable.ic_ui_palette, SettingsTone.WARM, keywords = "主题 字号 字体 浅色 深色 夜间") {
            RabiAppearanceActivity.open(this)
        }
        page.item("自定义首页", R.drawable.ic_settings_panels, SettingsTone.INFO, keywords = "主页 快捷入口 排序") {
            navigateWorkspace("custom")
        }

        page.group("设备与连接")
        page.item("设备", R.drawable.ic_ui_devices, SettingsTone.INFO, "电脑、手机与穿戴设备") { navigateWorkspace("devices") }
        val computers = RabiComputerDirectoryCache.preview(this, saved)
        val connection = when {
            !saved.configured -> "填写服务器地址和登录码"
            computers.any { it.online != null } -> "${computers.count { it.online == true }} 台电脑在线"
            else -> "选择电脑或检查连接"
        }
        page.item("连接与电脑", R.drawable.ic_ui_connection, detail = connection,
            keywords = "登录码 服务器地址 选择电脑 自动检测 配对 Rabi PC", panel = serverCard())

        page.group("手机与穿戴")
        page.item("全天记录", R.drawable.ic_ui_mic, SettingsTone.RED, keywords = "录音 采集 转写记录") { openRecordingPage("records") }
        page.item("眼镜小组件", R.drawable.ic_settings_grid, SettingsTone.INFO, keywords = "桌面 布局 Rokid",
            control = widgetSettingsControl(), action = ::openWidgetSettings)
        page.item("位置记录", R.drawable.ic_settings_location, SettingsTone.GREEN, keywords = "定位 轨迹") {
            startActivity(Intent(this, com.rabi.link.location.LocationSettingsActivity::class.java))
        }
        page.item("共享手机屏幕", R.drawable.ic_settings_screen_share, SettingsTone.INFO, keywords = "屏幕共享 远控 投屏") {
            startActivity(Intent(this, com.rabi.link.phonecontrol.PhoneScreenShareActivity::class.java))
        }
        page.item("文件操作", R.drawable.ic_settings_folder, SettingsTone.WARM, keywords = "访问权限 文件夹") {
            showPhoneFileSettings()
        }

        page.group("更多")
        page.item("连接诊断", R.drawable.ic_ui_pulse, keywords = "消息连接 恢复 网络 队列 错误", panel = conversationRuntimeCard())
        page.item("高级工具", R.drawable.ic_ui_tools, SettingsTone.GRAY, keywords = "配置助手 Agent 接口测试中心", panel = toolsCard())
        page.item("首次连接", R.drawable.ic_settings_qr_code, keywords = "新手 引导 配对 登录码", panel = card().apply {
            addView(title("连接你的电脑"))
            addView(note("1. 在电脑上打开 Rabi PC，在「RabiLink / 移动端」复制登录码。"))
            addView(note("2. 让手机和电脑连上同一网络，点「自动检测」查找服务器，也可以手动填写地址。"))
            addView(note("3. 粘贴登录码，点「连接 Rabi」。连接成功后，就能在「设备」里看到电脑。"))
            addView(primary("前往连接与电脑") { page.openPanel("连接与电脑") })
        })
        page.item("全部功能", R.drawable.ic_settings_layout_grid, SettingsTone.TEAL) { navigateWorkspace("all") }
        return page
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        workspaceSummaries = null
        if (isFinishing) return
        if (screen == Screen.LOGIN) {
            if (RabiLinkRelaySettings.accountId(this).isNotBlank()) openAuthenticatedEntry()
            return
        }
        GlassWidgetLink.resumed(this)
        registerRuntime()
        if (screen == Screen.SETTINGS) refreshSettingsPage()
        if (screen == Screen.CONVERSATIONS || screen == Screen.CHAT) loadRouteTargets()
        if (screen == Screen.CHAT) {
            loadChatAgentActivity(refresh = true)
            syncSelectedRoleChat()
        }
        if (screen == Screen.AGENT_SERVICES) {
            if (mobileAgents?.current() == true) mobileAgents?.resume() else showAgentServices()
        }
        if (screen == Screen.HISTORY) {
            pcHistory?.refreshVisibleLedger()
            pcHistory?.refreshDirectory()
        }
    }

    private fun registerRuntime() {
        if (agentUpdates == null) agentUpdates = MobileAgentSync.observe(this, ::onAgentChanged)
        prepareAgentPage()
        if (!runtimeReceiverRegistered) {
            ContextCompat.registerReceiver(
                this,
                runtimeReceiver,
                IntentFilter().apply {
                    addAction("com.rabi.link.conversation.RUNTIME_UPDATED")
                    addAction(RabiPersonaAvatarEvents.ACTION_CHANGED)
                    addAction(RabiChatStore.ACTION_CHANGED)
                    addAction(RabiConversationService.ACTION_ACCOUNT_PROFILE_CHANGED)
                    addAction(RabiConversationService.ACTION_COMPUTER_DIRECTORY_CHANGED)
                    addAction(RabiConversationService.ACTION_RELAY_EVENTS_READY)
                    addAction(RabiConversationService.ACTION_ROUTE_AGENT_ACTIVITY_CHANGED)
                    addAction(RabiConversationService.ACTION_PC_HISTORY_INVALIDATED)
                    addAction(Intent.ACTION_DATE_CHANGED)
                    addAction(Intent.ACTION_TIME_CHANGED)
                    addAction(Intent.ACTION_TIMEZONE_CHANGED)
                },
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            runtimeReceiverRegistered = true
        }
        refreshConversationRuntime()
        refreshAccountProfile()
        if (screen == Screen.CHAT) renderChat()
        if (screen == Screen.CONVERSATIONS) renderConversationList()
        if (screen == Screen.CHAT) {
            availableRoutes.firstOrNull { it.id == activeRouteId }?.agentRoleId?.let(::refreshPersonaAvatar)
        }
    }
    override fun onPause() {
        GlassWidgetLink.paused(this)
        resumed = false
        roleProgress.pause()
        mobileAgents?.pause()
        workspaceSummaries = null
        chatAgentActivity.select(null)
        unregisterRuntime()
        super.onPause()
    }

    private fun unregisterRuntime() {
        agentUpdates?.close()
        agentUpdates = null
        trackHomeVoice()
        runtimeHandler.removeCallbacks(refreshFromChatStore)
        runtimeHandler.removeCallbacks(refreshComputerCatalog)
        if (runtimeReceiverRegistered) {
            unregisterReceiver(runtimeReceiver)
            runtimeReceiverRegistered = false
        }
    }

    private fun conversationRuntimeCard(): View = card().apply {
        addView(title("消息连接与诊断"))
        runtimeStatus = note("尚未启动")
        runtimeMode = runtimeLine("模式：尚未启动")
        runtimeConnection = runtimeLine("连接：尚未启动")
        runtimeRoute = runtimeLine("Route / 角色：尚未选择")
        runtimeGlasses = runtimeLine("眼镜：未使用")
        runtimeQueue = runtimeLine("可靠队列：正在读取")
        runtimeError = runtimeLine("最近错误：无")
        runtimeTranscript = runtimeLine("你：等待语音")
        runtimeReply = runtimeLine("Rabi：等待回复")
        runtimeCaptureHealth = runtimeLine("采集：尚无长时运行记录")
        addView(runtimeStatus)
        addView(runtimeMode, full(0, 2, 0, 2))
        addView(runtimeConnection, full(0, 2, 0, 2))
        addView(runtimeRoute, full(0, 2, 0, 2))
        addView(runtimeGlasses, full(0, 2, 0, 2))
        addView(runtimeQueue, full(0, 2, 0, 2))
        addView(runtimeError, full(0, 2, 0, 6))
        addView(runtimeTranscript, full(0, 2, 0, 2))
        addView(runtimeReply, full(0, 2, 0, 8))
        addView(runtimeCaptureHealth, full(0, 2, 0, 8))
        addView(secondary("恢复消息连接（不开启采集）") { RabiConversationService.start(this@MainActivity) }, full(0, 8, 0, 0))
    }

    private fun refreshConversationRuntime() {
        if (screen != Screen.SETTINGS || !::runtimeStatus.isInitialized) return
        val values = getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE)
        val settings = RabiConversationSettings.load(this)
        val allDay = com.rabi.link.recording.AllDayRecordingSettings.load(this)
        runtimeStatus.text = values.getString("status", "尚未启动")
        runtimeMode.text = "全天记录：${if (allDay.running) values.getString("allDayStatus", "等待运行状态") else "已暂停"}"
        runtimeConnection.text = "连接：${values.getString("connection", "等待服务事件")}"
        val routeId = allDay.routeProfileId
        runtimeRoute.text = "固定记录目标：${if (routeId.isBlank()) "尚未选择" else routeTitle(routeId)} · 主动性 ${proactivityLabel(settings.proactivityPreference)}"
        runtimeGlasses.text = "眼镜：${values.getString("glasses", "尚无连接证据")}"
        runtimeQueue.text = "可靠队列：${values.getString("queue", "等待服务读取")}"
        runtimeError.text = "最近错误：${values.getString("error", "").orEmpty().ifBlank { "无" }}"
        runtimeTranscript.text = "你：${values.getString("transcript", "等待语音")}"
        runtimeReply.text = "Rabi：${values.getString("reply", "等待回复")}"
        runtimeCaptureHealth.text = RabiPhoneAudioCapture.runtimeSummary(this)
    }

    private fun serverCard(): View = card().apply {
        status = note("正在检查连接…")
        addView(status, full(0, 0, 0, 8))
        addView(secondary(currentComputerLabel()) { chooseComputer() },full(0,0,0,8))
        relayUrl = input("例如：http://192.168.1.10:8794/rabilink")
        relayToken = input("从 Rabi PC 复制的移动端登录码").apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD }
        relayUrlHelp = RabiMobileUi.fieldHelp(this@MainActivity, "这里填手机能访问的 RabiLink 地址。通常不用手填，App 找到电脑后会自动写入。")
        relayTokenHelp = RabiMobileUi.fieldHelp(this@MainActivity, "这里粘贴 Rabi PC“RabiLink / 移动端”页面显示的登录码；它是安全凭证，所以不能静默读取。")
        addView(label("RabiLink 服务器地址")); addView(relayUrl); addView(relayUrlHelp)
        addView(label("移动端登录码")); addView(relayToken); addView(relayTokenHelp)
        discoveredPcAction = secondary("打开 Rabi PC 获取登录码") { openDiscoveredManager() }.apply { visibility = View.GONE }
        addView(discoveredPcAction, full(0, 0, 0, 8))
        connectButton = primary("连接 Rabi") { connectRelay() }
        addView(connectButton, full(0, 0, 0, 8))
        val actions = row()
        actions.addView(secondary("自动检测") { scanLocalRabi() }, LinearLayout.LayoutParams(0, -2, 1f))
        addView(actions)
        addView(secondary("打开消息") { navigateWorkspace("messages") },full(0,8,0,0))
    }

    private fun toolsCard(): View = card().apply {
        addView(note("电脑与 Agent 设置：先登录 Relay 管理，再选择目标电脑，进入其 WebGUI 配置 Agent 模型、会话等。此入口不会直接打开当前电脑。Skill / MCP 需实际 Agent 宿主支持并确认加载；手机当前不提供直接管理。不了解字段时可使用下方配置助手。"))
        val row = row()
        row.addView(secondary("电脑与 Agent 设置") { openRemoteConfig() }, LinearLayout.LayoutParams(0, -2, 1f)); row.addView(space(), LinearLayout.LayoutParams(dp(8), 1))
        row.addView(secondary("接口测试中心") { startActivity(Intent(this@MainActivity, TestCenterActivity::class.java)) }, LinearLayout.LayoutParams(0, -2, 1f))
        addView(row)
        addView(secondary("不知道填什么？打开配置助手") { showConfigurationAssistant() }, full(0, 8, 0, 0))
    }

    private fun conversationCard(): View = card().apply {
        addView(label("主动联系偏好"))
        addView(note("选择角色主动联系你的频率。"))
        proactivityPreference = RadioGroup(this@MainActivity).apply {
            orientation = RadioGroup.VERTICAL
            RabiConversationSettings.ProactivityPreference.values().forEach { preference ->
                val option = RadioButton(this@MainActivity).apply {
                    id = View.generateViewId()
                    tag = preference
                    text = proactivityLabel(preference)
                    setTextColor(RabiMobileUi.text)
                    textSize = RabiLayoutTokens.BODY_TEXT
                    minHeight = dp(48)
                    setPaddingRelative(dp(8), 0, dp(8), 0)
                }
                addView(option, RadioGroup.LayoutParams(-1, -2))
            }
        }
        addView(proactivityPreference, full(0, 0, 0, 6))
        autoPlayAgentVoice = RabiMobileUi.styleSwitch(this@MainActivity, Switch(this@MainActivity).apply {
            text = "自动播放语音回复"
        })
        addView(autoPlayAgentVoice)
        ttsModel = input("local-tts/gpt-sovits")
        ttsVoice = input("Rabi")
        audioRetentionHours = input("6").apply { inputType = InputType.TYPE_CLASS_NUMBER }
        audioReserveFreeMb = input("1024").apply { inputType = InputType.TYPE_CLASS_NUMBER }
        addView(RabiMobileUi.settingsGroup(this@MainActivity,R.drawable.ic_ui_tune,"声音与存储高级设置",card().apply {
            addView(note("使用电脑上已配置的模型与声线标识。"))
            addView(label("语音模型")); addView(ttsModel,full(0,0,0,6))
            addView(label("声线")); addView(ttsVoice,full(0,0,0,6))
            addView(label("已归档录音保留时长（小时，0–168）")); addView(audioRetentionHours,full(0,0,0,6))
            addView(label("手机预留空间（MiB，至少 256）")); addView(audioReserveFreeMb,full(0,0,0,6))
            addView(note("电脑归档并核验可回放后，才允许清理手机原件。手机空间不足时暂停采集，已有记录保留。"))
        }))
        addView(primary("保存设置") { saveConversationSettings() }, full(0, 0, 0, 8))
        addView(secondary("请角色查看近况") { RabiConversationService.requestReview(this@MainActivity) }, full(0, 0, 0, 0))
        addView(secondary("重试全部失败消息与语音") { RabiConversationService.retryFailed(this@MainActivity) }, full(0, 8, 0, 0))
        addView(secondary("检查系统后台保活设置") { openBatteryOptimizationSettings() }, full(0, 8, 0, 0))
    }

    private fun loadConversationSettings() {
        val value = RabiConversationSettings.load(this)

        proactivityPreference.check(proactivityPreference.findViewWithTag<RadioButton>(value.proactivityPreference).id)
        autoPlayAgentVoice.isChecked = value.autoPlayAgentVoice
        ttsModel.setText(value.ttsModel)
        ttsVoice.setText(value.ttsVoice)
        audioRetentionHours.setText(value.audioRetentionHours.toString())
        audioReserveFreeMb.setText(value.audioReserveFreeMb.toString())
    }

    private fun saveConversationSettings() {
        val previous = RabiConversationSettings.load(this)
        val next = RabiConversationSettings(
            RabiConversationSettings.InputMode.PAUSED,
            proactivityPreference.findViewById<RadioButton>(proactivityPreference.checkedRadioButtonId)?.tag
                as? RabiConversationSettings.ProactivityPreference ?: previous.proactivityPreference,
            false, // Retired auto-start preference never grants microphone consent.
            autoPlayAgentVoice.isChecked,
            ttsModel.text.toString(),
            ttsVoice.text.toString(),
            audioRetentionHours.text.toString().toIntOrNull() ?: 6,
            audioReserveFreeMb.text.toString().toIntOrNull() ?: 1024
        )
        next.save(this)
        RabiConversationSettings.setDirectVideoEnabled(this, false)
        if (previous.proactivityPreference != next.proactivityPreference) {
            RabiConversationService.updateProactivityPreference(this, next.proactivityPreference.wireValue)
        }
        RabiMotion.haptic(this, RabiMotion.Haptic.LIGHT)
        toast("消息与播报设置已保存")
    }

    private fun openRecordingPage(page: String) {
        startActivity(Intent(this, com.rabi.link.recording.RabiRecordingHubActivity::class.java)
            .putExtra("page", page))
    }

    private fun proactivityLabel(value: RabiConversationSettings.ProactivityPreference): String = when (value) {
        RabiConversationSettings.ProactivityPreference.AGENT_DECIDES -> "由角色决定"
        RabiConversationSettings.ProactivityPreference.QUIET -> "偏安静"
        RabiConversationSettings.ProactivityPreference.BALANCED -> "均衡"
        RabiConversationSettings.ProactivityPreference.PROACTIVE -> "偏主动"
    }

    private fun openBatteryOptimizationSettings() {
        val manager = getSystemService(PowerManager::class.java)
        if (manager?.isIgnoringBatteryOptimizations(packageName) == true) {
            toast("Rabi 移动端已不受系统电池优化限制")
        }
        try {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        } catch (_: Throwable) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = android.net.Uri.parse("package:$packageName")
            })
        }
    }


    private fun showPhoneFileSettings() {
        val relay = RabiLinkRelaySettings.load(this)
        if (!relay.configured) return toast("请先连接 RabiLink")
        val enabled = RabiPhoneFiles.enabled(this, relay.baseUrl, relay.token)
        val granted = android.os.Environment.isExternalStorageManager()
        android.app.AlertDialog.Builder(this)
            .setTitle("文件操作")
            .setView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(24), dp(12), dp(24), dp(8))
                addView(note("开启后，同一 RabiLink 连接的授权设备可在「设备控制」的手机行读取和修改手机内部共享存储。"))
                addView(note(if (granted) "Android 已授予所有文件访问权限。" else "请在 Android 系统设置中允许访问所有文件。"))
                addView(Switch(this@MainActivity).apply {
                    text = "启用文件操作"
                    isChecked = enabled
                    minHeight = dp(48)
                    setOnClickListener {
                        val saved = runCatching {
                            check(RabiLinkRelaySettings.load(this@MainActivity) == relay)
                            RabiPhoneFiles.setEnabled(this@MainActivity, relay, isChecked)
                        }
                        if (saved.isFailure) {
                            isChecked = !isChecked
                            toast("文件操作设置保存失败，请重试")
                        }
                    }
                })
            })
            .setNegativeButton("关闭", null)
            .apply {
                if (!granted) setPositiveButton("打开系统授权") { _, _ ->
                    val packageUri = android.net.Uri.parse("package:$packageName")
                    try {
                        startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, packageUri))
                    } catch (_: android.content.ActivityNotFoundException) {
                        runCatching { startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) }
                            .onFailure { toast("请在 Android 系统设置中打开所有文件访问权限") }
                    }
                }
            }.show()
    }

    private fun pickPhoneMedia(mimeType: String) {
        if (!confirmChatDestination(activeRouteId)) return
        mediaTargetRouteId = activeRouteId
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
        }, requestPhoneMedia)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == requestPhoneTask) {
            if (resultCode == RESULT_OK) mobileAgents?.takeIf { it.current() }?.view
                ?.evaluateJavascript("window.phoneTaskCreated?.()", null)
            return
        }
        if (requestCode == requestAgentServices) {
            agentLaunchPending = false
            return
        }
        if (requestCode == requestPersonaAvatar) {
            if (resultCode == RESULT_OK) data?.data?.let(::savePersonaAvatar)
            return
        }
        if (requestCode == requestPersonaSettings) {
            personaOpening = false
            if (resultCode != RESULT_OK) return
            val route = personaHomeRoute ?: return
            val relay = personaHomeConnection ?: return
            if (RabiLinkRelaySettings.load(this) != relay) return
            personaHome?.let { bindPersonaAvatar(route, it.portrait, null, register = false) }
            refreshHomePrimaryAgent(route, relay, personaSourceWorkerId(route))
            return
        }
        if (requestCode == requestAccountAvatar) {
            val editor = accountProfileEditor ?: return
            val uri = data?.data
            if (resultCode != RESULT_OK || uri == null) {
                editor.setChoosing(false)
            } else {
                runAsync({ RabiMobileAccountDialog.readAvatar(this, uri) }, { avatar ->
                    if (accountProfileEditor === editor) editor.setChoosing(false, avatar)
                }, error = {
                    if (accountProfileEditor === editor) editor.setChoosing(false, error = "无法读取这张图片，请换一张。")
                })
            }
            return
        }
        if (requestCode != requestPhoneMedia || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        try { contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Throwable) { }
        val routeProfileId = mediaTargetRouteId.ifBlank { activeRouteId }
        if (routeProfileId.isBlank()) return toast("请先进入一个会话，再选择要发送的文件")
        if (!confirmChatDestination(routeProfileId)) return
        RabiConversationService.enqueueMedia(this, uri, contentResolver.getType(uri) ?: "application/octet-stream", routeProfileId)
    }

    private fun autoPrepareSetup(saved: RabiLinkRelayConfig) {
        if (saved.configured) {
            showGuidance(RabiSetupGuidance(
                "已找到上次的连接",
                "App 正在自动验证登录状态和在线 Rabi PC。",
                "",
            ))
            connectRelay()
        } else {
            scanLocalRabi()
        }
    }

    private fun scanLocalRabi() {
        if (busy) return
        setBusy(true)
        showGuidance(RabiSetupGuidance(
            "正在自动寻找 Rabi PC",
            "正在扫描同一 Wi-Fi；找到后会把地址直接填进第一个输入框。",
            "请稍候。",
        ))
        runAsync({ discoverySdk.scanLan(applicationContext) }, { instances ->
            discoveredManagers.clear()
            discoveredManagers.addAll(instances)
            val first = instances.firstOrNull()
            if (first == null) {
                discoveredPcAction.visibility = View.GONE
                if (relayUrl.text.toString().trim().isBlank()) {
                    setUrlHelp(
                        "没有自动找到电脑。请确认手机与 Rabi PC 在同一 Wi-Fi；也可手填 http://电脑局域网IP:8794/rabilink。",
                        RabiGuidanceTone.WARNING,
                    )
                }
                if (relayToken.text.toString().trim().isBlank()) {
                    setTokenHelp(
                        "登录码要在 Rabi PC 的“RabiLink / 移动端”页面复制；App 不会猜测或生成安全凭证。",
                        RabiGuidanceTone.WARNING,
                    )
                } else {
                    setTokenHelp("登录码已经填写，连接时会安全验证。", RabiGuidanceTone.INFO)
                }
                showGuidance(RabiSetupGuidance("还差连接信息", "请按输入框下方的提示完成标橙项目。", "" , RabiGuidanceTone.WARNING))
            } else {
                discoveredPcAction.visibility = View.VISIBLE
                val pcName = first.name.ifBlank { first.computerName.ifBlank { "Rabi PC" } }
                val inferredUrl = "http://${first.host}:8794/rabilink"
                if (relayUrl.text.toString().trim().isBlank()) {
                    relayUrl.setText(inferredUrl)
                    setUrlHelp("已从 $pcName 自动检测并填入：$inferredUrl", RabiGuidanceTone.SUCCESS)
                } else {
                    setUrlHelp("已保留你填写的地址；同时检测到 $pcName 可用地址 $inferredUrl。", RabiGuidanceTone.INFO)
                }
                if (relayToken.text.toString().trim().isBlank()) {
                    setTokenHelp(
                        "还差这一项：点下面“打开 $pcName 获取登录码”，在 RabiLink / 移动端页面复制后粘贴到这里。",
                        RabiGuidanceTone.WARNING,
                    )
                }
                discoveredPcAction.text = "打开 $pcName 获取登录码"
                showGuidance(RabiSetupGuidance(
                    "已找到 ${instances.size} 台 Rabi PC，服务器地址已填好",
                    if (relayToken.text.toString().isBlank()) "现在只需完成标橙的“移动端登录码”。" else "连接信息已经齐全。",
                    if (relayToken.text.toString().isBlank()) "按第二个输入框下方的提示获取登录码。" else "点“连接 Rabi”。",
                    RabiGuidanceTone.SUCCESS,
                ))
            }
        }, complete = { setBusy(false) }, error = { error ->
            setUrlHelp(
                "自动检测失败：${error.message ?: "Android 无法完成局域网扫描"}。可手填 http://电脑局域网IP:8794/rabilink。",
                RabiGuidanceTone.ERROR,
            )
            showGuidance(RabiSetupGuidance("自动检测没有完成", "请按服务器地址输入框下方的提示处理。", "", RabiGuidanceTone.WARNING))
        })
    }

    private fun openDiscoveredManager() {
        val instance = discoveredManagers.firstOrNull()
        if (instance == null) {
            showGuidance(RabiSetupGuidance(
                "没有可打开的 Rabi PC",
                "本轮扫描没有保留可用地址。",
                "确认手机和电脑在同一 Wi-Fi 后重新检测。",
                RabiGuidanceTone.WARNING,
            ))
            return
        }
        startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(instance.baseUrl)))
    }

    private fun connectRelay() {
        val accountId = RabiLinkRelaySettings.accountId(this)
        if (accountId.isBlank()) return showLogin()
        val active = RabiLinkRelaySettings.load(this)
        val url = relayBaseUrl(); val token = relayToken.text.toString().trim()
        if (url.isBlank() || token.isBlank()) {
            if (url.isBlank()) setUrlHelp(
                "这里必须填服务器地址。先点“自动检测”；仍找不到时填 http://电脑局域网IP:8794/rabilink。",
                RabiGuidanceTone.ERROR,
            )
            if (token.isBlank()) setTokenHelp(
                "这里必须粘贴移动端登录码。请在 Rabi PC 的“RabiLink / 移动端”页面复制；这是安全凭证，App 不能替你生成。",
                RabiGuidanceTone.ERROR,
            )
            showGuidance(RabiSetupGuidance("连接信息还没填完整", "请完成标红输入框；每项下面都有获取方法。", "", RabiGuidanceTone.WARNING))
            if (url.isBlank() && discoveredManagers.isEmpty()) scanLocalRabi()
            return
        }
        if (url != active.baseUrl) {
            showGuidance(RabiSetupGuidance("请使用当前登录的服务器", "更换连接时请保留当前账号的服务器地址。", "", RabiGuidanceTone.WARNING))
            return
        }
        setUrlHelp("正在验证这个服务器地址是否可由手机访问。", RabiGuidanceTone.INFO)
        setTokenHelp("正在安全验证登录码；不会把明文写入日志。", RabiGuidanceTone.INFO)
        setBusy(true)
        showGuidance(RabiSetupGuidance(
            "正在验证连接",
            "App 正在检查服务器、登录码和可用 Rabi PC。",
            "请稍候，不需要重复点击。",
        ))
        runAsync({
            val initial = sdk.getMobileState(url, token)
            check(initial.ownerAccountId == accountId) { "此应用不属于当前登录账号" }
            val requested = RabiLinkRelaySettings.computers(this).firstOrNull { it.id == intent.getStringExtra("computer_id") && it.connection.baseUrl == url && it.connection.token == token }
            if(requested != null && requested.workerId.isNotBlank()) {
                val verified = sdk.selectMobileRabiPc(url,token,requested.workerId)
                check(verified.selectedWorker?.id == requested.workerId) { "电脑选择未获服务器确认" }
                return@runAsync verified
            }
            val onlyOnlinePc = initial.workers.filter { it.online }.singleOrNull()
            if (initial.selectedWorker == null && onlyOnlinePc != null) {
                sdk.selectMobileRabiPc(url, token, onlyOnlinePc.id)
            } else initial
        }, { state ->
            com.rabi.link.recording.TargetWorkerIdentity.save(this, url, token, state.selectedWorker?.id.orEmpty())
            state.selectedWorker?.let { RabiLinkRelaySettings.rememberComputer(this,it.name,it.id,url,token) }
            RabiLinkRelaySettings.saveAuthenticated(this, url, token, accountId)
            if (screen == Screen.SETTINGS && RabiLinkRelaySettings.accountId(this) == accountId)
                settingsPage?.describe("连接与电脑", "${state.workers.count { it.online }} 台电脑在线")
            RabiConversationService.start(this) // Message transport only.
            setUrlHelp("服务器地址验证通过，已保存到本机。", RabiGuidanceTone.SUCCESS)
            setTokenHelp("登录码验证通过，已安全保存到本机。", RabiGuidanceTone.SUCCESS)
            if (state.workers.isEmpty()) {
                showGuidance(RabiSetupGuidance(
                    "RabiLink 已登录，但没有在线 PC",
                    "服务器接受了登录码，当前却没有 Rabi PC worker 在线。",
                    "在电脑启动 RabiRoute 并启用 RabiLink Relay worker，然后点“连接 Rabi”刷新。",
                    RabiGuidanceTone.WARNING,
                ))
            } else {
                showGuidance(RabiSetupGuidance("已登录 RabiLink", "", "", RabiGuidanceTone.SUCCESS))
            }
        }, complete = { setBusy(false) }, error = { error ->
            if (token == active.token && error.isLoginRejected() && active == RabiLinkRelaySettings.load(this) &&
                accountId == RabiLinkRelaySettings.accountId(this)) {
                endSession(expired = true)
            } else showConnectionError(error)
        })
    }

    private fun openRemoteConfig() {
        val url = relayBaseUrl()
        if (url.isBlank()) return showGuidance(RabiSetupGuide.missingConnection(true, relayToken.text.toString().trim().isBlank(), discoveredManagers.size))
        startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse("$url/manage")))
    }

    private fun showGuidance(value: RabiSetupGuidance) {
        if (!::status.isInitialized) return
        val titleColor = when (value.tone) {
            RabiGuidanceTone.ERROR -> RabiMobileUi.error
            RabiGuidanceTone.WARNING -> RabiMobileUi.warning
            else -> RabiMobileUi.text
        }
        status.text = android.text.SpannableString(value.displayText()).apply {
            setSpan(android.text.style.StyleSpan(Typeface.BOLD), 0, value.title.length, 0)
            setSpan(android.text.style.ForegroundColorSpan(titleColor), 0, value.title.length, 0)
        }
    }

    private fun setUrlHelp(message: String, tone: RabiGuidanceTone) {
        if (!::relayUrlHelp.isInitialized || !::relayUrl.isInitialized) return
        RabiMobileUi.styleFieldHelp(this, relayUrlHelp, message, tone)
        RabiMobileUi.styleInputState(this, relayUrl, tone)
    }

    private fun setTokenHelp(message: String, tone: RabiGuidanceTone) {
        if (!::relayTokenHelp.isInitialized || !::relayToken.isInitialized) return
        RabiMobileUi.styleFieldHelp(this, relayTokenHelp, message, tone)
        RabiMobileUi.styleInputState(this, relayToken, tone)
    }

    private fun showConnectionError(error: Throwable) {
        val guidance = RabiSetupGuide.connectionError(error)
        val raw = error.message.orEmpty().lowercase()
        val fieldMessage = listOf(guidance.reason, guidance.action).filter { it.isNotBlank() }.joinToString(" ")
        when {
            "401" in raw || "403" in raw || "unauthorized" in raw || "forbidden" in raw ->
                setTokenHelp(fieldMessage, RabiGuidanceTone.ERROR)
            "unknownhost" in raw || "resolve host" in raw || "timeout" in raw || "timed out" in raw ||
                "cleartext" in raw || "refused" in raw || "failed to connect" in raw || "unreachable" in raw ->
                setUrlHelp(fieldMessage, RabiGuidanceTone.ERROR)
            else -> {
                setUrlHelp("服务器或网络没有完成验证，请核对地址后重试。", RabiGuidanceTone.WARNING)
                setTokenHelp("如果地址无误，请重新从 Rabi PC 复制移动端登录码。", RabiGuidanceTone.WARNING)
            }
        }
        showGuidance(RabiSetupGuidance(guidance.title, "请查看对应输入框下方的修复提示。", "", guidance.tone))
    }

    private fun relayBaseUrl() = relayUrl.text.toString().trim().trimEnd('/')
    private fun setBusy(value: Boolean) {
        busy = value
        if (::connectButton.isInitialized) {
            connectButton.isEnabled = !value
            connectButton.text = if (value) "正在检查…" else "连接 Rabi"
        }
    }
    private fun <T> runAsync(
        work: () -> T,
        success: (T) -> Unit,
        complete: () -> Unit = {},
        error: (Throwable) -> Unit = { toast(it.message ?: it.javaClass.simpleName) },
    ) { Thread { try { val result = work(); runOnUiThread { success(result); complete() } } catch (cause: Throwable) { runOnUiThread { error(cause); complete() } } }.start() }
    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    private fun card() = RabiMobileUi.card(this)
    private fun title(text: String) = RabiMobileUi.title(this, text)
    private fun note(text: String) = RabiMobileUi.note(this, text)
    private fun runtimeLine(text: String) = TextView(this).apply { this.text = text; textSize = 14f; setTextColor(RabiMobileUi.text); maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END }
    private fun label(text: String) = RabiMobileUi.label(this, text)
    private fun input(hint: String) = RabiMobileUi.input(this, hint)
    private fun numberInput(hint: String) = input(hint).apply { inputType = InputType.TYPE_CLASS_NUMBER }
    private fun primary(text: String, action: () -> Unit) = RabiMobileUi.primary(this, text, action)
    private fun secondary(text: String, action: () -> Unit) = RabiMobileUi.secondary(this, text, action)
    private fun row() = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    private fun space() = View(this)
    private fun full(l: Int, t: Int, r: Int, b: Int) = LinearLayout.LayoutParams(-1, -2).apply { setMargins(dp(l), dp(t), dp(r), dp(b)) }
    private fun panel(color: Int, stroke: Int, radius: Int) = RabiMobileUi.panel(this, color, stroke, radius)
    private fun dp(value: Int) = RabiMobileUi.dp(this, value)
    override fun onDestroy() {
        unregisterRuntime()
        releaseMessageViews()
        chatReader.shutdownNow()
        roleProgress.close()
        accountProfileEditor?.dismiss()
        personaHome?.dismiss()
        pcHistory?.close()
        mobileAgents?.release()
        if(managerTransport.isInitialized()) managerTransport.value.close()
        super.onDestroy()
    }
}

/** Only the one-line list preview is bounded. The thread retains the full message. */
internal fun conversationListPreview(source: String): String {
    val text = MobileMarkdown.inboxText(source)
    val limit = 160
    var end = 0
    while (end < text.length && end < limit) {
        end += Character.charCount(text.codePointAt(end))
    }
    return text.substring(0, end).replace('\n', ' ').replace('\r', ' ') +
        if (end < text.length) "…" else ""
}
