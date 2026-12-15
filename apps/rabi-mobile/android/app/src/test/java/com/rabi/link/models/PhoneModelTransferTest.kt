package com.rabi.link.models

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.security.KeyFactory
import java.security.SecureRandom
import java.security.interfaces.RSAPublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

class PhoneModelTransferTest {
    private val secret = "synthetic-fixture"
    private fun selection() = JSONObject().put("id", "service-1").put("provider", "compatible")
        .put("name", "中文名称").put("model", "test-model")
    private fun service(path: String = "chat/completions") = selection().apply {
        remove("id")
        put("kind", "llm").put("endpoint", "https://fixture.invalid/v1/$path").put("apiKey", secret)
    }

    private fun seal(request: JSONObject, row: JSONObject, bits: Int = 256): JSONObject {
        val decoder = Base64.getDecoder()
        val encoder = Base64.getEncoder()
        val spec = X509EncodedKeySpec(decoder.decode(request.getString("publicKey")))
        val publicKey = KeyFactory.getInstance("RSA").generatePublic(spec) as RSAPublicKey
        assertTrue(publicKey.modulus.bitLength() >= 2048)
        val aes = KeyGenerator.getInstance("AES").apply { init(bits) }.generateKey()
        val wrap = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")
        wrap.init(Cipher.ENCRYPT_MODE, publicKey, OAEPParameterSpec(
            "SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT
        ))
        val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, aes, GCMParameterSpec(128, iv))
        cipher.updateAAD((request.getString("id") + "\n" + request.getString("nonce")).toByteArray())
        return JSONObject().put("wrappedKey", encoder.encodeToString(wrap.doFinal(aes.encoded)))
            .put("iv", encoder.encodeToString(iv))
            .put("ciphertext", encoder.encodeToString(cipher.doFinal(row.toString().toByteArray())))
    }

    private fun rejected(action: () -> Unit) {
        val problem = assertThrows(IllegalArgumentException::class.java) { action() }
        assertFalse(problem.message.orEmpty().contains(secret))
        assertNull(problem.cause)
    }

    @Test fun requestsAreEphemeralAndOnlyDecryptTheChosenModelOnce() {
        val nonces = mutableSetOf<String>()
        val keys = mutableSetOf<String>()
        for ((path, protocol) in mapOf("messages/" to "anthropic", "responses" to "responses", "chat/completions" to "chat")) {
            val selected = selection()
            val transfer = PhoneModelTransfer(selected)
            val request = transfer.request()
            assertEquals(3, request.length())
            assertEquals("service-1", request.getString("id"))
            assertEquals(16, Base64.getDecoder().decode(request.getString("nonce")).size)
            assertTrue(nonces.add(request.getString("nonce")))
            assertTrue(keys.add(request.getString("publicKey")))
            rejected { transfer.request() }
            selected.put("model", "changed-after-selection")
            val data = seal(request, service(path))
            val result = transfer.decrypt(data)
            assertEquals(5, result.length())
            assertFalse(result.has("id"))
            assertEquals("中文名称", result.getString("name"))
            assertEquals("test-model", result.getString("model"))
            assertEquals("https://fixture.invalid/v1/$path", result.getString("endpoint"))
            assertEquals(protocol, result.getString("protocol"))
            assertEquals(secret, result.getString("apiKey"))
            rejected { transfer.decrypt(data) }
        }
    }

    @Test fun rejectsChangedAadCorruptionAndWeakKeysWithoutRetry() {
        for (field in listOf("id", "nonce", "tag", "size")) {
            val transfer = PhoneModelTransfer(selection())
            val request = transfer.request()
            val valid = seal(request, service())
            val altered = when (field) {
                "size" -> seal(request, service(), 128)
                "tag" -> {
                    val bytes = Base64.getDecoder().decode(valid.getString("ciphertext"))
                    bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
                    JSONObject(valid.toString()).put("ciphertext", Base64.getEncoder().encodeToString(bytes))
                }
                else -> seal(request.put(field, "other"), service())
            }
            rejected { transfer.decrypt(altered) }
            rejected { transfer.decrypt(valid) }
        }
    }

    @Test fun rejectsWrongCatalogFieldsAndMixedLoginData() {
        rejected { PhoneModelTransfer(selection().put("id", "")) }
        for (row in listOf(
            service().put("name", "another"), service().put("provider", "other"),
            service().put("model", "other"), service().put("kind", "tts"),
            service().put("refresh_token", secret), service().put("apiKey", """{"access_token":"$secret"}"""),
            service().put("apiKey", "")
        )) {
            val transfer = PhoneModelTransfer(selection())
            val data = seal(transfer.request(), row)
            rejected { transfer.decrypt(data) }
        }
    }
}
