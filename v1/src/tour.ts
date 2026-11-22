/** The complete Deploy Robotic tour, expressed as data rather than scene-specific navigation. */
export const layers = [
  "Globe",
  "Country",
  "State",
  "City",
  "Site",
  "Container",
  "Component",
] as const;
export type Layer = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type Focus =
  | "power"
  | "ai"
  | "workshop"
  | "controls"
  | "links"
  | "servos"
  | "gears"
  | "lasers"
  | "cameras"
  | "power_generator"
  | "ai_chip"
  | "servo_motor"
  | "servo_drive"
  | "fiber_laser"
  | "industrial_camera";
export interface Stop {
  id: string;
  layer: Layer;
  title: string;
  subtitle: string;
  detail: string;
  focus?: Focus;
  geo?: "china" | "us" | "state" | "city";
}
export const stops: readonly Stop[] = [
  {
    id: "welcome",
    layer: 1,
    title: "Build American robotics capacity.",
    subtitle:
      "Connect U.S. factories, component suppliers, and the people who build robots.",
    detail:
      "Build a U.S. robotics supply chain, from American manufacturing sites to the motors, reducers, drives, and tooling inside a working cell.",
  },
  {
    id: "china",
    layer: 2,
    geo: "china",
    title: "Close the robotics gap.",
    subtitle: "China installed 8.6× as many industrial robots as the U.S. in 2024. Build American capacity to close the gap.",
    detail:
      "The source dataset records 295,045 industrial robots installed in China in 2024, compared with 34,168 in the U.S. Source: IFR World Robotics 2025.",
  },
  {
    id: "power",
    layer: 2,
    geo: "china",
    title: "Power American manufacturing.",
    subtitle:
      "China generated 2.3× as much electricity as the U.S. in 2025. American robot factories need reliable power to grow.",
    detail:
      "Ember’s source dataset records 10,577.71 TWh of electricity generated in China in 2025 and 4,519.79 TWh in the U.S. These figures measure annual energy generation, not plant capacity.",
  },
  {
    id: "sites",
    layer: 2,
    geo: "us",
    title: "A network across the U.S.",
    subtitle: "Seven candidate regions for building robots and components in America.",
    detail:
      "Austin, Salt Lake, Pittsburgh, San Francisco, Inyokern, Mojave, and Clarksville. Select a site to inspect its state or local map. These are study areas, not acquired parcels.",
  },
  {
    id: "california-state",
    layer: 3,
    geo: "state",
    title: "Build robotics in California.",
    subtitle: "Connect American manufacturing talent, suppliers, and industrial sites.",
    detail:
      "The Census state boundary locates Mojave within California. Power, transport, workforce, and land access all need to be verified before committing to a site.",
  },
  {
    id: "site-selection",
    layer: 4,
    geo: "city",
    title: "A manufacturing foothold in Mojave.",
    subtitle: "Study roads, rail, runways, and power for a U.S. robot-building site.",
    detail:
      "The reference map screens 47 candidate H3 cells within reach of a runway, freight rail, and SR-14 or SR-58. This is an access study, not a surveyed or permitted site.",
  },
  {
    id: "factory-scale",
    layer: 5,
    title: "A repeatable American robot factory.",
    subtitle: "Bring power, compute, materials, and robotic cells together at U.S. sites.",
    detail:
      "Power, local AI, raw materials, and robotic cells form a repeatable unit. Prove one production process, then replicate the modules that work.",
  },
  {
    id: "power-container",
    layer: 6,
    focus: "power",
    title: "Power the U.S. factory floor.",
    subtitle: "Reliable electricity for American robot assembly, machining, and compute.",
    detail:
      "Generation, distribution, cooling, and service access support the compute and production containers beside it.",
  },
  {
    id: "supply-power-generator",
    layer: 7,
    focus: "power_generator",
    title: "Build the power supply chain.",
    subtitle: "Generators need rotors, stators, bearings, cooling, and American manufacturing know-how.",
    detail:
      "A synchronous machine turns mechanical work into electricity. This CAD cutaway exposes the parts inside the power container.",
  },
  {
    id: "local-ai",
    layer: 6,
    focus: "ai",
    title: "Keep manufacturing knowledge here.",
    subtitle: "Use local AI and measured experiments to improve U.S. robot production.",
    detail:
      "Onsite compute connects proposed designs, measured trials, and reusable production recipes. This presentation does not run a laboratory or control a robot.",
  },
  {
    id: "supply-ai-chip",
    layer: 7,
    focus: "ai_chip",
    title: "Compute for American robot builders.",
    subtitle: "Connect chips, memory, packaging, and cooling to the U.S. factory floor.",
    detail:
      "The processor and HBM stacks sit on an interposer inside the local compute container. The cutaway is enlarged for inspection.",
  },
  {
    id: "playback",
    layer: 6,
    focus: "workshop",
    title: "Turn American stock into robot parts.",
    subtitle: "Plate, bar, rod, and tube become links, fixtures, and production tooling.",
    detail:
      "Organized stock shortens the distance between a design and a measured part. Material identity and process records travel with each batch.",
  },
  {
    id: "navigate",
    layer: 6,
    focus: "controls",
    title: "Build robots in the U.S.",
    subtitle: "Organizing American manufacturers, suppliers, and educators to build robots and the parts that make them move.",
    detail:
      "Start with a two-arm welding cell, then build the U.S. supply chain for its links, motors, reducers, drives, tooling, and inspection. The Rosie arms follow a recorded simulation weld program; this model does not control physical equipment.",
  },
  {
    id: "servos",
    layer: 7,
    focus: "servos",
    title: "Build the American motion supply chain.",
    subtitle: "Motors, encoders, reducers, and drives make a robot arm move precisely.",
    detail:
      "The left arm’s J2 shoulder drive is shown in place. Feedback closes the loop between requested position and actual motion.",
  },
  {
    id: "supply-servo-motor",
    layer: 7,
    focus: "servo_motor",
    title: "Make servo motors in the U.S.",
    subtitle: "Develop domestic capability in rotors, stators, encoders, and brakes.",
    detail:
      "The CAD cutaway replaces the shoulder servo at its mounting point. The motor turns the reducer; the encoder reports position.",
  },
  {
    id: "gears",
    layer: 7,
    focus: "gears",
    title: "Make precision reducers here.",
    subtitle: "U.S. robot builders need precision gears, flexsplines, and reliable bearings.",
    detail:
      "Shown exploded along the shoulder axis. The source’s illustrative J2 reducer uses 200 and 202 teeth for a 100:1 reduction. The motor trades speed for torque inside the joint.",
  },
  {
    id: "links",
    layer: 7,
    focus: "links",
    title: "Machine robot links in America.",
    subtitle: "Connect U.S. machine shops to the structures, bores, and mounts inside every arm.",
    detail:
      "Machined bores and mounting faces establish the relationship between joint axes. Six arm links carry the load, servos, reducers, and end tool.",
  },
  {
    id: "supply-servo-drive",
    layer: 7,
    focus: "servo_drive",
    title: "Build American servo-drive capability.",
    subtitle:
      "Power electronics, feedback, and EtherCAT connect the controller to each motor.",
    detail:
      "Mounted inside the multi-arm container’s electrical cabinet, the drive connects the motion controller to the motor and its feedback. The cabinet and drive enclosure are drawn as cutaways so the power stage, EtherCAT controller, and interfaces remain visible.",
  },
  {
    id: "cameras",
    layer: 7,
    focus: "cameras",
    title: "Inspect what we build.",
    subtitle: "Give American manufacturers the measurements to locate seams and verify welds.",
    detail:
      "A roof-mounted camera covers both positioner tables. Its mount is drawn as context around the camera; this inspection system is proposed.",
  },
  {
    id: "supply-industrial-camera",
    layer: 7,
    focus: "industrial_camera",
    title: "Build the vision supply chain.",
    subtitle: "Optics, sensors, processing, and interfaces support U.S. robot manufacturing.",
    detail:
      "The CAD cutaway stays on the overhead mount. Image evidence connects each production run to quality and process improvement.",
  },
  {
    id: "lasers",
    layer: 7,
    focus: "lasers",
    title: "Develop American welding tools.",
    subtitle: "Build the optics, mounts, and process knowledge that turn a robot into a production system.",
    detail:
      "The head sits on the arm’s tool flange. Collimation, focus optics, and a protective window direct the beam. The laser tooling is illustrative.",
  },
  {
    id: "supply-fiber-laser",
    layer: 7,
    focus: "fiber_laser",
    title: "Strengthen the U.S. laser supply chain.",
    subtitle: "Pump diodes, active fiber, cooling, and beam delivery are parts of the manufacturing challenge.",
    detail:
      "The source cabinet sits on the multi-arm container’s floor and feeds the welding head through a delivery fiber.",
  },
];
export const sites = [
  {
    id: "mojave",
    label: "Mojave",
    lat: 35.0594,
    lng: -118.1516,
    state: "CA",
    map: "mojave-site-map.json",
  },
  {
    id: "salt-lake",
    label: "Salt Lake",
    lat: 40.7608,
    lng: -111.891,
    state: "UT",
    map: "utah-site-map.json",
  },
  { id: "austin", label: "Austin", lat: 30.2672, lng: -97.7431, state: "TX" },
  {
    id: "pittsburgh",
    label: "Pittsburgh",
    lat: 40.4406,
    lng: -79.9959,
    state: "PA",
  },
  {
    id: "san-francisco",
    label: "San Francisco",
    lat: 37.7749,
    lng: -122.4194,
    state: "CA",
  },
  {
    id: "inyokern",
    label: "Inyokern",
    lat: 35.6469,
    lng: -117.8126,
    state: "CA",
  },
  {
    id: "clarksville",
    label: "Clarksville",
    lat: 36.5298,
    lng: -87.3595,
    state: "TN",
  },
] as const;
export type Site = (typeof sites)[number];
export const defaultStopIndex = stops.findIndex((stop) => stop.id === "navigate");
export const indexForHash = (hash: string) => {
  const index = stops.findIndex((stop) => `#${stop.id}` === hash);
  return index < 0 ? defaultStopIndex : index;
};

export function routeForHash(hash: string): { stop: Stop; site: Site; index: number } {
  const site = sites.find((item) => `#site/${item.id}` === hash);
  if (site) {
    const layer = "map" in site ? 4 : 3;
    return {
      index: stops.findIndex((stop) => stop.layer === layer),
      site,
      stop: {
        id: `site-${site.id}`, layer, geo: layer === 4 ? "city" : "state",
        title: site.label,
        subtitle: "A candidate region for building robots in the U.S.",
        detail: "Study the state boundary and transport connections. Site markers denote illustrative study areas, not surveyed, acquired, or permitted land.",
      },
    };
  }
  const index = indexForHash(hash);
  return { index, stop: stops[index], site: sites[0] };
}
