function unavailable(code) {
  return Object.assign(new Error(code), { code });
}

export function parseSemanticConfig(config) {
  const value = config ?? {};
  const endpoint = new URL(value.endpoint ?? "http://127.0.0.1:11434");
  if (endpoint.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(endpoint.hostname)
      || endpoint.pathname !== "/" || endpoint.search || endpoint.hash || endpoint.username || endpoint.password) {
    throw new Error("Semantic search endpoint must be a loopback HTTP origin.");
  }
  if (value.model !== undefined && (typeof value.model !== "string" || !value.model.trim())) {
    throw new Error("Semantic search model must name an installed Ollama model.");
  }
  if (value.roleIds !== undefined && (!Array.isArray(value.roleIds) || value.roleIds.some(id => typeof id !== "string" || !id.trim()))) {
    throw new Error("Semantic search roleIds must contain role identifiers.");
  }
  const minSimilarity = value.minSimilarity ?? 0.55;
  if (!Number.isFinite(minSimilarity) || minSimilarity < 0 || minSimilarity > 1) {
    throw new Error("Semantic search minSimilarity must be between 0 and 1.");
  }
  if (value.queryPrefix !== undefined && (typeof value.queryPrefix !== "string" || value.queryPrefix.length > 128)) {
    throw new Error("Semantic search queryPrefix must be at most 128 characters.");
  }
  const name = value.model?.trim();
  return { endpoint: endpoint.origin, model: name && (name.split("/").at(-1).includes(":") ? name : `${name}:latest`),
    roleIds: value.roleIds ? new Set(value.roleIds) : undefined, minSimilarity, queryPrefix: value.queryPrefix ?? "" };
}

export function createLocalEmbedder({ endpoint, model }) {
  async function json(path, signal, body) {
    let response;
    try {
      response = await fetch(new URL(path, endpoint), {
        signal, redirect: "error", ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      });
      if (response.ok) return await response.json();
      await response.body?.cancel();
    } catch {
      signal.throwIfAborted();
      throw unavailable("SEMANTIC_PROVIDER_UNAVAILABLE");
    }
    throw unavailable("SEMANTIC_PROVIDER_UNAVAILABLE");
  }

  async function digest(signal) {
    const { models } = await json("/api/tags", signal);
    const installed = Array.isArray(models) && models.find(entry => entry?.name === model || entry?.model === model);
    if (!installed || typeof installed.digest !== "string" || !installed.digest) throw unavailable("SEMANTIC_MODEL_NOT_INSTALLED");
    return installed.digest;
  }

  async function encode(text, expectedDigest, signal) {
    const { embeddings } = await json("/api/embed", signal, { model, input: text, truncate: false });
    if (await digest(signal) !== expectedDigest) throw unavailable("SEMANTIC_MODEL_CHANGED");
    if (!Array.isArray(embeddings) || embeddings.length !== text.length) throw unavailable("SEMANTIC_INVALID_EMBEDDINGS");
    return embeddings.map(vector => {
      if (!Array.isArray(vector) || !vector.length || vector.length > 4096 || !vector.every(Number.isFinite)) {
        throw unavailable("SEMANTIC_INVALID_EMBEDDINGS");
      }
      const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      if (!Number.isFinite(length) || length === 0) throw unavailable("SEMANTIC_INVALID_EMBEDDINGS");
      return Float32Array.from(vector, value => value / length);
    });
  }
  return { digest, encode };
}
