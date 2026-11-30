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

    func run(ready: () -> Void, questions: (PhoneQuestionPage, Bool) -> Void,
             execute: (PhoneLocationClaim) async -> PhoneReply) async throws {
        let session = makeSession()
        defer { session.invalidateAndCancel() }

        let (body, response) = try await session.bytes(for: endpoint.events(name: deviceName))
        try PhoneRelayEndpoint.verifyEvents(response)
        ready()
        var events = PhoneRelayEvents()
        var cursor = ""
        for try await byte in body {
            try Task.checkCancellation()
            let event = events.read(byte: byte)
            if event == "ready" || event == "outbox_available" {
                let (bytes, response) = try await session.data(for: endpoint.questions(after: cursor))
                try PhoneRelayEndpoint.verifyResponse(response)
                let page = try JSONDecoder().decode(PhoneQuestionPage.self, from: bytes)
                guard page.code == 0 else { throw RelayPhoneError.invalidResponse }
                try Task.checkCancellation()
                questions(page, cursor.isEmpty || page.cursorReset == true)
                cursor = page.nextCursor
            }
            if event == "ready" || event == PhoneRelayEndpoint.locationEvent {
                try await drain(session: session, execute: execute)
            }
        }
        throw RelayPhoneError.disconnected
    }

    func submit(_ answer: PhoneQuestionAnswer) async throws {
        let session = makeSession()
        defer { session.invalidateAndCancel() }
        let (_, response) = try await session.data(for: endpoint.answer(answer))
        try PhoneRelayEndpoint.verifyResponse(response)
    }

    private func makeSession() -> URLSession {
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
    private static let tokenQuery: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: Bundle.main.bundleIdentifier ?? "com.rabiroute.ios.phone",
        kSecAttrAccount as String: "relay-application-token"
    ]

    static func read() -> String {
        var query = tokenQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }

    static func save(_ token: String) throws {
        let fields = [kSecValueData as String: Data(token.utf8)]
        let update = SecItemUpdate(tokenQuery as CFDictionary, fields as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw RelayPhoneError.credentialStorage }
        var request = tokenQuery
        request[kSecValueData as String] = fields[kSecValueData as String]
        request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(request as CFDictionary, nil) == errSecSuccess else { throw RelayPhoneError.credentialStorage }
    }
}
