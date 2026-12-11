package com.rabi.link

/** Owns the foreground chat's projection of Agent activity from snapshots and Relay events. */
internal class RabiChatAgentActivity {
    data class Target(val accountScope: String, val workerId: String, val routeId: String)

    class Snapshot internal constructor(val target: Target)

    private var selected: Target? = null
    private var pending: Snapshot? = null
    private var status: String? = null

    fun select(target: Target?) {
        if (target == selected) return
        selected = target
        pending = null
        status = null
    }

    fun currentStatus(target: Target?): String? = status.takeIf { target == selected }

    fun beginSnapshot(refresh: Boolean): Snapshot? {
        val target = selected ?: return null
        if (!refresh && (pending != null || status != null)) return null
        return Snapshot(target).also { pending = it }
    }

    fun applySnapshot(snapshot: Snapshot, value: String, complete: Boolean = true): Boolean {
        if (pending !== snapshot) return false
        status = value
        if (complete) pending = null
        return true
    }

    fun applyEvent(target: Target, value: String): Boolean {
        if (target != selected || (value != "working" && value != "idle")) return false
        pending = null
        status = value
        return true
    }
}
