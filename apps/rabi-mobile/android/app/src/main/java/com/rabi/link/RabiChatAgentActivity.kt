package com.rabi.link

/** The service retains recent observations. Only the visible chat owns its read and error state. */
internal class RabiChatAgentActivity(private val recent: Recent = shared) {
    data class Target(val accountScope: String, val workerId: String, val routeId: String)

    class Snapshot internal constructor(val target: Target) {
        internal var timedOut = false
    }

    // Identity distinguishes even two equal events received in the same millisecond.
    internal class Observation(val value: String? = null, val time: Long = 0L, val event: Boolean = false)

    internal class Recent(private val now: () -> Long) {
        private val entries = object : LinkedHashMap<Target, Observation>(16, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Target, Observation>) = size > MAX_ROUTES
        }
        // At most one per visible chat. Unrelated activity evicting a preview can't cancel a read.
        private val reads = mutableMapOf<Target, Snapshot>()

        @Synchronized fun record(target: Target, value: String) {
            if (!live(value) || target.accountScope.isBlank() || target.workerId.isBlank() || target.routeId.isBlank()) return
            reads.remove(target)
            entries[target] = Observation(value, now(), event = true)
        }

        @Synchronized fun read(target: Target) = entries[target]

        fun preview(observation: Observation) = observation.value?.takeIf {
            now() - observation.time in 0L until PREVIEW_MS
        }

        @Synchronized fun begin(target: Target) = Snapshot(target).also { reads[target] = it }

        @Synchronized fun current(snapshot: Snapshot) = reads[snapshot.target] === snapshot

        @Synchronized fun cancel(snapshot: Snapshot) {
            if (current(snapshot)) reads.remove(snapshot.target)
        }

        @Synchronized fun accept(snapshot: Snapshot, value: String, complete: Boolean): Observation? {
            if (!current(snapshot)) return null
            if (complete) reads.remove(snapshot.target) else snapshot.timedOut = true
            return Observation(value.takeIf(::live), now()).also { entries[snapshot.target] = it }
        }

        @Synchronized fun invalidate(scope: String) {
            entries.keys.removeAll { it.accountScope == scope }
            reads.keys.removeAll { it.accountScope == scope }
        }

        @Synchronized fun clear() {
            entries.clear()
            reads.clear()
        }
    }

    companion object {
        internal const val MAX_ROUTES = 128
        internal const val PREVIEW_MS = 15_000L
        private val shared = Recent(System::currentTimeMillis)

        private fun live(value: String) = value == "working" || value == "idle"

        @JvmStatic fun recordEvent(accountScope: String, workerId: String, routeId: String, status: String) =
            shared.record(Target(accountScope, workerId, routeId), status)

        @JvmStatic fun invalidate(accountScope: String) = shared.invalidate(accountScope)
        @JvmStatic fun clear() = shared.clear()
    }

    private var selected: Target? = null
    private var pending: Snapshot? = null
    private var accepted: Observation? = null
    private var status: String? = null

    fun select(target: Target?) {
        if (target == selected) return
        selected = target
        pending?.let(recent::cancel)
        pending = null
        accepted = null
        status = null
    }

    fun currentStatus(target: Target?): String? {
        if (target == null || (selected != null && target != selected)) return null
        val current = recent.read(target) ?: return null
        return if (accepted === current) status else recent.preview(current)
    }

    fun beginSnapshot(refresh: Boolean): Snapshot? {
        val target = selected ?: return null
        // A preview never suppresses verification. A provisional timeout may still resolve,
        // but it must not block a new read after connectivity returns.
        if (!refresh) {
            if (pending?.let { !it.timedOut && recent.current(it) } == true) return null
            if (accepted?.value != null && accepted === recent.read(target)) return null
        }
        return recent.begin(target).also { pending = it }
    }

    fun applySnapshot(snapshot: Snapshot, value: String, complete: Boolean = true): Boolean {
        if (pending !== snapshot) return false
        if (complete) pending = null
        accepted = recent.accept(snapshot, value, complete) ?: return false
        status = value
        return true
    }

    /** A delayed broadcast may only expose the service's latest event, never recreate it. */
    fun applyRecordedEvent(target: Target, value: String): Boolean {
        if (target != selected) return false
        val event = recent.read(target) ?: return false
        if (!event.event || recent.preview(event) != value) return false
        accepted = event
        status = value
        return true
    }
}
