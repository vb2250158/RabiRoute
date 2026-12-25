import SwiftUI

@MainActor
final class PhoneConnectionModel: ObservableObject {
    private struct InboxScope: Equatable, Sendable {
        let address: String
        let credential: String
    }

    @Published private(set) var login: PhoneLogin?
    @Published private(set) var relayAddress: String
    @Published private(set) var canRestoreLegacy = false
    @Published var deviceName = UserDefaults.standard.string(forKey: "relayPhoneName") ?? "iPhone"
    @Published private(set) var status = "未连接"
    @Published private(set) var connected = false
    @Published private(set) var connecting = false
    @Published private(set) var location: PhoneLocationSettings
    @Published private(set) var inbox = PhoneInbox()
    @Published private(set) var inboxLoading = false
    @Published private(set) var sendingAnswers: Set<String> = []
    @Published private(set) var inboxError: String?
    @Published private(set) var catalogLoading = false
    @Published private(set) var catalogError: String?
    @Published private(set) var agentComputers: [PhoneDirectory.Worker] = []
    @Published private(set) var agentDirectoryVerified = false
    @Published private(set) var signingIn = false
    @Published private(set) var applicationChoices: [PhoneAccountApplications.Application] = []

    let profile = PhoneAccountProfile()
    let recordings = PhoneRecordingSession()
    let health = PhoneHealthSession()
    @Published private(set) var accountRevision = 0
    private let locationAccess = PhoneLocationAccess()
    private var connection: Task<Void, Never>?
    private var outgoingTask: Task<Void, Never>?
    private var outgoingWakeIDs: Set<String> = []
    private var outgoingReceiptFallback: Task<Void, Never>?
    private var downloadTask: Task<Void, Never>?
    private var catalogTask: Task<Void, Never>?
    private var catalogRefreshPending = false
    @Published private(set) var connectionId: UUID?
    private var reconnectOnForeground = UserDefaults.standard.object(forKey: "relayAutoConnect") as? Bool ?? true
    private var worker: RelayPhoneConnection?
    private var inboxStore: PhoneInboxStore?
    private var inboxScope: InboxScope?
    private var inboxLoad: Task<Bool, Never>?
    private var inboxConversations: [PhoneConversation]? = []
    private var pendingAccount: (address: String, id: String, username: String)?
    private var legacyConnection: InboxScope?
    private var attemptedRestore = false
    private var inBackground = false

    init() {
        let saved = UserDefaults.standard.string(forKey: "relayAddress")
        relayAddress = PhoneLogin.addressForLogin(saved)
        login = PhoneCredentialStore.login(savedAddress: saved)
        location = locationAccess.settings
        locationAccess.onSettingsChanged = { [weak self] value in self?.location = value }
        if let login {
            _ = prepareInbox(InboxScope(address: login.address, credential: login.token))
        } else if let saved, let token = PhoneCredentialStore.legacyToken(savedAddress: saved) {
            legacyConnection = InboxScope(address: saved, credential: token)
            canRestoreLegacy = true
        } else {
            status = ""
        }
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        recordings.scenePhaseChanged(phase)
        inBackground = phase == .background
        locationAccess.setForeground(phase == .active && login != nil)
        if phase == .background && connection != nil {
            stopConnection()
        } else if phase == .active && reconnectOnForeground {
            if login != nil { connect() }
            else if canRestoreLegacy && !attemptedRestore {
                attemptedRestore = true
                Task { await restoreLegacy() }
            }
        }
    }
    func setLocationAccess(_ enabled: Bool) { locationAccess.setEnabled(enabled) }
    func requestLocationPermission() { locationAccess.requestPermission() }

    func openAttachment(_ attachment: PhoneAttachment) async throws -> URL {
        guard let inboxStore else { throw RelayPhoneError.disconnected }
        let target = try inboxStore.mediaURL(attachment)
        if let size = try? target.resourceValues(forKeys: [.fileSizeKey]).fileSize, size == attachment.size { return target }
        guard let worker, let connectionId, connected else { throw RelayPhoneError.disconnected }
        try await worker.download(attachment, to: target)
        guard self.connectionId == connectionId, !Task.isCancelled else { throw RelayPhoneError.disconnected }
        return target
    }

    func cancelSelection() {
        guard !signingIn else { return }
        pendingAccount = nil
        applicationChoices = []
        status = ""
    }

    func signIn(address: String, username: String, password: String) async {
        guard !signingIn, login == nil else { return }
        cancelSelection()
        signingIn = true
        status = "正在登录…"
        defer { signingIn = false }
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = username.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let account = try await RelayPhoneConnection.accountApplications(address: address, username: name, password: password)
            let options = account.available
            pendingAccount = (address, account.account.id, name)
            if options.count == 1 { await selectApplication(options[0]) }
            else { applicationChoices = options; status = "请选择要连接的应用" }
        } catch RelayPhoneError.refused {
            status = "账号或密码不正确。"
        } catch RelayPhoneError.invalidCredential {
            status = "请检查账号和密码。"
        } catch {
            status = loginError(error)
        }
    }

    func chooseApplication(_ choice: PhoneAccountApplications.Application) async {
        guard !signingIn, login == nil, let current = applicationChoices.first(where: { $0.id == choice.id }) else { return }
        signingIn = true
        defer { signingIn = false }
        await selectApplication(current)
    }

    private func selectApplication(_ choice: PhoneAccountApplications.Application) async {
        guard let account = pendingAccount, let token = choice.token else { return }
        await verify(address: account.address, token: token, appId: choice.id, accountId: account.id, username: account.username)
    }

    func restoreLegacy() async {
        guard !signingIn, login == nil, let legacyConnection, pendingAccount == nil else { return }
        signingIn = true
        defer { signingIn = false }
        await verify(address: legacyConnection.address, token: legacyConnection.credential, appId: nil, accountId: nil, username: "")
    }

    private func verify(address: String, token: String, appId: String?, accountId: String?, username: String) async {
        status = "正在验证应用连接…"
        do {
            let app = try await RelayPhoneConnection.verifyApplication(address: address, token: token, appId: appId, accountId: accountId)
            let verified = PhoneLogin(address: address, token: token, accountId: app.ownerAccountId, appId: app.id, username: username)
            try PhoneCredentialStore.saveLogin(verified)
            pendingAccount = nil
            applicationChoices = []
            legacyConnection = nil
            canRestoreLegacy = false
            relayAddress = address
            login = verified
            reconnectOnForeground = true
            UserDefaults.standard.set(true, forKey: "relayAutoConnect")
            if !inBackground {
                locationAccess.setForeground(true)
                connect()
            }
        } catch {
            pendingAccount = nil
            applicationChoices = []
            status = loginError(error)
        }
    }

    private func loginError(_ error: Error) -> String {
        switch error {
        case is URLError: return "暂时无法连接服务器，请检查网络和地址后重试。"
        case RelayPhoneError.refused: return "应用连接已失效，请重新登录。"
        case RelayPhoneError.invalidAddress: return "请填写有效的 HTTPS 服务器地址。"
        case is DecodingError: return "服务器返回了无法识别的响应，请核对地址。"
        default: return error.localizedDescription
        }
    }

    func signOut(expired: Bool = false) {
        recordings.reset()
        profile.reset()
        health.reset()
        disconnect()
        locationAccess.setForeground(false)
        inboxLoad?.cancel()
        inboxLoad = nil
        inboxScope = nil
        inboxStore = nil
        inboxConversations = []
        inbox = PhoneInbox()
        inboxError = nil
        inboxLoading = false
        agentComputers = []
        sendingAnswers.removeAll()
        login = nil
        status = expired ? "当前登录已失效，请重新登录。" : ""
        do { try PhoneCredentialStore.clearLogin() }
        catch { status = "已退出登录，未能清除钥匙串中的旧凭据。" }
    }

    func reloadCatalogs(invalidated: Bool = false) {
        guard connected, let worker, let connectionId, let login else { return }
        guard catalogTask == nil else {
            if invalidated { catalogRefreshPending = true }
            return
        }
        catalogLoading = true
        catalogError = nil
        catalogTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.connectionId == connectionId {
                    self.catalogTask = nil
                    self.catalogLoading = false
                    let refreshPending = self.catalogRefreshPending
                    self.catalogRefreshPending = false
                    if refreshPending { self.reloadCatalogs() }
                }
            }
            do {
                try await worker.refreshCatalogs(login: login, { directory in
                    guard !Task.isCancelled, self.connectionId == connectionId else { return }
                    if self.agentComputers != directory || !self.agentDirectoryVerified {
                        try? self.inboxStore?.saveComputerPreviews(directory)
                        if self.agentComputers != directory { self.agentComputers = directory }
                        self.agentDirectoryVerified = true
                    }
                    let knownWorkers = Set(directory.map(\.id))
                    var updated = self.inbox
                    let filtered = updated.catalogs.filter { knownWorkers.contains($0.key) }
                    if filtered.count != updated.catalogs.count {
                        updated.catalogs = filtered
                        try? self.saveInbox(updated)
                    }
                }, changed: { workerId, catalog in
                    guard !Task.isCancelled, self.connectionId == connectionId else { return }
                    var updated = self.inbox
                    guard updated.catalogs[workerId] != catalog else { return }
                    updated.catalogs[workerId] = catalog
                    try? self.saveInbox(updated)
                })
            } catch {
                if !Task.isCancelled, self.connectionId == connectionId {
                    switch error {
                    case RelayPhoneError.refused, RelayPhoneError.accountMismatch:
                        self.signOut(expired: true)
                        return
                    default: break
                    }
                    self.catalogError = "暂时无法读取电脑列表。"
                    self.agentDirectoryVerified = false
                }
            }
        }
    }

    func canAccessAgent(workerId: String, workerGuid: String, connection: UUID) -> Bool {
        connected && agentDirectoryVerified && connectionId == connection && !workerGuid.isEmpty &&
            agentComputers.contains { $0.id == workerId && $0.guid == workerGuid && $0.online }
    }

    var agentInboxStore: PhoneInboxStore? { inboxStore }

    func openAgentServices(workerId: String, workerGuid: String, originalConnectionId: UUID) async throws -> PhoneAgentWebSession {
        guard canAccessAgent(workerId: workerId, workerGuid: workerGuid, connection: originalConnectionId),
              let worker else { throw RelayPhoneError.disconnected }
        let session = try await worker.openAgentServices(workerId: workerId, workerGuid: workerGuid)
        guard !Task.isCancelled, canAccessAgent(workerId: workerId, workerGuid: workerGuid, connection: originalConnectionId)
        else { throw RelayPhoneError.disconnected }
        return session
    }

    func togglePin(_ key: String) {
        var updated = inbox
        if !updated.pinned.insert(key).inserted { updated.pinned.remove(key) }
        try? saveInbox(updated, workspaceContentChanged: false)
    }

    func markRead(_ key: String, through timestamp: Double) {
        guard timestamp > inbox.readTimes[key, default: 0] else { return }
        var updated = inbox
        updated.readTimes[key] = timestamp
        try? saveInbox(updated, workspaceContentChanged: false)
    }

    func saveDraft(_ value: String, key: String) {
        guard value.utf16.count <= 16_000, inboxStore != nil, value != inbox.drafts[key, default: ""] else { return }
        var updated = inbox
        updated.drafts[key] = value.isEmpty ? nil : value
        try? saveInbox(updated, workspaceContentChanged: false)
    }

    func sendText(_ text: String, workerId: String, route: String, draftKey: String) -> Bool {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard inboxStore != nil, inbox.catalogs[workerId]?.routes.contains(where: { $0.id == route }) == true, !value.isEmpty,
              value.utf16.count <= 16_000 else { return false }
        let item = PhoneOutgoingMessage(worker: workerId, route: route, text: value)
        do { try enqueue(item, draftKey: draftKey, submittedDraft: inbox.drafts[draftKey]) } catch { return false }
        return true
    }

    // A live call turn is time-sensitive. Never enqueue it for automatic replay.
    func sendVoiceTurn(_ item: PhoneOutgoingMessage) async throws -> String {
        guard connected, let worker, let connectionId,
              inbox.catalogs[item.worker]?.routes.contains(where: { $0.id == item.route && $0.voiceCallProtocol == 1 }) == true
        else { throw RelayPhoneError.disconnected }
        let receipt = try await worker.submitMessage(item)
        guard self.connectionId == connectionId else { throw RelayPhoneError.disconnected }
        var sent = item
        sent.eventId = receipt
        sent.state = "relay_received"
        sent.terminal = true
        var updated = inbox
        updated.outgoing[item.id] = sent
        try saveInbox(updated)
        return receipt
    }

    func voiceMemoDirectory(workerId: String, route: String) -> URL? {
        guard inbox.catalogs[workerId]?.routes.contains(where: { $0.id == route }) == true else { return nil }
        return inboxStore?.voiceMemoDirectory(workerId: workerId, route: route)
    }

    func sendAttachment(_ file: PhoneAttachmentSource, text: String, workerId: String, route: String, draftKey: String) async throws {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let store = inboxStore, inbox.catalogs[workerId]?.routes.contains(where: { $0.id == route }) == true else {
            throw RelayPhoneError.disconnected
        }
        guard value.utf16.count <= 16_000 else { throw RelayPhoneError.invalidResponse }
        if case let .recorded(url, _) = file {
            let directory = store.voiceMemoDirectory(workerId: workerId, route: route)
            guard url.deletingLastPathComponent().standardizedFileURL == directory.standardizedFileURL,
                  PhoneVoiceMemo.isFileName(url.lastPathComponent) else { throw RelayPhoneError.attachmentUnavailable }
        }
        let submittedDraft = inbox.drafts[draftKey]
        var item = PhoneOutgoingMessage(worker: workerId, route: route, text: value)
        let id = item.id
        item.localAttachment = try await Task.detached(priority: .utility) { try store.stageAttachment(file, id: id) }.value
        do {
            try Task.checkCancellation()
            guard inboxStore?.url == store.url, inbox.catalogs[workerId]?.routes.contains(where: { $0.id == route }) == true else {
                throw RelayPhoneError.disconnected
            }
            try enqueue(item, draftKey: draftKey, submittedDraft: submittedDraft)
        } catch {
            store.discardStagedAttachment(id)
            throw error
        }
    }

    private func enqueue(_ item: PhoneOutgoingMessage, draftKey: String, submittedDraft: String?) throws {
        var updated = inbox
        updated.outgoing[item.id] = item
        if updated.drafts[draftKey] == submittedDraft { updated.drafts.removeValue(forKey: draftKey) }
        try saveInbox(updated)
        outgoingWakeIDs.insert(item.id)
        startOutgoingTask()
    }

    func refreshOutgoingReceipts() {
        outgoingWakeIDs.formUnion(inbox.outgoing.values.filter { !$0.terminal }.map(\.id))
        startOutgoingTask()
    }

    /// Keep the original client ID. After acceptance updateOutgoing reads the existing receipt only.
    func retryOutgoing(_ id: String) -> Bool {
        guard let original = inbox.outgoing[id], original.terminal, original.state == "failed",
              original.eventId != nil || original.localAttachment == nil || original.uploadedAttachment != nil,
              inbox.catalogs[original.worker]?.routes.contains(where: { $0.id == original.route }) == true else {
            return false
        }
        var updated = inbox
        updated.outgoing[id]?.terminal = false
        updated.outgoing[id]?.failure = nil
        updated.outgoing[id]?.state = original.eventId == nil ? "queued" : "confirming_delivery"
        do { try saveInbox(updated) } catch { return false }
        outgoingWakeIDs.insert(id)
        startOutgoingTask()
        return true
    }

    func syncRoleChat(_ id: PhoneConversation.ID, role: String, access: PhoneAgentAccess) async throws {
        guard access.current, access.workerId == id.worker, !role.isEmpty else { return }
        let cached = inbox.syncedRoles?[id.workspaceId]
        var ledger = cached.flatMap { $0.role == role && $0.guid == access.workerGuid ? $0 : nil }
            ?? PhoneRoleChatLedger(role: role, guid: access.workerGuid)
        while access.current && !Task.isCancelled {
            let previous = ledger.cursor
            var query = [URLQueryItem(name: "limit", value: "64")]
            if previous > 0 { query.append(.init(name: "after", value: String(previous))) }
            let response = try await access.api.perform(.init(path: ["roles", role, "role-chat"], query: query)).data()
            guard access.current, !Task.isCancelled,
                  inbox.catalogs[id.worker]?.routes.first(where: { $0.id == id.route })?.agentRoleId == role else { return }
            let more = try ledger.merge(response)
            guard ledger.cursor > previous else { return }
            if let other = inbox.syncedRoles?[id.workspaceId], other.role == role,
               other.guid == access.workerGuid, other.cursor > previous { return }
            var updated = inbox
            if updated.syncedRoles == nil { updated.syncedRoles = [:] }
            updated.syncedRoles?[id.workspaceId] = ledger
            try saveInbox(updated, workspaceContentChanged: false)
            if !more { return }
        }
    }

    private func receiveOutgoingReceipt(_ taskId: String) {
        guard let item = inbox.outgoing.values.first(where: { !$0.terminal && $0.eventId == taskId }) else { return }
        outgoingWakeIDs.insert(item.id)
        startOutgoingTask()
    }

    private func scheduleOutgoingReceiptFallback() {
        guard connected, let connectionId, inbox.outgoing.values.contains(where: { !$0.terminal && $0.eventId != nil }) else {
            outgoingReceiptFallback?.cancel()
            outgoingReceiptFallback = nil
            return
        }
        guard outgoingReceiptFallback == nil else { return }
        outgoingReceiptFallback = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            guard let self, !Task.isCancelled, self.connected, self.connectionId == connectionId else { return }
            self.outgoingReceiptFallback = nil
            // Older Relay versions and tasks admitted before receipt events need a read of the original receipt.
            self.outgoingWakeIDs.formUnion(self.inbox.outgoing.values.filter { !$0.terminal && $0.eventId != nil }.map(\.id))
            self.startOutgoingTask()
        }
    }

    private func startOutgoingTask() {
        guard outgoingTask == nil, connected, let worker, let connectionId, !outgoingWakeIDs.isEmpty else { return }
        outgoingTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.connectionId == connectionId {
                    self.outgoingTask = nil
                    self.scheduleOutgoingReceiptFallback()
                    self.startOutgoingTask()
                }
            }
            var transportRetries: Set<String> = []
            while !Task.isCancelled && self.connected && self.connectionId == connectionId {
                let wakeIDs = self.outgoingWakeIDs
                self.outgoingWakeIDs.removeAll()
                if wakeIDs.isEmpty {
                    if transportRetries.isEmpty { return }
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    self.outgoingWakeIDs.formUnion(transportRetries)
                    transportRetries.removeAll()
                    continue
                }
                let pending = wakeIDs.compactMap { self.inbox.outgoing[$0] }.filter { !$0.terminal }
                    .sorted { $0.createdAt < $1.createdAt }
                for item in pending {
                    guard !Task.isCancelled, self.connectionId == connectionId else { return }
                    if await self.updateOutgoing(item, with: worker, connectionId: connectionId) {
                        transportRetries.insert(item.id)
                    } else {
                        transportRetries.remove(item.id)
                    }
                }
                self.scheduleOutgoingReceiptFallback()
            }
        }
    }

    private func startDownloadTask() {
        guard downloadTask == nil, connected, let worker, let connectionId, !inbox.unconfirmedDownloads.isEmpty else { return }
        downloadTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.connectionId == connectionId {
                    self.downloadTask = nil
                    if Task.isCancelled { self.startDownloadTask() }
                }
            }
            while !Task.isCancelled && self.connected && self.connectionId == connectionId {
                let downloads = self.inbox.unconfirmedDownloads
                if downloads.isEmpty { return }
                for message in downloads.prefix(12) {
                    guard !Task.isCancelled, self.connectionId == connectionId else { return }
                    await self.confirmDownload(message, with: worker, connectionId: connectionId)
                }
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
            }
        }
    }

    private func confirmDownload(_ message: PhoneMessage, with worker: RelayPhoneConnection, connectionId: UUID) async {
        guard let deliveryId = message.deliveryId, let inboxStore else { return }
        do {
            for attachment in message.downloadable {
                try await worker.download(attachment, to: inboxStore.mediaURL(attachment))
            }
        } catch RelayPhoneError.requestRejected(404) {
            // Keep the cached message without claiming its expired attachment was downloaded.
            closeDownload(message, connectionId: connectionId)
            return
        } catch { return }
        do {
            try await worker.confirmDelivery(deliveryId)
        } catch RelayPhoneError.requestRejected(404) {
            // Relay removed this receipt; the local message stays in its conversation.
        } catch { return }
        closeDownload(message, connectionId: connectionId)
    }

    private func closeDownload(_ message: PhoneMessage, connectionId: UUID) {
        guard !Task.isCancelled, self.connectionId == connectionId, inbox.messages[message.id] != nil else { return }
        var updated = inbox
        updated.messages[message.id]?.receiptClosed = true
        try? saveInbox(updated)
    }

    private func updateOutgoing(_ original: PhoneOutgoingMessage, with worker: RelayPhoneConnection,
                                connectionId: UUID) async -> Bool {
        var item = original
        var retryTransport = false
        do {
            if let eventId = item.eventId {
                let receipt = try await worker.messageReceipt(eventId)
                item.terminal = ["done", "failed", "expired"].contains(receipt.status)
                switch receipt.chatDeliveryStatus {
                case "delivered", "desktop_unavailable", "agent_unavailable", "route_unavailable":
                    item.state = receipt.chatDeliveryStatus ?? item.state
                case "delivery_unconfirmed":
                    item.state = item.terminal ? "unconfirmed" : "confirming_delivery"
                default:
                    if receipt.status == "failed" && receipt.chatDeliveryStatus != "host_received" {
                        item.state = "failed"
                    } else if item.terminal {
                        item.state = "unconfirmed"
                    } else if receipt.chatDeliveryStatus == "host_received" {
                        item.state = "host_received"
                    }
                }
            } else {
                if let attachment = item.localAttachment, item.uploadedAttachment == nil {
                    guard let store = inboxStore else { throw RelayPhoneError.disconnected }
                    let source = try store.stagedAttachmentURL(item.id)
                    guard let size = try? source.resourceValues(forKeys: [.fileSizeKey]).fileSize, size == attachment.size else {
                        throw RelayPhoneError.attachmentUnavailable
                    }
                    let uploaded = try await worker.upload(attachment, from: source)
                    guard !Task.isCancelled, self.connectionId == connectionId, inboxStore?.url == store.url else { return false }
                    var staged = item
                    staged.uploadedAttachment = uploaded
                    var updated = inbox
                    updated.outgoing[staged.id] = staged
                    try saveInbox(updated)
                    // Persist the upload identity before dispatch so retries send the same message and attachment.
                    item = staged
                }
                item.eventId = try await worker.submitMessage(item)
                item.state = "sending"
            }
        } catch {
            guard !Task.isCancelled, self.connectionId == connectionId else { return false }
            switch error {
            case RelayPhoneError.requestRejected(404) where item.eventId != nil:
                item.state = "unconfirmed"
                item.terminal = true
            case RelayPhoneError.requestRejected(let status) where (400..<500).contains(status) && status != 429:
                item.state = "failed"
                item.failure = error.localizedDescription
                item.terminal = true
            case RelayPhoneError.refused:
                item.state = "waiting_connection"
            case RelayPhoneError.attachmentUnavailable, RelayPhoneError.attachmentSize:
                item.state = "failed"
                item.failure = error.localizedDescription
                item.terminal = true
            default:
                retryTransport = true
                if item.eventId == nil { item.state = "waiting_connection" }
            }
        }
        guard !Task.isCancelled, self.connectionId == connectionId else { return false }
        guard item.state != original.state || item.terminal != original.terminal || item.eventId != original.eventId else {
            return retryTransport
        }
        var updated = inbox
        updated.outgoing[item.id] = item
        do {
            try saveInbox(updated)
            if original.eventId == nil && item.eventId != nil && !item.terminal {
                // The first read also covers receipt events that arrived before the submit response.
                outgoingWakeIDs.insert(item.id)
            }
            if item.localAttachment != nil && (item.eventId != nil || item.terminal) {
                inboxStore?.discardStagedAttachment(item.id)
            }
        } catch { return true }
        return retryTransport
    }

    func answer(_ question: PhoneMessage, text: String, optionId: String, skipped: Bool) -> Bool {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard question.isQuestion, let deliveryId = question.deliveryId, inboxStore != nil,
              let current = inbox.messages[question.id], current.questionAnswered != true,
              inbox.pending[question.id] == nil, skipped || !value.isEmpty, value.utf16.count <= 2000 else { return false }
        let answer = PhoneQuestionAnswer(questionId: deliveryId, optionId: optionId, text: value, skipped: skipped)
        var updated = inbox
        updated.pending[question.id] = PhoneInbox.QueuedAnswer(answer: answer)
        do { try saveInbox(updated) } catch { return false }
        submitAnswer(question.id)
        return true
    }

    func submitAnswer(_ questionId: String) {
        guard connected, let worker, let answer = inbox.pending[questionId]?.answer,
              sendingAnswers.insert(questionId).inserted else { return }
        let account = inboxStore?.url
        Task {
            defer { if account == inboxStore?.url { sendingAnswers.remove(questionId) } }
            do {
                try await worker.submit(answer)
                guard account == inboxStore?.url, inbox.pending[questionId]?.answer.clientMessageId == answer.clientMessageId else { return }
            } catch {
                guard account == inboxStore?.url, inbox.pending[questionId]?.answer.clientMessageId == answer.clientMessageId else { return }
                if let urlError = error as? URLError, urlError.code != .appTransportSecurityRequiresSecureConnection { return }
                if case let RelayPhoneError.requestRejected(status) = error, status >= 500 || status == 429 { return }
                var updated = inbox
                updated.pending[questionId]?.failure = error.localizedDescription
                try? saveInbox(updated)
                return
            }
            var updated = inbox
            updated.markAnswered(questionId)
            try? saveInbox(updated)
        }
    }

    private func receiveMessages(_ page: PhoneMessagePage) throws {
        if !page.messages.isEmpty {
            var updated = inbox
            updated.merge(page.messages)
            try saveInbox(updated)
            startDownloadTask()
        }
        for (questionId, pending) in inbox.pending where pending.failure == nil {
            submitAnswer(questionId)
        }
    }

    var homePreferencesKey: String? { inboxStore.map { "mobileHome." + $0.url.lastPathComponent } }

    var canRetryInboxRestore: Bool { inboxError != nil && inboxStore == nil && inboxScope != nil }

    var workspaceConversations: [PhoneConversation] {
        if let inboxConversations { return inboxConversations }
        let conversations = PhoneConversation.group(inbox)
        inboxConversations = conversations
        return conversations
    }

    func retryInboxRestore() {
        guard canRetryInboxRestore, let scope = inboxScope else { return }
        if reconnectOnForeground { connect() }
        else { _ = prepareInbox(scope) }
    }

    private func prepareInbox(_ scope: InboxScope) -> Task<Bool, Never>? {
        if inboxScope == scope {
            if inboxStore != nil { return nil }
            if let inboxLoad { return inboxLoad }
        } else {
            inboxLoad?.cancel()
            inboxScope = scope
            inboxStore = nil
            inboxConversations = []
            inbox = PhoneInbox()
            sendingAnswers.removeAll()
            agentComputers = []
            agentDirectoryVerified = false
        }
        inboxError = nil
        inboxLoading = true
        let opening = Task<Bool, Never> { [weak self] in
            guard !Task.isCancelled else { return false }
            defer {
                if let self, !Task.isCancelled, self.inboxScope == scope {
                    self.inboxLoad = nil
                    self.inboxLoading = false
                }
            }
            let reader = Task.detached(priority: .utility) {
                try Task.checkCancellation()
                let store = try PhoneInboxStore(address: scope.address, credential: scope.credential)
                let inbox = try store.load()
                let previews = store.loadComputerPreviews() ?? inbox.catalogs.map {
                    PhoneInboxStore.ComputerPreview(id: $0.key, name: $0.value.name)
                }
                try Task.checkCancellation()
                let conversations = PhoneConversation.group(inbox)
                return (store, inbox, previews, conversations)
            }
            do {
                let (store, inbox, previews, conversations) = try await withTaskCancellationHandler {
                    try await reader.value
                } onCancel: { reader.cancel() }
                guard let self, !Task.isCancelled, self.inboxScope == scope else { return false }
                self.inboxStore = store
                self.inboxConversations = conversations
                self.inbox = inbox
                self.agentComputers = previews.map { PhoneDirectory.Worker(id: $0.id, guid: nil, name: $0.name, online: false) }
                return true
            } catch {
                if let self, !Task.isCancelled, self.inboxScope == scope {
                    self.inboxError = "无法读取本机消息与待发队列。"
                }
                return false
            }
        }
        inboxLoad = opening
        return opening
    }

    private func saveInbox(_ updated: PhoneInbox, workspaceContentChanged: Bool = true) throws {
        do {
            guard let inboxStore else { throw CocoaError(.fileWriteUnknown) }
            try inboxStore.save(updated)
            if workspaceContentChanged { inboxConversations = nil }
            inbox = updated
            inboxError = nil
        } catch {
            inboxError = "无法保存本机消息与待发队列，请检查手机存储后重试。"
            throw error
        }
    }

    func connect() {
        guard connection == nil, let login, !inBackground else { return }
        let scope = InboxScope(address: login.address, credential: login.token)
        let name = String(deviceName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        do {
            _ = try PhoneRelayEndpoint(address: scope.address, token: scope.credential, phoneId: PhoneConnectionIdentity.id, secret: "")
        } catch {
            status = error.localizedDescription
            return
        }
        let restoration = prepareInbox(scope)
        let id = UUID()
        connectionId = id
        connecting = true
        status = "正在连接"
        connection = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.connectionId == id {
                    self.connection = nil
                    self.connectionId = nil
                    self.connecting = false
                    self.connected = false
                }
            }
            let restored = await restoration?.value ?? true
            guard !Task.isCancelled, self.connectionId == id, self.inboxScope == scope else { return }
            guard restored, self.inboxStore != nil else {
                self.status = self.inboxError ?? "无法读取本机消息与待发队列。"
                return
            }
            self.reconnectOnForeground = true
            UserDefaults.standard.set(name, forKey: "relayPhoneName")
            UserDefaults.standard.set(true, forKey: "relayAutoConnect")
            await self.run(id: id, address: scope.address, token: scope.credential, name: name.isEmpty ? "iPhone" : name)
        }
    }

    func disconnect() {
        reconnectOnForeground = false
        UserDefaults.standard.set(false, forKey: "relayAutoConnect")
        stopConnection()
    }

    private func stopConnection() {
        connectionId = nil
        connection?.cancel()
        connection = nil
        outgoingTask?.cancel()
        outgoingTask = nil
        outgoingWakeIDs.removeAll()
        outgoingReceiptFallback?.cancel()
        outgoingReceiptFallback = nil
        downloadTask?.cancel()
        downloadTask = nil
        catalogTask?.cancel()
        catalogTask = nil
        catalogRefreshPending = false
        catalogLoading = false
        catalogError = nil
        agentDirectoryVerified = false
        worker = nil
        connecting = false
        connected = false
        status = "未连接"
    }

    private func run(id: UUID, address: String, token: String, name: String) async {
        var retryDelay = 1
        while !Task.isCancelled && connectionId == id {
            do {
                let endpoint = try PhoneRelayEndpoint(address: address, token: token, phoneId: PhoneConnectionIdentity.id,
                                                       secret: PhoneConnectionIdentity.secret(),
                                                       taskReceiptKey: (try? PhoneCredentialStore.taskReceiptKey()) ?? "")
                let worker = RelayPhoneConnection(endpoint: endpoint, deviceName: name)
                self.worker = worker
                try await worker.run(ready: {
                    guard self.connectionId == id else { return }
                    retryDelay = 1
                    self.connecting = false
                    self.connected = true
                    self.status = "已连接"
                    self.refreshOutgoingReceipts()
                    self.startDownloadTask()
                    self.reloadCatalogs(invalidated: true)
                }, directoryChanged: {
                    guard self.connectionId == id else { return }
                    self.reloadCatalogs(invalidated: true)
                }, accountChanged: {
                    guard self.connectionId == id else { return }
                    self.accountRevision += 1
                }, taskReceiptChanged: { taskId in
                    guard self.connectionId == id else { return }
                    self.receiveOutgoingReceipt(taskId)
                }, receiveMessages: { page in
                    guard self.connectionId == id else { return }
                    try self.receiveMessages(page)
                }, execute: { request in
                    await self.locationAccess.execute(request)
                })
            } catch {
                guard !Task.isCancelled, connectionId == id else { return }
                connected = false
                agentDirectoryVerified = false
                outgoingTask?.cancel()
                outgoingReceiptFallback?.cancel()
                outgoingReceiptFallback = nil
                downloadTask?.cancel()
                catalogTask?.cancel()
                switch error {
                case RelayPhoneError.refused:
                    signOut(expired: true)
                    return
                case RelayPhoneError.unsupportedRelay, RelayPhoneError.credentialStorage:
                    status = error.localizedDescription
                    return
                default:
                    status = "连接中断，正在重连"
                    connecting = true
                    do { try await Task.sleep(for: .seconds(retryDelay)) } catch { return }
                    retryDelay = min(10, retryDelay * 2)
                }
            }
        }
    }
}

@main
@MainActor
struct RabiLinkPhoneApp: App {
    @StateObject private var model = PhoneConnectionModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if model.login != nil {
                    PhoneHomeScreen(model: model)
                } else {
                    PhoneLoginScreen(model: model)
                }
            }
            .task { model.scenePhaseChanged(scenePhase) }
            .onChange(of: scenePhase) { phase in model.scenePhaseChanged(phase) }
        }
    }
}
