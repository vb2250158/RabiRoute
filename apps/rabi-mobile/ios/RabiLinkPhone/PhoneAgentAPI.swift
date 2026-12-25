import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

typealias PhoneAgentObject = [String: Any]

extension Dictionary where Key == String, Value == Any {
    func field(_ key: String) -> String? {
        guard let value = self[key] as? String, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return value
    }

    func objects(_ key: String) -> [PhoneAgentObject] {
        (self[key] as? [Any] ?? []).compactMap { $0 as? PhoneAgentObject }
    }

    func number(_ key: String) -> Int? {
        (self[key] as? Int) ?? field(key).flatMap(Int.init)
    }
}

/// Only native request builders supply the API route. Never accept an absolute URL from the directory.
struct PhoneAgentCall {
    enum WriteMethod: String { case post = "POST", put = "PUT", patch = "PATCH" }
    let path: [String]
    var query: [URLQueryItem] = []
    var body: PhoneAgentObject? = nil
    var idempotencyKey: String? = nil
    var writeMethod: WriteMethod = .post

    func request(in session: PhoneAgentWebSession) throws -> URLRequest {
        guard var parts = URLComponents(url: session.url, resolvingAgainstBaseURL: false),
              !path.isEmpty else { throw RelayPhoneError.invalidAddress }
        parts.fragment = nil
        parts.query = nil
        parts.path = ""
        guard let origin = parts.string else { throw RelayPhoneError.invalidAddress }
        let characters = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let escaped = try path.map { value -> String in
            guard !value.isEmpty, value != ".", value != "..",
                  let encoded = value.addingPercentEncoding(withAllowedCharacters: characters)
            else { throw RelayPhoneError.invalidAddress }
            return encoded
        }
        parts.percentEncodedPath = session.cookie.path + "api/" + escaped.joined(separator: "/")
        if !query.isEmpty {
            parts.queryItems = query
            parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        }
        guard let address = parts.url, session.includes(address) else { throw RelayPhoneError.invalidAddress }
        var request = URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        request.httpShouldHandleCookies = false
        request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: [session.cookie])
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpMethod = writeMethod.rawValue
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(origin, forHTTPHeaderField: "Origin")
            request.setValue(idempotencyKey ?? UUID().uuidString, forHTTPHeaderField: "Idempotency-Key")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }
}

struct PhoneAgentResponse {
    let status: Int
    let body: PhoneAgentObject

    var successful: Bool {
        (200..<300).contains(status) && body.number("code") == 0 && body["uncertain"] as? Bool != true
    }

    func checked() throws -> PhoneAgentObject {
        if status == 401 || status == 403 { throw RelayPhoneError.refused }
        guard (200..<300).contains(status) else { throw RelayPhoneError.requestRejected(status) }
        guard successful else { throw RelayPhoneError.invalidResponse }
        return body
    }

    func data() throws -> PhoneAgentObject {
        guard let data = try checked()["data"] as? PhoneAgentObject else { throw RelayPhoneError.invalidResponse }
        return data
    }
}

extension PhoneAgentWebSession {
    func perform(_ call: PhoneAgentCall, transport: URLSession) async throws -> PhoneAgentResponse {
        let request = try call.request(in: self)
        try Task.checkCancellation()
        let (data, response) = try await transport.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, let address = http.url,
              includes(address), !(300..<400).contains(http.statusCode) else { throw RelayPhoneError.invalidResponse }
        guard let body = try? JSONSerialization.jsonObject(with: data) as? PhoneAgentObject else {
            try PhoneRelayEndpoint.verifyResponse(response)
            throw RelayPhoneError.invalidResponse
        }
        return PhoneAgentResponse(status: http.statusCode, body: body)
    }
}

/// One instance per verified account, connection and PC. Navigating to a tool while the
/// directory is loading must not open a second session or cancel one another's credential.
@MainActor
final class PhoneAgentCredential {
    private var ready: PhoneAgentWebSession?
    private var opening: Task<PhoneAgentWebSession, Error>?

    func session(open: @escaping @MainActor () async throws -> PhoneAgentWebSession) async throws -> PhoneAgentWebSession {
        try Task.checkCancellation()
        if let ready { return ready }
        if let opening { return try await opening.value }
        let task = Task { try await open() }
        opening = task
        defer { opening = nil }
        let result = try await task.value
        ready = result
        return result
    }

    func invalidate(_ used: PhoneAgentWebSession) {
        // A delayed 401 from a previous session must not invalidate a newer credential.
        if ready?.cookie.path == used.cookie.path { ready = nil }
    }
}

struct PhoneAgentAPI {
    let perform: (PhoneAgentCall) async throws -> PhoneAgentResponse

    func overview() async throws -> PhoneAgentDirectory {
        let call = PhoneAgentCall(path: ["agent", "thread-directory"], query: [
            .init(name: "scope", value: "local"), .init(name: "view", value: "overview"),
            .init(name: "limit", value: "30")
        ])
        return try await PhoneAgentDirectory(overview: perform(call).data())
    }

    func more(_ previous: PhoneAgentDirectory) async throws -> PhoneAgentDirectory {
        guard let offset = previous.next else { return previous }
        let call = PhoneAgentCall(path: ["agent", "thread-directory"], query: [
            .init(name: "scope", value: "local"), .init(name: "offset", value: String(offset)),
            .init(name: "limit", value: "100")
        ])
        return try await previous.appending(perform(call).data(), offset: offset)
    }

    func usage(_ period: PhoneAgentUsage.Period) async throws -> PhoneAgentUsage {
        let call = PhoneAgentCall(path: ["agent-usage", "snapshot"], query: [
            .init(name: "from", value: period.first), .init(name: "to", value: period.last),
            .init(name: "timeZone", value: period.zone)
        ])
        return try await PhoneAgentUsage(perform(call).data(), period: period)
    }
}

struct PhoneAgentSource: Hashable {
    let id: String
    let provider: String
    let instance: String
    let agent: String
    let host: Bool

    init?(_ record: PhoneAgentObject) {
        guard record.field("deviceId") == nil,
              let id = record.field("sourceId"), id.range(of: #"\A[a-f0-9]{32}\z"#, options: .regularExpression) != nil,
              let provider = record.field("provider"), let instance = record.field("instanceId"),
              let agent = record.field("agentId") else { return nil }
        let host = record["host"] as? Bool == true
        guard !host || agent == "local:" + provider || (provider == "dsh" && agent.hasPrefix("local:dsh:")) else { return nil }
        self.id = id
        self.provider = provider
        self.instance = instance
        self.agent = agent
        self.host = host
    }

    var binding: PhoneAgentObject? { host ? nil : ["instanceId": instance, "agentId": agent] }
}

struct PhoneAgentThread: Identifiable, Hashable {
    let source: PhoneAgentSource
    let thread: String
    let title: String
    let owner: String
    let state: String
    let updated: Date?
    let workspace: String
    let directory: String?
    var id: String { source.id + ":" + thread }

    init?(_ row: PhoneAgentObject, source: PhoneAgentSource, owner: String, newlyCreated: Bool = false) {
        guard let thread = row.field("id"), thread.utf16.count <= 4096, row["archived"] as? Bool != true,
              row.field("deviceId") == nil,
              row.field("sourceId").map({ $0 == source.id }) ?? true,
              row.field("instanceId").map({ $0 == source.instance }) ?? true,
              row.field("provider").map({ $0 == source.provider }) ?? true,
              !(source.host && source.provider == "codex" && row["rootSession"] as? Bool != true &&
                !(newlyCreated && row["rootSession"] == nil))
        else { return nil }
        let title = row.field("title")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let bare = title.isEmpty || title.caseInsensitiveCompare(thread) == .orderedSame ||
            UUID(uuidString: title) != nil || title.range(of: #"(?i)\A[a-f0-9]{32,64}\z"#, options: .regularExpression) != nil
        self.title = bare ? "未命名会话" : String(title.prefix(512))
        self.source = source
        self.owner = owner
        self.thread = thread
        self.state = row.field("state") ?? ""
        self.directory = row.field("cwd")
        self.workspace = directory?.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        self.updated = row.field("updatedAt").flatMap { value in
            (try? Date(value, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ??
            (try? Date(value, strategy: .iso8601))
        }
    }
}

struct PhoneAgentDirectory {
    private var owners: [String: PhoneAgentSource] = [:]
    private var labels: [String: String] = [:]
    private var indexed: [String: PhoneAgentThread] = [:]
    private(set) var rows: [PhoneAgentThread] = []
    private(set) var unavailable: [String] = []
    private(set) var next: Int?
    let ready: Bool

    var clients: [PhoneAgentClient] {
        owners.values.filter { $0.host && $0.provider != "deviceAgent" }.map { source in
            let paths = Set(rows.lazy.filter { $0.source == source }.compactMap(\.directory))
            return PhoneAgentClient(source: source, label: labels[source.id] ?? source.provider,
                                    workspaces: paths.sorted())
        }.sorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }
    }

    mutating func includeCreated(_ thread: PhoneAgentThread) {
        guard owners[thread.source.id] == thread.source else { return }
        indexed[thread.id] = thread
        rank()
    }

    init(overview: PhoneAgentObject) throws {
        guard overview["sources"] is [Any] else { throw RelayPhoneError.invalidResponse }
        ready = overview["ready"] as? Bool == true
        let sources = overview.objects("sources").filter { $0.field("deviceId") == nil && $0.field("state") != "unsupported" }
        let hosts = Dictionary(grouping: sources.filter { $0["host"] as? Bool == true }, by: { $0.field("provider") ?? "" })
        var seen = Set<String>()
        for record in sources {
            guard let source = PhoneAgentSource(record), seen.insert(source.id).inserted else { continue }
            let label = record.field("label") ?? source.provider
            guard !source.host || hosts[source.provider]?.count == 1,
                  record.field("state") == "ready", let items = record["items"] as? [Any],
                  !items.isEmpty || record["hasMore"] as? Bool != true
            else { unavailable.append(label); continue }
            owners[source.id] = source
            labels[source.id] = label
            if record["hasMore"] as? Bool == true { next = 0 }
            for item in record.objects("items") {
                guard let row = PhoneAgentThread(item, source: source, owner: label) else { continue }
                indexed[row.id] = row
            }
        }
        rank()
    }

    func appending(_ result: PhoneAgentObject, offset: Int) throws -> Self {
        guard next == offset, result["threads"] is [Any], result["sources"] is [Any] else {
            throw RelayPhoneError.invalidResponse
        }
        var directory = self
        let current = Set(result.objects("sources").compactMap { item -> PhoneAgentSource? in
            guard item.field("state") == "ready", let source = PhoneAgentSource(item),
                  owners[source.id] == source else { return nil }
            return source
        })
        for item in result.objects("threads") {
            guard let key = item.field("sourceId"), let source = owners[key], current.contains(source),
                  item.field("provider") == source.provider, item.field("instanceId") == source.instance,
                  let row = PhoneAgentThread(item, source: source, owner: labels[key] ?? source.provider) else { continue }
            directory.indexed[row.id] = row
        }
        directory.next = result.number("nextOffset").flatMap { $0 > offset ? $0 : nil }
        directory.rank()
        return directory
    }

    private mutating func rank() {
        rows = indexed.values.sorted { left, right in
            if (left.state == "running") != (right.state == "running") { return left.state == "running" }
            if left.updated != right.updated { return (left.updated ?? .distantPast) > (right.updated ?? .distantPast) }
            return left.id < right.id
        }
    }
}

struct PhoneAgentUsage {
    /// The owning screen supplies the account/PC boundary. Retain only the three summaries,
    /// never the raw model-call rows, and require an exact set of days in the same time zone.
    struct Recent {
        private var samples: [Int: (report: PhoneAgentUsage, received: Date)] = [:]

        mutating func remember(_ report: PhoneAgentUsage, now: Date = Date()) {
            guard report.hasReport, [1, 7, 30].contains(report.period.dates.count) else { return }
            samples[report.period.dates.count] = (report, now)
        }

        func value(for period: Period, now: Date = Date()) -> PhoneAgentUsage? {
            guard let entry = samples[period.dates.count], period == entry.report.period,
                  (0..<30).contains(now.timeIntervalSince(entry.received)) else { return nil }
            return entry.report
        }
    }

    struct Period: Equatable {
        let dates: [String]
        let zone: String
        var first: String { dates.first ?? "" }
        var last: String { dates.last ?? "" }

        init(days: Int, end: Date = Date(), zone: TimeZone = .current) {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone
            let format = DateFormatter()
            format.locale = Locale(identifier: "en_US_POSIX")
            format.calendar = calendar
            format.timeZone = zone
            format.dateFormat = "yyyy-MM-dd"
            dates = (0..<max(1, days)).reversed().compactMap {
                calendar.date(byAdding: .day, value: -$0, to: end).map(format.string(from:))
            }
            self.zone = zone.identifier
        }
    }

    let period: Period
    let collecting: Bool
    private let indexed: Bool
    var hasReport: Bool { !collecting || indexed || !byDay.isEmpty }
    let partial: Bool
    private(set) var input = 0
    private(set) var output = 0
    private(set) var byAgent: [String: Int] = [:]
    private(set) var byDay: [String: Int] = [:]

    init(_ data: PhoneAgentObject, period: Period) throws {
        guard data.field("state") != "unavailable", data["rows"] is [Any] else { throw RelayPhoneError.invalidResponse }
        self.period = period
        self.collecting = data["refreshing"] as? Bool == true || data.field("state") == "collecting"
        self.indexed = data.field("indexedAt") != nil
        self.partial = data.objects("sources").contains { $0.field("state") == "partial" }
        let days = Set(period.dates)
        for item in data.objects("rows") {
            guard let day = item.field("day"), days.contains(day),
                  let read = item.number("input"), let written = item.number("output"),
                  read >= 0, written >= 0, read <= Int.max - written,
                  read + written <= Int.max - input - output else { continue }
            // Cached input is already included in the input count.
            input += read
            output += written
            byAgent[item.field("agent") ?? "未命名", default: 0] += read + written
            byDay[day, default: 0] += read + written
        }
    }
}
