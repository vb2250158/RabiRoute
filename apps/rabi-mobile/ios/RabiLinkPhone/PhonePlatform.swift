import SwiftUI

/// The two builds package the same catalog. A native surface only owns its platform controls.
struct PhonePlatform: Decodable {
    struct Tab: Decodable, Identifiable {
        let id, label, icon: String
    }

    struct Entry: Decodable, Identifiable {
        let id, label, detail, keywords: String
        let platforms: [String]?
        var supported: Bool { platforms?.contains("ios") ?? true }
    }

    struct SectionInfo: Decodable, Identifiable {
        let title: String
        let items: [Entry]
        var id: String { title }
    }

    let version: Int
    let tabs: [Tab]
    let quick: [String]
    let settings: [SectionInfo]

    static let bundled: PhonePlatform? = {
        guard let url = Bundle.main.url(forResource: "mobile-platform", withExtension: "json", subdirectory: "web"),
              let data = try? Data(contentsOf: url),
              let catalog = try? JSONDecoder().decode(Self.self, from: data), catalog.version == 1 else { return nil }
        return catalog
    }()

    var launchActions: [String] {
        let blocked = Set(settings.flatMap(\.items).filter { !$0.supported }.map(\.id))
        return quick.filter { !blocked.contains($0) }
    }
}

/// Same press, release and reduced-motion behavior as RabiMotion.press.
struct PhonePressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduced

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed
        return configuration.label
            .scaleEffect(pressed && !reduced ? PhoneMotion.scalePress : 1)
            .opacity(pressed ? 0.82 : 1)
            .animation(reduced ? nil : PhoneMotion.enterCurve(pressed ? PhoneMotion.durationPress : PhoneMotion.durationExit),
                       value: pressed)
    }
}

struct PhoneTabBar: View {
    let catalog: PhonePlatform
    let selected: String
    let unread: Int
    let go: (String) -> Void
    @Namespace private var selection
    @Environment(\.accessibilityReduceMotion) private var reducedMotion

    var body: some View {
        HStack(spacing: 0) {
            ForEach(catalog.tabs) { tab in
                let active = selected == tab.id
                let voice = tab.id == "assistant"
                Button {
                    if !active {
                        PhoneMotion.feedback(.light)
                        go(tab.id)
                    }
                } label: {
                    VStack(spacing: 3) {
                        Image(tab.icon).renderingMode(.template).resizable()
                            .frame(width: voice ? 24 : 21, height: voice ? 24 : 21)
                            .foregroundStyle(voice ? PhoneTheme.canvas : active ? PhoneTheme.accent : PhoneTheme.muted)
                            .frame(width: voice ? 44 : 48, height: voice ? 44 : 28)
                            .background {
                                if voice { Circle().fill(PhoneTheme.accent) }
                                if active {
                                    Capsule().fill(PhoneTheme.accent.opacity(0.14))
                                        .matchedGeometryEffect(id: "selection", in: selection)
                                }
                            }
                            .overlay(alignment: .topTrailing) {
                                if tab.id == "messages", unread > 0 {
                                    Text(unread > 99 ? "99+" : String(unread))
                                        .font(.caption2.bold()).fixedSize().padding(.horizontal, 4)
                                        .frame(minWidth: 17, minHeight: 17)
                                        .foregroundStyle(.white)
                                        .background(Color("error-text"), in: Capsule())
                                        .overlay(Capsule().stroke(PhoneTheme.surface, lineWidth: 1))
                                        .offset(y: -6)
                                }
                            }
                        Text(tab.label).font(.caption.weight(active ? .bold : .regular)).lineLimit(1)
                            .foregroundStyle(active || voice ? PhoneTheme.accent : PhoneTheme.muted)
                    }
                    .frame(maxWidth: .infinity, minHeight: 58)
                    .contentShape(Rectangle())
                }
                .buttonStyle(PhonePressStyle())
                .accessibilityLabel(tab.label)
                .accessibilityValue(tab.id == "messages" && unread > 0 ? "\(unread) 条未读" : "")
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
        .animation(reducedMotion ? nil : PhoneMotion.easeEnter, value: selected)
        .padding(.horizontal, PhoneLayout.baseSpace)
        .padding(.vertical, PhoneLayout.tightSpace)
        .background(PhoneTheme.surface)
        .overlay(alignment: .top) { Divider() }
    }
}

struct PhoneSettingsList<Connection: View>: View {
    let catalog: PhonePlatform
    @ObservedObject var model: PhoneConnectionModel
    @ObservedObject var profile: PhoneAccountProfile
    let go: (String) -> Void
    @ViewBuilder let connection: () -> Connection
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var expanded: Set<String> = []
    @State private var query = ""
    @State private var searching = false
    @FocusState private var editing: Bool
    @AppStorage("mobileAppearance") private var appearance = PhoneAppearance.system

    private var sections: [PhonePlatform.SectionInfo] {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return catalog.settings.compactMap { section in
            let items = section.items.filter {
                $0.supported && (search.isEmpty || [section.title, $0.label, $0.detail, $0.keywords].joined(separator: " ").localizedCaseInsensitiveContains(search))
            }
            return items.isEmpty ? nil : .init(title: section.title, items: items)
        }
    }

    private let glyphs = [
        "voiceSettings": "ic_ui_voice",
        "models": "ic_settings_box",
        "roles": "ic_settings_messages",
        "playback": "ic_ui_volume",
        "appearance": "ic_ui_palette",
        "custom": "ic_settings_panels",
        "devices": "ic_ui_devices",
        "records": "ic_ui_mic",
        "location": "ic_settings_location",
        "fileAccess": "ic_settings_folder",
        "wearable": "ic_ui_pulse",
        "diagnostics": "ic_ui_pulse",
        "tools": "ic_ui_tools",
        "gettingStarted": "ic_settings_qr_code",
        "all": "ic_settings_layout_grid",
        "connection": "ic_ui_connection"
    ]

    private func tint(_ id: String) -> (ink: Color, surface: Color) {
        switch id {
        case "models", "custom", "devices": return (Color("info-text"), Color("info-surface"))
        case "roles", "location", "wearable": return (Color("success-text"), Color("success-surface"))
        case "appearance", "fileAccess": return (Color("warning-text"), Color("warning-surface"))
        case "records": return (Color("error-text"), Color("error-surface"))
        case "tools": return (PhoneTheme.muted, Color("subtle"))
        default: return (PhoneTheme.accent, Color("accent-surface"))
        }
    }

    private func detail(_ entry: PhonePlatform.Entry) -> String {
        switch entry.id {
        case "connection": return model.status
        case "appearance": return appearance.title
        default: return entry.detail
        }
    }

    private var heading: some View {
        HStack {
            if searching {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(PhoneTheme.muted)
                    TextField("搜索设置", text: $query)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().focused($editing)
                    if !query.isEmpty {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }.accessibilityLabel("清空")
                    }
                }
                .padding(.horizontal).frame(minHeight: PhoneLayout.minTarget)
                .background(PhoneTheme.surface, in: RoundedRectangle(cornerRadius: PhoneLayout.fieldRadius))
                Button("取消") { query = ""; searching = false }.accessibilityLabel("取消搜索")
            } else {
                Text("设置").font(.title2.bold())
                Spacer()
                Button { searching = true; editing = true } label: {
                    Image(systemName: "magnifyingglass").font(.title3)
                        .frame(width: PhoneLayout.minTarget, height: PhoneLayout.minTarget, alignment: .trailing)
                        .contentShape(Rectangle())
                }.accessibilityLabel("搜索设置")
            }
        }.foregroundStyle(PhoneTheme.heading).buttonStyle(PhonePressStyle())
    }

    private var card: some View {
        RoundedRectangle(cornerRadius: PhoneLayout.cardRadius)
            .fill(PhoneTheme.surface)
            .overlay(RoundedRectangle(cornerRadius: PhoneLayout.cardRadius).stroke(PhoneTheme.border))
    }

    var body: some View {
        let visible = sections
        VStack(alignment: .leading, spacing: PhoneLayout.snugSpace) {
            heading
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: PhoneLayout.baseSpace) {
                        if query.isEmpty || "个人账号 头像 昵称 状态 退出登录".localizedCaseInsensitiveContains(query) {
                            Button { go("account") } label: {
                                HStack(spacing: PhoneLayout.baseSpace) {
                                    if let bytes = profile.record?.avatar, let image = UIImage(data: bytes) {
                                        Image(uiImage: image).resizable().scaledToFill().frame(width: 50, height: 50).clipShape(Circle())
                                    } else {
                                        Image(systemName: "person.fill").font(.largeTitle)
                                            .foregroundStyle(PhoneTheme.muted.opacity(0.8))
                                            .frame(width: 50, height: 50)
                                            .background(PhoneTheme.accent.opacity(0.09), in: Circle())
                                    }
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(profile.record?.displayName ?? model.login?.username ?? "我的账号").font(.headline)
                                        Text((profile.record?.presence.map { $0.label + " · " } ?? "") + "RabiLink 个人账号").font(.footnote).foregroundStyle(PhoneTheme.muted)
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right").foregroundStyle(PhoneTheme.muted)
                                }.padding()
                            }.background(card).buttonStyle(PhonePressStyle())
                        } else if visible.isEmpty {
                            Text("没有找到匹配的设置").foregroundStyle(PhoneTheme.muted).padding()
                        }
                        ForEach(visible) { section in
                            Text(section.title).font(.headline).foregroundStyle(PhoneTheme.heading).padding(.top, PhoneLayout.baseSpace)
                            VStack(spacing: 0) {
                                ForEach(section.items) { entry in
                                    if entry.id != section.items.first?.id { Divider().padding(.leading, 64).padding(.trailing, PhoneLayout.comfortableSpace) }
                                    row(entry, proxy: proxy).id(entry.id)
                                }
                            }.background(card)
                        }
                        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
                        Text("RabiLink  \(version)").font(.footnote).foregroundStyle(PhoneTheme.muted)
                            .frame(maxWidth: .infinity).padding(.bottom)
                    }
                    .padding(1)
                }.scrollDismissesKeyboard(.interactively)
            }
        }
        .foregroundStyle(PhoneTheme.text)
        .padding(.horizontal, PhoneLayout.looseSpace)
        .padding(.top, PhoneLayout.snugSpace)
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
        .background(PhoneTheme.canvas)
    }

    private let panels: Set<String> = ["playback", "connection", "diagnostics", "tools", "gettingStarted"]

    @ViewBuilder
    private func row(_ entry: PhonePlatform.Entry, proxy: ScrollViewProxy) -> some View {
        let panel = panels.contains(entry.id)
        let open = expanded.contains(entry.id)
        let tone = tint(entry.id)
        Button {
            editing = false
            guard panel else { go(entry.id); return }
            withAnimation(reduced ? nil : PhoneMotion.easeEnter) {
                if open { expanded.remove(entry.id) } else { expanded.insert(entry.id) }
            }
            if !open {
                DispatchQueue.main.async {
                    withAnimation(reduced ? nil : PhoneMotion.easeEnter) { proxy.scrollTo(entry.id, anchor: .top) }
                }
            }
        } label: {
            HStack(spacing: PhoneLayout.baseSpace) {
                Image(glyphs[entry.id] ?? "ic_ui_settings").renderingMode(.template).resizable()
                    .frame(width: 20, height: 20).foregroundStyle(tone.ink)
                    .frame(width: 38, height: 38)
                    .background(tone.surface, in: RoundedRectangle(cornerRadius: PhoneLayout.controlRadius))
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry.label).font(.system(size: 16, weight: .medium))
                        .foregroundStyle(open ? PhoneTheme.accent : PhoneTheme.heading)
                    let caption = detail(entry)
                    if !caption.isEmpty { Text(caption).font(.footnote).foregroundStyle(PhoneTheme.muted) }
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(PhoneTheme.muted)
                    .rotationEffect(.degrees(panel ? (open ? -90 : 90) : 0))
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 11)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(PhonePressStyle())
        .accessibilityLabel(entry.label)
        .accessibilityValue(panel ? (open ? "已展开" : "已收起") : detail(entry))
        if open {
            VStack(alignment: .leading, spacing: PhoneLayout.comfortableSpace) {
                if entry.id == "connection" {
                    connection()
                } else {
                    PhoneUtilitiesScreen(model: model, entry: entry.id, navigate: go, inline: true)
                }
            }
            .buttonStyle(.borderless)
            .font(.subheadline)
            .padding([.horizontal, .bottom], PhoneLayout.comfortableSpace)
            .frame(maxWidth: .infinity, alignment: .leading)
            .transition(reduced ? .identity : .opacity.combined(with: .offset(y: PhoneMotion.distanceEnter)))
        }
    }
}
