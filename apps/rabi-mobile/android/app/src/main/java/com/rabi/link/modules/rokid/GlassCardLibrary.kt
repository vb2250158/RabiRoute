package com.rabi.link.modules.rokid

import android.content.Context
import android.util.AtomicFile
import com.rabi.link.protocol.GlassWidgets
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Stable local slot IDs keep the user's layout and display rules across package upgrades. */
internal class GlassCardLibrary private constructor(
    private val next: Int, val cards: Map<String, GlassCardProgram>
) {
    fun slot(program: GlassCardProgram) = cards.entries.firstOrNull { it.value.key == program.key }?.key

    fun install(program: GlassCardProgram, expected: String?): GlassCardLibrary {
        val old = slot(program)
        val previous = cards[old]
        check(previous?.json == expected) { "组件已变化，请重新预览" }
        if (previous != null) {
            require(program.version > previous.version) { "已安装 v" + previous.version + "，更新请提高版本号" }
        } else require(cards.size < 64 && next <= 999999) { "组件库已满，请先卸载不用的组件" }
        return GlassCardLibrary(if (old == null) next + 1 else next, cards + ((old ?: "card-$next") to program))
    }

    fun remove(id: String, expected: String, layout: JSONArray): GlassCardLibrary {
        check(cards[id]?.json == expected) { "组件已变化，请重新打开" }
        require((0 until layout.length()).none { GlassWidgets.id(layout.getJSONObject(it)) == id }) {
            "请先从布局移除组件并保存，再卸载"
        }
        return GlassCardLibrary(next, cards - id)
    }

    fun requireInstalled(items: JSONArray) {
        for (i in 0 until items.length()) {
            val row = items.getJSONObject(i)
            if (row.optString("k") == "card") require(GlassWidgets.id(row) in cards) { "组件已卸载，请刷新布局" }
        }
    }

    fun encode(): String {
        val entries = JSONObject()
        for ((id, program) in cards) entries.put(id, program.json)
        return JSONObject().put("next", next).put("cards", entries).toString()
    }

    companion object {
        fun decode(raw: String?): GlassCardLibrary {
            if (raw == null) return GlassCardLibrary(1, emptyMap())
            val data = JSONObject(raw)
            val entries = data.getJSONObject("cards")
            val next = data.getInt("next")
            require(next in 1..1000000 && entries.length() <= 64)
            val keys = mutableSetOf<String>()
            val cards = linkedMapOf<String, GlassCardProgram>()
            for (id in entries.keys().asSequence().sorted()) {
                val n = id.removePrefix("card-").toIntOrNull() ?: continue
                if (id != "card-$n" || n !in 1 until next) continue
                val program = runCatching { GlassCardProgram.parse(entries.getString(id)) }.getOrNull() ?: continue
                if (keys.add(program.key)) cards[id] = program
            }
            // Keep valid entries usable. Refuse destructive rewrites if the file needs recovery.
            return GlassCardLibrary(if (cards.size == entries.length()) next else 0, cards)
        }
    }

    fun writable() = next > 0
}

internal object GlassCardStore {
    private var cached: GlassCardLibrary? = null
    private fun file(c: Context) = AtomicFile(File(c.filesDir, "glass-cards.json"))

    @Synchronized fun read(c: Context): GlassCardLibrary {
        cached?.let { return it }
        val file = file(c)
        val data = if (file.baseFile.exists()) file.readFully().toString(Charsets.UTF_8) else null
        return GlassCardLibrary.decode(data).also { cached = it }
    }

    @Synchronized fun change(c: Context, action: (GlassCardLibrary) -> GlassCardLibrary) {
        val current = read(c)
        check(current.writable()) { "组件库有损坏的记录，请先恢复" }
        val updated = action(current)
        val file = file(c)
        val out = file.startWrite()
        try {
            out.write(updated.encode().toByteArray())
            file.finishWrite(out)
        } catch (failure: Exception) {
            file.failWrite(out)
            throw failure
        }
        cached = updated
    }
}
