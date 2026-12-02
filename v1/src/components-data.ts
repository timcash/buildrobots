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

export const slides: Slide[] = [
  {
    id: "servomotor",
    kind: "Component",
    name: "Servomotor",
    chapter: "Modular Hardware",
    headline: "Standardize the core actuator",
    story: "Stators, rotors, shafts, and encoders shouldn’t lock shops into single-vendor spares. Shared mechanical mounts and electrical specs invite regional motor makers to compete in a growing modular market.",
    database: "Supply Chain + Assembler",
    collaborate: "Add motor mounts, encoder specs, and winding suppliers",
    summary: "Phase current in the stator windings turns the magnet rotor and shaft; the encoder reports the shaft angle to the drive.",
    parts: ["Stator", "Rotor", "Shaft", "Encoder"],
    branch: "main",
  },
  {
    id: "reducer",
    kind: "Component",
    name: "Strain-wave reducer",
    chapter: "Precision Tooling",
    headline: "Scale precision gear tooling",
    story: "High-torque joints depend on precision grinding, metallurgy, and repeatable inspection tooling. Pooling industry demand around common tolerances gives machine shops the volume to invest in dedicated gear lines.",
    database: "Supply Chain + Map",
    collaborate: "Add gear tolerances, grinding capacity, and tooling shops",
    summary: "Trades speed for torque in a joint: a wave generator flexes a 200-tooth flexspline inside a 202-tooth ring for 100:1.",
    parts: ["Wave generator", "Flexspline", "Circular spline", "Output flange"],
    branch: "main",
  },
  {
    id: "ethercat-servo-drive",
    kind: "Component",
    name: "EtherCAT servo drive",
    chapter: "Open Standards",
    headline: "Open interfaces for every integrator",
    story: "Published EtherCAT motion profiles and common drive footprints let system integrators pair motors, reducers, and controllers cleanly, turning custom one-off wiring into repeatable, serviceable workcells.",
    database: "Assembler + Mesh",
    collaborate: "Contribute EtherCAT profiles and open drive specs",
    summary: "Takes motion commands over EtherCAT, closes the current, speed and position loops, and switches the motor’s three phases.",
    parts: ["EtherCAT ports", "Control board", "Three-phase inverter"],
    branch: "codex/ethercat-servo-drive",
    issue: "https://github.com/timcash/buildrobots/issues/8",
  },
  {
    id: "industrial-camera",
    kind: "Component",
    name: "Industrial camera",
    chapter: "Quality & Benchmarks",
    headline: "Shared vision and test benchmarks",
    story: "Global-shutter optics and open GigE Vision pipelines power inline inspection across modern factories. Shared calibration datasets and test protocols let component suppliers prove reliability before parts ship.",
    database: "Mesh + Render",
    collaborate: "Share GigE Vision benchmarks and calibration datasets",
    summary: "Machine vision for inspection: a strobe freezes the part, the lens focuses it on a global-shutter sensor, and frames stream over GigE Vision.",
    parts: ["Strobe", "Lens elements", "Global-shutter CMOS", "Processing board"],
    branch: "main",
  },
  {
    id: "industrial-fiber-laser",
    kind: "Component",
    name: "Industrial fiber laser",
    chapter: "End-of-Arm Tooling",
    headline: "Modular process heads and tooling",
    story: "Cutting, welding, and surface-prep heads are where robots earn payback in real industrial markets. Standardizing power, cooling, and safety interlocks lets specialty toolmakers plug straight into modular arms.",
    database: "Supply Chain + Assembler",
    collaborate: "Contribute process head mounts and safety interlock specs",
    summary: "Pump diodes energize ytterbium-doped gain fiber; a delivery fiber carries the beam to the head that focuses it on the work.",
    parts: ["Pump diodes", "Gain fiber", "Delivery fiber", "Processing head"],
    branch: "main",
  },
  {
    id: "ai-chips",
    kind: "Component",
    name: "AI chips",
    chapter: "Supply Chain & Compute",
    headline: "Resilient compute at the workcell",
    story: "Real-time perception and cell control rely on dependable boards, memory, and thermal packaging. Mapping sub-tier silicon and electronics suppliers surfaces single-source supply chain bottlenecks early.",
    database: "Supply Chain + Policy",
    collaborate: "Map upstream compute, board, and thermal suppliers",
    summary: "An edge AI module: traces bring sensor data to the accelerator, which works with memory while a thermal pad moves heat to the sink.",
    parts: ["Board traces", "Accelerator", "Memory", "Heat sink"],
    branch: "uncommitted",
    issue: "https://github.com/timcash/buildrobots/issues/9",
  },
  {
    id: "batteries",
    kind: "Component",
    name: "Battery pack",
    chapter: "Modular Power",
    headline: "Serviceable power for mobile platforms",
    story: "An illustrative pack, not to scale: modular carriers, busbars, sense leads, and open BMS telemetry show how mobile robots and field units can adopt swap-friendly, maintainable power enclosures.",
    database: "Assembler + Render",
    collaborate: "Contribute modular enclosure CAD and open BMS schemas",
    summary: "An illustrative pack, not to scale: cells in an insulating carrier, linked by busbars, watched and managed by a BMS.",
    parts: ["Cells", "Busbars", "Sense leads", "BMS"],
    branch: "uncommitted",
    issue: "https://github.com/timcash/buildrobots/issues/10",
  },
  {
    id: "rosie",
    kind: "Assembly",
    name: "Industrial arm",
    chapter: "System Integration",
    headline: "Modular arms, built to upgrade",
    story: "When every joint shares open mechanical, electrical, and fieldbus standards, an industrial arm stops being a sealed black box. System integrators and shop owners can repair, swap, and upgrade modules on site.",
    database: "Assembler + Render",
    collaborate: "Collaborate on joint BOMs, wiring plans, and CAD",
    summary: "The arm these components are built for: each joint pairs a servomotor, reducer and drive.",
    parts: ["Base", "Shoulder", "Elbow", "Wrist"],
    branch: "main",
  },
  {
    id: "rosie-tasks",
    kind: "Assembly",
    name: "Industrial arms at work",
    chapter: "Markets & Demand",
    headline: "From fabrication to multi-market scale",
    story: "Painting, cutting, and welding are only the opening markets, followed by logistics, shipbuilding, defense, and construction. Shared reference cells help system integrators quote faster and deploy with confidence.",
    database: "Contracts + Map",
    collaborate: "Share application fixtures, demand leads, and RFIs",
    summary: "Three industrial arms, each at its own fixture: one paints, one cuts, and one welds.",
    parts: ["Painting", "Cutting", "Welding"],
    branch: "main",
  },
  {
    id: "h-frame",
    kind: "Assembly",
    name: "H-frame welding cell",
    chapter: "Workforce & SI",
    headline: "Train the workforce on real cells",
    story: "Hardware only scales when technicians, welders, and robotics integrators are trained to run and maintain it. Turnkey dual-bay workcells double as production assets and registered apprenticeship training benches.",
    database: "Workforce + Mesh",
    collaborate: "Contribute training cell BOMs and apprenticeship templates",
    summary: "The positioner swaps two fixture bays between a welder and a loader, so one part is welded while the next is loaded.",
    parts: ["Welder", "H-frame positioner", "Loader"],
    branch: "main",
  },
];

// Older catalogs may omit portrait metadata; tests require it for all ten shipped slides.
export const mediaFor = (id: MediaId): { master: (typeof media)[MediaId]["master"]; renditions: { small: Rendition; large: Rendition; portrait?: Rendition } } => media[id];
