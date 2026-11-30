import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

enum RelayPhoneError: LocalizedError {
    case invalidAddress, invalidCredential, invalidResponse, unsupportedRelay, refused, disconnected, credentialStorage

    var errorDescription: String? {
        switch self {
        case .invalidAddress: return "请输入有效的 Relay 地址。"
        case .invalidCredential: return "请输入 RabiLink 应用令牌。"
        case .invalidResponse: return "Relay 返回了无法识别的响应。"
        case .unsupportedRelay: return "这个 Relay 版本尚未支持手机能力声明。"
        case .refused: return "Relay 拒绝了连接，请核对应用令牌。"
        case .disconnected: return "Relay 连接已断开。"
        case .credentialStorage: return "无法保存应用令牌，请检查手机的钥匙串。"
        }
    }
}

struct PhoneRelayEndpoint: Sendable {
    static let locationEvent = "phone_location_available"
    private let base: URL
    private let token: String
    private let phoneId: String
    private let secret: String

    init(address: String, token: String, phoneId: String, secret: String) throws {
        guard let components = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = components.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil, let url = components.url else {
            throw RelayPhoneError.invalidAddress
        }
        let credential = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !credential.isEmpty, credential.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw RelayPhoneError.invalidCredential
        }
        self.base = url
        self.token = credential
        self.phoneId = phoneId
        self.secret = secret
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
        return request
    }

    func claim() throws -> URLRequest {
        try locationRequest("claim", body: PhoneClaimRequest(phoneId: phoneId))
    }

    func questions(after cursor: String) -> URLRequest {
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

    func reply(to claim: PhoneLocationClaim, response: PhoneReply) throws -> URLRequest {
        try locationRequest("result", body: PhoneResultRequest(phoneId: phoneId, requestId: claim.id,
                                                                status: response.status, result: response))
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
        guard (200..<300).contains(http.statusCode) else { throw RelayPhoneError.invalidResponse }
        return http
    }
}

struct PhoneQuestionPage: Decodable {
    let code: Int
    let nextCursor: String
    let cursorReset: Bool?
    let messages: [PhoneQuestion]
}

struct PhoneQuestion: Decodable, Identifiable {
    struct Option: Decodable, Identifiable {
        let id: String
        let label: String
    }

    let id: String
    let text: String
    let deliveryId: String?
    let questionOptions: [Option]?
    let questionAnswered: Bool?
}

struct PhoneQuestionAnswer {
    let questionId: String
    let optionId: String
    let clientMessageId = "ios-question-" + UUID().uuidString.lowercased()
    let text: String
    let skipped: Bool
}

private struct PhoneQuestionAnswerRequest: Encodable {
    let sourceDeviceId: String
    let questionId: String
    let questionOptionId: String
    let clientMessageId: String
    let text: String
    let questionSkipped: Bool
}

/// Only complete event blocks wake the channel. Other phone events do not trigger location reads.
struct PhoneRelayEvents {
    private var event: String?
    private var bytes: [UInt8] = []
    private var skippedLine = false

    mutating func read(byte: UInt8) -> String? {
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

    private mutating func read(line: String) -> String? {
        if line.isEmpty {
            defer { event = nil }
            return event
        }
        if line.hasPrefix("event:") {
            event = line.dropFirst("event:".count).trimmingCharacters(in: .whitespaces)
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
