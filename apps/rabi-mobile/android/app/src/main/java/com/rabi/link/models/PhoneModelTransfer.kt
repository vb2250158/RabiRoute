package com.rabi.link.models

import org.json.JSONObject
import java.net.URI
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.spec.MGF1ParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

/** A single native import. Its decrypted result goes directly to PhoneModelStore.save. */
internal class PhoneModelTransfer(selected: JSONObject) {
    private val id = selected.field("id")
    private val name = selected.field("name")
    private val model = selected.field("model")
    private val provider = selected.field("provider")
    private var nonce: String? = null
    private var privateKey: PrivateKey? = null

    @Synchronized fun request(): JSONObject {
        require(nonce == null) { "本次导入请求已生成，请重新选择模型" }
        try {
            val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
            val encoder = Base64.getEncoder()
            nonce = encoder.encodeToString(ByteArray(16).also { SecureRandom().nextBytes(it) })
            privateKey = pair.private
            return JSONObject().put("id", id).put("publicKey", encoder.encodeToString(pair.public.encoded)).put("nonce", nonce)
        } catch (_: Exception) {
            throw IllegalArgumentException("无法为本次导入生成加密密钥")
        }
    }

    @Synchronized fun decrypt(data: JSONObject): JSONObject {
        val key = privateKey ?: throw IllegalArgumentException("导入请求已失效，请重新选择模型")
        privateKey = null
        try {
            val decoder = Base64.getDecoder()
            val unwrap = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")
            unwrap.init(Cipher.DECRYPT_MODE, key, OAEPParameterSpec(
                "SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT
            ))
            val aes = unwrap.doFinal(decoder.decode(data.field("wrappedKey")))
            val plain = try {
                val iv = decoder.decode(data.field("iv"))
                require(aes.size == 32 && iv.size == 12)
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(aes, "AES"), GCMParameterSpec(128, iv))
                cipher.updateAAD("$id\n$nonce".toByteArray())
                cipher.doFinal(decoder.decode(data.field("ciphertext")))
            } finally {
                aes.fill(0)
            }
            return try {
                toLocalModel(JSONObject(String(plain, Charsets.UTF_8)))
            } finally {
                plain.fill(0)
            }
        } catch (_: Exception) {
            throw IllegalArgumentException("导入数据与所选 API 模型不符或无法解密，请刷新列表后重试")
        }
    }

    private fun toLocalModel(row: JSONObject): JSONObject {
        // Accept only the six API fields, never a subscription or a login cache.
        require(row.length() == 6 && row.field("kind") == "llm" && row.field("provider") == provider &&
            row.field("name") == name && row.field("model") == model)
        val endpoint = row.field("endpoint")
        val apiKey = row.field("apiKey").trim()
        require(!apiKey.startsWith('{') && !apiKey.startsWith('['))
        val protocol = when (URI(endpoint).path.trimEnd('/').substringAfterLast('/').lowercase()) {
            "messages" -> "anthropic"
            "responses" -> "responses"
            else -> "chat"
        }
        return JSONObject().put("name", name).put("model", model).put("protocol", protocol)
            .put("endpoint", endpoint).put("apiKey", apiKey)
    }

    private fun JSONObject.field(key: String): String = (opt(key) as? String)
        ?.takeIf { it.isNotBlank() && !it.contains('\n') && !it.contains('\r') }
        ?: throw IllegalArgumentException("模型信息不完整，请刷新列表")
}
