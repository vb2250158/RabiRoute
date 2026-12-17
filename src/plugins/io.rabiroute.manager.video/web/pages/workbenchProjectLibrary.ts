import type { CanvasCover, CanvasPreview } from "./workbenchEditor";

export interface ProjectCard {
  id: string;
  title: string;
  updatedAt: string;
  cardCount: number;
  version?: number;
  mediaEditor?: boolean;
  preview?: CanvasPreview;
}

export type ProjectFilter = "all" | "pinned" | "preview";
export type ProjectCovers = ReadonlyMap<string, CanvasCover | undefined>;
export type NewProject = { id: string; title: string };

const pinKey = "rabiroute.workbench.pinned-projects";

export function readProjectPins(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(pinKey) || "[]");
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === "string" && id.length));
  } catch { /* Storage may be inaccessible or contain invalid data. */ }
  return new Set();
}

export function writeProjectPins(ids: ReadonlySet<string>) {
  try { localStorage.setItem(pinKey, JSON.stringify([...ids])); }
  catch { /* Keep changes in this view when storage is unavailable. */ }
}

export function visibleProjects(
  projects: readonly ProjectCard[], query: string, filter: ProjectFilter,
  pins: ReadonlySet<string>, covers: ProjectCovers,
) {
  const search = query.trim().normalize("NFKC").toLowerCase();
  const pinned: ProjectCard[] = [];
  const other: ProjectCard[] = [];
  for (const project of projects) {
    const pin = pins.has(project.id);
    if (filter === "pinned" && !pin) continue;
    if (filter === "preview" && !covers.get(project.id)) continue;
    if (search && !project.title.normalize("NFKC").toLowerCase().includes(search)) continue;
    // The service already orders projects by recency. Keep that order in both groups.
    (pin ? pinned : other).push(project);
  }
  return pinned.concat(other);
}
