export type RrIllustrationKind = "inbox" | "search" | "offline" | "locked" | "error" | "success" | "folder" | "chat";

export type RrIllustrationShape = Readonly<{
  main: readonly string[];
  accent: readonly string[];
  dots?: readonly (readonly [number, number, number])[];
}>;

export const rrIllustrations: Record<RrIllustrationKind, RrIllustrationShape> = {
  inbox: {
    main: [
      "M14 44 L26 24 H70 L82 44 V56 a4 4 0 0 1 -4 4 H18 a4 4 0 0 1 -4 -4 Z",
      "M14 44 H34 a6 6 0 0 0 6 6 H56 a6 6 0 0 0 6 -6 H82"
    ],
    accent: ["M48 6 V16 M43 11 H53"]
  },
  search: {
    main: ["M60 32 a16 16 0 1 1 -32 0 a16 16 0 1 1 32 0", "M56 44 L70 58"],
    accent: ["M39 27 L49 37 M49 27 L39 37"]
  },
  offline: {
    main: ["M22 40 A36 36 0 0 1 74 40", "M31 49 A24 24 0 0 1 65 49"],
    accent: ["M28 14 L68 62"],
    dots: [[48, 58, 2.5]]
  },
  locked: {
    main: [
      "M30 34 H66 a4 4 0 0 1 4 4 V56 a4 4 0 0 1 -4 4 H30 a4 4 0 0 1 -4 -4 V38 a4 4 0 0 1 4 -4 Z",
      "M38 34 V26 a10 10 0 0 1 20 0 V34"
    ],
    accent: ["M48 44 V50"],
    dots: [[48, 42, 2.5]]
  },
  error: {
    main: ["M48 12 L82 56 a4 4 0 0 1 -3.5 6 H17.5 a4 4 0 0 1 -3.5 -6 Z"],
    accent: ["M48 28 V42"],
    dots: [[48, 50, 2.5]]
  },
  success: {
    main: ["M72 36 a24 24 0 1 1 -48 0 a24 24 0 1 1 48 0"],
    accent: ["M36 37 L45 46 L61 28"]
  },
  folder: {
    main: ["M12 24 a4 4 0 0 1 4 -4 H36 l8 8 H80 a4 4 0 0 1 4 4 V54 a4 4 0 0 1 -4 4 H16 a4 4 0 0 1 -4 -4 Z"],
    accent: ["M48 36 V48 M42 42 H54"]
  },
  chat: {
    main: ["M22 12 H74 a6 6 0 0 1 6 6 V44 a6 6 0 0 1 -6 6 H46 L32 62 V50 H22 a6 6 0 0 1 -6 -6 V18 a6 6 0 0 1 6 -6 Z"],
    accent: [],
    dots: [[36, 31, 2.5], [48, 31, 2.5], [60, 31, 2.5]]
  }
};

const ICON_ILLUSTRATIONS: Record<string, RrIllustrationKind> = {
  "mdi-inbox-outline": "inbox",
  "mdi-inbox": "inbox",
  "mdi-text-box-outline": "inbox",
  "mdi-table-off": "inbox",
  "mdi-magnify": "search",
  "mdi-magnify-close": "search",
  "mdi-text-box-search-outline": "search",
  "mdi-filter-off-outline": "search",
  "mdi-alert-circle-outline": "error",
  "mdi-alert-circle": "error",
  "mdi-alert-outline": "error",
  "mdi-forum-outline": "chat",
  "mdi-message-text-outline": "chat",
  "mdi-message-outline": "chat",
  "mdi-wifi-off": "offline",
  "mdi-cloud-off-outline": "offline",
  "mdi-lock-outline": "locked",
  "mdi-lock": "locked",
  "mdi-check-circle-outline": "success",
  "mdi-check-circle": "success",
  "mdi-folder-outline": "folder",
  "mdi-folder": "folder"
};

export function illustrationForIcon(icon: string): RrIllustrationKind | undefined {
  return ICON_ILLUSTRATIONS[icon];
}
