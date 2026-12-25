import SwiftUI
import PhotosUI
import ImageIO

/// Only the account that owns the current relay application may appear in the workspace.
@MainActor
final class PhoneAccountProfile: ObservableObject {
    enum Presence: String, CaseIterable {
        case online, away, busy, quiet = "do-not-disturb"

        var label: String {
            switch self {
            case .online: return "在线"
            case .away: return "离开"
            case .busy: return "忙碌"
            case .quiet: return "请勿打扰"
            }
        }

        // Shared dashboard status colors, also used in Android's accountStatusColor.
        var rgb: Int {
            switch self {
            case .online: return 0x21AC69
            case .away: return 0xBC821B
            case .busy: return 0xDC6936
            case .quiet: return 0xDD4D68
            }
        }
    }

    struct Record: Codable, Equatable {
        struct Account: Codable, Equatable {
            let id: String
            let username: String
            let nickname: String?
            var status: String?
        }
        var account: Account
        var avatar: Data?
        var presence: Presence? { account.status.flatMap(Presence.init(rawValue:)) }
        var displayName: String {
            guard let nickname = account.nickname, !nickname.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { return account.username }
            return nickname
        }
    }

    private struct Reply<Payload: Decodable>: Decodable { let code: Int; let data: Payload }
    private struct StatusReceipt: Decodable { let id: String; let status: String }
    private enum Change {
        case profile(nickname: String?, avatar: Data?)
        case presence(Presence)
    }

    @Published private(set) var record: Record?
    @Published private(set) var saving = false
    @Published private(set) var loading = false
    @Published private(set) var notice: String?
    private var avatarURI: String?
    private var owner: String?
    private var connection: UUID?
    private var needsRefresh = false

    func reset() {
        owner = nil
        connection = nil
        needsRefresh = false
        saving = false
        loading = false
        notice = nil
        display(nil)
    }

    func shortcuts(fallback: String) -> [[String: Any]] {
        var account: [String: Any] = ["action": "account", "label": record?.displayName ?? fallback]
        if let avatarURI { account["avatar"] = avatarURI }
        var items = [account]
        if let presence = record?.presence {
            items.append(["action": "status", "label": presence.label, "color": String(format: "#%06X", presence.rgb)])
        }
        return items
    }

    func refresh(model: PhoneConnectionModel) async {
        _ = await request(model, change: nil)
    }

    func save(model: PhoneConnectionModel, nickname: String?, avatar: Data?) async -> Bool {
        guard nickname != nil || avatar != nil else { return false }
        return await request(model, change: .profile(nickname: nickname, avatar: avatar))
    }

    func setStatus(model: PhoneConnectionModel, value: Presence) async -> Bool {
        guard value != record?.presence else { return true }
        return await request(model, change: .presence(value))
    }

    private func display(_ value: Record?) {
        if record?.avatar != value?.avatar {
            avatarURI = value?.avatar.map { "data:image/png;base64," + $0.base64EncodedString() }
        }
        if record != value { record = value }
    }

    /// A push during a write triggers one read after the receipt. A failed write is never replayed.
    private func request(_ model: PhoneConnectionModel, change: Change?) async -> Bool {
        guard let login = model.login else { return false }
        let cache = model.agentInboxStore?.url.deletingPathExtension().appendingPathExtension("account.json")
        let scope = login.address + "\u{0}" + login.accountId + "\u{0}" + login.appId
        if owner != scope || connection != model.connectionId {
            if owner != scope { display(nil) }
            owner = scope
            connection = model.connectionId
            saving = false
            loading = false
            needsRefresh = false
            notice = nil
        }
        if saving || loading {
            if change == nil { needsRefresh = true }
            return false
        }
        let id = connection
        func current() -> Bool {
            owner == scope && connection == id && model.connectionId == id &&
                model.login?.token == login.token && model.login?.address == login.address &&
                model.login?.accountId == login.accountId && model.login?.appId == login.appId
        }
        if change != nil {
            guard record?.account.id == login.accountId, id != nil, model.connected else { return false }
        }
        saving = change != nil
        loading = change == nil
        notice = nil
        defer {
            if owner == scope && connection == id {
                saving = false
                loading = false
                if needsRefresh {
                    needsRefresh = false
                    Task { await self.refresh(model: model) }
                }
            }
        }

        if record == nil, let cache {
            let previous = await Task.detached(priority: .utility) {
                try? JSONDecoder().decode(Record.self, from: Data(contentsOf: cache))
            }.value
            guard current(), !Task.isCancelled else { return false }
            if previous?.account.id == login.accountId { display(previous) }
        }
        guard current(), model.connected, id != nil else { return false }
        do {
            let value = try await fetch(login, change: change)
            guard current(), !Task.isCancelled else { return false }
            if value != record {
                display(value)
                if let cache {
                    await Task.detached(priority: .utility) {
                        try? JSONEncoder().encode(value).write(to: cache, options: [.atomic, .completeFileProtection])
                    }.value
                }
            }
            return current()
        } catch {
            guard current(), !Task.isCancelled else { return false }
            switch error {
            case RelayPhoneError.refused, RelayPhoneError.accountMismatch, RelayPhoneError.requestRejected(409):
                model.signOut(expired: true)
            case RelayPhoneError.requestRejected(404), RelayPhoneError.requestRejected(405):
                notice = "请更新 RabiLink 服务器后再使用个人资料。"
            default:
                if change == nil {
                    notice = "暂时无法读取个人资料，请检查网络后重试。"
                } else {
                    notice = "暂时无法确认保存结果，请刷新后核对。"
                }
            }
            return false
        }
    }

    private func fetch(_ login: PhoneLogin, change: Change?) async throws -> Record {
        let endpoint = try PhoneRelayEndpoint(address: login.address, token: login.token,
                                              phoneId: PhoneConnectionIdentity.id, secret: "")
        var request: URLRequest
        var fields: [String: String] = [:]
        switch change {
        case let .presence(value):
            request = endpoint.account(status: true)
            fields["status"] = value.rawValue
        case let .profile(nickname, avatar):
            request = endpoint.account()
            fields["accountId"] = login.accountId
            fields["nickname"] = nickname
            fields["avatar"] = avatar?.base64EncodedString()
        case nil:
            request = endpoint.account()
        }
        if change != nil {
            request.httpMethod = "PATCH"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(fields)
        }
        request.timeoutInterval = 10
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        try PhoneRelayEndpoint.verifyResponse(response)
        guard data.count <= 512 * 1024 else { throw RelayPhoneError.invalidResponse }
        if case let .presence(value) = change {
            let receipt = try JSONDecoder().decode(Reply<StatusReceipt>.self, from: data)
            guard receipt.data.id == login.accountId else { throw RelayPhoneError.accountMismatch }
            guard receipt.code == 0, receipt.data.status == value.rawValue, var updated = record else {
                throw RelayPhoneError.invalidResponse
            }
            updated.account.status = receipt.data.status
            return updated
        }
        let reply = try JSONDecoder().decode(Reply<Record>.self, from: data)
        guard reply.code == 0 else { throw RelayPhoneError.invalidResponse }
        guard reply.data.account.id == login.accountId else { throw RelayPhoneError.accountMismatch }
        if case let .profile(nickname, avatar) = change {
            guard nickname == nil || (reply.data.account.nickname ?? "") == nickname,
                  avatar == nil || reply.data.avatar == avatar else { throw RelayPhoneError.invalidResponse }
        }
        return reply.data
    }
}

@MainActor
struct PhoneAccountScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    @ObservedObject var profile: PhoneAccountProfile
    let showStatus: Bool
    @Environment(\.dismiss) private var dismiss
    @State private var nickname: String?
    @State private var selected: PhotosPickerItem?
    @State private var portrait: Data?
    @State private var imageError: String?
    @State private var choosing = false
    @State private var confirmingSignOut = false

    private var canEdit: Bool {
        model.connected && profile.record != nil && !profile.saving && !profile.loading && !choosing
    }

    var body: some View {
        Form {
            if showStatus {
                statusOptions
            } else {
                editor
            }
            if !model.connected {
                Text("重新连接后可更新个人资料。").foregroundStyle(PhoneTheme.muted)
            } else if let notice = profile.notice {
                Section {
                    Text(notice)
                    Button("刷新") { Task { await profile.refresh(model: model) } }
                }
                .listRowBackground(PhoneTheme.surface)
            } else if profile.loading || profile.saving {
                ProgressView(profile.saving ? "正在保存…" : "正在读取账号…")
            }
            if !showStatus {
                Section {
                    Button("退出登录", role: .destructive) { confirmingSignOut = true }
                        .disabled(profile.saving)
                }
                .listRowBackground(PhoneTheme.surface)
            }
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .tint(PhoneTheme.accent)
        .navigationTitle(showStatus ? "我的状态" : "个人资料")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(profile.saving)
        .refreshable { await profile.refresh(model: model) }
        .task { if !profile.loading { await profile.refresh(model: model) } }
        .task(id: selected) { await loadPhoto() }
        .confirmationDialog("退出登录", isPresented: $confirmingSignOut, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) { model.signOut() }
            Button("取消", role: .cancel) {}
        } message: {
            Text("这台手机将断开连接。重新登录原账号和应用后可恢复本机消息。")
        }
    }

    private var statusOptions: some View {
        Section {
            ForEach(PhoneAccountProfile.Presence.allCases, id: \.rawValue) { value in
                Button {
                    Task {
                        if await profile.setStatus(model: model, value: value) { dismiss() }
                    }
                } label: {
                    HStack {
                        let rgb = value.rgb
                        Circle().fill(Color(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255,
                                            blue: Double(rgb & 255) / 255)).frame(width: 10, height: 10)
                        Text(value.label).foregroundStyle(PhoneTheme.text)
                        Spacer()
                        if value == profile.record?.presence { Image(systemName: "checkmark") }
                    }
                }
            }
        }
        .disabled(!canEdit)
        .listRowBackground(PhoneTheme.surface)
    }

    @ViewBuilder private var editor: some View {
        let saved = profile.record?.account.nickname ?? ""
        let portraitBytes = portrait ?? profile.record?.avatar
        let pickerLabel = choosing ? "正在读取图片…" : "更换头像"
        let edited = nickname.flatMap { $0 == saved ? nil : $0 }
        Section {
            LabeledContent("登录账号", value: profile.record?.account.username ?? model.login?.username ?? "")
            PhotosPicker(selection: $selected, matching: .images) {
                HStack(spacing: PhoneLayout.comfortableSpace) {
                    if let data = portraitBytes, let image = UIImage(data: data) {
                        Image(uiImage: image).resizable().scaledToFill().frame(width: 72, height: 72).clipShape(Circle())
                    } else {
                        Image("BrandMark").resizable().scaledToFit().frame(width: 72, height: 72)
                    }
                    Text(pickerLabel)
                }
            }
            .disabled(!canEdit)
            if portrait != nil {
                Button("撤销更换") { portrait = nil; imageError = nil }.disabled(!canEdit)
            }
            if let imageError { Text(imageError).foregroundStyle(PhoneTheme.muted) }
            LabeledContent("昵称") {
                TextField("留空时显示登录账号", text: Binding(get: { nickname ?? saved }, set: { nickname = $0 }))
                    .textContentType(.nickname)
                    .multilineTextAlignment(.trailing)
                    .disabled(!canEdit)
            }
            Button("保存") {
                Task {
                    if await profile.save(model: model, nickname: edited, avatar: portrait) { dismiss() }
                }
            }
            .disabled(!canEdit || (edited == nil && portrait == nil))
        }
        .listRowBackground(PhoneTheme.surface)
    }

    private func loadPhoto() async {
        guard let item = selected else { return }
        choosing = true
        imageError = nil
        defer {
            if selected == item { choosing = false; selected = nil }
        }
        do {
            guard let bytes = try await item.loadTransferable(type: Data.self) else { throw RelayPhoneError.invalidResponse }
            let png = try await Self.makeAvatar(bytes)
            guard !Task.isCancelled, selected == item else { return }
            portrait = png
        } catch {
            if !Task.isCancelled { imageError = "无法读取图片，请重新选择。" }
        }
    }

    /// Respect EXIF orientation and downsample before center-cropping to the relay's 160 px PNG.
    private nonisolated static func makeAvatar(_ data: Data) async throws -> Data {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 1024
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let canvas = CGContext(data: nil, width: 160, height: 160, bitsPerComponent: 8, bytesPerRow: 0,
                                     space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { throw RelayPhoneError.invalidResponse }
        let scale = 160.0 / CGFloat(min(image.width, image.height))
        let width = CGFloat(image.width) * scale, height = CGFloat(image.height) * scale
        canvas.interpolationQuality = .high
        canvas.draw(image, in: CGRect(x: (160 - width) / 2, y: (160 - height) / 2, width: width, height: height))
        guard let output = canvas.makeImage(), let png = UIImage(cgImage: output).pngData(), png.count <= 131_072
        else { throw RelayPhoneError.invalidResponse }
        return png
    }
}
