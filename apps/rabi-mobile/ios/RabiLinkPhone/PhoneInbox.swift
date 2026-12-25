import CryptoKit
import Foundation
import UniformTypeIdentifiers

enum PhoneAttachmentSource: Sendable {
    case imported(URL)
    case recorded(URL, name: String)
    case photo(PhoneRoleChatPhoto)

    var url: URL {
        switch self {
        case let .imported(url), let .recorded(url, _): return url
        case let .photo(photo): return photo.url
        }
    }

    var fileName: String {
        switch self {
        case let .imported(url): return url.lastPathComponent
        case let .recorded(_, name): return name
        case let .photo(photo): return photo.url.lastPathComponent
        }
    }
}

struct PhoneInbox: Codable, Sendable {
    struct QueuedAnswer: Codable {
        let answer: PhoneQuestionAnswer
        var failure: String? = nil
    }

    var messages: [String: PhoneMessage] = [:]
    var pending: [String: QueuedAnswer] = [:]
    private var queuedText: [String: PhoneOutgoingMessage]?
    private var savedDrafts: [String: String]?
    private var savedCatalogs: [String: PhoneCatalog]?
    var syncedRoles: [String: PhoneRoleChatLedger]?
    private var pinnedChannels: Set<String>?
    private var readThrough: [String: Double]?

    var outgoing: [String: PhoneOutgoingMessage] {
        get { queuedText ?? [:] }
        set { queuedText = newValue }
    }

    var drafts: [String: String] {
        get { savedDrafts ?? [:] }
        set { savedDrafts = newValue }
    }

    var catalogs: [String: PhoneCatalog] {
        get { savedCatalogs ?? [:] }
        set { savedCatalogs = newValue }
    }

    var pinned: Set<String> {
        get { pinnedChannels ?? [] }
        set { pinnedChannels = newValue }
    }

    var readTimes: [String: Double] {
        get { readThrough ?? [:] }
        set { readThrough = newValue }
    }

    mutating func merge(_ incoming: [PhoneMessage]) {
        for var message in incoming where !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            !message.downloadable.isEmpty {
            if messages[message.id]?.questionAnswered == true { message.questionAnswered = true }
            message.receiptClosed = messages[message.id]?.receiptClosed
            if message.questionAnswered == true { pending.removeValue(forKey: message.id) }
            messages[message.id] = message
        }
    }

    var unconfirmedDownloads: [PhoneMessage] {
        messages.values.filter { $0.receiptClosed != true && $0.deliveryId?.isEmpty == false }
            .sorted { ($0.createdAt ?? 0) < ($1.createdAt ?? 0) }
    }

    mutating func markAnswered(_ id: String) {
        messages[id]?.questionAnswered = true
        pending.removeValue(forKey: id)
    }
}

struct PhoneInboxStore: Sendable {
    struct ComputerPreview: Codable, Equatable, Sendable {
        let id: String
        let name: String?
    }

    private static let computerPreviewLimit = 100
    let url: URL
    let mediaCache: URL

    init(address: String, credential: String) throws {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                    appropriateFor: nil, create: true)
        let digest = SHA256.hash(data: Data((address + "\u{0}" + credential).utf8))
        let name = digest.map { String(format: "%02x", $0) }.joined()
        url = directory.appendingPathComponent("relay-inbox-\(name).json")
        mediaCache = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask,
                                                 appropriateFor: nil, create: true)
            .appendingPathComponent("relay-media-\(name)", isDirectory: true)
    }

    func load() throws -> PhoneInbox {
        do {
            try Task.checkCancellation()
            let data = try Data(contentsOf: url)
            try Task.checkCancellation()
            let inbox = try JSONDecoder().decode(PhoneInbox.self, from: data)
            try Task.checkCancellation()
            let staged = (try? FileManager.default.contentsOfDirectory(atPath: stagingDirectory.path)) ?? []
            for id in staged {
                try Task.checkCancellation()
                if let item = inbox.outgoing[id], item.eventId != nil || item.terminal {
                    discardStagedAttachment(id)
                }
            }
            return inbox
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return PhoneInbox()
        }
    }

    func save(_ inbox: PhoneInbox) throws {
        try JSONEncoder().encode(inbox).write(to: url, options: [.atomic, .completeFileProtection])
    }

    private var computerCacheURL: URL { url.deletingPathExtension().appendingPathExtension("computers.json") }

    func loadComputerPreviews() -> [ComputerPreview]? {
        guard let data = try? Data(contentsOf: computerCacheURL) else { return nil }
        return try? JSONDecoder().decode([ComputerPreview].self, from: data)
    }

    func saveComputerPreviews(_ workers: [PhoneDirectory.Worker]) throws {
        let rows = workers.prefix(Self.computerPreviewLimit).map {
            ComputerPreview(id: $0.id, name: $0.name.map { String($0.prefix(200)) })
        }
        guard rows != loadComputerPreviews() else { return }
        try JSONEncoder().encode(rows).write(to: computerCacheURL, options: [.atomic, .completeFileProtection])
    }

    func mediaURL(_ attachment: PhoneAttachment) throws -> URL {
        guard attachment.valid else { throw RelayPhoneError.invalidResponse }
        return mediaCache.appendingPathComponent(attachment.id, isDirectory: true).appendingPathComponent(attachment.fileName)
    }

    func stagedAttachmentURL(_ id: String) throws -> URL {
        guard id.range(of: #"^phone-text-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$"#, options: .regularExpression) != nil else {
            throw RelayPhoneError.attachmentUnavailable
        }
        return stagingDirectory.appendingPathComponent(id)
    }

    private var stagingDirectory: URL { url.deletingPathExtension().appendingPathExtension("uploads") }

    func voiceMemoDirectory(workerId: String, route: String) -> URL {
        let digest = SHA256.hash(data: Data((workerId + "\u{0}" + route).utf8))
        let key = digest.map { String(format: "%02x", $0) }.joined()
        return url.deletingPathExtension().appendingPathExtension("recordings").appendingPathComponent(key, isDirectory: true)
    }

    func stageAttachment(_ source: PhoneAttachmentSource, id: String,
                         maxBytes: Int = PhoneStagedAttachment.maxBytes) throws -> PhoneStagedAttachment {
        let selected = source.url
        let granted: Bool
        if case .imported = source {
            guard selected.startAccessingSecurityScopedResource() else { throw RelayPhoneError.attachmentUnavailable }
            granted = true
        } else {
            granted = false
        }
        defer { if granted { selected.stopAccessingSecurityScopedResource() } }
        let target = try stagedAttachmentURL(id)
        var directory = target.deletingLastPathComponent()
        let manager = FileManager.default
        try manager.createDirectory(at: directory, withIntermediateDirectories: true,
                                    attributes: [.protectionKey: FileProtectionType.complete])
        var resource = URLResourceValues()
        resource.isExcludedFromBackup = true
        try directory.setResourceValues(resource)
        guard !manager.fileExists(atPath: target.path) else { throw RelayPhoneError.attachmentUnavailable }
        var copied: Result<PhoneStagedAttachment, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: selected, options: .withoutChanges, error: &coordinationError) { readable in
            copied = Result {
                let values = try readable.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                guard values.isRegularFile == true, values.isSymbolicLink != true, let size = values.fileSize else {
                    throw RelayPhoneError.attachmentUnavailable
                }
                guard size > 0, size <= min(maxBytes, PhoneStagedAttachment.maxBytes) else { throw RelayPhoneError.attachmentSize }
                try manager.copyItem(at: readable, to: target)
                try manager.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
                guard try target.resourceValues(forKeys: [.fileSizeKey]).fileSize == size else {
                    throw RelayPhoneError.attachmentUnavailable
                }
                let mime = UTType(filenameExtension: selected.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                return PhoneStagedAttachment(fileName: source.fileName, size: size, contentType: mime)
            }
        }
        do {
            if let coordinationError { throw coordinationError }
            guard let copied else { throw RelayPhoneError.attachmentUnavailable }
            return try copied.get()
        } catch {
            try? manager.removeItem(at: target)
            throw error
        }
    }

    func discardStagedAttachment(_ id: String) {
        guard let target = try? stagedAttachmentURL(id) else { return }
        try? FileManager.default.removeItem(at: target)
    }
}
