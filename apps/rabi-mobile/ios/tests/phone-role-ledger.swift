// Local fixtures only. No network activity or user storage.
import Foundation

@main
private enum RoleLedgerChecks {
    static func main() throws {
        typealias Object = PhoneAgentObject
        let key = String(repeating: "a", count: 64)
        let url = "/api/roles/Role%20A/role-chat/attachments/" + key
        let attachment: Object = ["url": url, "name": "image.png", "size": 10]
        let row: Object = ["cursor": 4, "id": "phone-original", "clientMessageId": "local",
                           "direction": "user", "text": "message", "time": 10,
                           "attachments": [attachment, ["url": "https://other.invalid" + url],
                                           ["url": url + "?bad=1"], ["url": url.replacingOccurrences(of: "Role%20A", with: "B")]]]
        var ledger = PhoneRoleChatLedger(role: "Role A", guid: "instance")
        let older = try ledger.merge(["messages": [row], "hasMore": true])
        precondition(!older && ledger.cursor == 4 && ledger.rows.first?.localID == "local")
        precondition(ledger.rows[0].files.count == 1 && ledger.rows[0].files[0].key == key)
        let reply = PhoneRoleChatLedger.replyID("abc")
        precondition(reply == "reply-ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        let next: Object = ["cursor": 5, "id": reply, "direction": "assistant", "time": 12, "text": "hello"]
        do {
            _ = try ledger.merge(["messages": [next, row], "hasMore": true])
            fatalError("cursor moved backwards")
        } catch RelayPhoneError.invalidResponse {}
        precondition(ledger.cursor == 4 && ledger.rows.count == 1)
        let more = try ledger.merge(["messages": [next], "hasMore": true])
        precondition(more && ledger.cursor == 5 && ledger.rows.last?.localID == reply)
        let stored = try JSONDecoder().decode(PhoneRoleChatLedger.self, from: JSONEncoder().encode(ledger))
        precondition(stored.cursor == 5 && stored.rows.count == 2 && stored.guid == "instance")
        print("PASS role ledger: tail, cursor, atomic merge, attachment scope and durable identity")
    }
}
