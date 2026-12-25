// From ios/, run swiftc -D PHONE_AGENT_CONTRACT_TEST RabiLinkPhone/{RelayPhoneContract,PhoneAgentAPI,PhoneAgentHistory,PhoneAgentDelivery,PhoneAgentMarkdown,PhoneAgentTools,PhoneModels,PhoneModelProviders,PhoneLocalAgentStore,PhoneLocalAgentWorkspace,PhoneLocalAgentMCP}.swift tests/phone-local-agent.swift -o "$TMPDIR/check-phone-agent".
// The test never opens a live Keychain, model or computer connection.
import Foundation

enum RelayPhoneConnection {
    static func makeSession() -> URLSession { fatalError("Unexpected network call") }
}

private func expectFailure(_ operation: () async throws -> Void) async {
    do {
        try await operation()
        fatalError("Expected the invalid request to be rejected")
    } catch {}
}

@main
private enum PhoneLocalAgentChecks {
    static func main() async throws {
        let account = UUID().uuidString
        let login = PhoneLogin(address: "https://relay.invalid", token: "fixture", accountId: account, appId: "app", username: "demo")
        let store = PhoneLocalAgentStore(login: login)
        let root = try await store.root()
        guard root.lastPathComponent == "phone-agent-" + store.scope, !root.path.contains(account) else {
            fatalError("Invalid account directory")
        }
        defer { try? FileManager.default.removeItem(at: root) }
        let other = PhoneLocalAgentStore(login: .init(address: login.address, token: login.token, accountId: "other",
                                                       appId: "app", username: login.username))
        precondition(store.scope != other.scope)
        let skill = try await store.saveSkill("", name: "summary", text: "Use a short title")
        let skillID = skill.field("id")!
        let available = try await store.skills("")
        precondition(available.count == 1 && available[0].field("id") == skillID)
        await expectFailure { _ = try await store.saveSkill("", name: "summary", text: "replacement") }
        await expectFailure { _ = try await store.saveSkill("", name: "../outer", text: "invalid") }
        _ = try await store.document("", name: "brief.md", write: "sample")
        await expectFailure { _ = try await store.document("", name: "brief.md", write: "unapproved") }
        await expectFailure { _ = try await store.document("", name: "../outer.md") }
        let file = try await store.document("", name: "brief.md")
        precondition(file == "sample")
        let key = UUID().uuidString.lowercased()
        let fields: PhoneAgentObject = ["requestId": key, "permissions": PhoneLocalAgentStore.permissions, "skills": [skillID]]
        let model = LocalAgentModel(id: "fixture:demo", serviceId: "fixture", service: "Local", name: "demo", available: true)
        let profile = try await store.configure(fields, model: model, role: ("Agent", ""))
        precondition(profile.field("id") == key)
        guard let task = try await store.start(key, request: "test", text: "sample") else { fatalError("Turn missing") }
        let prompt = try await store.skillPrompt(task)
        precondition(prompt.contains("Use a short title"))
        let duplicate = try await store.start(key, request: "test", text: "sample")
        precondition(duplicate == nil)
        await expectFailure { _ = try await store.start(key, request: "test", text: "changed") }
        await expectFailure { _ = try await store.start(key, request: "other", text: "busy") }
        try await store.finish(key, request: "test", text: "ok", status: "completed")
        for i in 1...20 {
            _ = try await store.start(key, request: "test\(i)", text: "more")
            try await store.finish(key, request: "test\(i)", text: "reply", status: "completed")
        }
        let recent = try await store.messages(key, before: nil)
        let earlier = try await store.messages(key, before: recent.objects("messages")[0].field("id"))
        precondition(recent.objects("messages").count == 40 && earlier.objects("messages").count == 2)
        _ = try await store.start(key, request: "pending", text: "unfinished")
        let restarted = PhoneLocalAgentStore(login: login)
        _ = try await restarted.select(key)
        let resumed = try await restarted.messages(key, before: nil)
        precondition(resumed.objects("messages").last?.field("status") == "interrupted")
        let list = try await restarted.sessions()
        precondition(list.count == 1 && list.first?.field("title") == "sample")
        print("PASS local Agent account isolation, workspace files, Skill, duplicate and busy turns, paging, restart recovery")
    }
}
