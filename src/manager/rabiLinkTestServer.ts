import type http from "node:http";

const FETCH_BLOCKED_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);
const MAX_FETCH_SAFE_LISTEN_ATTEMPTS = 16;

export function isFetchBlockedPort(port: number): boolean {
  return FETCH_BLOCKED_PORTS.has(port);
}

function listenOnce(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Missing test server port."));
      resolve(address.port);
    });
  });
}

export async function listen(server: http.Server): Promise<number> {
  const blockedPorts: number[] = [];
  for (let attempt = 1; attempt <= MAX_FETCH_SAFE_LISTEN_ATTEMPTS; attempt += 1) {
    const port = await listenOnce(server);
    if (!isFetchBlockedPort(port)) return port;
    blockedPorts.push(port);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  throw new Error(
    `Unable to allocate a Fetch-safe test server port after ${MAX_FETCH_SAFE_LISTEN_ATTEMPTS} attempts; `
      + `blockedPorts=${JSON.stringify(blockedPorts)}`
  );
}
