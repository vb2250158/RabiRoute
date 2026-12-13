package com.rabi.link

import android.app.Activity
import android.app.Dialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.RippleDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

internal enum class RabiPersonaPage(val label: String, val tab: String?, vararg val legacyLabels: String) {
    PROFILE("基础资料", null),
    PRIMARY_AGENT("主控 Agent", null),
    MESSAGES("消息连接器", "messages"),
    EXPRESSION("表达与语音", "expression", "Expression & voice", "表現と音声"),
    APPEARANCE("虚拟形象", "avatar", "Virtual avatar", "仮想アバター"),
    SKILLS("技能", "skills"),
    SHORTCUTS("快捷操作", "shortcuts"),
    AUTOMATION("自动化", "automation"),
    AGENT_SERVICES("Agent 服务", null),
}

internal class RabiPersonaHomeDialog(
    private val activity: Activity,
    role: String,
    computer: String,
    private val open: (RabiPersonaPage) -> Unit,
    pickAvatar: () -> Unit,
    dismissed: () -> Unit,
) {
    private data class Row(val page: RabiPersonaPage, val detail: String, val icon: Int)

    val portrait = ImageView(activity).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        setImageResource(R.drawable.ic_persona_avatar_placeholder)
        background = RabiMobileUi.panel(activity, RabiMobileUi.accentSurface, RabiMobileUi.accentBorder, 18)
        clipToOutline = true
    }
    private val agent = text("选择 Agent", 12f, RabiMobileUi.muted).apply {
        gravity = Gravity.END
        maxLines = 2
        ellipsize = TextUtils.TruncateAt.END
    }
    private val changeAvatar = RabiMobileUi.compactAction(activity, "换头像", pickAvatar).apply {
        textSize = 12f
        setPadding(dp(10), 0, dp(10), 0)
        background = ripple(RabiMobileUi.panel(activity, RabiMobileUi.accentSurface, RabiMobileUi.accentBorder, 10))
    }
    private val agentBrand = ImageView(activity).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    private val feedback = text("", 12f, RabiMobileUi.muted).apply {
        visibility = View.GONE
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        setPadding(dp(2), dp(8), dp(2), 0)
    }
    private val dialog = Dialog(activity, android.R.style.Theme_Material_NoActionBar)
    private val agentRow: LinearLayout

    init {
        val toolbar = FrameLayout(activity).apply {
            minimumHeight = dp(56)
            addView(text("角色配置", 17f, RabiMobileUi.primary, bold = true).apply {
                gravity = Gravity.CENTER
                accessibilityHeading()
            }, FrameLayout.LayoutParams(-1, dp(56)))
            addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_back, "返回聊天") { dismiss() },
                FrameLayout.LayoutParams(dp(48), dp(48), Gravity.CENTER_VERTICAL or Gravity.START).apply { marginStart = dp(8) })
        }
        val identity = column().apply {
            addView(text(role, 22f, RabiMobileUi.primary, bold = true).apply {
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            })
            addView(line().apply {
                addView(RabiMobileUi.icon(activity, R.drawable.ic_ui_devices, RabiMobileUi.muted),
                    LinearLayout.LayoutParams(dp(14), dp(14)).apply { marginEnd = dp(5) })
                addView(text(computer, 12f, RabiMobileUi.muted))
            })
        }
        agentRow = clickableLine("主控 Agent") { open(RabiPersonaPage.PRIMARY_AGENT) }.apply {
            minimumHeight = dp(54)
            setPadding(dp(15), dp(7), dp(12), dp(7))
            addView(agentBrand,
                LinearLayout.LayoutParams(dp(19), dp(19)).apply { marginEnd = dp(9) })
            addView(text("主控 Agent", 13f, RabiMobileUi.text, bold = true))
            addView(agent, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(8) })
            addChevron()
        }
        val hero = column().apply {
            background = RabiMobileUi.panel(activity, RabiMobileUi.surface, RabiMobileUi.borderStrong, 18)
            clipToOutline = true
            addView(line().apply {
                setPadding(dp(14), dp(16), dp(14), dp(16))
                addView(portrait, LinearLayout.LayoutParams(dp(66), dp(66)).apply { marginEnd = dp(13) })
                addView(identity, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(7) })
                addView(changeAvatar, LinearLayout.LayoutParams(-2, dp(48)))
            })
            addView(RabiMobileUi.insetDivider(activity, 0, 0), LinearLayout.LayoutParams(-1, 1))
            addView(agentRow)
        }
        val contents = column().apply {
            setPadding(dp(17), dp(16), dp(17), dp(28))
            addView(hero)
            addView(feedback)
            addGroup("角色与聊天", listOf(
                Row(RabiPersonaPage.PROFILE, "角色名称与人格正文", R.drawable.ic_ui_account),
                Row(RabiPersonaPage.MESSAGES, "接入渠道与发送规则", R.drawable.ic_ui_messages),
                Row(RabiPersonaPage.EXPRESSION, "说话风格、播报与唤醒词", R.drawable.ic_ui_pulse),
            ))
            addGroup("形象与能力", listOf(
                Row(RabiPersonaPage.APPEARANCE, "桌宠与角色形象", R.drawable.ic_ui_palette),
                Row(RabiPersonaPage.SKILLS, "角色可用的技能", R.drawable.ic_ui_records),
                Row(RabiPersonaPage.SHORTCUTS, "常用设备动作", R.drawable.ic_ui_tune),
                Row(RabiPersonaPage.AUTOMATION, "定时任务与触发规则", R.drawable.ic_ui_timeline),
            ))
        }
        dialog.setContentView(column().apply {
            setBackgroundColor(RabiMobileUi.background)
            addView(toolbar)
            addView(RabiMobileUi.insetDivider(activity, 0, 0), LinearLayout.LayoutParams(-1, 1))
            addView(ScrollView(activity).apply {
                isFillViewport = true
                addView(FrameLayout(activity).apply {
                    val width = if (resources.configuration.screenWidthDp > 432) dp(432) else -1
                    addView(contents, FrameLayout.LayoutParams(width, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL))
                })
            }, LinearLayout.LayoutParams(-1, 0, 1f))
        })
        dialog.setOnDismissListener { dismissed() }
        showPrimaryAgent("", "")
    }

    fun show() {
        dialog.show()
        dialog.window?.apply {
            setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
            statusBarColor = RabiMobileUi.background
            navigationBarColor = RabiMobileUi.background
            decorView.systemUiVisibility = activity.window.decorView.systemUiVisibility
        }
    }

    fun dismiss() = dialog.dismiss()

    fun showPrimaryAgent(value: String, provider: String) {
        agent.text = value.ifBlank { "选择 Agent" }
        agentRow.contentDescription = "主控 Agent，${agent.text}"
        val brand = when (provider) {
            "codex-desktop", "codexDesktop", "codexApp" -> "codex"
            "grok-bot" -> "grokBot"
            "antigravityCli" -> "antigravity"
            else -> provider
        }
        val logo = if (brand.matches(Regex("[A-Za-z][A-Za-z0-9]*"))) runCatching {
            activity.assets.open("agent-brands/$brand").use { Drawable.createFromStream(it, null) }
        }.getOrNull() else null
        agentBrand.setImageDrawable(logo ?: RabiMobileUi.icon(activity, R.drawable.ic_ui_tools, RabiMobileUi.secondary).drawable)
        agentBrand.background = logo?.let { RabiMobileUi.panel(activity, Color.WHITE, Color.TRANSPARENT, 5) }
        val padding = if (logo == null) 0 else dp(2)
        agentBrand.setPadding(padding, padding, padding, padding)
    }

    fun setAvatarBusy(busy: Boolean) {
        changeAvatar.isEnabled = !busy
        changeAvatar.text = if (busy) "保存中…" else "换头像"
    }

    fun showStatus(message: String, isError: Boolean = false) {
        feedback.text = message
        feedback.setTextColor(if (isError) RabiMobileUi.error else RabiMobileUi.muted)
        feedback.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
    }

    private fun LinearLayout.addGroup(label: String, rows: List<Row>) {
        addView(text(label, 12f, RabiMobileUi.muted, bold = true).apply {
            setPadding(dp(3), dp(15), 0, dp(6))
            accessibilityHeading()
        })
        addView(column().apply {
            background = RabiMobileUi.panel(activity, RabiMobileUi.surface, RabiMobileUi.border, 15)
            clipToOutline = true
            rows.forEachIndexed { index, row ->
                if (index != 0) addView(RabiMobileUi.insetDivider(activity, 0, 0), LinearLayout.LayoutParams(-1, 1))
                addView(clickableLine("${row.page.label}，${row.detail}") { open(row.page) }.apply {
                    minimumHeight = dp(59)
                    setPadding(dp(12), dp(7), dp(12), dp(7))
                    addView(FrameLayout(activity).apply {
                        background = RabiMobileUi.panel(activity, RabiMobileUi.accentSurface, Color.TRANSPARENT, 10)
                        addView(RabiMobileUi.icon(activity, row.icon, RabiMobileUi.secondary),
                            FrameLayout.LayoutParams(dp(19), dp(19), Gravity.CENTER))
                    }, LinearLayout.LayoutParams(dp(34), dp(34)).apply { marginEnd = dp(11) })
                    addView(column().apply {
                        addView(text(row.page.label, 14f, RabiMobileUi.text, bold = true))
                        addView(text(row.detail, 12f, RabiMobileUi.muted))
                    }, LinearLayout.LayoutParams(0, -2, 1f))
                    addChevron()
                })
            }
        })
    }

    private fun LinearLayout.addChevron() {
        addView(RabiMobileUi.icon(activity, R.drawable.ic_ui_chevron, RabiMobileUi.muted),
            LinearLayout.LayoutParams(dp(16), dp(16)).apply { marginStart = dp(5) })
    }

    private fun clickableLine(label: String, action: () -> Unit) = line().apply {
        contentDescription = label
        isFocusable = true
        background = ripple(null)
        accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = Button::class.java.name
            }
        }
        setOnClickListener { action() }
    }

    private fun ripple(background: android.graphics.drawable.Drawable?) = RippleDrawable(
        ColorStateList.valueOf(RabiMobileUi.accentBorder), background, android.graphics.drawable.ColorDrawable(Color.WHITE))

    private fun text(value: String, size: Float, color: Int, bold: Boolean = false) = TextView(activity).apply {
        text = value
        textSize = size
        setTextColor(color)
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun TextView.accessibilityHeading() { isAccessibilityHeading = true }
    private fun line() = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private fun dp(value: Int) = RabiMobileUi.dp(activity, value)
}
