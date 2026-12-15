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
}

// Keep the bridge projection separate from the Keychain payload.
struct PhoneModel: Codable, Equatable {
    enum Format: String, Codable { case chat, responses, anthropic }
    let id: String
    let name: String
    let format: Format
    let endpoint: String
    let model: String

    var fields: [String: String] {
        ["id": id, "name": name, "protocol": format.rawValue, "endpoint": endpoint, "model": model]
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
    let service: PhoneModel
    let apiKey: String

    init(_ fields: [String: String], previous: Self?) throws {
        func value(_ name: String) -> String { (fields[name] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
        let endpoint = value("endpoint")
        let name = value("name")
        let model = value("model")
        guard !name.isEmpty, !model.isEmpty, let format = PhoneModel.Format(rawValue: value("protocol")) else {
            throw PhoneModelError.fields
        }
        let address = try PhoneModel.address(endpoint)
        var key = value("apiKey")
        if key.isEmpty, let previous, previous.service.endpoint == endpoint, previous.service.format == format {
            key = previous.apiKey
        }
        guard !key.isEmpty, !key.hasPrefix("{"), !key.hasPrefix("["), key.utf8.allSatisfy({ (33...126).contains($0) }),
              ![name, model, endpoint, address.path].contains(where: { $0 == key || (key.count >= 8 && $0.contains(key)) })
        else { throw PhoneModelError.key }
        service = PhoneModel(id: previous?.service.id ?? UUID().uuidString, name: name,
                             format: format, endpoint: endpoint, model: model)
        apiKey = key
    }

    func request(prompt: String) throws -> URLRequest {
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneModelError.prompt }
        var request = URLRequest(url: try PhoneModel.address(service.endpoint), cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: 90)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var payload: [String: Any] = ["model": service.model]
        if service.format == .responses {
            payload["input"] = prompt
            payload["store"] = false
        } else {
            payload["messages"] = [["role": "user", "content": prompt]]
        }
        if service.format == .anthropic {
            payload["max_tokens"] = 2048
            request.setValue(apiKey, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        } else {
            request.setValue("Bearer " + apiKey, forHTTPHeaderField: "Authorization")
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        return request
    }

    func answer(_ data: Data) throws -> String {
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw PhoneModelError.response }
        func parts(_ value: Any?, type: String) -> [String] {
            (value as? [[String: Any]] ?? []).compactMap { $0["type"] as? String == type ? $0["text"] as? String : nil }
        }
        let text: String
        switch service.format {
        case .chat:
            let choices = object["choices"] as? [[String: Any]]
            let message = choices?.first?["message"] as? [String: Any]
            text = message?["content"] as? String ?? parts(message?["content"], type: "text").joined()
        case .responses:
            let output = object["output"] as? [[String: Any]] ?? []
            text = object["output_text"] as? String ?? output.flatMap { parts($0["content"], type: "output_text") }.joined(separator: "\n")
        case .anthropic:
            text = parts(object["content"], type: "text").joined(separator: "\n")
        }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw PhoneModelError.response }
        return text.replacingOccurrences(of: apiKey, with: "••••")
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

    func list() throws -> [[String: String]] {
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
        return entries.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.map(\.fields)
    }

    func save(_ fields: [String: String]) throws -> [String: String] {
        let id = fields["id"] ?? ""
        let previous = id.isEmpty ? nil : try record(id)
        let next = try PhoneModelRecord(fields, previous: previous)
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
        return next.service.fields
    }

    func remove(_ id: String) throws -> Bool {
        let status = SecItemDelete(query(id: id) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw PhoneModelError.storage }
        return true
    }

    func ask(_ id: String, prompt: String) async throws -> String {
        let entry = try record(id)
        let request = try entry.request(prompt: prompt)
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 || code == 403 { throw PhoneModelError.authorization }
        guard (200..<300).contains(code) else { throw PhoneModelError.request }
        return try entry.answer(data)
    }
}
