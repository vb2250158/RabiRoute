package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

internal class MiniMaxProblem(message: String) : IllegalArgumentException(message)

/** Only the configured regional API receives credentials. Returned media links are display data. */
internal object PhoneMiniMax {
    private val roots = listOf("https://api.minimax.cn/v1/", "https://api.minimax.io/v1/", "https://api.minimaxi.com/v1/")
    private val paths = mapOf("tts" to "t2a_v2", "image" to "image_generation", "video" to "video_generation")
    private val h3Images = setOf("MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed")
    private val h3Videos = setOf("MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max")
    private val h3Id = Regex("[A-Za-z0-9_-]+")

    fun isOfficialChat(endpoint: String) = roots.any { endpoint.trimEnd('/') == it + "chat/completions" }

    fun validate(category: String, endpoint: String) {
        val path = paths[category] ?: unsupported()
        if (roots.none { endpoint == it + path }) throw MiniMaxProblem("请选择与模型分类对应的 MiniMax 接口地址")
    }

    fun mediaEndpoint(endpoint: String, category: String, model: String = ""): String {
        val root = roots.firstOrNull { endpoint.trimEnd('/') == it + "chat/completions" }
            ?: throw MiniMaxProblem("请选择 MiniMax 官方文本模型接口")
        return when {
            model in h3Images -> if (category == "image") root + "images/generations" else unsupported()
            model in h3Videos -> if (category == "video") root.removeSuffix("v1/") + "v2/video_generation" else unsupported()
            else -> root + (paths[category] ?: unsupported())
        }
    }

    fun body(category: String, model: String, prompt: String): JSONObject {
        if (model.isBlank() || prompt.isBlank()) throw MiniMaxProblem("请填写模型和要生成的内容")
        val request = JSONObject().put("model", model)
        return when (category) {
            "tts" -> request.put("text", prompt).put("stream", false).put("output_format", "url")
                .put("voice_setting", JSONObject().put("voice_id", "male-qn-qingse"))
            "image" -> request.put("prompt", prompt).put("response_format", "url").put("n", 1)
            "video" -> if (model in h3Videos) {
                request.put("content", JSONArray().put(JSONObject().put("type", "text").put("text", prompt)))
                    .put("duration", 5).put("resolution", "768P").put("ratio", "16:9").put("generate_audio", true)
            } else request.put("prompt", prompt).put("duration", 6).put("resolution", "768P")
            else -> unsupported()
        }
    }

    fun read(category: String, response: JSONObject, model: String = ""): String {
        checkResult(response)
        val data = response.optJSONObject("data")
        return when (category) {
            "tts" -> mediaLink(data?.opt("audio"))
            "image" -> if (model in h3Images) mediaLink(response.optJSONArray("data")?.optJSONObject(0)?.opt("url"))
                else mediaLink(data?.optJSONArray("image_urls")?.opt(0))
            "video" -> if (model in h3Videos) h3TaskId(response.opt("task_id") as? String)
                else numericId(response.opt("task_id") as? String)
            else -> unsupported()
        }
    }

    fun h3Status(endpoint: String, taskId: String, get: (String) -> JSONObject): String {
        val root = roots.firstOrNull { endpoint == it.removeSuffix("v1/") + "v2/video_generation" }
            ?: throw MiniMaxProblem("请选择 MiniMax H3 视频接口")
        val task = query(root.removeSuffix("v1/") + "v2/query/video_generation/" + h3TaskId(taskId), get)
            .optJSONObject("task") ?: throw MiniMaxProblem("未收到视频任务信息，请稍后再查")
        if (task.has("id") && task.opt("id") != taskId) throw MiniMaxProblem("视频任务编号不匹配")
        return when (task.opt("status")) {
            "queued", "running" -> "生成中，请稍后再查"
            "failed" -> throw MiniMaxProblem("视频生成失败，请检查模型和提示词")
            "cancelled" -> throw MiniMaxProblem("视频任务已取消")
            "succeeded" -> mediaLink(task.optJSONObject("content")?.opt("url"))
            else -> throw MiniMaxProblem("无法识别视频任务状态，请稍后再查")
        }
    }

    private fun h3TaskId(value: String?): String =
        value?.takeIf(h3Id::matches) ?: throw MiniMaxProblem("视频任务编号无效")

    fun videoStatus(endpoint: String, taskId: String, get: (String) -> JSONObject): String {
        validate("video", endpoint)
        val root = endpoint.substringBeforeLast('/') + "/"
        val task = query(root + "query/video_generation?task_id=" + numericId(taskId), get)
        if (task.has("task_id") && task.opt("task_id") != taskId) throw MiniMaxProblem("视频任务编号不匹配")
        return when (task.opt("status")) {
            "Preparing", "Queueing", "Processing" -> "生成中，请稍后再查"
            "Fail" -> throw MiniMaxProblem("视频生成失败，请检查模型和提示词")
            "Success" -> {
                val fileId = numericId(task.opt("file_id")?.toString())
                val file = query(root + "files/retrieve?file_id=" + fileId, get).optJSONObject("file")
                if (file?.has("file_id") == true && file.opt("file_id").toString() != fileId) {
                    throw MiniMaxProblem("视频文件编号不匹配")
                }
                mediaLink(file?.opt("download_url"))
            }
            else -> throw MiniMaxProblem("无法识别视频任务状态，请稍后再查")
        }
    }

    private fun query(url: String, get: (String) -> JSONObject): JSONObject {
        val result = try { get(url) } catch (_: Exception) {
            throw MiniMaxProblem("视频查询未完成，请稍后再查")
        }
        checkResult(result)
        return result
    }

    fun checkResult(response: JSONObject) {
        if (!response.isNull("error") ||
            (response.has("base_resp") && response.optJSONObject("base_resp")?.opt("status_code")?.toString() != "0")) {
            throw MiniMaxProblem("MiniMax 请求失败，请检查密钥、模型权限和额度")
        }
    }

    private fun mediaLink(value: Any?): String {
        val link = value as? String ?: throw MiniMaxProblem("服务没有返回媒体链接")
        val uri = try { URI(link) } catch (_: Exception) { null }
        if (uri == null || !uri.scheme.equals("https", true) || uri.host.isNullOrBlank() || uri.rawUserInfo != null) {
            throw MiniMaxProblem("服务返回的媒体链接无效")
        }
        return link
    }

    private fun numericId(id: String?): String {
        if (id.isNullOrEmpty() || id.any { it !in '0'..'9' }) throw MiniMaxProblem("视频任务或文件编号无效")
        return id
    }

    private fun unsupported(): Nothing = throw MiniMaxProblem("请选择语音合成、图片生成或视频生成")
}
