package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneMiniMaxTest {
    private val roots = listOf("https://api.minimax.cn/v1/", "https://api.minimax.io/v1/")
    private val endpoint = roots.first() + "video_generation"
    private val link = "https://cdn.invalid/result?expires=123&signature=abc%2Bxyz"
    private val task = "123456789012345678901"
    private val marker = "private-fixture"

    private fun response(code: Int = 0) = JSONObject()
        .put("base_resp", JSONObject().put("status_code", code).put("status_msg", marker))

    private fun rejected(action: () -> Unit) {
        val problem = assertThrows(MiniMaxProblem::class.java) { action() }
        assertFalse(problem.message.orEmpty().contains(marker))
        assertNull(problem.cause)
    }

    @Test fun exactCategoryAndRegionalEndpointOnly() {
        for (root in roots) {
            PhoneMiniMax.validate("tts", root + "t2a_v2")
            PhoneMiniMax.validate("image", root + "image_generation")
            PhoneMiniMax.validate("video", root + "video_generation")
            rejected { PhoneMiniMax.validate("llm", root + "chat/completions") }
            rejected { PhoneMiniMax.validate("tts", root + "image_generation") }
        }
        for (url in listOf(endpoint + "/", endpoint + "?key=$marker", endpoint + "#x",
            endpoint.replace("https:", "http:"), endpoint.replace(".cn", ".cn.invalid"),
            endpoint.replace("api.", "$marker@api."), roots.first() + "t2a_v2")) {
            rejected { PhoneMiniMax.videoStatus(url, task) { throw AssertionError("unexpected request") } }
        }
    }

    @Test fun oneOfficialChatConnectionDerivesOnlySameRegionEndpoints() {
        for (root in roots) {
            val chat = root + "chat/completions"
            assertEquals(root + "t2a_v2", PhoneMiniMax.mediaEndpoint(chat, "tts"))
            assertEquals(root + "image_generation", PhoneMiniMax.mediaEndpoint(chat, "image", "image-01"))
            assertEquals(root + "video_generation", PhoneMiniMax.mediaEndpoint(chat, "video", "MiniMax-Hailuo-2.3"))
            rejected { PhoneMiniMax.mediaEndpoint(chat, "llm") }
            rejected { PhoneMiniMax.mediaEndpoint(chat, "video", "MiniMax-H3-Image") }
            assertEquals(root + "images/generations", PhoneMiniMax.mediaEndpoint(chat + "/", "image", "MiniMax-H3-Image"))
            for (bad in listOf(chat + "/path", chat + "?x", chat + "#x", root + "responses",
                chat.replace("https://", "https://$marker@"), chat.replace("/v1/", ".invalid/v1/"))) {
                rejected { PhoneMiniMax.mediaEndpoint(bad, "image", "MiniMax-H3-Image") }
            }
        }
    }

    @Test fun h3ImagesUseTheirOwnResponseArrayAndNeverAcceptFailedResults() {
        for (model in listOf("MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed")) {
            for (root in roots) assertEquals(root + "images/generations",
                PhoneMiniMax.mediaEndpoint(root + "chat/completions", "image", model))
            val body = PhoneMiniMax.body("image", model, "银河")
            assertEquals("url", body.getString("response_format"))
            assertEquals("银河", body.getString("prompt"))
            assertEquals(1, body.getInt("n"))
            val data = JSONArray().put(JSONObject().put("url", link))
            assertEquals(link, PhoneMiniMax.read("image", JSONObject().put("data", data), model))
            rejected { PhoneMiniMax.read("image", response(1001).put("data", data), model) }
            rejected { PhoneMiniMax.read("image", JSONObject().put("data", data).put("error", marker), model) }
        }
    }

    @Test fun h3TextVideoUsesV2AndReturnsTheTaskMediaWithoutAFileLookup() {
        val id = "task-01_example"
        for (model in listOf("MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max")) {
            val body = PhoneMiniMax.body("video", model, "海面")
            assertFalse(body.has("prompt"))
            val text = body.getJSONArray("content").getJSONObject(0)
            assertEquals("text", text.getString("type"))
            assertEquals("海面", text.getString("text"))
            assertEquals("16:9", body.getString("ratio"))
            assertEquals("768P", body.getString("resolution"))
            assertEquals(5, body.getInt("duration"))
            assertTrue(body.getBoolean("generate_audio"))
            assertEquals(id, PhoneMiniMax.read("video", JSONObject().put("task_id", id), model))
            for (root in roots) {
                val api = root.removeSuffix("v1/") + "v2/"
                val create = PhoneMiniMax.mediaEndpoint(root + "chat/completions", "video", model)
                assertEquals(api + "video_generation", create)
                val requests = mutableListOf<String>()
                val result = PhoneMiniMax.h3Status(create, id) {
                    requests.add(it)
                    JSONObject().put("task", JSONObject().put("id", id).put("status", "succeeded")
                        .put("content", JSONObject().put("url", link)))
                }
                assertEquals(link, result)
                assertEquals(listOf(api + "query/video_generation/" + id), requests)
            }
        }
    }

    @Test fun h3RejectsPathInjectionMismatchesAndServiceErrors() {
        val create = "https://api.minimax.cn/v2/video_generation"
        for (id in listOf("", "../", "%2F", "x/y", "#x", "?x", "task\n")) {
            rejected { PhoneMiniMax.h3Status(create, id) { throw AssertionError("unexpected request") } }
            rejected { PhoneMiniMax.read("video", JSONObject().put("task_id", id), "MiniMax-H3") }
        }
        for (bad in listOf(endpoint, create + "?x", create.replace(".cn", ".cn.invalid"))) {
            rejected { PhoneMiniMax.h3Status(bad, task) { throw AssertionError("unexpected request") } }
        }
        fun state(status: String, id: String = task) =
            JSONObject().put("task", JSONObject().put("id", id).put("status", status))
        for (status in listOf("queued", "running")) {
            assertEquals("生成中，请稍后再查", PhoneMiniMax.h3Status(create, task) { state(status) })
        }
        for (status in listOf("failed", "cancelled", marker, "succeeded")) {
            rejected { PhoneMiniMax.h3Status(create, task) { state(status) } }
        }
        rejected { PhoneMiniMax.h3Status(create, task) { state("running", "wrong") } }
        rejected { PhoneMiniMax.h3Status(create, task) { state("running").put("error", marker) } }
    }

    @Test fun voiceAndImageRequestSingleSignedLinks() {
        val tts = PhoneMiniMax.body("tts", "speech-02-hd", "朗读一段话")
        assertEquals("speech-02-hd", tts.getString("model"))
        assertEquals("朗读一段话", tts.getString("text"))
        assertEquals("url", tts.getString("output_format"))
        assertFalse(tts.getBoolean("stream"))
        assertEquals("male-qn-qingse", tts.getJSONObject("voice_setting").getString("voice_id"))
        assertEquals(link, PhoneMiniMax.read("tts", response().put("data", JSONObject().put("audio", link))))

        val image = PhoneMiniMax.body("image", "image-01", "树上的猫")
        assertEquals("image-01", image.getString("model"))
        assertEquals("树上的猫", image.getString("prompt"))
        assertEquals("url", image.getString("response_format"))
        assertEquals(1, image.getInt("n"))
        val data = JSONObject().put("image_urls", JSONArray().put(link))
        assertEquals(link, PhoneMiniMax.read("image", response().put("data", data)))
        rejected { PhoneMiniMax.read("image", response(1001).put("data", data)) }
        rejected { PhoneMiniMax.read("image", response().put("data", JSONObject())) }
        rejected { PhoneMiniMax.body("other", "model", "text") }
    }

    @Test fun invalidOrInsecureMediaNeverBecomeDisplayLinks() {
        for (url in listOf("http://cdn.invalid/audio", "https://$marker@cdn.invalid/audio",
            "javascript:alert(1)", "https:///path", "https://bad host", "deadbeef", "")) {
            rejected { PhoneMiniMax.read("tts", response().put("data", JSONObject().put("audio", url))) }
            rejected { PhoneMiniMax.read("image", response().put("data", JSONObject().put("image_urls", JSONArray().put(url)))) }
        }
        rejected { PhoneMiniMax.read("tts", response().put("data", JSONObject.NULL)) }
    }

    @Test fun videoCreationAndExplicitStatusCheckUseOriginalRegionAndExactIds() {
        val video = PhoneMiniMax.body("video", "MiniMax-Hailuo-2.3", "落叶")
        assertEquals("MiniMax-Hailuo-2.3", video.getString("model"))
        assertEquals("落叶", video.getString("prompt"))
        assertEquals(6, video.getInt("duration"))
        assertEquals("768P", video.getString("resolution"))
        assertEquals(task, PhoneMiniMax.read("video", response().put("task_id", task)))
        for (root in roots) {
            val requests = mutableListOf<String>()
            val output = PhoneMiniMax.videoStatus(root + "video_generation", task) {
                requests.add(it)
                if (requests.size == 1) response().put("task_id", task).put("status", "Success").put("file_id", "789")
                else response().put("file", JSONObject().put("file_id", 789).put("download_url", link))
            }
            assertEquals(link, output)
            assertEquals(listOf(root + "query/video_generation?task_id=$task", root + "files/retrieve?file_id=789"), requests)
        }
    }

    @Test fun pendingVideoDoesNotDownloadOrPollAgain() {
        for (state in listOf("Preparing", "Queueing", "Processing")) {
            var calls = 0
            val result = PhoneMiniMax.videoStatus(endpoint, task) {
                calls++
                response().put("status", state)
            }
            assertEquals("生成中，请稍后再查", result)
            assertEquals(1, calls)
        }
    }

    @Test fun videoFailuresDoNotExposeServiceErrorsOrAllowQueryInjection() {
        var calls = 0
        for (bad in listOf("", "1&other=2", "x", "-1", "1\n", "２")) {
            rejected { PhoneMiniMax.read("video", response().put("task_id", bad)) }
            rejected { PhoneMiniMax.videoStatus(endpoint, bad) { calls++; response() } }
        }
        assertEquals(0, calls)
        rejected { PhoneMiniMax.read("video", response().put("task_id", 42)) }
        rejected { PhoneMiniMax.videoStatus(endpoint, task) { throw IllegalArgumentException(marker) } }
        for (value in listOf(
            response().put("status", "Fail"), response().put("status", marker),
            response().put("status", "Processing").put("task_id", "2"),
            response().put("status", "Success").put("file_id", "1&other=2"),
            response(1002).put("status", "Success").put("file_id", "1")
        )) {
            calls = 0
            rejected { PhoneMiniMax.videoStatus(endpoint, task) { calls++; value } }
            assertEquals(1, calls)
        }
        rejected {
            PhoneMiniMax.videoStatus(endpoint, task) {
                if (it.contains("task_id")) response().put("status", "Success").put("file_id", "1")
                else response(1001).put("file", JSONObject().put("download_url", link))
            }
        }
    }
}
