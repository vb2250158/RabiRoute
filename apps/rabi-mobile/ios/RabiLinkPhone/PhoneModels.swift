import Foundation
import Security

enum PhoneModelError: String, Error {
    case fields = "请填写服务名称、模型名和支持的协议。"
    case endpoint = "请填写完整 HTTPS 接口地址，去掉账号、密码、查询参数和片段。"
    case key = "请填写 API 密钥。更换地址或协议后需要重新输入。"
    case storage = "无法访问本机钥匙串，请解锁手机后重试。"
    case missing = "此模型已移除，请刷新列表。"
    case prompt = "请输入要发送的内容。"
    case authorization = "模型服务拒绝访问，请检查密钥和模型权限。"
    case response = "未收到模型的文字回答，请检查模型和接口协议。"
    case request = "模型请求未成功，请检查网络和接口地址。"
    case computer = "电脑连接已变化，请重新选择在线电脑。"
    case catalog = "暂时无法读取模型，请检查电脑连接后重试。"
    case document = "请选择不超过 1 MiB 的 Codex 授权文件，确认账号唯一且已启用。"
    case cancelled = "已取消导入。"
    case expired = "Codex 授权已失效，请在电脑重新登录后导入新文件。"
    case codex = "请通过导入授权文件更新 Codex 登录。"
    case custom = "此服务只支持保存配置。"
    case media = "生成失败，请检查模型、服务权限和剩余额度。"
    case video = "无法获取视频，请核对任务编号和生成状态。"
    case discover = "无法获取模型列表，请检查服务地址和密钥，或手动添加模型。"
}

// Keep the bridge projection separate from the Keychain payload.
struct PhoneModel: Codable, Equatable {
    enum Format: String, Codable { case chat, responses, anthropic, codex, minimax, custom }
    enum Category: String, Codable { case llm, tts, asr, speaker, image, video, music }
    struct Offering: Codable, Equatable {
        let model: String
        let category: Category

        static func parse(_ source: Any?) throws -> [Self]? {
            guard let source else { return nil }
            guard let rows = source as? [[String: Any]], rows.count <= 256 else {
                throw PhoneModelError.fields
            }
            return try rows.map { row in
                guard let model = (row["model"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !model.isEmpty, model.count <= 256, !model.contains(where: \.isNewline),
                      let value = row["category"] as? String, let category = Category(rawValue: value)
                else { throw PhoneModelError.fields }
                return Self(model: model, category: category)
            }
        }

        var fields: [String: String] { ["model": model, "category": category.rawValue] }
    }
    let id: String
    let name: String
    let format: Format
    let endpoint: String
    let model: String
    // The first on-device version stored text models without a category.
    var category: Category?
    var expiresAt: Int64?
    var models: [Offering]?
    var kind: Category { category ?? .llm }
    var offerings: [Offering] { models ?? [Offering(model: model, category: kind)] }

    var fields: [String: String] {
        ["id": id, "name": name, "protocol": format.rawValue, "endpoint": endpoint,
         "model": model, "category": kind.rawValue]
    }

    var publicFields: [String: Any] {
        var row: [String: Any] = fields
        if format == .codex { row["expiresAt"] = expiresAt ?? 0 }
        if let models { row["models"] = models.map(\.fields) }
        return row
    }

    static func address(_ endpoint: String) throws -> URL {
        guard !endpoint.contains("\\"),
              endpoint.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil,
              let parts = URLComponents(string: endpoint), parts.scheme?.lowercased() == "https",
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              !parts.path.isEmpty, parts.path != "/", (1...65535).contains(parts.port ?? 443),
              parts.query == nil, parts.fragment == nil, let address = parts.url else { throw PhoneModelError.endpoint }
        return address
    }

}

private struct PhoneModelRecord: Codable {
    private(set) var service: PhoneModel
    let apiKey: String
    private var accountID: String?

    init(_ fields: [String: String], previous: Self?, imported: PhoneCodexSession? = nil,
         models: [PhoneModel.Offering]? = nil) throws {
        func value(_ name: String) -> String { (fields[name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        let name = value("name")
        let model = value("model")
        guard !name.isEmpty, !model.isEmpty || models?.isEmpty == true,
              let kind = PhoneModel.Category(rawValue: fields["category"] ?? "llm") else {
            throw PhoneModelError.fields
        }
        if imported != nil || previous?.service.format == .codex || value("protocol") == "codex" {
            guard previous == nil || previous?.service.format == .codex,
                  kind == .llm, models == nil, (fields["protocol"] ?? "codex") == "codex",
                  value("endpoint").isEmpty || value("endpoint") == PhoneCodexSession.endpoint,
                  value("apiKey").isEmpty, fields["accountId"] == nil, fields["expiresAt"] == nil,
                  let token = imported?.access ?? previous?.apiKey,
                  let account = imported?.account ?? previous?.accountID,
                  ![name, model].contains(where: { $0.contains(token) || $0.contains(account) })
            else { throw PhoneModelError.codex }
            service = PhoneModel(id: previous?.service.id ?? UUID().uuidString, name: name,
                                 format: .codex, endpoint: PhoneCodexSession.endpoint, model: model, category: .llm,
                                 expiresAt: imported?.expiresAt ?? previous?.service.expiresAt)
            apiKey = token
            accountID = account
            return
        }
        let endpoint = value("endpoint")
        guard let format = PhoneModel.Format(rawValue: value("protocol")),
              (kind == .llm ? [.chat, .responses, .anthropic] : [.minimax, .custom]).contains(format) else {
            throw PhoneModelError.fields
        }
        let address = try PhoneModel.address(endpoint)
        if let models {
            guard kind == .llm, model == (models.first?.model ?? "") else { throw PhoneModelError.fields }
        }
        var key = value("apiKey")
        if key.isEmpty, let previous, previous.service.endpoint == endpoint,
           previous.service.format == format, previous.service.kind == kind {
            key = previous.apiKey
        }
        guard !key.isEmpty, !key.hasPrefix("{"), !key.hasPrefix("["), key.utf8.allSatisfy({ (33...126).contains($0) }),
              !([name, model, endpoint, address.path] + (models?.map(\.model) ?? []))
                .contains(where: { $0 == key || (key.count >= 8 && $0.contains(key)) })
        else { throw PhoneModelError.key }
        service = PhoneModel(id: previous?.service.id ?? UUID().uuidString, name: name,
                             format: format, endpoint: endpoint, model: model, category: kind, models: models)
        if format == .minimax {
            // H3 uses only the multi-model chat service's fixed regional routes.
            guard !model.lowercased().hasPrefix("minimax-h3") else { throw PhoneModelError.fields }
            _ = try PhoneMiniMax(service)
        }
        apiKey = key
    }

    // Project one of this service's saved models onto a request. Never persist a derived endpoint.
    func selecting(model: String?, category: String?) throws -> Self {
        let selected: PhoneModel.Offering
        if model == nil && category == nil {
            guard let first = service.offerings.first else { throw PhoneModelError.fields }
            selected = first
        } else {
            let choices = service.offerings.filter {
                (model == nil || $0.model == model) && (category == nil || $0.category.rawValue == category)
            }
            guard choices.count == 1, let match = choices.first else { throw PhoneModelError.fields }
            selected = match
        }
        let endpoint: String
        let format: PhoneModel.Format
        if selected.category == .llm && service.kind == .llm {
            endpoint = service.endpoint
            format = service.format
        } else if service.format == .minimax && selected.category == service.kind {
            endpoint = service.endpoint
            format = .minimax
        } else {
            endpoint = try PhoneMiniMax.mediaEndpoint(for: selected, on: service)
            format = .minimax
        }
        var copy = self
        copy.service = PhoneModel(id: service.id, name: service.name, format: format, endpoint: endpoint,
                                  model: selected.model, category: selected.category, expiresAt: service.expiresAt)
        return copy
    }

    private func authorize(_ request: inout URLRequest) {
        request.httpShouldHandleCookies = false
        if service.format == .anthropic {
            request.setValue(apiKey, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        } else {
            request.setValue("Bearer " + apiKey, forHTTPHeaderField: "Authorization")
        }
    }

    func modelsRequest() throws -> URLRequest {
        let endpoint = PhoneMiniMax.chatRoot(service).map { $0 + "/v1/chat/completions" } ?? service.endpoint
        guard [.chat, .responses, .anthropic].contains(service.format), service.kind == .llm,
              let suffix = ["/chat/completions", "/messages", "/responses"].first(where: { endpoint.hasSuffix($0) })
        else { throw PhoneModelError.discover }
        let address = try PhoneModel.address(String(endpoint.dropLast(suffix.count)) + "/models")
        var request = URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        authorize(&request)
        return request
    }

    func discovered(_ data: Data) throws -> [String] {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = object["data"] as? [Any] else { throw PhoneModelError.discover }
        var seen = Set<String>()
        var models: [String] = []
        for row in rows {
            guard let value = (row as? [String: Any])?["id"] as? String else { continue }
            let id = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !id.isEmpty, id.count <= 256, !id.contains(apiKey),
                  id.rangeOfCharacter(from: .controlCharacters) == nil, seen.insert(id).inserted else { continue }
            models.append(id)
            if models.count == 256 { break }
        }
        return models
    }

    func request(prompt: String) throws -> URLRequest {
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneModelError.prompt }
        if service.format == .custom { throw PhoneModelError.custom }
        var request = URLRequest(url: try PhoneModel.address(service.endpoint), cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: 90)
        request.httpMethod = "POST"
        authorize(&request)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var payload: [String: Any] = ["model": service.model]
        if service.format == .codex {
            guard service.kind == .llm, service.endpoint == PhoneCodexSession.endpoint,
                  let accountID, !accountID.isEmpty else { throw PhoneModelError.codex }
            if let expiry = service.expiresAt, expiry != 0, expiry <= PhoneCodexSession.now { throw PhoneModelError.expired }
            request.setValue(accountID, forHTTPHeaderField: "ChatGPT-Account-ID")
            request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            payload["input"] = [["role": "user", "content": [["type": "input_text", "text": prompt]]]]
            payload["instructions"] = "请直接回答用户的问题。"
            payload["store"] = false
            payload["stream"] = true
        } else if service.format == .minimax {
            payload = try PhoneMiniMax(service).payload(model: service.model, prompt: prompt)
        } else if service.format == .responses {
            payload["input"] = prompt
            payload["store"] = false
        } else {
            payload["messages"] = [["role": "user", "content": prompt]]
        }
        if service.format == .anthropic { payload["max_tokens"] = 2048 }
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        return request
    }

    func answer(_ data: Data) throws -> String {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw PhoneModelError.response }
        func parts(_ value: Any?, type: String) -> [String] {
            (value as? [[String: Any]] ?? []).compactMap { $0["type"] as? String == type ? $0["text"] as? String : nil }
        }
        let text: String
        switch service.format {
        case .minimax:
            return try safeLinkOrID(PhoneMiniMax(service).result(object))
        case .codex, .custom: throw PhoneModelError.response
        case .chat:
            let choices = object["choices"] as? [[String: Any]]
            let message = choices?.first?["message"] as? [String: Any]
            text = message?["content"] as? String ?? parts(message?["content"], type: "text").joined()
        case .responses:
            text = PhoneCodexStream.output(object)
        case .anthropic:
            text = parts(object["content"], type: "text").joined(separator: "\n")
        }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneModelError.response }
        return safeText(text)
    }

    func safeText(_ text: String) -> String {
        let redacted = text.replacingOccurrences(of: apiKey, with: "••••")
        if let accountID { return redacted.replacingOccurrences(of: accountID, with: "••••") }
        return redacted
    }

    func safeLinkOrID(_ value: String) throws -> String {
        guard !value.contains(apiKey), value.removingPercentEncoding?.contains(apiKey) != true else {
            throw PhoneModelError.media
        }
        return value
    }
}

// Serialize per-device writes. Each service and its credential change in one Keychain operation.
actor PhoneModels {
    static let shared = PhoneModels()
    private let scope = (Bundle.main.bundleIdentifier ?? "com.rabiroute.ios.phone") + ".models"

    private func query(id: String? = nil) -> [String: Any] {
        var fields: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: scope]
        if let id { fields[kSecAttrAccount as String] = id }
        return fields
    }

    private func record(_ id: String) throws -> PhoneModelRecord {
        var fields = query(id: id)
        fields[kSecReturnData as String] = true
        fields[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(fields as CFDictionary, &result)
        if status == errSecItemNotFound { throw PhoneModelError.missing }
        guard status == errSecSuccess, let data = result as? Data,
              let entry = try? JSONDecoder().decode(PhoneModelRecord.self, from: data),
              entry.service.id == id else { throw PhoneModelError.storage }
        return entry
    }

    func list() throws -> [PhoneModel] {
        var fields = query()
        fields[kSecReturnAttributes as String] = true
        fields[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        let status = SecItemCopyMatching(fields as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [[String: Any]] else { throw PhoneModelError.storage }
        let entries = items.compactMap { item -> PhoneModel? in
            guard let id = item[kSecAttrAccount as String] as? String else { return nil }
            return try? record(id).service
        }
        guard !entries.isEmpty || items.isEmpty else { throw PhoneModelError.storage }
        return entries.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func importCodex(_ fields: [String: String], url: URL) throws -> PhoneModel {
        let session = try PhoneCodexSession.read(url)
        try Task.checkCancellation()
        return try persist(fields, imported: session)
    }

    func save(_ fields: [String: String], models: [PhoneModel.Offering]?) throws -> PhoneModel {
        try persist(fields, imported: nil, models: models)
    }

    private func persist(_ fields: [String: String], imported: PhoneCodexSession?,
                         models: [PhoneModel.Offering]? = nil) throws -> PhoneModel {
        let id = fields["id"] ?? ""
        let previous = id.isEmpty ? nil : try record(id)
        let next = try PhoneModelRecord(fields, previous: previous, imported: imported, models: models)
        var key = query(id: next.service.id)
        let value = try JSONEncoder().encode(next)
        let status: OSStatus
        if previous != nil {
            let update = [kSecValueData as String: value]
            status = SecItemUpdate(key as CFDictionary, update as CFDictionary)
        } else {
            key[kSecValueData as String] = value
            key[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(key as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw PhoneModelError.storage }
        return next.service
    }

    func remove(_ id: String) throws -> Bool {
        let status = SecItemDelete(query(id: id) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PhoneModelError.storage }
        return true
    }

    func ask(_ id: String, prompt: String, model: String?, category: String?) async throws -> String {
        let entry = try record(id).selecting(model: model, category: category)
        let request = try entry.request(prompt: prompt)
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        if entry.service.format == .codex {
            let (bytes, response) = try await session.bytes(for: request)
            try verify(response, codex: true)
            var stream = PhoneCodexStream()
            for try await line in bytes.lines {
                if let answer = try stream.receive(line) { return entry.safeText(answer) }
            }
            throw PhoneModelError.response
        }
        let (data, response) = try await session.data(for: request)
        try verify(response)
        return try entry.answer(data)
    }

    private func verify(_ response: URLResponse, codex: Bool = false) throws {
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 || code == 403 { throw codex ? PhoneModelError.expired : PhoneModelError.authorization }
        guard (200..<300).contains(code) else { throw PhoneModelError.request }
    }

    func discover(_ id: String) async throws -> [String] {
        let entry = try record(id)
        let request = try entry.modelsRequest()
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        try verify(response)
        return try entry.discovered(data)
    }

    func videoStatus(_ id: String, taskID: String, model: String?, category: String?) async throws -> String {
        let entry = try record(id).selecting(model: model, category: category)
        let video = try PhoneMiniMax(entry.service)
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        func get(_ url: URL) async throws -> [String: Any] {
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
            request.httpShouldHandleCookies = false
            request.setValue("Bearer " + entry.apiKey, forHTTPHeaderField: "Authorization")
            let (data, response) = try await session.data(for: request)
            try verify(response)
            guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw PhoneModelError.video
            }
            return object
        }
        let state = try await get(video.query(taskID))
        switch try video.download(state, taskID: taskID) {
        case .pending: return "生成中，请稍后再查"
        case .ready(let link): return try entry.safeLinkOrID(link)
        case .file(let target):
            let result = try await get(target)
            try PhoneMiniMax.verify(result)
            let file = result["file"] as? [String: Any]
            return try entry.safeLinkOrID(PhoneMiniMax.link(file?["download_url"]))
        }
    }
}
