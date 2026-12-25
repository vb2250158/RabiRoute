import SwiftUI
import ImageIO
import UniformTypeIdentifiers

extension PhoneAgentAccess {
    @MainActor static func personaComputer(model: PhoneConnectionModel, workerId: String) -> PhoneAgentAccess? {
        guard !workerId.isEmpty, let connection = model.connectionId else { return nil }
        let matches = model.agentComputers.filter { $0.id == workerId || $0.guid == workerId }
        guard matches.count == 1, let worker = matches.first, let guid = worker.guid,
              model.canAccessAgent(workerId: worker.id, workerGuid: guid, connection: connection) else { return nil }
        return PhoneAgentAccess(model: model, workerId: worker.id, workerGuid: guid, connection: connection)
    }
}

enum PhonePersonaImage {
    /// Keep the original aspect ratio and bound decoded memory even when a small compressed file has huge dimensions.
    static func png(_ data: Data, limit: Int) throws -> Data {
        guard !data.isEmpty, data.count <= 5 * 1024 * 1024,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let rawType = CGImageSourceGetType(source),
              [UTType.png, .jpeg, .gif, .webP].contains(where: { $0.identifier == rawType as String }) else {
            throw RelayPhoneError.invalidResponse
        }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                       kCGImageSourceCreateThumbnailWithTransform: true,
                                       kCGImageSourceThumbnailMaxPixelSize: limit]
        let output = NSMutableData()
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let writer = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil)
        else { throw RelayPhoneError.invalidResponse }
        CGImageDestinationAddImage(writer, image, nil)
        guard CGImageDestinationFinalize(writer) else { throw RelayPhoneError.invalidResponse }
        return output as Data
    }
}

@MainActor
final class PhonePersonaAvatars: ObservableObject {
    private struct Key: Hashable {
        let connection: UUID
        let worker: String
        let role: String
        let version: String
    }

    private struct Ticket {
        let key: Key
        let number: Int
    }

    private var tickets: [String: Ticket] = [:]
    @Published private var cache: [Key: String] = [:]
    private var pending: [Key: Task<Void, Never>] = [:]
    private var failures: [Key: Date] = [:]
    private var access: [String: PhoneAgentAccess] = [:]
    private var serial = 0

    /// A WebView sees only a transient ticket. Resolve its role, revision and computer from our own snapshot.
    func fields(for conversation: PhoneConversation, model: PhoneConnectionModel) -> [String: Any] {
        let id = conversation.id.workspaceId
        guard let connection = model.connectionId, model.connected, model.agentDirectoryVerified,
              let route = conversation.catalog?.routes.first(where: { $0.id == conversation.id.route }),
              let role = route.agentRoleId, !role.isEmpty, route.avatarConfigured == true,
              let version = route.avatarVersion, !version.isEmpty else {
            tickets[id] = nil
            return [:]
        }
        let worker = route.personaSourceWorkerId.flatMap { $0.isEmpty ? nil : $0 } ?? conversation.id.worker
        let key = Key(connection: connection, worker: worker, role: role, version: version)
        if let image = cache[key] {
            tickets[id] = nil
            return ["avatar": image]
        }
        if tickets[id]?.key != key {
            serial += 1
            tickets[id] = Ticket(key: key, number: serial)
        }
        return ["avatarTicket": tickets[id]?.number ?? serial]
    }

    func request(id: String, ticket: Int, model: PhoneConnectionModel) {
        guard let entry = tickets[id], entry.number == ticket else { return }
        let key = entry.key
        guard key.connection == model.connectionId, pending[key] == nil, cache[key] == nil,
              failures[key].map({ Date().timeIntervalSince($0) >= 30 }) ?? true else { return }
        let client: PhoneAgentAccess
        if let existing = access[key.worker], existing.current {
            client = existing
        } else {
            guard let verified = PhoneAgentAccess.personaComputer(model: model, workerId: key.worker) else { return }
            access[key.worker] = verified
            client = verified
        }
        pending[key] = Task { [weak self] in
            defer { self?.pending[key] = nil }
            do {
                let bytes = try await client.personaAvatar(role: key.role, version: key.version)
                let image = try await Task.detached(priority: .utility) {
                    try PhonePersonaImage.png(bytes, limit: 96).base64EncodedString()
                }.value
                guard let self, !Task.isCancelled, client.current else { return }
                self.failures[key] = nil
                if self.cache.count >= 128, let first = self.cache.keys.first { self.cache[first] = nil }
                self.cache[key] = "data:image/png;base64," + image
            } catch {
                if !Task.isCancelled, client.current { self?.failures[key] = Date() }
            }
        }
    }

    func reset() {
        for task in pending.values { task.cancel() }
        pending.removeAll()
        cache.removeAll()
        tickets.removeAll()
        failures.removeAll()
        access.removeAll()
    }
}
