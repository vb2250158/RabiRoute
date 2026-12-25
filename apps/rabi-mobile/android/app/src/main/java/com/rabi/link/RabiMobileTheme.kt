package com.rabi.link

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.res.Configuration
import android.os.Bundle
import java.util.WeakHashMap
import com.rabi.link.recording.AllDayRecordingSettings

/** Foreground entry restores the saved recording intent without changing it. */
internal fun restoreSavedRecording(settings: AllDayRecordingSettings, resume: () -> Unit) {
    if (settings.autoResume) resume()
}

/** Device-local appearance preference; PC appearance remains independently owned. */
object RabiMobileTheme {
    private lateinit var application: Application
    private const val PREFERENCES = "rabi_mobile_appearance"
    private const val THEME = "theme"
    private const val CHAT_FONT_SIZE = "chatFontSize"
    internal const val DEFAULT_CHAT_FONT_SIZE = 17
    internal val chatFontSizes = 14..24

    internal fun chatFontSize(context: Context): Int =
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .getInt(CHAT_FONT_SIZE, DEFAULT_CHAT_FONT_SIZE).coerceIn(chatFontSizes)

    internal fun saveChatFontSize(context: Context, size: Int) {
        context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit()
            .putInt(CHAT_FONT_SIZE, size.coerceIn(chatFontSizes)).apply()
    }

    internal fun initialize(app: Application) { application = app }
    fun preference(context: Context): String = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
        .getString(THEME, "system").let { if (it == "light" || it == "dark") it else "system" }

    fun isDark(): Boolean = when (preference(application)) {
        "light" -> false
        "dark" -> true
        else -> systemDark()
    }

    internal fun systemDark(): Boolean = application.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    fun save(context: Context, id: String): Boolean {
        require(id in context.resources.getStringArray(R.array.mobile_theme_ids))
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().putString(THEME, id).commit()
    }

    internal fun color(token: String): Int = (if (isDark()) RabiThemeTokens.dark else RabiThemeTokens.light).getValue(token)
    internal fun style(): Int = if (isDark()) R.style.RabiDark else R.style.RabiLight
}

/** Theme every Activity before inflation, including platform dialogs and dropdowns. */
class RabiMobileApplication : Application(), Application.ActivityLifecycleCallbacks {
    private val applied = WeakHashMap<Activity, Int>()
    internal var resumedActivity: Activity? = null
        private set

    override fun onCreate() {
        super.onCreate()
        RabiMobileTheme.initialize(this)
        registerActivityLifecycleCallbacks(this)
    }

    override fun onActivityPreCreated(activity: Activity, savedInstanceState: Bundle?) {
        val theme = RabiMobileTheme.style()
        activity.setTheme(theme)
        applied[activity] = theme
    }

    override fun onActivityResumed(activity: Activity) {
        resumedActivity = activity
        if (applied[activity] != RabiMobileTheme.style() && !activity.isFinishing) activity.recreate()
        else if (!activity.isFinishing && RabiLinkRelaySettings.accountId(activity).isNotBlank()) {
            restoreSavedRecording(AllDayRecordingSettings.load(activity)) {
                RabiConversationService.resumeRecordingFromForeground(activity)
            }
        }
    }

    override fun onActivityDestroyed(activity: Activity) { applied.remove(activity) }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) {
        if (resumedActivity === activity) resumedActivity = null
    }
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
}
