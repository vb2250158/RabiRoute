import SwiftUI

@MainActor
struct PhoneUtilitiesScreen: View {
    @ObservedObject var model: PhoneConnectionModel
    let entry: String
    let navigate: (String) -> Void
    @AppStorage("phoneVoicePlayback") private var playback = true
    @AppStorage("phoneVoiceLanguage") private var language = "zh-CN"
    @State private var checkedReceipts = false
    var inline = false

    private var title: String {
        PhonePlatform.bundled?.settings.flatMap(\.items).first(where: { $0.id == entry })?.label ?? "设置"
    }

    var body: some View {
        if inline {
            fields
        } else {
            Form { fields }
                .scrollContentBackground(.hidden)
                .background(PhoneTheme.canvas)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
        }
    }

    @ViewBuilder private var fields: some View {
        switch entry {
        case "playback":
            Section("语音助手和角色通话") {
                Toggle("播报回复", isOn: $playback)
                Picker("语音语言", selection: $language) {
                    Text("普通话").tag("zh-CN")
                    Text("English").tag("en-US")
                }.pickerStyle(.segmented)
                action("语音助手设置", "voiceSettings")
            }
            Section("消息记录") {
                action("查看历史消息", "history")
                action("检查待发消息", "diagnostics")
            }
        case "fileAccess":
            Section {
                action("管理工作区", "phoneFiles")
                action("本机会话", "phoneSessions")
            } footer: {
                Text("从「文件」中选取要授权的文件夹。可在工作区查看或撤销访问。iPhone 不会开放整台手机的文件。")
            }
        case "diagnostics":
            Section("连接状态") {
                LabeledContent("消息连接", value: model.status)
                LabeledContent("电脑", value: model.agentDirectoryVerified
                    ? "\(model.agentComputers.filter(\.online).count) 台在线" : "待确认")
                if let error = model.catalogError { Text(error) }
                if model.connected {
                    Button("刷新电脑列表") { model.reloadCatalogs() }.disabled(model.catalogLoading)
                } else if !model.connecting {
                    Button("恢复消息连接", action: model.connect)
                }
                action("连接与电脑", "connection")
            }
            Section("消息队列") {
                LabeledContent("待发或待确认", value: String(model.inbox.outgoing.values.filter { !$0.terminal }.count))
                LabeledContent("待提交的回答", value: String(model.inbox.pending.count))
                if let error = model.inboxError { Text(error) }
                if model.canRetryInboxRestore {
                    Button("重新读取本机消息", action: model.retryInboxRestore)
                }
                Button("核对送达回执") {
                    model.refreshOutgoingReceipts()
                    checkedReceipts = true
                }.disabled(!model.connected)
                if checkedReceipts { Text("已请求核对，送达状态会在对应会话中更新。").font(.footnote) }
            }
        case "tools":
            Section("本机") {
                action("新建本机会话", "phoneNew")
                action("工作区", "phoneFiles")
                action("定位访问", "locationAccess")
                action("连接诊断", "diagnostics")
            }
            Section("已连接的电脑") {
                action("Agent 服务与用量", "agent-services")
                action("管理电脑", "devices")
            }
        case "gettingStarted":
            Section("在电脑上连接") {
                Text("在电脑上打开 RabiRoute，进入「RabiLink / 移动端」，确认电脑和手机使用同一服务器、账号和应用。")
                Text("让电脑保持在线，在手机上打开「设备」，点刷新查看已连接的电脑。")
                action("查看设备", "devices")
                action("连接与电脑", "connection")
            }
        default: EmptyView()
        }
    }

    private func action(_ label: String, _ key: String) -> some View {
        Button { navigate(key) } label: {
            HStack {
                Text(label)
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(PhoneTheme.muted)
            }
        }
    }
}
