package com.rabi.link.modules.rokid

import org.json.JSONObject
import org.json.JSONTokener
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** A bounded, local expression language. No script engines, network, host calls or loops. */
internal class GlassCardProgram private constructor(
    val key: String, val version: Int, val name: String, val json: String,
    private val until: LocalTime?, private val base: Face, private val rules: List<Rule>
) {
    data class Inputs(val now: LocalDateTime, val phoneBattery: Int, val glassBattery: Int, val charging: Boolean)
    private data class Face(val title: String, val text: String, val progress: String)
    private data class Rule(val key: String, val op: String, val threshold: Int, val face: Face) {
        fun matches(values: Map<String, Int>): Boolean {
            val n = values.getValue(key)
            if (n < 0) return false
            return when (op) {
                "<" -> n < threshold
                "<=" -> n <= threshold
                ">" -> n > threshold
                ">=" -> n >= threshold
                "==" -> n == threshold
                else -> false
            }
        }
    }

    fun frame(id: String, inputs: Inputs): JSONObject {
        val now = inputs.now
        val minutes = now.hour * 60 + now.minute
        val values = mapOf(
            "hour" to now.hour, "minute" to now.minute, "weekdayNumber" to now.dayOfWeek.value,
            "dayPercent" to minutes * 100 / 1440, "phoneBattery" to inputs.phoneBattery,
            "glassBattery" to inputs.glassBattery, "charging" to if (inputs.charging) 1 else 0,
            "minutesLeft" to (until?.let { (it.toSecondOfDay() / 60 - minutes).coerceAtLeast(0) } ?: -1)
        )
        val face = rules.firstOrNull { it.matches(values) }?.face ?: base
        fun interpolate(pattern: String): String {
            val result = field.replace(pattern) {
                when (val key = it.groupValues[1]) {
                    "time" -> now.format(timeFormat)
                    "date" -> now.format(dateFormat)
                    "weekday" -> "周" + "一二三四五六日"[now.dayOfWeek.value - 1]
                    else -> values.getValue(key).takeIf { n -> n >= 0 }?.toString() ?: "—"
                }
            }
            return if (result.codePointCount(0, result.length) <= 48) result
                else result.substring(0, result.offsetByCodePoints(0, 47)) + "…"
        }
        return JSONObject().put("id", id).put("title", interpolate(face.title)).put("text", interpolate(face.text))
            .put("progress", values[face.progress] ?: -1)
    }

    companion object {
        const val MAX_BYTES = 8192
        private val timeFormat = DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)
        private val dateFormat = DateTimeFormatter.ofPattern("MM-dd", Locale.ROOT)
        private val field = Regex("""\{([a-zA-Z]+)\}""")
        private val condition = Regex("""([a-zA-Z]+) *(<=|>=|==|<|>) *([0-9]{1,4})""")
        private val keyPattern = Regex("[a-z][a-z0-9.-]{0,47}")
        private val progressKeys = setOf("phoneBattery", "glassBattery", "dayPercent")
        private val numbers = progressKeys + setOf("hour", "minute", "weekdayNumber", "charging", "minutesLeft")
        private val fields = numbers + setOf("date", "time", "weekday")
        private val faceFields = setOf("title", "text", "progress")
        private val fence = Regex("""(?m)^[ \t]*\x60{3}rabi-glass[ \t]*\r?\n([\s\S]*?)^[ \t]*\x60{3}[ \t]*\r?$""")

        fun parse(source: String): GlassCardProgram {
            require(source.length <= MAX_BYTES * 2) { "请只粘贴组件包，最大 8 KiB" }
            val raw = (fence.find(source)?.groupValues?.get(1) ?: source).trim()
            require(raw.toByteArray().size <= MAX_BYTES) { "组件包超过 8 KiB" }
            // Android's JSONTokener recurses before returning a value. The package grammar
            // needs only the outer object, rules array and a single level of rule objects.
            var depth = 0
            var quoted = false
            var escaped = false
            for (c in raw) {
                if (quoted) {
                    if (escaped) escaped = false else if (c == '\\') escaped = true else if (c == '"') quoted = false
                } else when (c) {
                    '"' -> quoted = true
                    '{', '[' -> require(++depth <= 3) { "组件嵌套过深" }
                    '}', ']' -> require(--depth >= 0) { "组件格式有误" }
                    '\'', '/', '#' -> error("请使用标准 JSON")
                }
            }
            require(depth == 0 && !quoted) { "组件内容不完整" }
            val parser = JSONTokener(raw)
            val pkg = parser.nextValue() as? JSONObject ?: error("请粘贴组件包 JSON")
            require(parser.nextClean() == '\u0000' && '\u0000' !in raw) { "请一次只安装一个组件" }
            fun checkFields(obj: JSONObject, allowed: Set<String>) {
                require(obj.keys().asSequence().all { it in allowed }) { "组件含有不支持的字段" }
            }
            fun string(obj: JSONObject, key: String, fallback: String? = null): String {
                val value = if (obj.has(key)) obj.opt(key) as? String else fallback
                require(value != null && value.length <= 96 && value.none { it.isISOControl() }) { "请检查字段 $key" }
                return value.trim()
            }
            checkFields(pkg, faceFields + setOf("format","id","version","name","until","rules"))
            require(string(pkg,"format") == "rabi-glass-v1") { "不支持这个组件格式" }
            val key = string(pkg,"id")
            require(keyPattern.matches(key)) { "组件 id 请用小写字母开头，仅含小写字母、数字、点或短横线" }
            val version = pkg.opt("version")
            require(version is Int && version > 0) { "版本号应为正整数" }
            val name = string(pkg,"name")
            require(name.length in 1..32) { "请将名称控制在 1 到 32 个字符" }
            val until = if (pkg.has("until")) {
                val clock = string(pkg, "until")
                require(clock.matches(Regex("([01][0-9]|2[0-3]):[0-5][0-9]"))) { "until 请使用 24 小时制 HH:mm" }
                LocalTime.parse(clock)
            } else null
            fun valid(key: String) = key != "minutesLeft" || until != null
            fun face(obj: JSONObject, fallback: Face? = null): Face {
                val title = string(obj, "title", fallback?.title)
                val text = string(obj, "text", fallback?.text ?: "")
                val progress = string(obj, "progress", fallback?.progress ?: "")
                require(title.isNotEmpty()) { "请填写第一行文字" }
                require(progress.isEmpty() || progress in progressKeys) { "不支持这个进度值" }
                for (part in listOf(title, text)) {
                    val literal = field.replace(part) {
                        val ref = it.groupValues[1]
                        require(ref in fields && valid(ref)) { "请检查变量 $ref 和所需参数" }
                        ""
                    }
                    require('{' !in literal && '}' !in literal) { "请检查变量的花括号" }
                }
                return Face(title, text, progress)
            }
            val base = face(pkg)
            val array = pkg.optJSONArray("rules")
            require(!pkg.has("rules") || (array != null && array.length() <= 12)) { "rules 应为最多 12 条规则的数组" }
            val rules = List(array?.length() ?: 0) { i ->
                val row = checkNotNull(array).getJSONObject(i)
                checkFields(row, faceFields + "when")
                val (ref, op, n) = condition.matchEntire(string(row, "when"))?.destructured
                    ?: error("条件示例为 phoneBattery < 20")
                require(ref in numbers && valid(ref)) { "请检查条件变量和所需参数" }
                Rule(ref, op, n.toInt(), face(row, base))
            }
            return GlassCardProgram(key, version, name, raw, until, base, rules)
        }
    }
}
