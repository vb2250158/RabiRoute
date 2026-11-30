import SwiftUI

@MainActor
final class PhoneConnectionModel: ObservableObject {
    @Published var relayAddress = UserDefaults.standard.string(forKey: "relayAddress") ?? ""
    @Published var token = PhoneCredentialStore.read()
    @Published var deviceName = UserDefaults.standard.string(forKey: "relayPhoneName") ?? "iPhone"
    @Published private(set) var status = "未连接"
    @Published private(set) var connected = false
    @Published private(set) var connecting = false
    @Published private(set) var location: PhoneLocationSettings
    @Published private(set) var questions: [PhoneQuestion] = []
    @Published private(set) var questionSubmissions: [String: Bool] = [:]

    private let locationAccess = PhoneLocationAccess()
    private var connection: Task<Void, Never>?
    private var connectionId: UUID?
    private var reconnectOnForeground = false
    private var worker: RelayPhoneConnection?
    private var pendingAnswers: [String: PhoneQuestionAnswer] = [:]
    private var questionAccount: String?

    init() {
        location = locationAccess.settings
        locationAccess.onSettingsChanged = { [weak self] value in self?.location = value }
    }

    func scenePhaseChanged(_ phase: ScenePhase) {
        locationAccess.setForeground(phase == .active)
        if phase == .background && connection != nil {
            disconnect()
            reconnectOnForeground = true
        } else if phase == .active && reconnectOnForeground {
            reconnectOnForeground = false
            connect()
        }
    }
    func setLocationAccess(_ enabled: Bool) { locationAccess.setEnabled(enabled) }
    func requestLocationPermission() { locationAccess.requestPermission() }

    func answer(_ question: PhoneQuestion, text: String = "", optionId: String = "", skipped: Bool = false) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let deliveryId = question.deliveryId, !deliveryId.isEmpty,
              questionSubmissions[question.id] == nil, skipped || !value.isEmpty, value.utf16.count <= 2000 else { return }
        pendingAnswers[question.id] = PhoneQuestionAnswer(questionId: deliveryId, optionId: optionId, text: value, skipped: skipped)
        submitAnswer(question.id)
    }

    func submitAnswer(_ questionId: String) {
        guard connected, let worker, let answer = pendingAnswers[questionId],
              questionSubmissions[questionId] != true else { return }
        questionSubmissions[questionId] = true
        let account = questionAccount
        Task {
            do {
                try await worker.submit(answer)
                guard account == questionAccount else { return }
                questions.removeAll { $0.id == questionId }
                pendingAnswers.removeValue(forKey: questionId)
                questionSubmissions.removeValue(forKey: questionId)
            } catch {
                guard account == questionAccount, pendingAnswers[questionId] != nil else { return }
                questionSubmissions[questionId] = false
            }
        }
    }

    private func mergeQuestions(_ page: PhoneQuestionPage, reset: Bool) {
        if reset { questions.removeAll() }
        for message in page.messages where message.questionOptions?.isEmpty == false {
            questions.removeAll { $0.id == message.id }
            if message.questionAnswered == true {
                pendingAnswers.removeValue(forKey: message.id)
                questionSubmissions.removeValue(forKey: message.id)
            } else {
                questions.append(message)
            }
        }
    }

    func connect() {
        guard connection == nil else { return }
        let address = relayAddress.trimmingCharacters(in: .whitespacesAndNewlines)
        let credential = token.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = String(deviceName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        do {
            _ = try PhoneRelayEndpoint(address: address, token: credential, phoneId: PhoneConnectionIdentity.id, secret: "")
            try PhoneCredentialStore.save(credential)
        } catch {
            status = error.localizedDescription
            return
        }
        UserDefaults.standard.set(address, forKey: "relayAddress")
        UserDefaults.standard.set(name, forKey: "relayPhoneName")
        let account = address + "\u{0}" + credential
        if questionAccount != account {
            questionAccount = account
            questions.removeAll()
            pendingAnswers.removeAll()
            questionSubmissions.removeAll()
        }
        let id = UUID()
        connectionId = id
        connecting = true
        status = "正在连接"
        connection = Task { [weak self] in
            await self?.run(id: id, address: address, token: credential, name: name.isEmpty ? "iPhone" : name)
        }
    }

    func disconnect() {
        reconnectOnForeground = false
        connectionId = nil
        connection?.cancel()
        connection = nil
        worker = nil
        connecting = false
        connected = false
        status = "未连接"
    }

    private func run(id: UUID, address: String, token: String, name: String) async {
        defer {
            if connectionId == id { connection = nil; connectionId = nil; connecting = false; connected = false }
        }
        var retryDelay = 1
        while !Task.isCancelled && connectionId == id {
            do {
                let endpoint = try PhoneRelayEndpoint(address: address, token: token, phoneId: PhoneConnectionIdentity.id,
                                                       secret: PhoneConnectionIdentity.secret())
                let worker = RelayPhoneConnection(endpoint: endpoint, deviceName: name)
                self.worker = worker
                try await worker.run(ready: {
                    guard self.connectionId == id else { return }
                    retryDelay = 1
                    self.connecting = false
                    self.connected = true
                    self.status = "已连接"
                }, questions: { page, reset in
                    guard self.connectionId == id else { return }
                    self.mergeQuestions(page, reset: reset)
                }, execute: { request in
                    await self.locationAccess.execute(request)
                })
            } catch {
                guard !Task.isCancelled, connectionId == id else { return }
                connected = false
                switch error {
                case RelayPhoneError.refused, RelayPhoneError.unsupportedRelay, RelayPhoneError.credentialStorage:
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
            NavigationStack {
                Form {
                    if !model.questions.isEmpty {
                        Section("Agent 提问") {
                            ForEach(model.questions) { question in
                                PhoneQuestionRow(question: question, model: model)
                            }
                        }
                    }
                    Section("RabiLink Relay") {
                        Group {
                            TextField("Relay 地址", text: $model.relayAddress)
                                .textContentType(.URL)
                                .keyboardType(.URL)
                            SecureField("应用令牌", text: $model.token)
                                .textContentType(.password)
                            TextField("设备名称", text: $model.deviceName)
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(model.connected || model.connecting)
                        if model.connected || model.connecting {
                            Button("断开连接", action: model.disconnect)
                        } else {
                            Button("连接", action: model.connect)
                        }
                        Text(model.status).foregroundStyle(.secondary)
                    }
                    Section {
                        Toggle("允许读取当前位置", isOn: Binding(get: { model.location.enabled }, set: model.setLocationAccess))
                        Button("申请系统定位权限", action: model.requestLocationPermission)
                        Text(permissionSummary).foregroundStyle(.secondary)
                    } header: {
                        Text("定位访问")
                    } footer: {
                        Text("读取当前位置需要 RabiLink 在前台。定位精度以 iPhone 的系统设置为准。")
                    }
                }
                .navigationTitle("RabiLink")
            }
            .task { model.scenePhaseChanged(scenePhase) }
            .onChange(of: scenePhase) { phase in model.scenePhaseChanged(phase) }
        }
    }

    private var permissionSummary: String {
        switch model.location.permission {
        case .none: return "尚未授予系统定位权限"
        case .approximate: return "系统权限为近似定位"
        case .precise: return "系统权限为精确定位"
        }
    }
}

private struct PhoneQuestionRow: View {
    let question: PhoneQuestion
    @ObservedObject var model: PhoneConnectionModel
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(question.text)
            if let sending = model.questionSubmissions[question.id] {
                if sending {
                    Text("正在提交回答").foregroundStyle(.secondary)
                } else {
                    Button("重试提交回答") { model.submitAnswer(question.id) }
                        .disabled(!model.connected)
                }
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(question.questionOptions ?? []) { option in
                        Button(option.label) { model.answer(question, text: option.label, optionId: option.id) }
                            .frame(minHeight: 44, alignment: .leading)
                    }
                    TextField("输入其他答案", text: $text)
                        .textFieldStyle(.roundedBorder)
                        .submitLabel(.send)
                        .onSubmit(submit)
                    HStack(spacing: 8) {
                        Button {
                            model.answer(question, skipped: true)
                        } label: {
                            Text("跳过问题")
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        Button(action: submit) {
                            Text("发送")
                                .foregroundStyle(Color.accentColor)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background {
                                    RoundedRectangle(cornerRadius: 8)
                                        .strokeBorder(Color.accentColor.opacity(0.5))
                                }
                                .contentShape(Rectangle())
                        }
                        .disabled(!canSend)
                        .opacity(canSend ? 1 : 0.5)
                    }
                    .buttonStyle(.plain)
                }
                .disabled(!model.connected)
            }
        }
        .buttonStyle(.borderless)
    }

    private func submit() { model.answer(question, text: text) }

    private var canSend: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= 2000
    }
}
