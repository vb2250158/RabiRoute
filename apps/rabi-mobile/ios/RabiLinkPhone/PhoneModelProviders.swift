import Foundation
import CoreFoundation

// A one-time credential snapshot. Never retain the source document or refresh tokens.
struct PhoneCodexSession {
    static let endpoint = "https://chatgpt.com/backend-api/codex/responses"
    static let maxFileSize = 1_048_576
    let access: String
    let account: String
    let expiresAt: Int64

    static func read(_ url: URL) throws -> Self {
        guard url.isFileURL else { throw PhoneModelError.document }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let info = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard info.isRegularFile == true, (info.fileSize ?? 0) <= maxFileSize else { throw PhoneModelError.document }
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            var data = Data()
            while let chunk = try file.read(upToCount: maxFileSize + 1 - data.count), !chunk.isEmpty {
                data.append(chunk)
                guard data.count <= maxFileSize else { throw PhoneModelError.document }
            }
            return try Self(data)
        } catch let issue as PhoneModelError { throw issue }
        catch { throw PhoneModelError.document }
    }

    init(_ data: Data) throws {
        guard data.count <= Self.maxFileSize,
              let doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw PhoneModelError.document }
        let token: Any?
        let id: Any?
        var expiry: Int64?
        if let tokens = doc["tokens"] as? [String: Any] {
            guard doc["codex"] == nil, doc["providers"] == nil, doc["schemaVersion"] == nil else {
                throw PhoneModelError.document
            }
            token = tokens["access_token"]
            id = tokens["account_id"]
        } else {
            guard doc["tokens"] == nil else { throw PhoneModelError.document }
            let slot = try Self.accountSlot(doc)
            token = slot["accessToken"]
            id = slot["accountId"]
            if let expiresAt = slot["expiresAt"] { expiry = try Self.timestamp(expiresAt) }
        }
        guard let token = token as? String, let id = id as? String,
              token.range(of: #"\A[A-Za-z0-9._~+/-]+=*\z"#, options: .regularExpression) != nil,
              id.range(of: #"\A[A-Za-z0-9][A-Za-z0-9._:-]{0,255}\z"#, options: .regularExpression) != nil
        else { throw PhoneModelError.document }
        let segments = token.split(separator: ".", omittingEmptySubsequences: false)
        if segments.count == 3 {
            var encoded = segments[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            encoded += String(repeating: "=", count: (4 - encoded.count % 4) % 4)
            guard segments.allSatisfy({ !$0.isEmpty }), let bytes = Data(base64Encoded: encoded),
                  let claims = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw PhoneModelError.document }
            // Unverified claims can reject mismatched accounts or shorten validity, never grant access.
            let auth = claims["https://api.openai.com/auth"] as? [String: Any]
            if let claimed = auth?["chatgpt_account_id"], claimed as? String != id { throw PhoneModelError.document }
            if let exp = claims["exp"] {
                let seconds = try Self.timestamp(exp)
                guard seconds <= Int64.max / 1_000 else { throw PhoneModelError.document }
                expiry = min(expiry ?? Int64.max, seconds * 1_000)
            }
        }
        if let expiry, expiry <= Self.now { throw PhoneModelError.expired }
        access = token
        account = id
        expiresAt = expiry ?? 0
    }

    static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1_000) }

    private static func timestamp(_ value: Any?) throws -> Int64 {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let result = Int64(exactly: number.doubleValue), result > 0 else { throw PhoneModelError.document }
        return result
    }

    private static func accountSlot(_ doc: [String: Any]) throws -> [String: Any] {
        func enabled(_ row: [String: Any]) throws -> Bool {
            guard let value = row["enabled"] else { return true }
            guard let flag = value as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID()
            else { throw PhoneModelError.document }
            return flag.boolValue
        }
        let source: [String: Any]
        if doc["schemaVersion"] != nil {
            guard try timestamp(doc["schemaVersion"]) == 2, doc["codex"] == nil,
                  let providers = doc["providers"] as? [String: Any] else { throw PhoneModelError.document }
            source = providers
        } else {
            guard doc["providers"] == nil else { throw PhoneModelError.document }
            source = doc
        }
        guard let bucket = source["codex"] as? [String: Any] else { throw PhoneModelError.document }
        let disabled = bucket["disabled"] ?? [String]()
        guard let names = disabled as? [String], try enabled(bucket) else { throw PhoneModelError.document }
        let excluded = Set(names)
        let slot: [String: Any]
        if let raw = bucket["accounts"] {
            guard let entries = raw as? [String: Any], bucket["session"] == nil, bucket["accessToken"] == nil else {
                throw PhoneModelError.document
            }
            let key: String
            if let preferred = bucket["default"] {
                guard let value = preferred as? String else { throw PhoneModelError.document }
                key = value
            } else {
                let choices = try entries.keys.filter { name in
                    if excluded.contains(name) { return false }
                    guard let row = entries[name] as? [String: Any] else { throw PhoneModelError.document }
                    return try enabled(row)
                }
                guard choices.count == 1, let only = choices.first else { throw PhoneModelError.document }
                key = only
            }
            guard !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !excluded.contains(key),
                  let record = entries[key] as? [String: Any], try enabled(record) else {
                throw PhoneModelError.document
            }
            slot = record
        } else {
            guard !excluded.contains("legacy") else { throw PhoneModelError.document }
            slot = bucket
        }
        if let session = slot["session"] {
            guard let fields = session as? [String: Any], slot["accessToken"] == nil, try enabled(fields)
            else { throw PhoneModelError.document }
            return fields
        }
        return slot
    }
}

struct PhoneCodexStream {
    private var bytes = 0
    private var deltas = ""

    // A delta or [DONE] alone does not prove successful completion.
    mutating func receive(_ line: String) throws -> String? {
        bytes += line.utf8.count + 1
        guard bytes <= 2_000_000 else { throw PhoneModelError.response }
        guard line.hasPrefix("data:") else { return nil }
        let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
        guard !data.isEmpty, data != "[DONE]" else { return nil }
        guard let event = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any],
              let type = event["type"] as? String else { throw PhoneModelError.response }
        switch type {
        case "response.output_text.delta":
            if let delta = event["delta"] as? String { deltas += delta }
        case "response.failed", "response.incomplete", "error":
            throw PhoneModelError.response
        case "response.completed":
            let response = event["response"] as? [String: Any] ?? [:]
            guard (response["status"] as? String ?? "completed") == "completed",
                  response["error"] == nil || response["error"] is NSNull else { throw PhoneModelError.response }
            let final = Self.output(response)
            let text = final.isEmpty ? deltas : final
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneModelError.response }
            return text
        default: break
        }
        return nil
    }

    static func output(_ response: [String: Any]) -> String {
        if let text = response["output_text"] as? String, !text.isEmpty { return text }
        let output = response["output"] as? [[String: Any]] ?? []
        return output.flatMap { $0["content"] as? [[String: Any]] ?? [] }
            .compactMap { $0["type"] as? String == "output_text" ? $0["text"] as? String : nil }.joined(separator: "\n")
    }
}

struct PhoneMiniMax {
    let root: String
    let category: PhoneModel.Category
    let h3: Bool
    private static let roots = ["https://api.minimax.cn", "https://api.minimax.io", "https://api.minimaxi.com"]

    static func chatRoot(_ service: PhoneModel) -> String? {
        guard service.format == .chat, service.kind == .llm else { return nil }
        return roots.first { origin in
            let chat = origin + "/v1/chat/completions"
            return service.endpoint == chat || service.endpoint == chat + "/"
        }
    }

    private static func path(for choice: PhoneModel.Offering) throws -> String {
        switch choice.category {
        case .tts: return "/v1/t2a_v2"
        case .image:
            return ["MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed"].contains(choice.model)
                ? "/v1/images/generations" : "/v1/image_generation"
        case .video:
            return ["MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max"].contains(choice.model)
                ? "/v2/video_generation" : "/v1/video_generation"
        default: throw PhoneModelError.custom
        }
    }

    static func mediaEndpoint(for choice: PhoneModel.Offering, on service: PhoneModel) throws -> String {
        guard let root = chatRoot(service) else {
            throw PhoneModelError.custom
        }
        return try root + path(for: choice)
    }

    init(_ service: PhoneModel) throws {
        let path = try Self.path(for: .init(model: service.model, category: service.kind))
        guard service.format == .minimax,
              let match = Self.roots.first(where: {
                  service.endpoint == $0 + path
              }) else { throw PhoneModelError.endpoint }
        root = match
        category = service.kind
        h3 = path == "/v2/video_generation" || path == "/v1/images/generations"
    }

    func payload(model: String, prompt: String) throws -> [String: Any] {
        switch category {
        case .tts: return ["model": model, "text": prompt, "stream": false,
                           "voice_setting": ["voice_id": "male-qn-qingse"], "output_format": "url"]
        case .image: return ["model": model, "prompt": prompt, "response_format": "url", "n": 1]
        case .video:
            if h3 {
                return ["model": model, "content": [["type": "text", "text": prompt]],
                        "duration": 5, "resolution": "768P", "ratio": "16:9", "generate_audio": true]
            }
            return ["model": model, "prompt": prompt, "duration": 6, "resolution": "768P"]
        default: throw PhoneModelError.fields
        }
    }

    static func verify(_ object: [String: Any]) throws {
        if let base = object["base_resp"] {
            guard let code = (base as? [String: Any])?["status_code"] as? NSNumber,
                  CFGetTypeID(code) != CFBooleanGetTypeID(), code.doubleValue == 0 else { throw PhoneModelError.media }
        }
    }

    private func identifier(_ value: Any?) throws -> String {
        guard let id = value as? String, (1...256).contains(id.utf8.count), id.utf8.allSatisfy({
            (48...57).contains($0) || (h3 && ((65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95))
        }) else {
            throw PhoneModelError.video
        }
        return id
    }

    static func link(_ value: Any?) throws -> String {
        guard let link = value as? String, !link.contains("\\"),
              link.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil,
              let url = URLComponents(string: link), url.scheme?.lowercased() == "https",
              url.host?.isEmpty == false, url.user == nil, url.password == nil, url.url != nil else {
            throw PhoneModelError.media
        }
        return link
    }

    func result(_ response: [String: Any]) throws -> String {
        try Self.verify(response)
        let data = response["data"] as? [String: Any]
        switch category {
        case .tts: return try Self.link(data?["audio"])
        case .image:
            if h3 { return try Self.link((response["data"] as? [[String: Any]])?.first?["url"]) }
            return try Self.link((data?["image_urls"] as? [String])?.first)
        case .video: return try identifier(response["task_id"])
        default: throw PhoneModelError.fields
        }
    }

    func query(_ taskID: String) throws -> URL {
        let path = h3 ? "/v2/query/video_generation/" : "/v1/query/video_generation?task_id="
        guard category == .video, let url = URL(string: root + path + (try identifier(taskID))) else {
            throw PhoneModelError.video
        }
        return url
    }

    enum VideoResult: Equatable { case pending, ready(String), file(URL) }

    func download(_ response: [String: Any], taskID: String) throws -> VideoResult {
        try Self.verify(response)
        if let id = response["task_id"], try identifier(id) != taskID { throw PhoneModelError.video }
        if h3 {
            guard let task = response["task"] as? [String: Any] else { throw PhoneModelError.video }
            if let id = task["task_id"], try identifier(id) != taskID { throw PhoneModelError.video }
            switch task["status"] as? String {
            case "queued", "running": return .pending
            case "succeeded": return .ready(try Self.link((task["content"] as? [String: Any])?["url"]))
            default: throw PhoneModelError.video
            }
        }
        switch response["status"] as? String {
        case "Preparing", "Queueing", "Processing": return .pending
        case "Success":
            let id = try identifier(response["file_id"])
            guard let url = URL(string: root + "/v1/files/retrieve?file_id=" + id) else { throw PhoneModelError.video }
            return .file(url)
        default: throw PhoneModelError.video
        }
    }
}
