import media from "./data/component-media.json" with { type: "json" };
import rawSlides from "./data/slides.json" with { type: "json" };

// Original-source provenance (see ASSET-SOURCES.md). The original Blender sources and masters come from the
// public asset repository: eight masters from a local checkout at commit
// cb6bf35a080c25a9393e80e03ce225529bde3770 (branch codex/ethercat-servo-drive); the AI-chip and battery
// masters were rendered later on build-1 and were not upstream at the time. Their original master hashes are
// kept in src/data/component-media.json. The shipped renditions are the #482 white renders of those scenes
// (blender/buildrobots/white-482/), and each rendition record there describes the current file.
export const SOURCE_REPO = "https://github.com/timcash/buildrobots";
export const SOURCE_COMMIT = "cb6bf35a080c25a9393e80e03ce225529bde3770";

export type MediaId = keyof typeof media;
export type Rendition = (typeof media)[MediaId]["renditions"]["small"];

export interface Slide {
  id: MediaId;
  kind: "Component" | "Assembly";
  name: string;
  /** Short keynote chapter tag for the homepage slideshow. */
  chapter: string;
  /** Concise slide headline for the homepage slideshow story. */
  headline: string;
  /** Homepage slideshow narrative copy inviting manufacturers, integrators, and policymakers. */
  story: string;
  /** Shared database workspace(s) connected to this slide. */
  database: string;
  /** Concise invitation to collaborate on this dataset in the shared database. */
  collaborate: string;
  summary: string;
  parts: string[];
  /**
   * Where the original Blender source was upstream when it was gathered: on main, on an unmerged branch, or
   * not yet committed there. Provenance only (see ASSET-SOURCES.md); the site does not link to Blender sources.
   */
  branch: "main" | "codex/ethercat-servo-drive" | "uncommitted";
  issue?: string;
}

export const slides: Slide[] = rawSlides as Slide[];

// Older catalogs may omit portrait metadata; tests require it for all ten shipped slides.
export const mediaFor = (id: MediaId): { master: (typeof media)[MediaId]["master"]; renditions: { small: Rendition; large: Rendition; portrait?: Rendition } } => media[id];
