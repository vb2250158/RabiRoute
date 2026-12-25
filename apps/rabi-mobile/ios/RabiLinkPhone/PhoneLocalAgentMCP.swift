import Foundation
import Security

/// One Keychain record per account and service. Only the display projection crosses into WebKit.
struct LocalAgentMCP: Codable {
    let id: String
    let name: String
    let url: URL
    private let token: String

    var row: PhoneAgentObject { ["id": id, "name": name, "url": url.absoluteString, "hasToken": !token.isEmpty] }

    private static func query(scope: String, id: String? = nil) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                     kSecAttrService as String: "com.rabiroute.phone.agent.mcp." + scope]
        if let id { query[kSecAttrAccount as String] = id }
        return query
    }

    static func save(scope: String, input: PhoneAgentObject) throws -> Self {
        let token = input.field("token") ?? ""
        guard let name = input.field("name"), name.count <= 120, let address = input.field("url"),
              let parts = URLComponents(string: address), let host = parts.host, !host.isEmpty, let url = parts.url,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              (1...65535).contains(parts.port ?? 443),
              (parts.scheme == "https" || (token.isEmpty && parts.scheme == "http" && ["localhost","127.0.0.1"].contains(host))),
              token.utf8.allSatisfy({ (33...126).contains($0) }),
              token.isEmpty || (!name.contains(token) && !address.contains(token) && !url.path.contains(token)) else {
            throw LocalAgentProblem("请检查服务名称、HTTPS 地址和令牌。地址不能包含账号、密码或查询参数。")
        }
        let service = Self(id: UUID().uuidString, name: name, url: url, token: token)
        var record = query(scope: scope, id: service.id)
        record[kSecValueData as String] = try JSONEncoder().encode(service)
        record[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(record as CFDictionary, nil) == errSecSuccess else { throw PhoneModelError.storage }
        return service
    }

    static func services(_ scope: String) throws -> [Self] {
        var query = query(scope: scope)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let rows = result as? [Data] else { throw PhoneModelError.storage }
        return rows.compactMap { try? JSONDecoder().decode(Self.self, from: $0) }
    }

    static func lookup(scope: String, id: String) throws -> Self {
        guard let service = try services(scope).first(where: { $0.id == id }) else {
            throw LocalAgentProblem("请重新选择 MCP 服务。")
        }
        return service
    }

    static func remove(scope: String, id: String) throws {
        let result = SecItemDelete(query(scope: scope, id: id) as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw PhoneModelError.storage }
    }

    /// New Streamable HTTP session per operation. A failed tools/call is never replayed.
    func perform(name: String? = nil, arguments: PhoneAgentObject = [:]) async throws -> PhoneAgentObject {
        let transport = RelayPhoneConnection.makeSession()
        defer { transport.finishTasksAndInvalidate() }
        var sessionID: String?
        var protocolVersion: String?
        var counter = 0
        var remaining = 2 * 1024 * 1024
        let failure = LocalAgentProblem("MCP 服务响应无效，请检查地址、协议和服务权限。")

        func request(_ method: String) -> URLRequest {
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
            request.httpMethod = method
            request.httpShouldHandleCookies = false
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
            if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
            request.setValue(sessionID, forHTTPHeaderField: "Mcp-Session-Id")
            request.setValue(protocolVersion, forHTTPHeaderField: "MCP-Protocol-Version")
            return request
        }

        defer {
            if sessionID != nil {
                var cleanup = request("DELETE")
                cleanup.timeoutInterval = 3
                transport.dataTask(with: cleanup).resume()
            }
        }

        func post(_ method: String, _ params: PhoneAgentObject? = nil) async throws -> PhoneAgentObject {
            try Task.checkCancellation()
            var rpc: PhoneAgentObject = ["jsonrpc": "2.0", "method": method]
            if let params {
                counter += 1
                rpc["id"] = counter
                rpc["params"] = params
            }
            var outgoing = request("POST")
            outgoing.httpBody = try JSONSerialization.data(withJSONObject: rpc)
            let (bytes, response) = try await transport.bytes(for: outgoing)
            guard let http = response as? HTTPURLResponse, http.url == url, (200..<300).contains(http.statusCode) else {
                throw failure
            }
            if method == "initialize" {
                sessionID = http.value(forHTTPHeaderField: "Mcp-Session-Id")
            }
            if params == nil { return [:] }
            func decode(_ bytes: Data) throws -> PhoneAgentObject? {
                guard let json = try JSONSerialization.jsonObject(with: bytes) as? PhoneAgentObject,
                      json.field("jsonrpc") == "2.0" else { throw failure }
                if json["method"] != nil && json["id"] == nil { return nil }
                guard json["method"] == nil, json["id"] as? Int == counter,
                      let result = json["result"] as? PhoneAgentObject, json["error"] == nil else { throw failure }
                // Avoid returning a reflected bearer credential to the WebView or model.
                if !token.isEmpty {
                    let data = try JSONSerialization.data(withJSONObject: result, options: [.withoutEscapingSlashes])
                    guard !String(decoding: data, as: UTF8.self).contains(token) else { throw failure }
                }
                return result
            }
            if http.mimeType == "text/event-stream" {
                var payload = ""
                for try await line in bytes.lines {
                    remaining -= line.utf8.count + 1
                    guard remaining >= 0 else { throw failure }
                    guard line.hasPrefix("data:") else { continue }
                    payload += String(line.dropFirst(5)) + "\n"
                    if let result = try? decode(Data(payload.utf8)) { return result }
                    if (try? JSONSerialization.jsonObject(with: Data(payload.utf8))) != nil { payload = "" }
                }
                throw failure
            }
            var data = Data()
            for try await byte in bytes {
                remaining -= 1
                guard remaining >= 0 else { throw failure }
                data.append(byte)
            }
            guard let result = try decode(data) else { throw failure }
            return result
        }

        let versions = ["2025-11-25", "2025-06-18", "2025-03-26"]
        let hello = try await post("initialize", ["protocolVersion": versions[0], "capabilities": [:] as PhoneAgentObject,
                                                   "clientInfo": ["name": "RabiMobile", "version": "1"]])
        guard let version = hello.field("protocolVersion"), versions.contains(version),
              (hello["capabilities"] as? PhoneAgentObject)?["tools"] is PhoneAgentObject else { throw failure }
        protocolVersion = version
        _ = try await post("notifications/initialized")
        var cursor: String?
        var cursors = Set<String>()
        var tools: [PhoneAgentObject] = []
        repeat {
            let page = try await post("tools/list", cursor.map { ["cursor": $0] } ?? [:])
            guard let rows = page["tools"] as? [PhoneAgentObject] else { throw failure }
            for row in rows {
                guard let label = row.field("name"), let schema = row["inputSchema"] as? PhoneAgentObject else { continue }
                tools.append(["name": label, "description": row.field("description") ?? "", "inputSchema": schema])
            }
            cursor = page.field("nextCursor")
            if let cursor, !cursors.insert(cursor).inserted { throw failure }
        } while cursor != nil
        guard let name else { return ["tools": tools] }
        guard tools.contains(where: { $0.field("name") == name }) else { throw LocalAgentProblem("MCP 服务未提供此工具。") }
        do {
            let result = try await post("tools/call", ["name": name, "arguments": arguments])
            guard result["content"] is [Any] || result["structuredContent"] is PhoneAgentObject else { throw failure }
            return result.filter { ["content", "structuredContent", "isError"].contains($0.key) }
        } catch {
            throw LocalAgentProblem("MCP 调用结果待确认，请在服务端核对原操作。")
        }
    }
}
