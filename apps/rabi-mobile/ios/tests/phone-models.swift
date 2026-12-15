// macOS, from apps/rabi-mobile/ios:
// cat RabiLinkPhone/PhoneModels.swift tests/phone-models.swift | xcrun swift -
// Exercise the production codec without opening a network connection or modifying Keychain.
enum RelayPhoneConnection {
    static func makeSession() -> URLSession { fatalError("Unexpected network access") }
}

private func expectError(_ expected: PhoneModelError, _ body: () throws -> Void) {
    do {
        try body()
        fatalError("Expected validation to fail")
    } catch let issue as PhoneModelError {
        precondition(issue == expected)
    } catch { fatalError("Unexpected error type") }
}

private func checkPhoneModels() throws {
    let secret = "synthetic-test-value"
    let settings = ["name": "Fixture", "protocol": "chat", "model": "demo-v1",
                    "endpoint": "https://example.invalid/v1/chat/completions", "apiKey": secret]
    let item = try PhoneModelRecord(settings, previous: nil)
    precondition(item.service.fields["apiKey"] == nil)
    precondition(!item.service.fields.values.contains(secret))
    let saved = try JSONEncoder().encode(item)
    let restored = try JSONDecoder().decode(PhoneModelRecord.self, from: saved)
    precondition(restored.service == item.service && restored.apiKey == secret)
    var update = item.service.fields
    update["name"] = "Edited"
    let edited = try PhoneModelRecord(update, previous: item)
    precondition(edited.apiKey == secret && edited.service.id == item.service.id)
    expectError(.key) { _ = try PhoneModelRecord(update, previous: nil) }
    update["protocol"] = "responses"
    expectError(.key) { _ = try PhoneModelRecord(update, previous: item) }
    update["protocol"] = "chat"
    update["endpoint"] = "https://changed.invalid/v1/chat/completions"
    expectError(.key) { _ = try PhoneModelRecord(update, previous: item) }
    for bad in ["http://example.invalid/api", "https://user@example.invalid/api", "https://example.invalid",
                "https://example.invalid/api?key=x", "https://example.invalid/api#fragment"] {
        expectError(.endpoint) { _ = try PhoneModel.address(bad) }
    }
    for bad in ["{}", "[]", "two words", "bad\nvalue"] {
        update["apiKey"] = bad
        expectError(.key) { _ = try PhoneModelRecord(update, previous: nil) }
    }
    expectError(.prompt) { _ = try item.request(prompt: " ") }
    let responses = [
        "chat": #"{"choices":[{"message":{"content":"hello"}}]}"#,
        "responses": #"{"output":[{"content":[{"type":"output_text","text":"hello"}]}]}"#,
        "anthropic": #"{"content":[{"type":"text","text":"hello"}]}"#
    ]
    for (format, reply) in responses {
        var fields = settings
        fields["protocol"] = format
        let record = try PhoneModelRecord(fields, previous: nil)
        let request = try record.request(prompt: "hi")
        precondition(request.httpMethod == "POST" && !request.httpShouldHandleCookies)
        let bearer = request.value(forHTTPHeaderField: "Authorization")
        let key = request.value(forHTTPHeaderField: "x-api-key")
        if format == "anthropic" {
            precondition(bearer == nil && key == secret)
        } else {
            precondition(bearer == "Bearer " + secret && key == nil)
        }
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
        if format == "responses" {
            precondition(body["input"] as? String == "hi" && body["store"] as? Bool == false)
        } else {
            precondition((body["messages"] as? [[String: String]])?.first?["content"] == "hi")
        }
        let answer = try record.answer(Data(reply.utf8))
        precondition(answer == "hello")
        let echo = try record.answer(Data(reply.replacingOccurrences(of: "hello", with: secret).utf8))
        precondition(!echo.contains(secret))
        expectError(.response) { _ = try record.answer(Data("{}".utf8)) }
    }
}

try checkPhoneModels()
print("PASS phone model validation, persistence codec, request formats and response filtering")
