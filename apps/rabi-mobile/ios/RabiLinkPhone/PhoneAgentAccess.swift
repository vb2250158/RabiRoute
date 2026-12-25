import Foundation
import CryptoKit
import SwiftUI

/// A native screen and its children share one ephemeral transport and one GUID-bound credential.
/// A failed write is resolved by the outbox. Only reads may be retried after renewing the credential.
@MainActor
final class PhoneAgentAccess: ObservableObject {
    let model: PhoneConnectionModel
    let workerId: String
    let workerGuid: String
    let connection: UUID
    private let transport = RelayPhoneConnection.makeSession()
    private let credentials = PhoneAgentCredential()
    var recentUsage = PhoneAgentUsage.Recent()

    init(model: PhoneConnectionModel, workerId: String, workerGuid: String, connection: UUID) {
        self.model = model
        self.workerId = workerId
        self.workerGuid = workerGuid
        self.connection = connection
    }

    deinit { transport.invalidateAndCancel() }

    var current: Bool { model.canAccessAgent(workerId: workerId, workerGuid: workerGuid, connection: connection) }

    var name: String {
        model.agentComputers.first { $0.id == workerId && $0.guid == workerGuid }?.name ?? "电脑"
    }

    var api: PhoneAgentAPI { PhoneAgentAPI { [self] call in try await run(call) } }

    func receiptURL(_ target: PhoneAgentThread) -> URL? {
        guard current, let store = model.agentInboxStore else { return nil }
        let source = target.source
        let key = [workerId, workerGuid, source.id, source.provider, source.instance, source.agent, target.thread]
        let digest = SHA256.hash(data: Data(key.joined(separator: "\u{0}").utf8))
        let suffix = digest.map { String(format: "%02x", $0) }.joined()
        return store.url.deletingPathExtension().appendingPathExtension("agent-\(suffix).json")
    }

    func creationURL(_ intent: PhoneAgentCreation) -> URL? {
        guard current, let store = model.agentInboxStore else { return nil }
        let source = intent.client.source
        let fields = [workerId, workerGuid, source.id, source.provider, source.instance, source.agent,
                      intent.title, intent.workspace ?? "", intent.prompt]
        guard let bytes = try? JSONEncoder().encode(fields) else { return nil }
        let suffix = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        return store.url.deletingPathExtension().appendingPathExtension("new-thread-\(suffix).json")
    }

    private func authorize() async throws -> PhoneAgentWebSession {
        try Task.checkCancellation()
        guard current else { throw RelayPhoneError.disconnected }
        let credential = try await credentials.session { [model, workerId, workerGuid, connection] in
            try await model.openAgentServices(workerId: workerId, workerGuid: workerGuid, originalConnectionId: connection)
        }
        try Task.checkCancellation()
        guard current else { throw RelayPhoneError.disconnected }
        return credential
    }

    /// Only this role resource accepts or returns image bytes. Keep the same PC and cookie scope as JSON reads.
    func personaAvatar(role: String, version: String, upload: Data? = nil) async throws -> Data {
        let call = PhoneAgentCall(path: ["roles", role, "avatar"],
                                  query: version.isEmpty ? [] : [.init(name: "v", value: version)],
                                  body: upload == nil ? nil : [:], writeMethod: .put)
        for attempt in 0...1 {
            let credential = try await authorize()
            var request = try call.request(in: credential)
            if let upload {
                guard !upload.isEmpty, upload.count <= 5 * 1024 * 1024 else { throw RelayPhoneError.attachmentSize }
                request.setValue("image/png", forHTTPHeaderField: "Content-Type")
                request.httpBody = upload
            } else {
                request.setValue("image/*", forHTTPHeaderField: "Accept")
            }
            let (data, response) = try await transport.data(for: request)
            try Task.checkCancellation()
            guard current, let url = response.url, credential.includes(url) else { throw RelayPhoneError.disconnected }
            do {
                let http = try PhoneRelayEndpoint.verifyResponse(response)
                guard http.statusCode != 202, !data.isEmpty, data.count <= 5 * 1024 * 1024 else {
                    throw RelayPhoneError.invalidResponse
                }
                return data
            } catch RelayPhoneError.refused {
                credentials.invalidate(credential)
                if attempt == 0 && upload == nil { continue }
                throw RelayPhoneError.refused
            }
        }
        throw RelayPhoneError.refused
    }

    private func run(_ call: PhoneAgentCall) async throws -> PhoneAgentResponse {
        for attempt in 0...1 {
            let credential = try await authorize()
            let response: PhoneAgentResponse
            do {
                response = try await credential.perform(call, transport: transport)
            } catch RelayPhoneError.refused {
                credentials.invalidate(credential)
                recentUsage = .init()
                if attempt == 0 && call.body == nil { continue }
                throw RelayPhoneError.refused
            }
            try Task.checkCancellation()
            guard current else { throw RelayPhoneError.disconnected }
            if response.status == 401 || response.status == 403 {
                credentials.invalidate(credential)
                recentUsage = .init()
                if attempt == 0 && call.body == nil { continue }
            }
            return response
        }
        throw RelayPhoneError.refused
    }
}

extension PhoneAgentMessage {
    private static func fingerprint(_ text: String) -> SHA256 {
        var digest = SHA256()
        digest.update(data: Data(text.utf8))
        return digest
    }

    static func matchesText(_ text: String, signature: String) -> Bool {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !value.isEmpty && Data(fingerprint(value).finalize()).base64EncodedString() == signature
    }

    /// Keep attachment bytes in memory only for this intent. Staging uses the existing protected file reader.
    static func prepare(text: String, file: URL?, store: PhoneInboxStore) async throws -> (Self, String) {
        try Task.checkCancellation()
        var message = Self(text: text)
        var digest = fingerprint(text)
        if let file {
            let id = "phone-text-" + UUID().uuidString.lowercased()
            let item = try store.stageAttachment(.imported(file), id: id, maxBytes: 10 * 1024 * 1024)
            defer { store.discardStagedAttachment(id) }
            try Task.checkCancellation()
            let data = try Data(contentsOf: store.stagedAttachmentURL(id))
            message.attachment = ["name": item.fileName, "contentBase64": data.base64EncodedString()]
            digest.update(data: Data(("\u{0}" + item.fileName + "\u{0}").utf8))
            digest.update(data: data)
        }
        try Task.checkCancellation()
        return (message, Data(digest.finalize()).base64EncodedString())
    }
}
