import CryptoKit
import Foundation

/// A read-only copy of this role on this PC. It cannot enter the outgoing queue.
struct PhoneRoleChatLedger: Codable, Sendable {
    struct File: Codable, Sendable {
        let key: String
        let name: String
        let size: Int?

        init?(_ raw: PhoneAgentObject, role: String) {
            guard let value = raw.field("url"), let url = URLComponents(string: value),
                  url.scheme == nil, url.host == nil, url.fragment == nil, url.query == nil else { return nil }
            let parts = url.percentEncodedPath.components(separatedBy: "/")
            guard parts.count == 7, parts.prefix(3).elementsEqual(["", "api", "roles"]),
                  parts[3].removingPercentEncoding == role, parts[4] == "role-chat", parts[5] == "attachments",
                  parts[6].range(of: #"\A[a-f0-9]{64}\z"#, options: .regularExpression) != nil else { return nil }
            key = parts[6]
            size = raw.number("size")
            let label = raw.field("name") ?? "附件"
            name = label == "." || label == ".." || label.utf8.count > 240 ||
                label.rangeOfCharacter(from: .controlCharacters.union(CharacterSet(charactersIn: "/\\"))) != nil
                ? "附件" : label
        }
    }

    struct Row: Codable, Sendable {
        let cursor: Int
        let id: String
        let localID: String
        let user: Bool
        let text: String
        let time: Double
        let files: [File]
    }

    let role: String
    let guid: String
    private(set) var rows: [Row] = []
    var cursor: Int { rows.last?.cursor ?? 0 }

    /// The first request is a tail read. Later pages advance from the last durable cursor.
    mutating func merge(_ page: PhoneAgentObject) throws -> Bool {
        guard let more = page["hasMore"] as? Bool, let messages = page["messages"] as? [PhoneAgentObject],
              messages.count <= 64, !messages.isEmpty || !more else { throw RelayPhoneError.invalidResponse }
        let tail = rows.isEmpty
        var latest = cursor
        var additions: [Row] = []
        for message in messages {
            guard let sequence = message["cursor"] as? Int, sequence > latest, sequence <= 9_007_199_254_740_991,
                  let id = message.field("id"), let time = (message["time"] as? NSNumber)?.doubleValue,
                  (0...9_007_199_254_740_991).contains(time),
                  let direction = message.field("direction"), direction == "user" || direction == "assistant"
            else { throw RelayPhoneError.invalidResponse }
            let files = message.objects("attachments").compactMap { File($0, role: role) }
            let local = direction == "user" ? message.field("clientMessageId") ?? id : id
            additions.append(Row(cursor: sequence, id: id, localID: local, user: direction == "user",
                                 text: message["text"] as? String ?? "", time: time, files: files))
            latest = sequence
        }
        rows.append(contentsOf: additions)
        if rows.count > 1000 { rows.removeFirst(rows.count - 1000) }
        return !tail && more
    }

    static func replyID(_ delivery: String) -> String {
        "reply-" + SHA256.hash(data: Data(delivery.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

#if !PHONE_AGENT_CONTRACT_TEST
extension PhoneRoleChatLedger.File {
    func cachedURL(_ store: PhoneInboxStore) -> URL {
        store.mediaCache.appendingPathComponent("role-" + key, isDirectory: true).appendingPathComponent(name)
    }

    /// Use the role and the verified computer, never an absolute URL from a message.
    @MainActor
    func open(role: String, access: PhoneAgentAccess, guid: String) async throws -> URL {
        guard access.current, access.workerGuid == guid, let store = access.model.agentInboxStore else {
            throw RelayPhoneError.disconnected
        }
        let file = cachedURL(store)
        let folder = file.deletingLastPathComponent()
        if FileManager.default.fileExists(atPath: file.path) { return file }
        let credential = try await access.model.openAgentServices(workerId: access.workerId, workerGuid: guid,
                                                                  originalConnectionId: access.connection)
        let request = try PhoneAgentCall(path: ["roles", role, "role-chat", "attachments", key]).request(in: credential)
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        let (temporary, response) = try await session.download(for: request)
        defer { try? FileManager.default.removeItem(at: temporary) }
        try PhoneRelayEndpoint.verifyResponse(response)
        guard let url = response.url, credential.includes(url), access.current, !Task.isCancelled else {
            throw RelayPhoneError.disconnected
        }
        let digest = try await Task.detached(priority: .utility) {
            let data = try Data(contentsOf: temporary, options: .mappedIfSafe)
            guard data.count <= PhoneStagedAttachment.maxBytes else { throw RelayPhoneError.attachmentSize }
            return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }.value
        guard digest == key, access.current, !Task.isCancelled else { throw RelayPhoneError.attachmentUnavailable }
        if !FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.complete])
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: temporary.path)
            try FileManager.default.moveItem(at: temporary, to: file)
        }
        return file
    }
}
#endif
