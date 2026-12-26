import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

enum RelayPhoneError: LocalizedError {
    case invalidAddress, invalidCredential, invalidResponse, unsupportedRelay, refused, disconnected, credentialStorage
    case accountMismatch, noApplications, attachmentUnavailable, attachmentSize
    case requestRejected(Int)

    var errorDescription: String? {
        switch self {
        case .invalidAddress: return "请输入有效的 Relay 地址。"
        case .invalidCredential: return "请输入 RabiLink 应用令牌。"
        case .invalidResponse: return "Relay 返回了无法识别的响应。"
        case .unsupportedRelay: return "这个 Relay 版本尚未支持手机能力声明。"
        case .refused: return "Relay 拒绝了连接，请核对应用令牌。"
        case .disconnected: return "Relay 连接已断开。"
        case .credentialStorage: return "无法保存应用令牌，请检查手机的钥匙串。"
        case .accountMismatch: return "服务器未确认所选应用属于当前账号。"
        case .noApplications: return "此账号没有启用的 RabiLink 应用。"
        case .attachmentUnavailable: return "无法读取附件，请重新选择文件。"
        case .attachmentSize: return "附件必须是非空文件，最大支持 64 MiB。"
        case let .requestRejected(status): return "Relay 拒绝了请求（HTTP \(status)）。"
        }
    }
}

/// The relay and its verified owner travel with the credential, never with the editable login fields.
struct PhoneLogin: Codable {
    let address: String
    let token: String
    let accountId: String
    let appId: String
    let username: String

    static let officialAddress = "https://rabiroute.cottongame.com"

    static func addressForLogin(_ saved: String?) -> String {
        let address = saved?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return address.isEmpty ? officialAddress : address
    }

    func matches(_ savedAddress: String?) -> Bool {
        address == savedAddress && !address.isEmpty && !token.isEmpty && !accountId.isEmpty && !appId.isEmpty
    }
}

struct PhoneRelayEndpoint: Sendable {
    static let locationEvent = "phone_location_available"
    static let taskReceiptEvent = "mobile_task_receipt_changed"
    private let base: URL
    private let token: String
    private let phoneId: String
    private let secret: String
    private let taskReceiptKey: String

    init(address: String, token: String, phoneId: String, secret: String, taskReceiptKey: String = "") throws {
        self.base = try Self.relayURL(address)
        let credential = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !credential.isEmpty, credential.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw RelayPhoneError.invalidCredential
        }
        self.token = credential
        self.phoneId = phoneId
        self.secret = secret
        self.taskReceiptKey = taskReceiptKey
    }

    private static func relayURL(_ address: String) throws -> URL {
        guard let components = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = components.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil, let url = components.url else {
            throw RelayPhoneError.invalidAddress
        }
        return url
    }

    static func accountApplications(address: String, username: String, password: String) throws -> URLRequest {
        let base = try relayURL(address)
        guard base.scheme == "https" || ["localhost", "127.0.0.1", "::1", "[::1]"].contains(base.host ?? ""),
              var url = URLComponents(url: base.appendingPathComponent("manage/api/state"), resolvingAgainstBaseURL: false) else {
            throw RelayPhoneError.invalidAddress
        }
        guard !username.isEmpty, !username.contains(":"), !password.isEmpty else {
            throw RelayPhoneError.invalidCredential
        }
        url.queryItems = [URLQueryItem(name: "integration", value: "1")]
        guard let endpoint = url.url else { throw RelayPhoneError.invalidAddress }
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue(Data("\(username):\(password)".utf8).base64EncodedString(), forHTTPHeaderField: "X-RabiLink-Admin-Auth")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    func events(name: String) -> URLRequest {
        var url = URLComponents(url: base.appendingPathComponent("api/rabilink/events"), resolvingAgainstBaseURL: false)!
        url.queryItems = [
            URLQueryItem(name: "deviceId", value: phoneId), URLQueryItem(name: "deviceKind", value: "phone"),
            URLQueryItem(name: "deviceName", value: name), URLQueryItem(name: "phoneChannels", value: "declared"),
            URLQueryItem(name: "capabilities", value: "phone-location-v1")
        ]
        var request = authorized(url.url!)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        if !taskReceiptKey.isEmpty { request.setValue(taskReceiptKey, forHTTPHeaderField: "x-rabilink-task-receipt-key") }
        return request
    }

    func claim() throws -> URLRequest {
        try locationRequest("claim", body: PhoneClaimRequest(phoneId: phoneId))
    }

    func messages(after cursor: String) -> URLRequest {
        var url = URLComponents(url: base.appendingPathComponent("api/rabilink/devices/messages"), resolvingAgainstBaseURL: false)!
        url.queryItems = [
            URLQueryItem(name: "deviceId", value: phoneId), URLQueryItem(name: "deviceKind", value: "phone"),
            URLQueryItem(name: "after", value: cursor), URLQueryItem(name: "waitMs", value: "0"),
            URLQueryItem(name: "stream", value: "1")
        ]
        return authorized(url.url!)
    }

    func answer(_ answer: PhoneQuestionAnswer) throws -> URLRequest {
        try post("api/rabilink/devices/question-answer", body: PhoneQuestionAnswerRequest(
            sourceDeviceId: phoneId, questionId: answer.questionId, questionOptionId: answer.optionId,
            clientMessageId: answer.clientMessageId, text: answer.text, questionSkipped: answer.skipped
        ))
    }

    func confirmDelivery(_ deliveryId: String) throws -> URLRequest {
        try post("api/rabilink/devices/message-receipts", body: PhoneDeliveryReceipt(deviceId: phoneId, deliveryId: deliveryId))
    }

    func download(_ attachment: PhoneAttachment) throws -> URLRequest {
        guard attachment.valid, var url = URLComponents(
            url: base.appendingPathComponent("api/rabilink/devices/media").appendingPathComponent(attachment.id),
            resolvingAgainstBaseURL: false
        ) else { throw RelayPhoneError.invalidResponse }
        url.queryItems = [URLQueryItem(name: "fileName", value: attachment.fileName)]
        guard let address = url.url else { throw RelayPhoneError.invalidAddress }
        var request = authorized(address)
        request.timeoutInterval = 60
        return request
    }

    func upload(_ attachment: PhoneStagedAttachment) throws -> URLRequest {
        guard var url = URLComponents(url: base.appendingPathComponent("api/rabilink/devices/media"),
                                      resolvingAgainstBaseURL: false) else { throw RelayPhoneError.invalidAddress }
        url.queryItems = [URLQueryItem(name: "fileName", value: attachment.fileName)]
        guard let address = url.url else { throw RelayPhoneError.invalidAddress }
        var request = authorized(address)
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue(attachment.contentType, forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    func send(_ item: PhoneOutgoingMessage) throws -> URLRequest {
        if item.localAttachment != nil && item.uploadedAttachment?.validUploadReceipt != true { throw RelayPhoneError.attachmentUnavailable }
        let text = item.text.isEmpty && item.uploadedAttachment != nil ? "手机发送的媒体消息" : item.text
        var request = try post("api/rabilink/devices/input", body: PhoneTextInput(
            text: text, sourceDeviceId: phoneId, sessionId: phoneId,
            routeProfileId: item.route, clientMessageId: item.id, capturedAt: item.createdAt,
            attachments: item.uploadedAttachment.map { [$0] }
        ))
        request.setValue(item.worker, forHTTPHeaderField: "x-rabilink-portable-target")
        request.setValue(item.worker, forHTTPHeaderField: "x-rabilink-expected-worker-id")
        if !taskReceiptKey.isEmpty { request.setValue(taskReceiptKey, forHTTPHeaderField: "x-rabilink-task-receipt-key") }
        return request
    }

    func receipt(_ eventId: String) throws -> URLRequest {
        guard eventId.range(of: #"^rabilink-relay-[A-Za-z0-9-]{1,96}$"#, options: .regularExpression) != nil else {
            throw RelayPhoneError.invalidResponse
        }
        return authorized(base.appendingPathComponent("rokid/rabilink/tasks").appendingPathComponent(eventId))
    }

    func account(status: Bool = false) -> URLRequest {
        authorized(base.appendingPathComponent(status ? "api/rabilink/mobile/account/status" : "api/rabilink/mobile/account"))
    }

    func directory() -> URLRequest {
        authorized(base.appendingPathComponent("api/rabilink/mobile/state"))
    }

    func agentServicesSession(workerId: String, workerGuid: String) throws -> URLRequest {
        guard base.scheme == "https" || ["localhost", "127.0.0.1", "::1", "[::1]"].contains(base.host ?? ""),
              base.path.isEmpty || base.path == "/" else { throw RelayPhoneError.invalidAddress }
        return try post("api/rabilink/mobile/web-session", body: ["targetDeviceId": workerId, "targetDeviceGuid": workerGuid])
    }

    func routes(for worker: PhoneDirectory.Worker) throws -> URLRequest {
        let instance = worker.guid?.isEmpty == false ? (worker.guid ?? worker.id) : worker.id
        guard let segment = instance.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) else {
            throw RelayPhoneError.invalidResponse
        }
        var request = try post("api/rabilink/device/api", body: PhoneCatalogRequest(
            targetDeviceId: worker.id,
            request: .init(path: "/api/rabi/instances/\(segment)/routes?includeProfiles=true&presentation=mobile")
        ))
        request.timeoutInterval = 45
        return request
    }

    func reply(to claim: PhoneLocationClaim, response: PhoneReply) throws -> URLRequest {
        try locationRequest("result", body: PhoneResultRequest(phoneId: phoneId, requestId: claim.id,
                                                                status: response.status, result: response))
    }

    func agentWorkspace(_ body: Data, sending: Bool) -> URLRequest {
        var request = authorized(base.appendingPathComponent("api/rabilink/agent-workspaces"))
        request.httpMethod = "POST"
        request.timeoutInterval = sending ? 50 : 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        return request
    }

    private func authorized(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(token, forHTTPHeaderField: "x-rabilink-token")
        request.setValue(secret, forHTTPHeaderField: "x-rabilink-phone-session")
        return request
    }

    private func locationRequest(_ suffix: String, body: some Encodable) throws -> URLRequest {
        try post("api/rabilink/mobile/location/" + suffix, body: body)
    }

    private func post(_ path: String, body: some Encodable) throws -> URLRequest {
        var request = authorized(base.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try JSONEncoder().encode(body)
        return request
    }

    static func verifyEvents(_ response: URLResponse) throws {
        let http = try verifyResponse(response)
        guard http.value(forHTTPHeaderField: "x-rabilink-phone-channels") == "declared" else {
            throw RelayPhoneError.unsupportedRelay
        }
        guard http.mimeType == "text/event-stream" else { throw RelayPhoneError.invalidResponse }
    }

    @discardableResult
    static func verifyResponse(_ response: URLResponse) throws -> HTTPURLResponse {
        guard let http = response as? HTTPURLResponse else { throw RelayPhoneError.invalidResponse }
        if http.statusCode == 401 || http.statusCode == 403 { throw RelayPhoneError.refused }
        guard (200..<300).contains(http.statusCode) else { throw RelayPhoneError.requestRejected(http.statusCode) }
        return http
    }
}

struct PhoneMessagePage: Decodable {
    let code: Int
    let nextCursor: String
    let messages: [PhoneMessage]
}

struct PhoneMessage: Codable, Identifiable {
    struct Option: Codable, Identifiable {
        let id: String
        let label: String
    }

    private let relayId: String
    let taskId: String?
    let text: String
    let deliveryId: String?
    let routeProfileId: String?
    let sourceWorkerId: String?
    let source: String?
    let createdAt: Double?
    let questionOptions: [Option]?
    let attachments: [PhoneAttachment]?
    var questionAnswered: Bool?
    var receiptClosed: Bool?

    var id: String {
        if let deliveryId, !deliveryId.isEmpty { return deliveryId }
        return "\(relayId):\(createdAt ?? 0)"
    }
    var isQuestion: Bool { questionOptions?.isEmpty == false && deliveryId?.isEmpty == false }
    var downloadable: [PhoneAttachment] { (attachments ?? []).filter(\.valid) }

    private enum CodingKeys: String, CodingKey {
        case relayId = "id"
        case text, taskId, deliveryId, routeProfileId, sourceWorkerId, source, createdAt, questionOptions, questionAnswered, receiptClosed, attachments
    }
}

struct PhoneAttachment: Codable {
    let id: String
    let fileName: String
    let size: Int
    var kind: String? = nil
    var contentType: String? = nil
    var downloadPath: String? = nil

    var valid: Bool {
        id.range(of: #"^rbm_[0-9A-Fa-f-]{36}$"#, options: .regularExpression) != nil
            && size > 0 && size <= 512 * 1024 * 1024
            && !fileName.isEmpty && fileName != "." && fileName != ".."
            && fileName.rangeOfCharacter(from: .controlCharacters.union(CharacterSet(charactersIn: "/\\"))) == nil
    }

    var validUploadReceipt: Bool {
        guard valid, let downloadPath, let actual = URLComponents(string: downloadPath),
              actual.scheme == nil, actual.host == nil, actual.fragment == nil,
              actual.path == "/api/rabilink/devices/media/" + id else { return false }
        return actual.queryItems == [URLQueryItem(name: "fileName", value: fileName)]
    }
}

struct PhoneStagedAttachment: Codable, Sendable {
    static let maxBytes = 64 * 1024 * 1024
    let fileName: String
    let size: Int
    let contentType: String
}

struct PhoneUploadReceipt: Decodable {
    let code: Int
    let ok: Bool
    let attachment: PhoneAttachment
}

struct PhoneQuestionAnswer: Codable {
    let questionId: String
    let optionId: String
    let clientMessageId: String
    let text: String
    let skipped: Bool

    init(questionId: String, optionId: String, text: String, skipped: Bool) {
        self.questionId = questionId
        self.optionId = optionId
        self.clientMessageId = "ios-question-" + UUID().uuidString.lowercased()
        self.text = text
        self.skipped = skipped
    }
}

struct PhoneAnswerReceipt: Decodable {
    let code: Int
    let eventId: String
}

struct PhoneOutgoingMessage: Codable, Identifiable {
    var id = "phone-text-" + UUID().uuidString.lowercased()
    let worker: String
    let route: String
    let text: String
    var localAttachment: PhoneStagedAttachment? = nil
    var uploadedAttachment: PhoneAttachment? = nil
    var createdAt = Int64(Date().timeIntervalSince1970 * 1000)
    var eventId: String? = nil
    var state = "queued"
    var failure: String? = nil
    var terminal = false
}

struct PhoneInputReceipt: Decodable {
    let ok: Bool
    let eventId: String
}

struct PhoneTaskReceipt: Decodable {
    let taskId: String
    let status: String
    let chatDeliveryStatus: String?
}

private struct PhoneTextInput: Encodable {
    let type = "rabilink.message"
    let sourceDeviceKind = "phone"
    let deliveryMode = "direct"
    let source = "rabilink-phone-chat"
    let sender = "RabiLink Phone"
    let sourceDeviceName = "RabiLink Phone"
    let channelType = "chat"
    let transport = "phone-chat-backend"
    let text: String
    let sourceDeviceId: String
    let sessionId: String
    let routeProfileId: String
    let clientMessageId: String
    let capturedAt: Int64
    let attachments: [PhoneAttachment]?
}

struct PhoneAgentWebSession {
    struct Envelope: Decodable {
        struct Session: Decodable {
            let path: String
            let secret: String
            let targetDeviceId: String
            let targetDeviceGuid: String
        }
        let code: Int
        let data: Session
    }

    let url: URL
    let cookie: HTTPCookie

    init(origin: URL, path: String, secret: String) throws {
        guard path.range(of: #"\A/mobile-settings/[A-Za-z0-9_-]{22}/\z"#, options: .regularExpression) != nil,
              secret.range(of: #"\A[A-Za-z0-9_-]{43}\z"#, options: .regularExpression) != nil,
              var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw RelayPhoneError.invalidResponse
        }
        components.path = path
        components.query = nil
        components.fragment = "/roles/agent-sessions?source="
        guard let url = components.url,
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: [
                "Set-Cookie": "__Secure-rabilink_mobile_settings=\(secret); Path=\(path); HttpOnly; Secure; SameSite=Strict"
              ], for: url).first else { throw RelayPhoneError.invalidResponse }
        self.url = url
        self.cookie = cookie
    }

    func includes(_ destination: URL) -> Bool {
        destination.scheme == url.scheme && destination.host == url.host && destination.port == url.port &&
            destination.user == nil && destination.password == nil &&
            URLComponents(url: destination, resolvingAgainstBaseURL: false)?.percentEncodedPath.hasPrefix(cookie.path) == true
    }
}

struct PhoneDirectory: Decodable {
    struct Application: Decodable {
        let id: String
        let ownerAccountId: String
    }
    struct Worker: Decodable, Equatable, Sendable {
        let id: String
        let guid: String?
        let name: String?
        let online: Bool
    }
    let code: Int
    let app: Application?
    let workers: [Worker]

    func verifiedApplication(appId: String?, accountId: String?) throws -> Application {
        guard code == 0, let app, !app.id.isEmpty, !app.ownerAccountId.isEmpty,
              appId == nil || appId == app.id, accountId == nil || accountId == app.ownerAccountId else {
            throw RelayPhoneError.accountMismatch
        }
        return app
    }
}

struct PhoneAccountApplications: Decodable {
    struct Account: Decodable { let id: String }
    struct Application: Decodable, Identifiable {
        let id: String
        let name: String?
        let ownerAccountId: String?
        let enabled: Bool?
        let token: String?
    }
    let account: Account
    let apps: [Application]
    var available: [Application] {
        apps.filter { $0.ownerAccountId == account.id && $0.enabled == true && !$0.id.isEmpty && $0.token?.isEmpty == false }
    }
}

struct PhoneRoute: Codable, Equatable {
    let id: String
    let name: String?
    let personaDisplayName: String?
    let agentRoleId: String?
    let personaSourceWorkerId: String?
    let avatarConfigured: Bool?
    let avatarVersion: String?
    let voiceCallProtocol: Int?
    let enabled: Bool?
    let isPersonaOnly: Bool?
    let messageAdapters: [String]?
    let messageAdaptersDisabled: [String]?

    var chatAllowed: Bool {
        !id.isEmpty && enabled == true && isPersonaOnly != true
            && messageAdapters?.contains(where: { $0.lowercased() == "rabilink" }) == true
            && messageAdaptersDisabled?.contains(where: { $0.lowercased() == "rabilink" }) != true
    }
}

struct PhoneCatalog: Codable, Equatable {
    let name: String
    let routes: [PhoneRoute]
}

private struct PhoneCatalogRequest: Encodable {
    struct Request: Encodable {
        let method = "GET"
        let path: String
        let headers = ["content-type": "application/json; charset=utf-8"]
    }
    let targetDeviceId: String
    let request: Request
}

struct PhoneCatalogEnvelope: Decodable {
    struct DataEnvelope: Decodable {
        struct Result: Decodable {
            struct CatalogResponse: Decodable {
                struct RouteData: Decodable { let routes: [PhoneRoute]? }
                let code: Int?
                let ok: Bool?
                let data: RouteData?
                let routes: [PhoneRoute]?
            }
            let ok: Bool
            let uncertain: Bool?
            let data: CatalogResponse?
        }
        let structuredContent: Result
    }
    let data: DataEnvelope

    func routes() throws -> [PhoneRoute] {
        let result = data.structuredContent
        guard result.ok, result.uncertain != true, let response = result.data,
              response.ok != false, (response.code ?? 0) == 0,
              let routes = response.data?.routes ?? response.routes else { throw RelayPhoneError.invalidResponse }
        return routes.filter(\.chatAllowed)
    }
}

private struct PhoneQuestionAnswerRequest: Encodable {
    let sourceDeviceId: String
    let questionId: String
    let questionOptionId: String
    let clientMessageId: String
    let text: String
    let questionSkipped: Bool
}

private struct PhoneDeliveryReceipt: Encodable {
    let deviceId: String
    let deliveryId: String
    let deviceKind = "phone"
    let state = "delivered"
}

/// Only complete event blocks wake the channel. Other phone events do not trigger location reads.
struct PhoneRelayEvents {
    struct Frame {
        let type: String
        let taskId: String?
    }

    private struct TaskReceiptPayload: Decodable { let taskId: String }
    private var event: String?
    private var taskId: String?
    private var bytes: [UInt8] = []
    private var skippedLine = false

    mutating func read(byte: UInt8) -> Frame? {
        guard byte == 10 else {
            if bytes.count < 512 { bytes.append(byte) }
            else { skippedLine = true }
            return nil
        }
        defer { bytes.removeAll(keepingCapacity: true); skippedLine = false }
        guard !skippedLine else { return nil }
        if bytes.last == 13 { bytes.removeLast() }
        return read(line: String(decoding: bytes, as: UTF8.self))
    }

    private mutating func read(line: String) -> Frame? {
        if line.isEmpty {
            defer { event = nil; taskId = nil }
            return event.map { Frame(type: $0, taskId: taskId) }
        }
        if line.hasPrefix("event:") {
            event = line.dropFirst("event:".count).trimmingCharacters(in: .whitespaces)
        } else if event == PhoneRelayEndpoint.taskReceiptEvent, line.hasPrefix("data:") {
            taskId = (try? JSONDecoder().decode(TaskReceiptPayload.self, from: Data(line.dropFirst("data:".count).utf8)))?.taskId
        }
        return nil
    }
}

struct PhoneLocationInput: Decodable, Sendable {
    var maxAgeMs: Int? = nil
    var waitMs: Int? = nil
    var includePlace: Bool? = nil
    var enabled: Bool? = nil

    var maxAge: TimeInterval { TimeInterval(max(1_000, min(120_000, maxAgeMs ?? 30_000))) / 1_000 }

    func sampleBudget(remainingMs: Int) -> Int {
        // Leave time to submit the result on its original lease.
        min(max(100, min(waitMs ?? 8_000, 10_000)), max(0, max(0, remainingMs) - 350))
    }
}

struct PhoneLocationClaim: Decodable, Sendable {
    let id: String
    let action: String
    let remainingMs: Int
    let input: PhoneLocationInput
}

struct PhoneClaimEnvelope: Decodable {
    let code: Int
    let data: PhoneLocationClaim?
}

private struct PhoneClaimRequest: Encodable { let phoneId: String }

private struct PhoneResultRequest: Encodable {
    let phoneId: String
    let requestId: String
    let status: Int
    let result: PhoneReply
}

enum LocationPermission: String, Encodable, Equatable, Sendable { case none, approximate, precise }

enum LocationReadState: String, Encodable, Sendable {
    case ok, timeout
    case featureDisabled = "feature-disabled"
    case permissionRequired = "permission-required"
    case permissionChanged = "permission-changed"
    case locationDisabled = "location-disabled"
    case foregroundRequired = "foreground-required"
}

struct PhoneLocationSettings: Encodable, Sendable {
    let enabled: Bool
    let permission: LocationPermission
}

struct PhoneLocationReading: Encodable, Sendable {
    let state: LocationReadState
    var latitude: Double? = nil
    var longitude: Double? = nil
    var coordinateSystem: String? = nil
    var observedAt: String? = nil
    var accuracyMeters: Double? = nil
    var provider: String? = nil
    var precision: LocationPermission? = nil
    var placeState: String? = nil
}

enum PhoneReply: Encodable, Sendable {
    case settings(PhoneLocationSettings), reading(PhoneLocationReading), invalidAction

    var status: Int { if case .invalidAction = self { return 400 }; return 200 }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .settings(value):
            try container.encode(0, forKey: .code)
            try container.encode(value, forKey: .data)
        case let .reading(value):
            try container.encode(0, forKey: .code)
            try container.encode(value, forKey: .data)
        case .invalidAction:
            try container.encode(-1, forKey: .code)
            try container.encode("PHONE_LOCATION_REQUEST_INVALID", forKey: .errorCode)
        }
    }

    private enum CodingKeys: String, CodingKey { case code, data, errorCode }
}
