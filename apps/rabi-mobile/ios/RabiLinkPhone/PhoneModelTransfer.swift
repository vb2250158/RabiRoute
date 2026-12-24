import Foundation

extension PhoneAgentWebSession {
    // This GUID-bound session may read public configuration. Credentials stay on the PC.
    func readModelCatalog() async throws -> [[String: String]] {
        let call = PhoneAgentCall(path: ["model-services", "api-models"], query: [.init(name: "view", value: "configured")])
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        let body = try await perform(call, transport: session).data()
        guard let services = body["services"] as? [Any] else { throw PhoneModelError.catalog }
        return services.compactMap { item in
            guard let row = item as? [String: Any], row["kind"] as? String == "llm",
                  row["credentialMode"] as? String != "official-login",
                  let provider = row["provider"] as? String, provider != "model-native",
                  let model = row["model"] as? String, !model.isEmpty,
                  let id = row["id"] as? String, !id.isEmpty,
                  let endpoint = row["endpoint"] as? String, (try? PhoneModel.address(endpoint)) != nil else { return nil }
            return ["id": id, "name": row["name"] as? String ?? model, "model": model,
                    "provider": provider, "endpoint": endpoint, "kind": "llm"]
        }
    }
}
