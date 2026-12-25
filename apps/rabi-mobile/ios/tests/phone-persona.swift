// Use the phone-agent.swift compile command, replacing tests/phone-agent.swift with
// RabiLinkPhone/PhonePersonaAPI.swift tests/phone-persona.swift. All responses are fixtures.
import Foundation

@main
private enum PersonaChecks {
    private static let role = "demo"

    static func main() async throws {
        let session = try PhoneAgentWebSession(
            origin: URL(string: "https://relay.invalid/api/rabilink/mobile/web-session")!,
            path: "/mobile-settings/" + String(repeating: "a", count: 22) + "/",
            secret: String(repeating: "b", count: 43))
        let api = PhonePersonaAPI(api: PhoneAgentAPI { call in
            let request = try call.request(in: session)
            precondition(session.includes(request.url!))
            let config: PhoneAgentObject = ["speechTriggerKeywords": ["Hello", "Hi"],
                                           "languageStyle": ["styleSkillUrl": "file:///style"]]
            switch call.path.last {
            case "configuration":
                if let body = call.body {
                    precondition(request.httpMethod == "PATCH" && call.idempotencyKey == "edit")
                    precondition(request.value(forHTTPHeaderField: "Origin") == "https://relay.invalid")
                    precondition(body.field("expectedRevision") == "before")
                    let delta = body["config"] as! PhoneAgentObject
                    precondition(delta["languageStyle"] == nil)
                    precondition(delta["speechTriggerKeywords"] as? [String] == ["Hello", "Hi"])
                    return .init(status: 200, body: ["code": 0, "state": "committed", "operationId": "edit",
                                                     "data": ["roleId": role]])
                }
                return .init(status: 200, body: ["code": 0, "data": ["roleId": role, "revision": "after",
                                                                    "config": config]])
            case "document":
                if call.body != nil {
                    precondition(request.httpMethod == "PUT")
                    return .init(status: 200, body: ["code": 0, "state": "committed", "operationId": "other",
                                                     "data": ["roleId": role]])
                }
                return .init(status: 200, body: ["code": 0, "data": ["roleId": "someone-else"]])
            case "skills":
                let items: [Any] = [["id": "good", "title": "Demo"], NSNull(), ["id": "good"], ["id": ".."]]
                return .init(status: 200, body: ["code": 0, "data": items])
            default: fatalError("Unexpected call")
            }
        }, role: role, worker: "worker", guid: "guid")
        let saved = try await api.save(.init(text: "Hello\nhello\n Hi ", style: "file:///style"),
                                       base: .init(revision: "before", archived: false,
                                                   content: .init(text: "Hello", style: "file:///style")),
                                       expression: true, operation: "edit")
        precondition(saved.revision == "after" && saved.content.text == "Hello\nHi")
        let skills = try await api.library(.skills)
        precondition(skills.entries.count == 1 && skills.skipped == 3)
        do {
            _ = try await api.read(expression: false)
            fatalError("Accepted a different role")
        } catch PhonePersonaAPI.Failure.wrongRole {}
        do {
            _ = try await api.save(.init(text: "draft"), base: saved, expression: false, operation: "mine")
            fatalError("Accepted another operation's receipt")
        } catch PhonePersonaAPI.Failure.pending {}
        print("PASS persona ownership, request scope, patch fields, readback, partial catalogs and write receipts")
    }
}
