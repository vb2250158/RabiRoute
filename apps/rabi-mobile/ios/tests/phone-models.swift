// macOS, from apps/rabi-mobile/ios:
// cat RabiLinkPhone/PhoneModelProviders.swift RabiLinkPhone/PhoneModels.swift tests/phone-models.swift | xcrun swift -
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

private func checkCodexSession() throws {
    let selected = ["name": "My subscription", "model": "demo", "protocol": "codex", "category": "llm", "endpoint": ""]
    let account = "fixture-account"
    let access = "fixture-access"
    let session: [String: Any] = ["accessToken": access, "accountId": account, "expiresAt": 4_102_444_800_000,
                                  "refreshToken": "fixture-refresh", "emailAddress": "ignored@example.invalid"]
    func parse(_ fields: [String: Any]) throws -> PhoneCodexSession {
        try PhoneCodexSession(JSONSerialization.data(withJSONObject: fields))
    }
    func token(_ expiry: Int) -> String {
        let segment = Data("{\"exp\":\(expiry)}".utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
        return "header.\(segment).fixture"
    }
    let fields: [String: Any] = ["tokens": ["access_token": access, "account_id": account, "refresh_token": "fixture-refresh"]]
    let imported = try parse(fields)
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".json")
    try JSONSerialization.data(withJSONObject: fields).write(to: file, options: .withoutOverwriting)
    defer { try? FileManager.default.removeItem(at: file) }
    let picked = try PhoneCodexSession.read(file)
    precondition(picked.access == access && picked.account == account)
    try Data(repeating: 32, count: 1_048_577).write(to: file)
    expectError(.document) { _ = try PhoneCodexSession.read(file) }
    let service = try PhoneModelRecord(selected, previous: nil, imported: imported)
    precondition(service.service.format == .codex && service.service.kind == .llm && service.service.expiresAt == 0)
    let publicJSON = String(decoding: try JSONSerialization.data(withJSONObject: service.service.publicFields), as: UTF8.self)
    precondition(!publicJSON.contains(account) && !publicJSON.contains(access) && !publicJSON.contains("refresh"))
    let stored = String(decoding: try JSONEncoder().encode(service), as: UTF8.self)
    precondition(!stored.contains("refresh") && !stored.contains("ignored"))
    let legacy = try parse(["codex": session])
    let enabled = ["default": "A", "accounts": ["A": ["session": session], "B": ["enabled": false]]] as [String: Any]
    let current = try parse(["schemaVersion": 2, "providers": ["codex": enabled]])
    precondition(legacy.access == access && current.account == account && current.expiresAt == 4_102_444_800_000)
    let onlyEnabled = try parse(["codex": ["accounts": ["A": session, "B": ["enabled":false], "C":session],
                                           "disabled":["C"]]])
    precondition(onlyEnabled.account == account)
    let disabledSession = session.merging(["enabled": false]) { _, new in new }
    expectError(.document) { _ = try parse(["codex": ["accounts": ["A": ["session":disabledSession]]]]) }
    expectError(.document) { _ = try parse(["codex": ["session":disabledSession]]) }
    expectError(.document) { _ = try parse(["codex": ["enabled": 1, "session": session]]) }
    let noExpiry = try parse(["codex": ["accessToken":access, "accountId":account]])
    precondition(noExpiry.expiresAt == 0)
    let mismatch = Data(#"{"https://api.openai.com/auth":{"chatgpt_account_id":"another"}}"#.utf8).base64EncodedString()
        .replacingOccurrences(of: "=", with: "")
    expectError(.document) {
        _ = try parse(["tokens":["access_token":"header." + mismatch + ".fixture", "account_id":account]])
    }
    let jwt = try parse(["tokens": ["access_token": token(4_102_444_800), "account_id": account]])
    precondition(jwt.expiresAt == 4_102_444_800_000)
    expectError(.expired) { _ = try parse(["tokens": ["access_token": token(1), "account_id": account]]) }
    expectError(.document) { _ = try parse(["tokens": ["access_token": "raw\nvalue", "account_id": account]]) }
    expectError(.document) { _ = try parse(["tokens": ["access_token": access]]) }
    expectError(.document) { _ = try parse(["tokens": fields["tokens"]!, "codex": session]) }
    expectError(.document) { _ = try parse(["schemaVersion": 1, "providers": ["codex": enabled]]) }
    expectError(.document) { _ = try parse(["codex": ["accounts": ["A": session, "B": session]]]) }
    expectError(.document) { _ = try parse(["codex": enabled.merging(["disabled": ["A"]]) { _, rhs in rhs }]) }
    expectError(.document) { _ = try parse(["codex": enabled.merging(["default": "B"]) { _, rhs in rhs }]) }
    expectError(.document) { _ = try PhoneCodexSession(Data(repeating: 32, count: 1_048_577)) }
    var renamed = service.service.fields
    renamed["name"] = "Updated"
    let kept = try PhoneModelRecord(renamed, previous: service)
    precondition(kept.service.id == service.service.id && kept.apiKey == access)
    expectError(.codex) { _ = try PhoneModelRecord(renamed, previous: nil) }
    for (key, value) in ["apiKey": "other", "category": "video", "protocol": "chat", "endpoint": "https://example.invalid/api"] {
        var invalid = renamed
        invalid[key] = value
        expectError(.codex) { _ = try PhoneModelRecord(invalid, previous: service) }
    }
    let request = try kept.request(prompt: "hello")
    precondition(request.url?.absoluteString == "https://chatgpt.com/backend-api/codex/responses")
    precondition(request.value(forHTTPHeaderField: "ChatGPT-Account-ID") == account)
    precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + access)
    precondition(request.value(forHTTPHeaderField: "originator") == nil)
    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
    precondition(body["store"] as? Bool == false && body["stream"] as? Bool == true)
    precondition(kept.safeText(access + " " + account) == "•••• ••••")
    expectError(.discover) { _ = try kept.modelsRequest() }
    var stale = try JSONSerialization.jsonObject(with: JSONEncoder().encode(kept)) as! [String: Any]
    var savedService = stale["service"] as! [String: Any]
    savedService["expiresAt"] = 1
    stale["service"] = savedService
    let expired = try JSONDecoder().decode(PhoneModelRecord.self, from: JSONSerialization.data(withJSONObject: stale))
    expectError(.expired) { _ = try expired.request(prompt: "hello") }
    var stream = PhoneCodexStream()
    let delta = try stream.receive(#"data: {"type":"response.output_text.delta","delta":"partial"}"#)
    let marker = try stream.receive("data: [DONE]")
    precondition(delta == nil && marker == nil)
    let answer = try stream.receive(#"data: {"type":"response.completed","response":{"output":[{"content":[{"type":"output_text","text":"complete"}]}]}}"#)
    precondition(answer == "complete")
    expectError(.response) { _ = try stream.receive(#"data: {"type":"response.failed"}"#) }
    expectError(.response) { _ = try stream.receive(#"data: {"type":"response.completed","response":{"status":"incomplete"}}"#) }
}

private func checkMedia() throws {
    let hosts = ["https://api.minimax.cn/v1/", "https://api.minimax.io/v1/", "https://api.minimaxi.com/v1/"]
    let link = "https://example.invalid/fixture?expires=5"
    for host in hosts {
        for (category, path) in ["tts": "t2a_v2", "image": "image_generation", "video": "video_generation"] {
            var fields = ["apiKey": "fixture-key", "name": "Example", "model": "demo", "protocol": "minimax",
                          "category": category, "endpoint": host + path]
            let row = try PhoneModelRecord(fields, previous: nil)
            let request = try row.request(prompt: "hello")
            precondition(request.url?.absoluteString == host + path)
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
            var result: [String: Any] = ["base_resp": ["status_code": 0]]
            if category == "tts" {
                precondition(body["text"] as? String == "hello" && body["output_format"] as? String == "url")
                result["data"] = ["audio": link]
            } else if category == "image" {
                precondition(body["n"] as? Int == 1 && body["response_format"] as? String == "url")
                result["data"] = ["image_urls": [link]]
            } else {
                precondition(body["duration"] as? Int == 6 && body["resolution"] as? String == "768P")
                result["task_id"] = "123"
                let video = try PhoneMiniMax(row.service)
                let query = try video.query("123")
                precondition(query.absoluteString == host + "query/video_generation?task_id=123")
                let pending = try video.download(["status": "Processing"], taskID: "123")
                let download = try video.download(["status": "Success", "file_id": "456"], taskID: "123")
                precondition(pending == .pending && download == .file(URL(string: host + "files/retrieve?file_id=456")!))
                expectError(.video) { _ = try video.query("12&3") }
                expectError(.video) { _ = try video.download(["status": "Fail"], taskID: "123") }
            }
            let answer = try row.answer(JSONSerialization.data(withJSONObject: result))
            precondition(answer == (category == "video" ? "123" : link))
            expectError(.media) { _ = try row.answer(Data(#"{"base_resp":{"status_code":1}}"#.utf8)) }
            fields["endpoint"] = "https://example.invalid/" + path
            expectError(.endpoint) { _ = try PhoneModelRecord(fields, previous: nil) }
            fields["protocol"] = "custom"
            for kind in [category, "asr", "speaker"] {
                fields["category"] = kind
                let saved = try PhoneModelRecord(fields, previous: nil)
                expectError(.custom) { _ = try saved.request(prompt: "hello") }
            }
        }
    }
    for link in ["https://me@example.invalid/a", "http://example.invalid/other"] {
        expectError(.media) { _ = try PhoneMiniMax.link(link) }
    }
    let previous = Data(#"{"service":{"name":"Legacy","id":"42","model":"demo","endpoint":"https://example.invalid/chat","format":"chat"},"apiKey":"fixture-key"}"#.utf8)
    let row = try JSONDecoder().decode(PhoneModelRecord.self, from: previous)
    precondition(row.service.kind == .llm)
}

private func checkService() throws {
    let key = "synthetic-service-key"
    let host = "https://api.minimax.io"
    let setup = ["apiKey": key, "protocol": "chat", "name": "Service", "category": "llm",
                 "endpoint": host + "/v1/chat/completions", "model": ""]
    let empty = try PhoneModelRecord(setup, previous: nil, models: [])
    expectError(.fields) { _ = try empty.selecting(model: nil, category: nil) }
    let request = try empty.modelsRequest()
    precondition(request.url?.absoluteString == host + "/v1/models" && request.httpMethod == "GET")
    precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + key)
    let discovery: [Any] = [["id":" allowed "], ["id":"allowed"], ["id":key], ["id":"\n"], ["id":1], false]
    let found = try empty.discovered(JSONSerialization.data(withJSONObject: ["data":discovery]))
    precondition(found == ["allowed"])
    let many = (0..<300).map { ["id":"m\($0)"] }
    let capped = try empty.discovered(JSONSerialization.data(withJSONObject: ["data":many]))
    precondition(capped.count == 256)
    var anthropic = setup
    anthropic["protocol"] = "anthropic"
    anthropic["endpoint"] = "https://example.invalid/prefix/v1/messages"
    let probe = try PhoneModelRecord(anthropic, previous: nil, models: []).modelsRequest()
    precondition(probe.url?.absoluteString == "https://example.invalid/prefix/v1/models")
    precondition(probe.value(forHTTPHeaderField: "x-api-key") == key)
    anthropic["endpoint"] = "https://example.invalid/v1/messages/extra"
    expectError(.discover) { _ = try PhoneModelRecord(anthropic, previous: nil, models: []).modelsRequest() }
    let rows = [
        ["category":"image", "model":"MiniMax-H3-Image-Highspeed", "extra":"ignored"],
        ["category":"llm", "model":"MiniMax-M4"], ["category":"tts", "model":"speech-demo"],
        ["category":"video", "model":"MiniMax-H3"], ["category":"music", "model":"Music"],
    ]
    let options = try PhoneModel.Offering.parse(rows)
    var updated = setup
    updated["model"] = rows.first!["model"]
    updated["apiKey"] = ""
    let record = try PhoneModelRecord(updated, previous: empty, models: options)
    let exposed = record.service.publicFields["models"] as! [[String: String]]
    precondition(exposed.count == rows.count && exposed[0].count == 2 && exposed[0]["category"] == "image")
    let reloaded = try JSONDecoder().decode(PhoneModelRecord.self, from: JSONEncoder().encode(record))
    let image = try reloaded.selecting(model: nil, category: nil)
    let imageRequest = try image.request(prompt: "scene")
    precondition(imageRequest.url?.absoluteString == host + "/v1/images/generations")
    let imageURL = try image.answer(Data(#"{"data":[{"url":"https://example.invalid/image"}]}"#.utf8))
    precondition(imageURL == "https://example.invalid/image")
    let chat = try record.selecting(model: "MiniMax-M4", category: "llm")
    precondition(chat.service.endpoint == setup["endpoint"])
    let tts = try record.selecting(model: "speech-demo", category: "tts")
    precondition(tts.service.endpoint == host + "/v1/t2a_v2")
    let h3 = try record.selecting(model: "MiniMax-H3", category: "video")
    let video = try PhoneMiniMax(h3.service)
    let body = try JSONSerialization.jsonObject(with: h3.request(prompt: "scene").httpBody!) as! [String: Any]
    precondition(h3.service.endpoint == host + "/v2/video_generation")
    precondition(body["duration"] as? Int == 5 && body["generate_audio"] as? Bool == true)
    let task = try h3.answer(Data(#"{"task_id":"task-123_456"}"#.utf8))
    let query = try video.query(task)
    precondition(query.absoluteString == host + "/v2/query/video_generation/task-123_456")
    let ready = try video.download(["task": ["status":"succeeded", "content":["url":"https://example.invalid/video"]]], taskID: task)
    precondition(ready == .ready("https://example.invalid/video"))
    expectError(.video) { _ = try video.query("../not-safe") }
    expectError(.video) { _ = try video.download(["task": ["status":"cancelled"]], taskID: task) }
    expectError(.fields) { _ = try record.selecting(model: "different", category: "llm") }
    expectError(.fields) { _ = try record.selecting(model: "MiniMax-H3", category: "llm") }
    expectError(.custom) { _ = try record.selecting(model: "Music", category: "music") }
    expectError(.fields) { _ = try PhoneModel.Offering.parse([["model":"bad", "category":"other"]]) }
    expectError(.fields) { _ = try PhoneModel.Offering.parse(Array(repeating: rows[0], count: 257)) }
    expectError(.key) {
        _ = try PhoneModelRecord(updated, previous: record, models: options! + [.init(model:key, category:.llm)])
    }
    updated["apiKey"] = key
    updated["endpoint"] = "https://api.minimaxi.com/v1/chat/completions/"
    let legacy = try PhoneModelRecord(updated, previous: nil, models: options)
    let regional = try legacy.selecting(model: "MiniMax-H3", category: "video")
    let catalog = try legacy.modelsRequest()
    precondition(legacy.service.endpoint == updated["endpoint"])
    precondition(regional.service.endpoint == "https://api.minimaxi.com/v2/video_generation")
    precondition(catalog.url?.absoluteString == "https://api.minimaxi.com/v1/models")
    let single = ["name": "Single", "apiKey": key, "protocol": "minimax", "category": "video",
                  "model": "MiniMax-H3", "endpoint": "https://api.minimaxi.com/v2/video_generation"]
    expectError(.fields) { _ = try PhoneModelRecord(single, previous: nil) }
    updated["endpoint"] = "https://example.invalid/v1/chat/completions"
    let unrelated = try PhoneModelRecord(updated, previous: nil, models: options)
    expectError(.custom) { _ = try unrelated.selecting(model: "speech-demo", category: "tts") }
}

try checkPhoneModels()
try checkCodexSession()
try checkMedia()
try checkService()
print("PASS phone model codec, Codex import and streams, discovery, category routing, MiniMax media and H3")
