export type StatusTone = "success" | "warning" | "error" | "info" | "running" | "neutral";

/** Maps a Vuetify color name onto the shared status badge tones. */
export function statusTone(color: string): StatusTone {
  switch (color) {
    case "success": return "success";
    case "warning": return "warning";
    case "error": return "error";
    case "info": return "info";
    case "running": return "running";
    default: return "neutral";
  }
}
