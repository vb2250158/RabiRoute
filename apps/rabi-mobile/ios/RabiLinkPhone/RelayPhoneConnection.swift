import Foundation
import Security

private final class DoNotRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
struct RelayPhoneConnection {
    let endpoint: PhoneRelayEndpoint
    let deviceName: String

    static func accountApplications(address: String, username: String, password: String) async throws -> PhoneAccountApplications {
        let request = try PhoneRelayEndpoint.accountApplications(address: address, username: username, password: password)
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        try PhoneRelayEndpoint.verifyResponse(response)
        let account = try JSONDecoder().decode(PhoneAccountApplications.self, from: data)
        guard !account.account.id.isEmpty else { throw RelayPhoneError.accountMismatch }
        guard !account.available.isEmpty else { throw RelayPhoneError.noApplications }
        return account
    }

    static func verifyApplication(address: String, token: String, appId: String?, accountId: String?) async throws -> PhoneDirectory.Application {
        let endpoint = try PhoneRelayEndpoint(address: address, token: token, phoneId: PhoneConnectionIdentity.id, secret: "")
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: endpoint.directory())
        try PhoneRelayEndpoint.verifyResponse(response)
        let directory = try JSONDecoder().decode(PhoneDirectory.self, from: data)
        return try directory.verifiedApplication(appId: appId, accountId: accountId)
    }

    func openAgentServices(workerId: String, workerGuid: String) async throws -> PhoneAgentWebSession {
        let request = try endpoint.agentServicesSession(workerId: workerId, workerGuid: workerGuid)
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        try PhoneRelayEndpoint.verifyResponse(response)
        let envelope = try JSONDecoder().decode(PhoneAgentWebSession.Envelope.self, from: data)
        guard envelope.code == 0, envelope.data.targetDeviceId == workerId, envelope.data.targetDeviceGuid == workerGuid,
              let origin = request.url else { throw RelayPhoneError.invalidResponse }
        return try PhoneAgentWebSession(origin: origin, path: envelope.data.path, secret: envelope.data.secret)
    }

    func run(ready: () -> Void, directoryChanged: () -> Void, accountChanged: () -> Void, taskReceiptChanged: (String) -> Void,
             receiveMessages: (PhoneMessagePage) throws -> Void,
             execute: (PhoneLocationClaim) async -> PhoneReply) async throws {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }

        let (body, response) = try await session.bytes(for: endpoint.events(name: deviceName))
        try PhoneRelayEndpoint.verifyEvents(response)
        ready()
        var events = PhoneRelayEvents()
        var cursor = ""
        for try await byte in body {
            try Task.checkCancellation()
            guard let event = events.read(byte: byte) else { continue }
            if event.type == "peer_changed" { directoryChanged() }
            if event.type == "mobile_account_changed" { accountChanged() }
            if event.type == PhoneRelayEndpoint.taskReceiptEvent, let taskId = event.taskId { taskReceiptChanged(taskId) }
            if event.type == "ready" || event.type == "outbox_available" {
                let (bytes, response) = try await session.data(for: endpoint.messages(after: cursor))
                try PhoneRelayEndpoint.verifyResponse(response)
                let page = try JSONDecoder().decode(PhoneMessagePage.self, from: bytes)
                guard page.code == 0 else { throw RelayPhoneError.invalidResponse }
                try Task.checkCancellation()
                try receiveMessages(page)
                cursor = page.nextCursor
            }
            if event.type == "ready" || event.type == PhoneRelayEndpoint.locationEvent {
                try await drain(session: session, execute: execute)
            }
        }
        throw RelayPhoneError.disconnected
    }

    func submit(_ answer: PhoneQuestionAnswer) async throws {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: endpoint.answer(answer))
        try PhoneRelayEndpoint.verifyResponse(response)
        let receipt = try JSONDecoder().decode(PhoneAnswerReceipt.self, from: data)
        guard receipt.code == 0, !receipt.eventId.isEmpty else { throw RelayPhoneError.invalidResponse }
    }

    func upload(_ attachment: PhoneStagedAttachment, from source: URL) async throws -> PhoneAttachment {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.upload(for: endpoint.upload(attachment), fromFile: source)
        try PhoneRelayEndpoint.verifyResponse(response)
        let receipt = try JSONDecoder().decode(PhoneUploadReceipt.self, from: data)
        guard receipt.code == 0, receipt.ok, receipt.attachment.validUploadReceipt,
              receipt.attachment.size == attachment.size else { throw RelayPhoneError.invalidResponse }
        return receipt.attachment
    }

    func submitMessage(_ item: PhoneOutgoingMessage) async throws -> String {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: endpoint.send(item))
        try PhoneRelayEndpoint.verifyResponse(response)
        let receipt = try JSONDecoder().decode(PhoneInputReceipt.self, from: data)
        guard receipt.ok else { throw RelayPhoneError.invalidResponse }
        _ = try endpoint.receipt(receipt.eventId)
        return receipt.eventId
    }

    func messageReceipt(_ eventId: String) async throws -> PhoneTaskReceipt {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: endpoint.receipt(eventId))
        try PhoneRelayEndpoint.verifyResponse(response)
        let receipt = try JSONDecoder().decode(PhoneTaskReceipt.self, from: data)
        guard receipt.taskId == eventId else { throw RelayPhoneError.invalidResponse }
        return receipt
    }

    func confirmDelivery(_ deliveryId: String) async throws {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (_, response) = try await session.data(for: endpoint.confirmDelivery(deliveryId))
        try PhoneRelayEndpoint.verifyResponse(response)
    }

    func download(_ attachment: PhoneAttachment, to target: URL) async throws {
        let manager = FileManager.default
        if let size = try? target.resourceValues(forKeys: [.fileSizeKey]).fileSize, size == attachment.size { return }
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (temporary, response) = try await session.download(for: endpoint.download(attachment))
        defer { try? manager.removeItem(at: temporary) }
        try PhoneRelayEndpoint.verifyResponse(response)
        try Task.checkCancellation()
        guard try temporary.resourceValues(forKeys: [.fileSizeKey]).fileSize == attachment.size else {
            throw RelayPhoneError.invalidResponse
        }
        try manager.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true,
                                    attributes: [.protectionKey: FileProtectionType.complete])
        if manager.fileExists(atPath: target.path) {
            _ = try manager.replaceItemAt(target, withItemAt: temporary)
        } else {
            try manager.moveItem(at: temporary, to: target)
        }
    }

    func refreshCatalogs(login: PhoneLogin, _ onDirectory: ([PhoneDirectory.Worker]) -> Void,
                         changed: (String, PhoneCatalog) -> Void) async throws {
        let session = Self.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: endpoint.directory())
        try PhoneRelayEndpoint.verifyResponse(response)
        let directory = try JSONDecoder().decode(PhoneDirectory.self, from: data)
        _ = try directory.verifiedApplication(appId: login.appId, accountId: login.accountId)
        try Task.checkCancellation()
        onDirectory(directory.workers)
        for worker in directory.workers where worker.online && !worker.id.isEmpty {
            try Task.checkCancellation()
            do {
                let (data, response) = try await session.data(for: endpoint.routes(for: worker))
                try PhoneRelayEndpoint.verifyResponse(response)
                let routes = try JSONDecoder().decode(PhoneCatalogEnvelope.self, from: data).routes()
                try Task.checkCancellation()
                changed(worker.id, PhoneCatalog(name: worker.name ?? worker.id, routes: routes))
            } catch {
                try Task.checkCancellation()
                continue
            }
        }
    }

    nonisolated static func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = 45
        return URLSession(configuration: configuration, delegate: DoNotRedirect(), delegateQueue: nil)
    }

    private func drain(session: URLSession, execute: (PhoneLocationClaim) async -> PhoneReply) async throws {
        while !Task.isCancelled {
            let (bytes, response) = try await session.data(for: endpoint.claim())
            try PhoneRelayEndpoint.verifyResponse(response)
            let claimed = try JSONDecoder().decode(PhoneClaimEnvelope.self, from: bytes)
            guard claimed.code == 0 else { throw RelayPhoneError.invalidResponse }
            guard let claim = claimed.data else { return }
            try Task.checkCancellation()
            let reply = await execute(claim)
            try Task.checkCancellation()
            let (_, receipt) = try await session.data(for: endpoint.reply(to: claim, response: reply))
            // The original request may have expired or its caller may have disconnected during sampling.
            if (receipt as? HTTPURLResponse)?.statusCode == 404 { continue }
            try PhoneRelayEndpoint.verifyResponse(receipt)
        }
    }
}

enum PhoneConnectionIdentity {
    static var id: String {
        if let existing = UserDefaults.standard.string(forKey: "relayPhoneId") { return existing }
        let id = "rabi-phone-" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        UserDefaults.standard.set(id, forKey: "relayPhoneId")
        return id
    }

    static func secret() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, $0.count, $0.baseAddress!) }
        guard status == errSecSuccess else { throw RelayPhoneError.credentialStorage }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

enum PhoneCredentialStore {
    private static let tokenAccount = "relay-application-token"
    private static let loginAccount = "relay-verified-login"
    private static let loginKey = "relaySignedIn"
    private static let taskReceiptAccount = "relay-task-receipt-key"

    static func login(savedAddress: String?) -> PhoneLogin? {
        guard UserDefaults.standard.bool(forKey: loginKey),
              let login = try? JSONDecoder().decode(PhoneLogin.self, from: Data(read(account: loginAccount).utf8)),
              login.matches(savedAddress) else { return nil }
        return login
    }

    static func legacyToken(savedAddress: String?) -> String? {
        guard UserDefaults.standard.object(forKey: loginKey) == nil,
              let savedAddress, !savedAddress.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let value = read(account: tokenAccount)
        return value.isEmpty ? nil : value
    }

    static func saveLogin(_ login: PhoneLogin) throws {
        try remove(account: tokenAccount)
        try save(String(decoding: JSONEncoder().encode(login), as: UTF8.self), account: loginAccount)
        UserDefaults.standard.set(login.address, forKey: "relayAddress")
        UserDefaults.standard.set(true, forKey: loginKey)
    }

    static func clearLogin() throws {
        UserDefaults.standard.set(false, forKey: loginKey)
        try remove(account: loginAccount)
        try remove(account: tokenAccount)
    }

    private static func remove(account: String) throws {
        let result = SecItemDelete(keychainQuery(account: account) as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw RelayPhoneError.credentialStorage }
    }

    static func taskReceiptKey() throws -> String {
        let existing = read(account: taskReceiptAccount)
        if !existing.isEmpty { return existing }
        let key = try PhoneConnectionIdentity.secret()
        try save(key, account: taskReceiptAccount)
        return key
    }

    private static func keychainQuery(account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier ?? "com.rabiroute.ios.phone",
         kSecAttrAccount as String: account]
    }

    private static func read(account: String) -> String {
        var query = keychainQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    private static func save(_ value: String, account: String) throws {
        let fields = [kSecValueData as String: Data(value.utf8)]
        let key = keychainQuery(account: account)
        let update = SecItemUpdate(key as CFDictionary, fields as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw RelayPhoneError.credentialStorage }
        var request = key
        request[kSecValueData as String] = fields[kSecValueData as String]
        request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else { throw RelayPhoneError.credentialStorage }
    }
}
