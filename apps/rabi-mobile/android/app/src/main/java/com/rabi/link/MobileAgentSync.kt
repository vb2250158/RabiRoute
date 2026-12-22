package com.rabi.link

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import com.rabi.link.modules.rokid.RunningAgentDirectory
import com.rabiroute.sdk.RabiLinkPc
import java.lang.ref.WeakReference

/** Process-local subscriptions. Only the existing conversation service or a visible client keeps IO alive. */
internal object MobileAgentSync {
    data class Running(
        val workers: List<RabiLinkPc>,
        val snapshots: Map<String, RunningAgentDirectory.Snapshot?>,
        val state: String
    )

    private val main = Handler(Looper.getMainLooper())
    private val observers = linkedSetOf<() -> Unit>()
    private val running = linkedSetOf<(Running) -> Unit>()
    private var service: WeakReference<Context>? = null
    private var networkAvailable = true
    private var session: MobileAgentSession? = null
    private var preferences: SharedPreferences? = null
    private val settingsChanged = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> reconcile() }
    private val publish = Runnable {
        val latest = session?.takeIf { it.current() }
        observers.toList().forEach { it() }
        if (running.isNotEmpty()) {
            val result = latest?.running() ?: Running(emptyList(), emptyMap(), "signedOut")
            running.toList().forEach { it(result) }
        }
    }

    private fun changed() {
        main.removeCallbacks(publish)
        main.post(publish)
    }

    private fun reconcile() {
        val keep = service?.get() != null || observers.isNotEmpty() || running.isNotEmpty()
        if (!keep) {
            preferences?.unregisterOnSharedPreferenceChangeListener(settingsChanged)
            preferences = null
            session?.close()
            session = null
            main.removeCallbacks(publish)
            return
        }
        if (session?.current() == true) return
        val app = application ?: return
        session?.close()
        session = null
        mobileWorkers.invalidate()
        RabiChatAgentActivity.clear()
        val relay = RabiLinkRelaySettings.load(app)
        val account = RabiLinkRelaySettings.accountId(app)
        if (relay.configured && account.isNotBlank()) {
            val next = MobileAgentSession(AndroidAgentSource(app, relay, account), ::changed)
            session = next
            next.watchRunning(running.isNotEmpty())
            next.start()
            next.connectivity(networkAvailable)
        }
        changed()
    }

    private var application: Application? = null
    private fun attach(context: Context) {
        val app = context.applicationContext as Application
        application = app
        if (preferences == null) {
            preferences = RabiLinkRelaySettings.preferences(app).also {
                it.registerOnSharedPreferenceChangeListener(settingsChanged)
            }
        }
        reconcile()
    }

    @JvmStatic fun startService(context: Context) {
        service = WeakReference(context)
        attach(context)
    }

    @JvmStatic fun stopService(context: Context) {
        if (service?.get() === context) {
            service = null
            reconcile()
            connectivity(true)
        }
    }

    @JvmStatic fun connectivity(available: Boolean) {
        if (networkAvailable == available) return
        networkAvailable = available
        val owner = snapshot() ?: return
        if (!available) RabiChatAgentActivity.invalidate(owner.eventScope)
        owner.connectivity(available)
    }

    /** Subscribe on the main thread. Callers can read the in-memory snapshot synchronously. */
    fun observe(context: Context, listener: () -> Unit): AutoCloseable {
        observers.add(listener)
        attach(context)
        session?.foreground()
        return AutoCloseable {
            observers.remove(listener)
            reconcile()
        }
    }

    fun observeRunning(context: Context, observer: (Running) -> Unit): AutoCloseable {
        running.add(observer)
        attach(context)
        session?.watchRunning(true)
        observer(session?.running() ?: Running(emptyList(), emptyMap(), "signedOut"))
        return AutoCloseable {
            running.remove(observer)
            session?.watchRunning(running.isNotEmpty())
            reconcile()
        }
    }

    fun refreshRunning(context: Context) {
        attach(context)
        session?.invalidate()
    }

    fun snapshot(): MobileAgentSession? = session?.takeIf { it.current() }

    @JvmStatic fun rosterChanged(accountScope: String?) {
        main.post {
            val owner = snapshot() ?: return@post
            if (accountScope != null && owner.eventScope != accountScope) return@post
            // A relay reconnect can have missed activity. A peer-list notification only
            // needs to reattach PCs whose availability, address or capabilities changed.
            owner.refreshRoster(invalidated = true, recheck = accountScope != null)
        }
    }

    @JvmStatic fun routeChanged(accountScope: String, workerId: String) {
        main.post {
            snapshot()?.takeIf { it.eventScope == accountScope && workerId.isNotBlank() }?.invalidate(workerId)
        }
    }

    fun phoneChanged() {
        main.post { snapshot()?.refreshPhone() }
    }
}
