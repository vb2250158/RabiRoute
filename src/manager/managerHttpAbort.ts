import type http from "node:http";
import type { Duplex } from "node:stream";

/** Record a connection closed before the response finished; normal completion is owned by the finish listener. */
export function observeManagerHttpAbort(response: http.ServerResponse, record: () => void): void {
  response.once("close", () => {
    if (!response.writableFinished) record();
  });
}

/** Node releases its HTTP socket error handler at upgrade. Own the raw
 * transport until close, including the interval before protocol adoption. */
export function observeUpgradeSocketError(socket: Duplex, record?: (error: Error) => void): void {
  const failed = (error: Error): void => {
    socket.destroy();
    record?.(error);
  };
  socket.on("error", failed);
  socket.once("close", () => socket.off("error", failed));
}
