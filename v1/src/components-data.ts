import media from "./data/component-media.json" with { type: "json" };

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
  summary: string;
  parts: string[];
  /**
   * Where the original Blender source was upstream when it was gathered: on main, on an unmerged branch, or
   * not yet committed there. Provenance only (see ASSET-SOURCES.md); the site does not link to Blender sources.
   */
  branch: "main" | "codex/ethercat-servo-drive" | "uncommitted";
  issue?: string;
}

export const slides: Slide[] = [
  {
    id: "servomotor",
    kind: "Component",
    name: "Servomotor",
    summary: "Phase current in the stator windings turns the magnet rotor and shaft; the encoder reports the shaft angle to the drive.",
    parts: ["Stator", "Rotor", "Shaft", "Encoder"],
    branch: "main",
  },
  {
    id: "reducer",
    kind: "Component",
    name: "Strain-wave reducer",
    summary: "Trades speed for torque in a joint: a wave generator flexes a 200-tooth flexspline inside a 202-tooth ring for 100:1.",
    parts: ["Wave generator", "Flexspline", "Circular spline", "Output flange"],
    branch: "main",
  },
  {
    id: "ethercat-servo-drive",
    kind: "Component",
    name: "EtherCAT servo drive",
    summary: "Takes motion commands over EtherCAT, closes the current, speed and position loops, and switches the motor’s three phases.",
    parts: ["EtherCAT ports", "Control board", "Three-phase inverter"],
    branch: "codex/ethercat-servo-drive",
    issue: "https://github.com/timcash/buildrobots/issues/8",
  },
  {
    id: "industrial-camera",
    kind: "Component",
    name: "Industrial camera",
    summary: "Machine vision for inspection: a strobe freezes the part, the lens focuses it on a global-shutter sensor, and frames stream over GigE Vision.",
    parts: ["Strobe", "Lens elements", "Global-shutter CMOS", "Processing board"],
    branch: "main",
  },
  {
    id: "industrial-fiber-laser",
    kind: "Component",
    name: "Industrial fiber laser",
    summary: "Pump diodes energize ytterbium-doped gain fiber; a delivery fiber carries the beam to the head that focuses it on the work.",
    parts: ["Pump diodes", "Gain fiber", "Delivery fiber", "Processing head"],
    branch: "main",
  },
  {
    id: "ai-chips",
    kind: "Component",
    name: "AI chips",
    summary: "An edge AI module: traces bring sensor data to the accelerator, which works with memory while a thermal pad moves heat to the sink.",
    parts: ["Board traces", "Accelerator", "Memory", "Heat sink"],
    branch: "uncommitted",
    issue: "https://github.com/timcash/buildrobots/issues/9",
  },
  {
    id: "batteries",
    kind: "Component",
    name: "Battery pack",
    summary: "An illustrative pack, not to scale: cells in an insulating carrier, linked by busbars, watched and managed by a BMS.",
    parts: ["Cells", "Busbars", "Sense leads", "BMS"],
    branch: "uncommitted",
    issue: "https://github.com/timcash/buildrobots/issues/10",
  },
  {
    id: "rosie",
    kind: "Assembly",
    name: "Industrial arm",
    summary: "The arm these components are built for: each joint pairs a servomotor, reducer and drive.",
    parts: ["Base", "Shoulder", "Elbow", "Wrist"],
    branch: "main",
  },
  {
    id: "rosie-tasks",
    kind: "Assembly",
    name: "Industrial arms at work",
    summary: "Three industrial arms, each at its own fixture: one paints, one cuts, and one welds.",
    parts: ["Painting", "Cutting", "Welding"],
    branch: "main",
  },
  {
    id: "h-frame",
    kind: "Assembly",
    name: "H-frame welding cell",
    summary: "The positioner swaps two fixture bays between a welder and a loader, so one part is welded while the next is loaded.",
    parts: ["Welder", "H-frame positioner", "Loader"],
    branch: "main",
  },
];

// Older catalogs may omit portrait metadata; tests require it for all ten shipped slides.
export const mediaFor = (id: MediaId): { master: (typeof media)[MediaId]["master"]; renditions: { small: Rendition; large: Rendition; portrait?: Rendition } } => media[id];
