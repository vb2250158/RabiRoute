import AVFoundation
import CryptoKit
import Foundation
import SQLite3

struct PhoneRecordedPoint: Sendable {
    let time: Date
    let latitude: Double
    let longitude: Double
    let accuracy: Double
}

struct PhoneRecordingEntry: Identifiable, Sendable {
    enum Content: Sendable {
        case audio(URL, TimeInterval)
        case location(PhoneRecordedPoint)
    }
    let id: Int64
    let date: Date
    let content: Content
    let note: String?
}

enum PhoneRecordingFilter: Int, CaseIterable {
    case all, audio, location
    var label: String {
        switch self {
        case .all: return "全部类型"
        case .audio: return "录音"
        case .location: return "位置"
        }
    }
}

/// The index contains only finalized segments. A file left between stop and commit
/// is recovered on the next open. No API credentials or coordinates in filenames.
actor PhoneRecordingStore {
    private let directory: URL
    private let database: OpaquePointer

    static func open(_ login: PhoneLogin) async throws -> PhoneRecordingStore {
        try await Task.detached(priority: .utility) {
            let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                   appropriateFor: nil, create: true)
            let key = [login.address, login.accountId, login.appId].joined(separator: "\u{0}")
            let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
            var directory = base.appendingPathComponent("recordings-" + digest, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            return try PhoneRecordingStore(directory: directory)
        }.value
    }

    private init(directory: URL) throws {
        self.directory = directory
        var db: OpaquePointer?
        let result = sqlite3_open(directory.appendingPathComponent("history.sqlite").path, &db)
        guard result == SQLITE_OK, let db else {
            sqlite3_close(db)
            throw CocoaError(.fileWriteUnknown)
        }
        let schema = """
        CREATE TABLE IF NOT EXISTS entries (
          id INTEGER PRIMARY KEY, time REAL NOT NULL, audio TEXT UNIQUE, duration REAL,
          latitude REAL, longitude REAL, accuracy REAL
        );
        CREATE INDEX IF NOT EXISTS entries_by_time ON entries(time,id);
        CREATE TABLE IF NOT EXISTS annotations (entry INTEGER PRIMARY KEY REFERENCES entries(id), value TEXT NOT NULL);
        """
        guard sqlite3_exec(db, schema, nil, nil, nil) == SQLITE_OK else {
            sqlite3_close(db)
            throw CocoaError(.fileWriteUnknown)
        }
        database = db
    }

    deinit { sqlite3_close(database) }

    private func statement<T>(_ sql: String, body: (OpaquePointer) throws -> T) throws -> T {
        var query: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &query, nil) == SQLITE_OK, let query else {
            throw CocoaError(.fileReadCorruptFile)
        }
        defer { sqlite3_finalize(query) }
        return try body(query)
    }

    private func insert(_ query: OpaquePointer) throws {
        guard sqlite3_step(query) == SQLITE_DONE else {
            throw CocoaError(sqlite3_errcode(database) == SQLITE_FULL ? .fileWriteOutOfSpace : .fileWriteUnknown)
        }
    }

    func append(_ point: PhoneRecordedPoint) throws {
        try statement("INSERT INTO entries (time,latitude,longitude,accuracy) VALUES (?,?,?,?)") { query in
            sqlite3_bind_double(query, 1, point.time.timeIntervalSince1970)
            sqlite3_bind_double(query, 2, point.latitude)
            sqlite3_bind_double(query, 3, point.longitude)
            sqlite3_bind_double(query, 4, point.accuracy)
            try insert(query)
        }
    }

    nonisolated func newClip() -> URL {
        let millis = Int64(Date().timeIntervalSince1970 * 1000)
        return directory.appendingPathComponent("\(millis)-\(UUID().uuidString).m4a")
    }

    private func audioURL(_ name: String) -> URL? {
        guard name.hasSuffix(".m4a"), let divider = name.firstIndex(of: "-"),
              Int64(name[..<divider]) != nil,
              UUID(uuidString: String(name[name.index(after: divider)...].dropLast(4))) != nil else { return nil }
        return directory.appendingPathComponent(name)
    }

    @discardableResult
    func finish(_ url: URL) throws -> Int64? {
        let name = url.lastPathComponent
        guard audioURL(name)?.standardizedFileURL == url.standardizedFileURL,
              let date = name.split(separator: "-").first.flatMap({ Double($0) }) else {
            throw CocoaError(.fileWriteInvalidFileName)
        }
        let file = try AVAudioFile(forReading: url)
        let duration = Double(file.length) / file.processingFormat.sampleRate
        guard duration.isFinite, duration > 0 else { throw CocoaError(.fileReadCorruptFile) }
        try statement("INSERT INTO entries (time,audio,duration) VALUES (?,?,?) ON CONFLICT(audio) DO NOTHING") { query in
            sqlite3_bind_double(query, 1, date / 1000)
            sqlite3_bind_double(query, 3, duration)
            try name.withCString { text in
                sqlite3_bind_text(query, 2, text, -1, nil)
                defer { sqlite3_clear_bindings(query) }
                try insert(query)
            }
        }
        return sqlite3_changes(database) == 1 ? sqlite3_last_insert_rowid(database) : nil
    }

    func annotate(_ id: Int64, with text: String) throws {
        try statement("INSERT OR REPLACE INTO annotations (entry,value) VALUES (?,?)") { query in
            sqlite3_bind_int64(query, 1, id)
            try text.withCString { value in
                sqlite3_bind_text(query, 2, value, -1, nil)
                defer { sqlite3_clear_bindings(query) }
                try insert(query)
            }
        }
    }

    func annotation(_ id: Int64) throws -> String? {
        try statement("SELECT value FROM annotations WHERE entry=?") { query in
            sqlite3_bind_int64(query, 1, id)
            switch sqlite3_step(query) {
            case SQLITE_DONE: return nil
            case SQLITE_ROW: return sqlite3_column_text(query, 0).map { String(cString: $0) }
            default: throw CocoaError(.fileReadCorruptFile)
            }
        }
    }

    func recover() throws -> Int {
        var skipped = 0
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isSymbolicLinkKey])
        try statement("SELECT 1 FROM entries WHERE audio=?") { query in
            for file in files where file.pathExtension == "m4a" {
                try Task.checkCancellation()
                let found = file.lastPathComponent.withCString { text in
                    sqlite3_bind_text(query, 1, text, -1, nil)
                    let code = sqlite3_step(query)
                    sqlite3_reset(query)
                    sqlite3_clear_bindings(query)
                    return code
                }
                if found == SQLITE_ROW { continue }
                guard found == SQLITE_DONE else { throw CocoaError(.fileReadCorruptFile) }
                do {
                    guard try file.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else { continue }
                    try finish(file)
                } catch { skipped += 1 }
            }
        }
        return skipped
    }

    func entries(day: DateInterval, filter: PhoneRecordingFilter, limit: Int) throws -> [PhoneRecordingEntry] {
        var sql = "SELECT id,time,audio,duration,latitude,longitude,accuracy,value FROM entries LEFT JOIN annotations ON entry=id WHERE time >= ? AND time < ?"
        if filter != .all { sql += filter == .audio ? " AND audio IS NOT NULL" : " AND audio IS NULL" }
        sql += " ORDER BY time DESC,id DESC LIMIT ?"
        return try statement(sql) { query in
            sqlite3_bind_double(query, 1, day.start.timeIntervalSince1970)
            sqlite3_bind_double(query, 2, day.end.timeIntervalSince1970)
            sqlite3_bind_int64(query, 3, Int64(limit))
            var rows: [PhoneRecordingEntry] = []
            while true {
                try Task.checkCancellation()
                let result = sqlite3_step(query)
                if result == SQLITE_DONE { return rows }
                guard result == SQLITE_ROW else { throw CocoaError(.fileReadCorruptFile) }
                let date = Date(timeIntervalSince1970: sqlite3_column_double(query, 1))
                let content: PhoneRecordingEntry.Content
                if let name = sqlite3_column_text(query, 2) {
                    guard let url = audioURL(String(cString: name)) else { continue }
                    content = .audio(url, sqlite3_column_double(query, 3))
                } else {
                    content = .location(PhoneRecordedPoint(time: date, latitude: sqlite3_column_double(query, 4),
                        longitude: sqlite3_column_double(query, 5), accuracy: sqlite3_column_double(query, 6)))
                }
                let note = sqlite3_column_text(query, 7).map { String(cString: $0) }
                rows.append(PhoneRecordingEntry(id: sqlite3_column_int64(query, 0), date: date, content: content, note: note))
            }
        }
    }

    func track(day: DateInterval) throws -> Data? {
        let points = try entries(day: day, filter: .location, limit: -1)
        guard !points.isEmpty else { return nil }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var result = Data(#"{"type":"FeatureCollection","features":["#.utf8)
        for (index, entry) in points.reversed().enumerated() {
            try Task.checkCancellation()
            guard case .location(let point) = entry.content else { continue }
            let geometry: [String: Any] = ["type": "Point", "coordinates": [point.longitude, point.latitude]]
            let details: [String: Any] = ["time": formatter.string(from: point.time),
                "accuracyMeters": point.accuracy, "provider": "core-location", "address": entry.note.map { $0 as Any } ?? NSNull()]
            if index > 0 { result.append(0x2c) }
            result.append(try JSONSerialization.data(withJSONObject: ["type": "Feature", "geometry": geometry, "properties": details]))
        }
        result.append(contentsOf: "]}".utf8)
        return result
    }
}
