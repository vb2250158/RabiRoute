import Foundation

extension PhoneAgentWebSession {
    // This GUID-bound session may read public configuration. Credentials stay on the PC.
    func readModelCatalog() async throws -> [[String: String]] {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { throw PhoneModelError.catalog }
        parts.fragment = nil
        parts.path = cookie.path + "api/model-services/api-models"
        parts.queryItems = [URLQueryItem(name: "view", value: "configured")]
        guard let address = parts.url, includes(address) else { throw PhoneModelError.catalog }
        var request = URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        request.httpShouldHandleCookies = false
        request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: [cookie])
        let session = RelayPhoneConnection.makeSession()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        try PhoneRelayEndpoint.verifyResponse(response)
        guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              result["code"] as? Int == 0, let body = result["data"] as? [String: Any],
              let services = body["services"] as? [Any] else { throw PhoneModelError.catalog }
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
