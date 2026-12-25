import SwiftUI
import UIKit
import QuickLook
import UniformTypeIdentifiers

/// Shared motion contract. Values mirror shared/motion/motion.json; motion-tokens.test.mjs fails on drift.
enum PhoneMotion {
    enum Haptic { case light, medium, error }

    static let durationPress: Double = 0.095
    static let durationExit: Double = 0.150
    static let durationEnter: Double = 0.220
    static let durationPage: Double = 0.320
    static let durationAmbient: Double = 1.400

    static let easeEnter = Animation.timingCurve(0.2, 0.8, 0.2, 1, duration: durationEnter)
    static let easeExit = Animation.timingCurve(0.4, 0, 1, 1, duration: durationExit)
    static let easeState = Animation.timingCurve(0.4, 0, 0.2, 1, duration: durationEnter)
    static let spring = Animation.spring(response: durationEnter, dampingFraction: 0.82)

    static let distanceEnter: CGFloat = 10
    static let distanceExit: CGFloat = 6
    static let scalePress: CGFloat = 0.94
    static let scaleSheet: CGFloat = 0.96

    /// Confirmation-class haptics only, matching the Android shell's three tiers.
    @MainActor
    static func feedback(_ kind: Haptic) {
        switch kind {
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .medium: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .error: UINotificationFeedbackGenerator().notificationOccurred(.error)
        }
    }
}

/// Shared layout contract. Values mirror shared/layout/layout.json; layout-tokens.test.mjs fails on drift.
enum PhoneLayout {
    static let chipRadius: CGFloat = 6
    static let controlRadius: CGFloat = 10
    static let fieldRadius: CGFloat = 14
    static let cardRadius: CGFloat = 16

    static let tightSpace: CGFloat = 4
    static let compactSpace: CGFloat = 6
    static let snugSpace: CGFloat = 8
    static let baseSpace: CGFloat = 12
    static let comfortableSpace: CGFloat = 16
    static let looseSpace: CGFloat = 20

    static let captionText: CGFloat = 12
    static let labelText: CGFloat = 13
    static let bodyText: CGFloat = 15
    static let titleText: CGFloat = 17
    static let headingText: CGFloat = 20

    static let minTarget: CGFloat = 44
    static let comfortableTarget: CGFloat = 48

    static let rowAvatar: CGFloat = 40
    static let rowHeight: CGFloat = 64
    static let rowGap: CGFloat = 12

    /// No surface may render text below this size.
    static let minTextSize: CGFloat = 12
}

private enum PhoneAppearance: String, CaseIterable, Identifiable {
    case system, light, dark

    var id: Self { self }
    var title: String {
        switch self {
        case .system: return "跟随系统"
        case .light: return "清透青"
        case .dark: return "夜幕青"
        }
    }
    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

enum PhoneTheme {
    static let accent = Color("MobileAccent")
    static let canvas = Color("MobileCanvas")
    static let surface = Color("MobileSurface")
    static let heading = Color("MobileHeading")
    static let text = Color("MobileText")
    static let muted = Color("MobileMuted")
    static let border = Color("MobileBorder")

    static func webPalette(for colorScheme: ColorScheme) -> [String: String] {
        let traits = UITraitCollection(userInterfaceStyle: colorScheme == .dark ? .dark : .light)
        let assets = ["accent": "MobileAccent", "text": "MobileText", "muted": "MobileMuted",
                      "surface": "MobileSurface", "input": "MobileInput", "border": "MobileBorder", "canvas": "MobileCanvas"]
        return assets.compactMapValues { asset in
            let color = UIColor(named: asset, in: nil, compatibleWith: traits)?.resolvedColor(with: traits)
            var red: CGFloat = 0
            var green: CGFloat = 0
            var blue: CGFloat = 0
            guard color?.getRed(&red, green: &green, blue: &blue, alpha: nil) == true else { return nil }
            return String(format: "#%02x%02x%02x", Int((red * 255).rounded()), Int((green * 255).rounded()),
                          Int((blue * 255).rounded()))
        }
    }
}

@MainActor
struct PhoneAdvancedAgentScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let workerId: String
    let workerGuid: String
    let connectionId: UUID
    @State private var session: PhoneAgentWebSession?
    @State private var failure: String?
    @State private var attempt = 0

    var body: some View {
        Group {
            if !model.canAccessAgent(workerId: workerId, workerGuid: workerGuid, connection: connectionId) {
                Text("连接已变化，请返回电脑列表重新打开。")
                    .multilineTextAlignment(.center)
                    .padding()
            } else if let session {
                PhoneAdvancedAgentWebView(session: session) { message in
                    self.session = nil
                    failure = message
                }
                .transition(.opacity)
            } else if let failure {
                VStack(spacing: 12) {
                    Text(failure).multilineTextAlignment(.center)
                    Button("重试") { self.failure = nil; attempt += 1 }
                }
                .padding()
                .transition(.opacity.combined(with: .offset(y: PhoneMotion.distanceEnter)))
            } else {
                ProgressView("正在打开高级网页版…")
                    .transition(.opacity)
            }
        }
        .animation(PhoneMotion.easeEnter, value: session?.url)
        .animation(PhoneMotion.easeEnter, value: failure)
        .navigationTitle("高级网页版")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: attempt) {
            do {
                let opened = try await model.openAgentServices(workerId: workerId, workerGuid: workerGuid, originalConnectionId: connectionId)
                try Task.checkCancellation()
                withAnimation(PhoneMotion.easeEnter) { session = opened }
            } catch {
                if !Task.isCancelled { withAnimation(PhoneMotion.easeEnter) { failure = error.localizedDescription } }
            }
        }
    }
}

@MainActor
struct PhoneLoginScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    @AppStorage("mobileAppearance") private var appearance = PhoneAppearance.system
    @State private var address: String
    @State private var username = ""
    @State private var password = ""
    @State private var formError = ""
    @State private var showingPassword = false
    @State private var showingServer = false
    @FocusState private var focus: Field?
    private enum Field { case server, username, password }

    init(model: PhoneConnectionModel) {
        self.model = model
        _address = State(initialValue: model.relayAddress)
    }

    private func submit() {
        guard !model.signingIn else { return }
        guard !address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            showingServer = true
            focus = .server
            formError = "请填写服务器地址，或恢复默认设置。"
            return
        }
        guard !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !password.isEmpty else {
            formError = "请填写账号和密码。"
            return
        }
        formError = ""
        focus = nil
        let secret = password
        password = ""
        showingPassword = false
        Task { await model.signIn(address: address, username: username, password: secret) }
    }

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: PhoneLayout.comfortableSpace) {
                    VStack(spacing: PhoneLayout.snugSpace) {
                        Image("BrandMark").resizable().scaledToFit().frame(width: 76, height: 76)
                            .accessibilityHidden(true)
                        Text("RabiLink")
                            .font(.system(size: 30, weight: .bold, design: .rounded))
                            .foregroundStyle(PhoneTheme.heading)
                        Text("让 Agent 连接我们的一切。")
                            .font(.subheadline).foregroundStyle(PhoneTheme.muted)
                    }
                    .padding(.bottom, PhoneLayout.looseSpace)
                    if model.applicationChoices.isEmpty {
                        credentials
                        Button(action: submit) {
                            Text("登录").font(.headline)
                                .foregroundStyle(PhoneTheme.canvas)
                                .frame(maxWidth: .infinity, minHeight: 52)
                                .background(PhoneTheme.accent, in: RoundedRectangle(cornerRadius: PhoneLayout.cardRadius))
                        }
                    }
                    let message = formError.isEmpty ? model.status : formError
                    if !message.isEmpty {
                        HStack(spacing: PhoneLayout.snugSpace) {
                            if model.signingIn { ProgressView() }
                            Text(message).foregroundStyle(PhoneTheme.muted).font(.subheadline)
                        }
                    }
                    if model.applicationChoices.isEmpty {
                        serverSettings
                    } else {
                        ForEach(model.applicationChoices) { app in
                            Button {
                                Task { await model.chooseApplication(app) }
                            } label: {
                                Text(app.name.flatMap { $0.isEmpty ? nil : $0 } ?? app.id).frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.bordered)
                        }
                        Button("取消", action: model.cancelSelection)
                    }
                }
                .textFieldStyle(.plain)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .disabled(model.signingIn)
                .frame(maxWidth: 420)
                .padding(.horizontal, 28)
                .padding(.top, max(20, (geometry.size.height - 460) * 0.31))
                .padding(.bottom, 28)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(PhoneTheme.canvas)
        .tint(PhoneTheme.accent)
        .preferredColorScheme(appearance.colorScheme)
    }

    private var credentials: some View {
        let panel = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(spacing: 0) {
            HStack(spacing: PhoneLayout.baseSpace) {
                Image(systemName: "person").frame(width: 22).foregroundStyle(PhoneTheme.muted)
                TextField("账号", text: $username, prompt: Text("账号").foregroundColor(PhoneTheme.muted))
                    .textContentType(.username).focused($focus, equals: .username)
                    .submitLabel(.next).onSubmit { focus = .password }
            }
            .frame(minHeight: 58)
            .contentShape(Rectangle()).onTapGesture { focus = .username }
            Divider().overlay(PhoneTheme.border).padding(.leading, 34)
            HStack(spacing: PhoneLayout.baseSpace) {
                Image(systemName: "lock").frame(width: 22).foregroundStyle(PhoneTheme.muted)
                Group {
                    if showingPassword {
                        TextField("密码", text: $password, prompt: Text("密码").foregroundColor(PhoneTheme.muted))
                    } else {
                        SecureField("密码", text: $password, prompt: Text("密码").foregroundColor(PhoneTheme.muted))
                    }
                }
                .textContentType(.password).focused($focus, equals: .password)
                .submitLabel(.go).onSubmit(submit)
                Button {
                    showingPassword.toggle()
                } label: {
                    Image(systemName: showingPassword ? "eye.slash" : "eye")
                        .frame(width: PhoneLayout.minTarget, height: PhoneLayout.minTarget)
                        .foregroundStyle(PhoneTheme.muted)
                }
                .accessibilityLabel(showingPassword ? "隐藏密码" : "显示密码")
                .padding(.trailing, -10)
            }
            .frame(minHeight: 58)
            .contentShape(Rectangle()).onTapGesture { focus = .password }
        }
        .padding(.horizontal, PhoneLayout.comfortableSpace)
        .foregroundStyle(PhoneTheme.text)
        .background(PhoneTheme.surface, in: panel)
        .overlay(panel.stroke(focus == .username || focus == .password ? PhoneTheme.accent : PhoneTheme.border, lineWidth: 0.8))
        .shadow(color: PhoneTheme.heading.opacity(0.04), radius: 12, y: 4)
    }

    @ViewBuilder private var serverSettings: some View {
        Button {
            focus = nil
            withAnimation(PhoneMotion.easeState) { showingServer.toggle() }
        } label: {
            HStack(spacing: PhoneLayout.compactSpace) {
                Text(address == PhoneLogin.officialAddress ? "服务器设置" : "自定义服务器")
                Image(systemName: "chevron.down").font(.caption.weight(.medium))
                    .rotationEffect(.degrees(showingServer ? 180 : 0))
            }
            .font(.subheadline).foregroundStyle(PhoneTheme.muted)
            .frame(minHeight: PhoneLayout.minTarget)
        }
        .accessibilityIdentifier("serverSettings")
        if showingServer {
            VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
                HStack {
                    Text("服务器地址").font(.subheadline.weight(.medium)).foregroundStyle(PhoneTheme.heading)
                    Spacer()
                    Button("恢复默认") { address = PhoneLogin.officialAddress; focus = nil }
                        .font(.subheadline).disabled(address == PhoneLogin.officialAddress)
                }
                TextField("https://服务器地址", text: $address)
                    .accessibilityIdentifier("relayAddress")
                    .textContentType(.URL).keyboardType(.URL)
                    .focused($focus, equals: .server)
                    .onChange(of: address) { _ in password = ""; formError = "" }
                    .onSubmit { focus = .username }
                    .foregroundStyle(PhoneTheme.text)
                    .padding(.horizontal, PhoneLayout.baseSpace)
                    .frame(minHeight: PhoneLayout.comfortableTarget)
                    .background(PhoneTheme.surface, in: RoundedRectangle(cornerRadius: PhoneLayout.controlRadius))
            }
        }
        if model.canRestoreLegacy && address == model.relayAddress {
            Button("重试旧连接") { formError = ""; Task { await model.restoreLegacy() } }
        }
    }
}

@MainActor
struct PhoneHomeScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    @AppStorage("mobileAppearance") private var appearance = PhoneAppearance.system
    @AppStorage(PhoneChatAppearance.fontSizeKey) private var chatFontSize = PhoneChatAppearance.defaultFontSize
    @Environment(\.colorScheme) private var colorScheme
    @State private var path: [Destination] = []
    @State private var homeRevision = 0
    @State private var query = ""
    @State private var scrollY = 0
    @State private var menuConversation: PhoneConversation.ID?
    @State private var confirmingSignOut = false

    private enum Destination: Hashable {
        case conversation(PhoneConversation.ID)
        case agentServices(String, String, UUID)
        case models
        case appearance
        case connection
        case location
    }

    var body: some View {
        NavigationStack(path: $path) {
            MobileBundledView(surface: .workspace, state: workspaceState, receive: receiveWorkspace)
                .background(PhoneTheme.surface)
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: Destination.self) { destination in
                    switch destination {
                    case let .conversation(id):
                        PhoneConversationScreen(id: id, model: model)
                            .toolbar(.visible, for: .navigationBar)
                    case let .agentServices(workerId, workerGuid, connectionId):
                        PhoneAgentServicesScreen(model: model, workerId: workerId, workerGuid: workerGuid, connectionId: connectionId)
                            .toolbar(.visible, for: .navigationBar)
                    case .models:
                        PhoneModelsView(model: model) {
                            if path.last == .models { path.removeLast() }
                        }
                        .toolbar(.hidden, for: .navigationBar)
                    case .appearance:
                        appearanceSettings
                            .toolbar(.visible, for: .navigationBar)
                    case .connection:
                        connectionSettings
                            .toolbar(.visible, for: .navigationBar)
                    case .location:
                        locationSettings
                            .toolbar(.visible, for: .navigationBar)
                    }
                }
        }
        .tint(PhoneTheme.accent)
        .preferredColorScheme(appearance.colorScheme)
        .confirmationDialog("会话操作", isPresented: Binding(get: { menuConversation != nil }, set: { if !$0 { menuConversation = nil } }),
                            presenting: menuConversation) { id in
            let pinned = model.inbox.pinned.contains(id.workspaceId)
            Button(pinned ? "取消置顶" : "置顶会话") { model.togglePin(id.workspaceId); menuConversation = nil }
        }
    }

    private var conversations: [PhoneConversation] { model.workspaceConversations }

    private var workspaceState: [String: Any] {
        let preferences = model.homePreferencesKey.flatMap { UserDefaults.standard.dictionary(forKey: $0) } ?? [:]
        return [
            "dark": colorScheme == .dark,
            "launchActions": ["account", "roles", "messages", "agent-services", "models", "appearance", "location", "settings"],
            "homeRevision": homeRevision,
            "recentId": preferences["recent"] as? String ?? "",
            "homeOptions": preferences["options"] as? [String: Any] ?? [:],
            "query": query,
            "scrollY": scrollY,
            "palette": PhoneTheme.webPalette(for: colorScheme),
            "status": [
                "title": model.inboxError ?? (model.inboxLoading ? "正在恢复本机消息" : model.catalogLoading ? "正在更新会话" : "暂无会话"),
                "detail": model.status,
                "action": model.canRetryInboxRestore ? "reloadLocalInbox" : model.connected ? "reload" : "settings",
                "actionLabel": model.canRetryInboxRestore ? "重新读取本机消息" : model.connected ? "重新加载" : "打开设置",
                // A read that is still running shows the shared skeleton instead of a blank list.
                "loading": model.inboxError == nil && (model.inboxLoading || model.catalogLoading),
            ],
            "shortcuts": [
                ["action": "account", "label": accountLabel],
                ["action": "settings", "label": model.status],
                ["action": "reload", "label": "刷新会话"],
            ],
            "settings": [
                ["action": "settings", "label": "连接与电脑", "detail": model.status],
                ["action": "models", "label": "模型服务"],
                ["action": "appearance", "label": "皮肤与外观"],
                ["action": "location", "label": "定位访问"],
            ],
            "agentStatus": [
                "title": model.catalogError ?? (model.catalogLoading ? "正在读取电脑列表…" :
                    model.connected ? "暂无已连接的电脑" : "请先在设置中连接 RabiLink"),
                "detail": model.catalogError == nil ? "" : "请检查手机和电脑的连接。",
                "action": model.connected ? "" : "settings",
                "actionLabel": model.connected ? "" : "打开设置",
            ],
            "agentConnected": model.connected,
            "agentRefreshing": model.catalogLoading,
            "agentComputers": model.agentComputers.sorted { ($0.online ? 0 : 1, $0.name ?? $0.id, $0.id) <
                ($1.online ? 0 : 1, $1.name ?? $1.id, $1.id) }.map { worker -> [String: Any] in
                    ["id": worker.id, "guid": worker.guid ?? "", "label": worker.name ?? worker.id,
                     "online": model.connected && model.agentDirectoryVerified && worker.online,
                     "statusKnown": model.connected && model.agentDirectoryVerified]
                },
            "conversations": conversations.map { conversation -> [String: Any] in
                let workspaceId = conversation.id.workspaceId
                return [
                    "id": workspaceId, "title": conversation.title, "source": conversation.computer,
                    "preview": conversation.preview, "pinned": model.inbox.pinned.contains(workspaceId),
                    "unread": conversation.unreadCount(after: model.inbox.readTimes[workspaceId, default: 0]),
                    "actions": true, "time": conversation.latestTime,
                ]
            },
        ]
    }

    private func updateHome(_ value: Any, for field: String) {
        guard let key = model.homePreferencesKey else { return }
        var values = UserDefaults.standard.dictionary(forKey: key) ?? [:]
        values[field] = value
        UserDefaults.standard.set(values, forKey: key)
        homeRevision += 1
    }

    private func receiveWorkspace(_ event: [String: Any]) -> Bool {
        switch event["action"] as? String {
        case "saveHome":
            if let options = event["options"] as? [String: Any],
               PropertyListSerialization.propertyList(options, isValidFor: .binary) {
                updateHome(options, for: "options")
            }
        case "open":
            if let value = event["id"] as? String,
               let conversation = conversations.first(where: { $0.id.workspaceId == value }) {
                updateHome(value, for: "recent")
                path.append(.conversation(conversation.id))
            }
        case "actions":
            if let value = event["id"] as? String {
                menuConversation = conversations.first(where: { $0.id.workspaceId == value })?.id
            }
        case "reload":
            model.reloadCatalogs()
            model.refreshOutgoingReceipts()
        case "reloadLocalInbox": model.retryInboxRestore()
        case "reloadAgentServices": model.reloadCatalogs()
        case "openAgentServices":
            if path.isEmpty, model.connected, model.agentDirectoryVerified, let connectionId = model.connectionId,
               let workerId = event["id"] as? String, let workerGuid = event["guid"] as? String, !workerGuid.isEmpty,
               model.agentComputers.contains(where: { $0.id == workerId && $0.guid == workerGuid && $0.online }) {
                path.append(.agentServices(workerId, workerGuid, connectionId))
            }
        case "settings", "account": path.append(.connection)
        case "models": path.append(.models)
        case "appearance": path.append(.appearance)
        case "location": path.append(.location)
        case "query":
            if let value = event["value"] as? String, value.utf16.count <= 2000 {
                query = value
                scrollY = 0
            }
        case "scroll":
            if let value = event["y"] as? Int, value >= 0 { scrollY = value }
        default: break
        }
        return true
    }

    private var appearanceSettings: some View {
        let size = PhoneChatAppearance.clamped(chatFontSize)
        let fontSize = Binding(
            get: { Double(PhoneChatAppearance.clamped(chatFontSize)) },
            set: { chatFontSize = PhoneChatAppearance.clamped(Int($0.rounded())) }
        )
        let range = PhoneChatAppearance.fontSizes
        return Form {
            Section {
                HStack {
                    Text("聊天字号")
                    Spacer()
                    Text("\(size)").monospacedDigit().foregroundStyle(PhoneTheme.muted)
                }
                Slider(value: fontSize, in: Double(range.lowerBound)...Double(range.upperBound), step: 1)
                    .accessibilityLabel(Text("聊天字号"))
                    .accessibilityValue(Text("\(size)"))
                Text("这是一条聊天消息。\n拖动滑条试试看。")
                    .font(.system(size: CGFloat(size)))
                    .lineSpacing(CGFloat(size) * 0.3)
                    .padding(.horizontal, PhoneLayout.baseSpace)
                    .padding(.vertical, PhoneLayout.snugSpace)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(PhoneTheme.canvas, in: RoundedRectangle(cornerRadius: PhoneLayout.baseSpace))
            }
            .listRowBackground(PhoneTheme.surface)
            Picker("皮肤与外观", selection: $appearance) {
                ForEach(PhoneAppearance.allCases) { item in
                    Text(item.title).tag(item)
                }
            }
            .pickerStyle(.segmented)
            .listRowBackground(PhoneTheme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle("皮肤与外观")
    }

    private var accountLabel: String {
        guard let login = model.login, !login.username.isEmpty else { return "已登录" }
        return login.username
    }

    private var connectionSettings: some View {
        Form {
            Section("我的账号") {
                LabeledContent("账号", value: accountLabel)
                LabeledContent("RabiLink 服务器", value: model.relayAddress)
                    .textSelection(.enabled)
                LabeledContent("连接状态", value: model.status)
                TextField("设备名称", text: $model.deviceName)
                    .disabled(model.connected || model.connecting)
                if model.connected || model.connecting {
                    Button("断开连接", action: model.disconnect)
                } else {
                    Button("重新连接", action: model.connect)
                }
            }
            .listRowBackground(PhoneTheme.surface)
            Section {
                Button("退出登录", role: .destructive) { confirmingSignOut = true }
            } footer: {
                Text("退出登录后，可在登录页更换服务器或账号。")
            }
            .listRowBackground(PhoneTheme.surface)
        }
        .confirmationDialog("退出登录", isPresented: $confirmingSignOut, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) { model.signOut() }
            Button("取消", role: .cancel) {}
        } message: {
            Text("这台手机将断开连接。重新登录原账号和应用后可恢复本机消息。")
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle("连接与电脑")
    }

    private var locationSettings: some View {
        Form {
            Section {
                Toggle("允许读取当前位置", isOn: Binding(get: { model.location.enabled }, set: model.setLocationAccess))
                Button("申请系统定位权限", action: model.requestLocationPermission)
                Text(permissionSummary).foregroundStyle(PhoneTheme.muted)
            } footer: {
                Text("读取当前位置需要 RabiLink 在前台。定位精度以 iPhone 的系统设置为准。")
            }
            .listRowBackground(PhoneTheme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(PhoneTheme.canvas)
        .navigationTitle("定位访问")
    }

    private var permissionSummary: String {
        switch model.location.permission {
        case .none: return "尚未授予系统定位权限"
        case .approximate: return "系统权限为近似定位"
        case .precise: return "系统权限为精确定位"
        }
    }
}

struct PhoneConversation: Identifiable, Sendable {
    struct ID: Hashable, Sendable {
        let worker: String
        let route: String
        var workspaceId: String { "\(worker.utf8.count):\(worker)\(route)" }

        init(_ message: PhoneMessage) {
            worker = message.sourceWorkerId ?? ""
            route = message.routeProfileId ?? ""
        }

        init(worker: String, route: String) {
            self.worker = worker
            self.route = route
        }
    }

    let id: ID
    let messages: [PhoneMessage]
    let outgoing: [PhoneOutgoingMessage]
    let catalog: PhoneCatalog?

    var title: String {
        if let route = catalog?.routes.first(where: { $0.id == id.route }) {
            if let name = route.personaDisplayName, !name.isEmpty { return name }
            if let name = route.name, !name.isEmpty { return name }
        }
        if !id.route.isEmpty { return id.route }
        if !id.worker.isEmpty { return id.worker }
        return messages.last?.source.flatMap { $0.isEmpty ? nil : $0 } ?? "RabiLink"
    }

    var computer: String { catalog?.name ?? id.worker }
    var latestTime: Double { max(messages.last?.createdAt ?? 0, Double(outgoing.last?.createdAt ?? 0)) }
    func unreadCount(after timestamp: Double) -> Int {
        var first = 0
        var last = messages.count
        while first < last {
            let middle = first + (last - first) / 2
            if (messages[middle].createdAt ?? 0) <= timestamp { first = middle + 1 }
            else { last = middle }
        }
        return messages.count - first
    }

    var preview: String {
        if let last = outgoing.last, Double(last.createdAt) >= (messages.last?.createdAt ?? 0) { return last.text }
        return messages.last?.text ?? "还没有消息"
    }

    static func one(_ id: ID, in inbox: PhoneInbox) -> PhoneConversation {
        PhoneConversation(id: id, messages: inbox.messages.values.filter { ID($0) == id }.sorted(by: earlier),
                          outgoing: inbox.outgoing.values.filter { $0.worker == id.worker && $0.route == id.route }
                              .sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt < $1.createdAt },
                          catalog: inbox.catalogs[id.worker])
    }

    static func group(_ inbox: PhoneInbox) -> [PhoneConversation] {
        let incoming = Dictionary(grouping: inbox.messages.values, by: ID.init)
        let outgoing = Dictionary(grouping: inbox.outgoing.values) { ID(worker: $0.worker, route: $0.route) }
        let routes = inbox.catalogs.flatMap { worker, catalog in catalog.routes.map { ID(worker: worker, route: $0.id) } }
        let ids = Set(incoming.keys).union(outgoing.keys).union(routes)
        return ids.map { id in
            PhoneConversation(id: id, messages: (incoming[id] ?? []).sorted(by: earlier),
                              outgoing: (outgoing[id] ?? []).sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt < $1.createdAt },
                              catalog: inbox.catalogs[id.worker])
        }.sorted {
            if $0.latestTime != $1.latestTime { return $0.latestTime > $1.latestTime }
            if $0.id.route != $1.id.route { return $0.id.route < $1.id.route }
            return $0.id.worker < $1.id.worker
        }
    }

    static func earlier(_ left: PhoneMessage, _ right: PhoneMessage) -> Bool {
        let leftTime = left.createdAt ?? 0
        let rightTime = right.createdAt ?? 0
        return leftTime == rightTime ? left.id < right.id : leftTime < rightTime
    }
}

@MainActor
private struct PhoneConversationScreen: View {
    let id: PhoneConversation.ID
    @ObservedObject var model: PhoneConnectionModel
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL
    @State private var sentRevision = 0
    @State private var questionDrafts: [String: String] = [:]
    @State private var deliveryHelp: String?
    @State private var previewURL: URL?
    @State private var previews: [String: String] = [:]
    @State private var pendingPreviews: [String: Task<Void, Never>] = [:]
    @State private var openingAttachment: Task<Void, Never>?
    @State private var choosingAttachment = false
    @State private var attachmentContentTypes: [UTType] = [.data]
    @State private var selectedAttachment: PhoneAttachmentSource?
    @State private var preparingAttachment = false
    @State private var attachmentError: String?
    @State private var showingVoiceMemos = false
    @State private var memoDirectory: URL?

    var body: some View {
        MobileBundledView(surface: .thread, state: state, receive: receive)
            .background(PhoneTheme.canvas)
            .navigationTitle(conversation.title)
            .navigationBarTitleDisplayMode(.inline)
            .quickLookPreview($previewURL)
            .fileImporter(isPresented: $choosingAttachment, allowedContentTypes: attachmentContentTypes) { result in
                do {
                    selectedAttachment = .imported(try result.get())
                    attachmentError = nil
                } catch {
                    attachmentError = error.localizedDescription
                }
            }
            .sheet(isPresented: $showingVoiceMemos) {
                if let memoDirectory {
                    PhoneVoiceMemoSheet(directory: memoDirectory) { attachment in
                        guard model.voiceMemoDirectory(workerId: id.worker, route: id.route) == memoDirectory else { return }
                        selectedAttachment = attachment
                        attachmentError = nil
                    }
                }
            }
            .onDisappear {
                for task in pendingPreviews.values { task.cancel() }
                pendingPreviews.removeAll()
                previews.removeAll()
                openingAttachment?.cancel()
                openingAttachment = nil
            }
            .alert("消息送达", isPresented: Binding(get: { deliveryHelp != nil }, set: { if !$0 { deliveryHelp = nil } })) {
                Button("关闭", role: .cancel) { deliveryHelp = nil }
            } message: {
                Text(deliveryHelp ?? "")
            }
    }

    private var conversation: PhoneConversation {
        PhoneConversation.one(id, in: model.inbox)
    }

    private var state: [String: Any] {
        let conversation = conversation
        var entries: [(time: Double, id: String, row: [String: Any])] = conversation.messages.compactMap { message in
            if message.text.isEmpty && !message.isQuestion { return nil }
            var row: [String: Any] = ["id": message.id, "role": "assistant", "time": message.createdAt ?? 0, "text": message.text]
            if message.isQuestion {
                row["label"] = "Agent 提问"
                row["question"] = questionState(message)
            }
            return (message.createdAt ?? 0, message.id, row)
        }
        for message in conversation.messages {
            for attachment in message.downloadable {
                let entryId = attachmentId(message, attachment)
                entries.append((message.createdAt ?? 0, entryId, [
                    "id": entryId, "role": "assistant", "time": message.createdAt ?? 0,
                    "attachment": ["label": attachment.fileName, "action": "attachment",
                                   "preview": imageMime(attachment.fileName) != nil, "image": previews[entryId] ?? ""] as [String: Any],
                ]))
            }
        }
        for item in conversation.outgoing {
            var row: [String: Any] = [
                "id": item.id, "role": "user", "time": item.createdAt, "text": item.text, "delivery": item.state,
            ]
            if let file = item.localAttachment { row["attachment"] = ["label": file.fileName] }
            entries.append((Double(item.createdAt), item.id, row))
        }
        let rows = entries.sorted { lhs, rhs in
            lhs.time == rhs.time ? lhs.id < rhs.id : lhs.time < rhs.time
        }.map { $0.row }
        return [
            "messages": rows, "palette": PhoneTheme.webPalette(for: colorScheme),
            "peer": ["title": conversation.title],
            "canSend": conversation.catalog?.routes.contains(where: { $0.id == id.route }) == true,
            "sentRevision": sentRevision, "draft": model.inbox.drafts[id.workspaceId, default: ""],
            "canPickImage": true, "canAttach": true,
            "canRecordVoice": model.voiceMemoDirectory(workerId: id.worker, route: id.route) != nil,
            "selectedAttachment": selectedAttachment?.fileName ?? "",
            "preparingAttachment": preparingAttachment, "allowSubmitAgain": attachmentError != nil,
            "error": attachmentError ?? model.inboxError ?? "",
        ]
    }

    private func receive(_ event: [String: Any]) -> Bool {
        let action = event["action"] as? String
        let value = event["value"] as? String ?? ""
        let messageId = event["id"] as? String ?? ""
        switch action {
        case "read":
            if let timestamp = conversation.messages.last?.createdAt { model.markRead(id.workspaceId, through: timestamp) }
        case "draft":
            model.saveDraft(value, key: id.workspaceId)
        case "chooseImage", "chooseAttachment":
            guard !preparingAttachment, conversation.catalog?.routes.contains(where: { $0.id == id.route }) == true else { return false }
            attachmentContentTypes = action == "chooseImage" ? [.image] : [.data]
            choosingAttachment = true
        case "voiceMemos":
            guard !preparingAttachment, let directory = model.voiceMemoDirectory(workerId: id.worker, route: id.route) else { return false }
            memoDirectory = directory
            showingVoiceMemos = true
        case "removeAttachment":
            guard !preparingAttachment else { return false }
            selectedAttachment = nil
            attachmentError = nil
        case "send":
            guard !preparingAttachment else { return false }
            if let file = selectedAttachment {
                preparingAttachment = true
                attachmentError = nil
                Task { @MainActor in
                    defer { preparingAttachment = false }
                    do {
                        try await model.sendAttachment(file, text: value, workerId: id.worker, route: id.route, draftKey: id.workspaceId)
                        selectedAttachment = nil
                        sentRevision += 1
                        PhoneMotion.feedback(.medium)
                    } catch {
                        attachmentError = "附件未加入发送队列。\(error.localizedDescription)"
                        PhoneMotion.feedback(.error)
                    }
                }
            } else {
                guard model.sendText(value, workerId: id.worker, route: id.route, draftKey: id.workspaceId) else { return false }
                sentRevision += 1
                PhoneMotion.feedback(.medium)
            }
        case "link":
            if let url = URL(string: value), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
               url.host?.isEmpty == false { openURL(url) }
        case "delivery":
            guard let item = model.inbox.outgoing[messageId], item.worker == id.worker, item.route == id.route else { return false }
            deliveryHelp = item.failure ?? "请检查会话所属电脑和 Agent 的连接。"
        case "preview":
            guard pendingPreviews[messageId] == nil, previews[messageId] == nil,
                  let attachment = conversation.messages.lazy.compactMap({ message in
                      message.downloadable.first { attachmentId(message, $0) == messageId }
                  }).first, let mime = imageMime(attachment.fileName) else { return true }
            pendingPreviews[messageId] = Task { @MainActor in
                defer { pendingPreviews[messageId] = nil }
                guard let url = try? await model.openAttachment(attachment), !Task.isCancelled else { return }
                let encoded = await Task.detached { () -> String? in
                    guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
                    defer { try? file.close() }
                    let limit = 4 * 1024 * 1024
                    guard let data = try? file.read(upToCount: limit + 1), data.count <= limit else { return nil }
                    return data.base64EncodedString()
                }.value
                guard let encoded, !Task.isCancelled else { return }
                previews[messageId] = "data:" + mime + ";base64," + encoded
            }
        case "attachment":
            guard openingAttachment == nil, let attachment = conversation.messages.lazy.compactMap({ message in
                message.downloadable.first { attachmentId(message, $0) == messageId }
            }).first else { return false }
            openingAttachment = Task { @MainActor in
                defer { openingAttachment = nil }
                do {
                    let url = try await model.openAttachment(attachment)
                    if !Task.isCancelled { previewURL = url }
                } catch {
                    if !Task.isCancelled { deliveryHelp = "附件暂时无法打开。\(error.localizedDescription)" }
                }
            }
        case "questionDraft", "questionAnswer", "questionRetry":
            guard let message = model.inbox.messages[messageId], PhoneConversation.ID(message) == id, message.isQuestion else { return false }
            if action == "questionDraft" {
                if value.utf16.count <= 2000 { questionDrafts[messageId] = value }
            } else if action == "questionRetry" {
                model.submitAnswer(messageId)
            } else {
                guard model.answer(message, text: value, optionId: event["optionId"] as? String ?? "",
                                   skipped: event["skipped"] as? Bool ?? false) else { return false }
                questionDrafts.removeValue(forKey: messageId)
                PhoneMotion.feedback(.medium)
            }
        default: break
        }
        return true
    }

    private func imageMime(_ name: String) -> String? {
        let ext = (name as NSString).pathExtension.lowercased()
        guard ["jpeg", "jpg", "gif", "webp", "avif", "png"].contains(ext) else { return nil }
        return "image/" + (ext == "jpg" ? "jpeg" : ext)
    }

    private func attachmentId(_ message: PhoneMessage, _ attachment: PhoneAttachment) -> String {
        "\(message.id):attachment:\(attachment.id)"
    }

    private func questionState(_ question: PhoneMessage) -> [String: Any] {
        var state: [String: Any] = [
            "options": (question.questionOptions ?? []).map { ["id": $0.id, "label": $0.label] },
            "draft": questionDrafts[question.id, default: ""],
        ]
        if let pending = model.inbox.pending[question.id] {
            let sending = model.sendingAnswers.contains(question.id)
            state["mode"] = sending ? "status" : "retry"
            state["status"] = sending ? "正在提交回答" : pending.failure ?? "待发送"
            state["canRetry"] = model.connected
        } else if question.questionAnswered == true {
            state["mode"] = "status"
            state["status"] = "已提交回答"
        } else {
            state["mode"] = "answer"
        }
        return state
    }
}
