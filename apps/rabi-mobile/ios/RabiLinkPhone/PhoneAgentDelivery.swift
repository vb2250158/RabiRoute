import Foundation

enum PhoneAgentReceipt: Equatable {
    case sent
    case pending
    case notSent(String)
}

struct PhoneAgentMessage {
    let text: String
    var attachment: PhoneAgentObject? = nil

    var caption: String {
        [text, attachment?.field("name").map { "附件：" + $0 } ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
    }
}

/// Save the caller ID before dispatch. The protected file is scoped to the account, PC and exact Agent thread.
/// A lost response or a return to the screen must never create another message.
actor PhoneAgentOutbox {
    static let shared = PhoneAgentOutbox()

    struct Record: Codable {
        let id: String
        let signature: String
        var retryable = false
    }

    struct Result {
        let record: Record
        let receipt: PhoneAgentReceipt
    }

    private var busy = Set<URL>()

    func read(_ url: URL) throws -> Record? {
        do { return try JSONDecoder().decode(Record.self, from: Data(contentsOf: url)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
    }

    func submit(_ message: PhoneAgentMessage, signature: String, to target: PhoneAgentThread,
                at url: URL, api: PhoneAgentAPI) async throws -> Result {
        try Task.checkCancellation()
        let previous = try read(url)
        if let previous, !previous.retryable || busy.contains(url) { return Result(record: previous, receipt: .pending) }
        let id = previous.flatMap { $0.signature == signature ? $0.id : nil } ??
            "webchat-" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        let record = Record(id: id, signature: signature)
        try JSONEncoder().encode(record).write(to: url, options: [.atomic, .completeFileProtection])
        busy.insert(url)
        defer { busy.remove(url) }
        let receipt = await api.send(message, to: target, id: id)
        return try settle(record, receipt, at: url)
    }

    func check(_ target: PhoneAgentThread, at url: URL, manual: Bool, history: Set<String>,
               api: PhoneAgentAPI) async throws -> Result? {
        guard let record = try read(url) else { return nil }
        if busy.contains(url) { return Result(record: record, receipt: .pending) }
        if history.contains(record.id) { return try settle(record, .sent, at: url) }
        if record.retryable { return Result(record: record, receipt: .notSent("消息未发送，可以重试。")) }
        busy.insert(url)
        defer { busy.remove(url) }
        let receipt = await api.receipt(for: target, id: record.id, manual: manual)
        return try settle(record, receipt, at: url)
    }

    private func settle(_ record: Record, _ status: PhoneAgentReceipt, at url: URL) throws -> Result {
        var updated = record
        switch status {
        case .pending: break
        case .sent: try FileManager.default.removeItem(at: url)
        case .notSent:
            updated.retryable = true
            try JSONEncoder().encode(updated).write(to: url, options: [.atomic, .completeFileProtection])
        }
        return Result(record: updated, receipt: status)
    }
}

extension PhoneAgentAPI {
    func send(_ message: PhoneAgentMessage, to target: PhoneAgentThread, id: String) async -> PhoneAgentReceipt {
        guard !message.text.isEmpty || message.attachment != nil else { return .notSent("请输入消息或添加附件。") }
        guard target.source.host || message.attachment == nil else { return .notSent("这个 Agent 实例不支持附件。") }
        var body: PhoneAgentObject = ["deliveryId": id, "agentAdapter": target.source.provider, "threadId": target.thread,
                                      "prompt": message.text, "webChatAttachments": message.attachment.map { [$0] } ?? []]
        body["instanceBinding"] = target.source.binding
        do {
            let call = PhoneAgentCall(path: ["agent", "webchat"], body: body, idempotencyKey: id)
            let response = try await perform(call)
            let result = response.body
            let delivery = result["delivery"] as? PhoneAgentObject
            let error = result["error"] as? PhoneAgentObject
            guard target.accepts(result, id: id), target.accepts(delivery, id: id),
                  target.accepts(error, id: id) else { return .pending }
            if result["uncertain"] as? Bool != true && error?["uncertain"] as? Bool != true {
                if delivery?.field("targetThreadId") == target.thread {
                    if response.successful, response.status != 202, result.field("status") == "delivered" { return .sent }
                    if response.status == 503, result.field("status") == "failed", delivery?.field("status") == "prepared",
                       delivery?["retryable"] as? Bool == true, error?.field("code") == "DELIVERY_NOT_SENT",
                       error?.field("commitState") == "not_started", error?["retryable"] as? Bool != false {
                        return .notSent("目标 Agent 暂未就绪，消息未发送。")
                    }
                }
                if delivery == nil, error?["commitState"] == nil || error?.field("commitState") == "not_started",
                   result["commitState"] == nil || result.field("commitState") == "not_started",
                   (result.field("status") ?? "failed") == "failed" {
                    switch response.status {
                    case 401, 403: return .notSent("消息未发送，请检查电脑授权。")
                    case 404: return .notSent("未找到会话或发送服务，请刷新列表。")
                    case 413: return .notSent("消息或附件过大，请缩小后再发送。")
                    case 400: return .notSent("消息未发送，请检查内容和附件。")
                    default: break
                    }
                }
            }
        } catch {
            if Task.isCancelled { return .pending }
        }
        return await receipt(for: target, id: id, manual: false)
    }

    func receipt(for target: PhoneAgentThread, id: String, manual: Bool) async -> PhoneAgentReceipt {
        let call = PhoneAgentCall(path: ["agent", "deliveries", "caller", id])
        do {
            let response = try await perform(call)
            let body = response.body
            guard body["uncertain"] as? Bool != true, target.accepts(body, id: id) else { return .pending }
            // Immediately after a timeout the original POST may still be reaching its owner.
            if manual && response.status == 404 && body.field("errorCode") == "DELIVERY_NOT_RESERVED" &&
               body["canSubmitSameIntent"] as? Bool == true { return .notSent("未找到原投递，可以重试。") }
            let data = try response.data()
            guard data["uncertain"] as? Bool != true, target.accepts(data, id: id),
                  target.accepts(data["target"] as? PhoneAgentObject, id: id)
            else { return .pending }
            if target.committed(data, id: id) { return .sent }
            if data.field("state") == "prepared", data["canSubmitSameIntent"] as? Bool == true,
               data["receipt"] == nil || data["receipt"] is NSNull,
               target.accepts(data["endpoint"] as? PhoneAgentObject, id: id) {
                return .notSent("已确认未发送，可以重试。")
            }
            guard manual, data.field("state") == "dispatching", let original = data.field("deliveryId") else { return .pending }
            let reconcile = PhoneAgentCall(path: ["agent", "deliveries", original, "reconcile"], body: [:])
            guard try await perform(reconcile).successful else { return .pending }
            let verified = try await perform(call)
            let after = try verified.data()
            if target.accepts(verified.body, id: id), after.field("deliveryId") == original,
               target.committed(after, id: id) { return .sent }
        } catch { return .pending }
        return .pending
    }
}

private extension PhoneAgentThread {
    func accepts(_ object: PhoneAgentObject?, id: String) -> Bool {
        guard let object else { return true }
        let expected = ["callerDeliveryId": id, "threadId": thread, "targetThreadId": thread,
                        "sessionId": thread, "provider": source.provider, "agentAdapter": source.provider]
        return expected.allSatisfy { key, value in object[key] == nil || object[key] as? String == value }
    }

    func committed(_ data: PhoneAgentObject, id: String) -> Bool {
        guard data.field("state") == "committed", data["uncertain"] as? Bool != true, accepts(data, id: id),
              accepts(data["target"] as? PhoneAgentObject, id: id),
              let receipt = data["receipt"] as? PhoneAgentObject, receipt["accepted"] as? Bool != false,
              receipt["deliveryId"] == nil || receipt.field("deliveryId") == data.field("deliveryId"),
              let endpoint = receipt["endpoint"] as? PhoneAgentObject, endpoint.field("sessionId") == thread
        else { return false }
        return accepts(endpoint, id: id)
    }
}
