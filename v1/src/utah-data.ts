// Native content for /utah/: the five components with their 100 parts, and the policy's tables.
// The page's prose is in utah/index.html; src/utah-markup.ts renders this data into it at build time.
import type { MediaId } from "./components-data.ts";

/** How a part is sourced: made or integrated in Utah, bought from a qualified U.S. source, or added when orders justify it. */
export type Route = "L" | "U" | "E";
export const ROUTES: Record<Route, string> = { L: "Make in Utah", U: "Buy U.S.", E: "Later" };

export interface PartGroup { name: string; parts: [name: string, route: Route][] }
export interface UtahComponent {
  /** Section anchor on the page. */
  key: string;
  /** The homepage render shown for it. */
  slide: MediaId;
  name: string;
  role: string;
  summary: string;
  /** The reference design the part list describes. */
  reference: string;
  groups: PartGroup[];
}

export const components: UtahComponent[] = [
  {
    key: "servomotor",
    slide: "servomotor",
    name: "Servomotor",
    role: "Motion",
    summary: "Turns electrical power into precise, controlled joint motion.",
    reference: "Representative brushless permanent-magnet servo, with optional brake and encoder",
    groups: [
      { name: "Electromagnetic assembly", parts: [
        ["Stator lamination stack", "L"],
        ["Enamelled copper winding wire", "U"],
        ["Wound stator coils", "L"],
        ["Slot liners and phase insulation", "U"],
        ["Slot wedges and lacing", "U"],
        ["Impregnation varnish or potting resin", "U"],
        ["Rotor hub and back iron", "L"],
        ["Sintered NdFeB magnet segments", "U"],
        ["Magnet retention sleeve or banding", "L"],
        ["Motor temperature sensor", "U"],
      ] },
      { name: "Mechanical and feedback assembly", parts: [
        ["Precision motor shaft", "L"],
        ["Rotor support bearings", "U"],
        ["Motor housing and mounting flange", "L"],
        ["Front and rear end bells", "L"],
        ["Shaft seal", "U"],
        ["Absolute encoder module", "U"],
        ["Encoder target or codewheel", "E"],
        ["Spring-applied holding brake", "U"],
        ["Motor power and feedback connectors", "U"],
        ["Internal lead and feedback harness", "L"],
      ] },
    ],
  },
  {
    key: "reducer",
    slide: "reducer",
    name: "Gear reducer",
    role: "Transmission",
    summary: "Trades motor speed for torque inside a compact robot joint.",
    reference: "Reference parts for planetary and strain-wave reducers used in robotic joints",
    groups: [
      { name: "Planetary gearset", parts: [
        ["Sun gear", "L"],
        ["Planet gears", "L"],
        ["Planetary ring gear", "L"],
        ["Planet carrier", "L"],
        ["Planet pins", "L"],
        ["Planet needle bearings", "U"],
        ["Planet thrust washers", "U"],
        ["Input shaft or pinion adapter", "L"],
        ["Output shaft or flange", "L"],
        ["Planetary gearbox housing", "L"],
      ] },
      { name: "Strain-wave and common parts", parts: [
        ["Thin-wall flexspline cup", "E"],
        ["Rigid circular spline", "E"],
        ["Elliptical wave-generator cam", "E"],
        ["Flexible wave-generator bearing", "E"],
        ["Crossed-roller output bearing", "U"],
        ["Bearing preload shims", "L"],
        ["Rotary lip seal", "U"],
        ["Housing O-rings or gaskets", "U"],
        ["Low-backlash gear lubricant", "U"],
        ["Gear steel or near-net blanks", "U"],
      ] },
    ],
  },
  {
    key: "drive",
    slide: "ethercat-servo-drive",
    name: "EtherCAT servo drive",
    role: "Control",
    summary: "Coordinates the motor’s current, speed and position loops.",
    reference: "Reference low-voltage DC-fed servo drive with an EtherCAT interface",
    groups: [
      { name: "Power stage and packaging", parts: [
        ["Three-phase power MOSFETs", "U"],
        ["Gate-driver ICs", "U"],
        ["DC-link capacitors", "U"],
        ["Phase-current shunts", "U"],
        ["Current-sense amplifiers", "U"],
        ["DC-bus voltage sensing network", "L"],
        ["Input EMI filter components", "U"],
        ["Auxiliary DC/DC power supplies", "U"],
        ["Power and control PCB assemblies", "L"],
        ["Heat sink and drive enclosure", "L"],
      ] },
      { name: "Control, network and safety", parts: [
        ["Real-time motor-control MCU or DSP", "U"],
        ["EtherCAT SubDevice controller", "U"],
        ["Ethernet PHY transceivers", "U"],
        ["Port magnetics and connectors", "U"],
        ["Configuration EEPROM", "U"],
        ["Timing crystal or oscillator", "U"],
        ["Encoder interface circuitry", "L"],
        ["Safe torque off circuitry", "L"],
        ["Motor and DC power terminals", "U"],
        ["CoE/CiA 402 firmware and ESI file", "L"],
      ] },
    ],
  },
  {
    key: "laser",
    slide: "industrial-fiber-laser",
    name: "Industrial fiber laser",
    role: "Processing",
    summary: "Delivers concentrated optical power to the welding head.",
    reference: "Reference ytterbium fiber laser and processing head for welding",
    groups: [
      { name: "Pump and optical path", parts: [
        ["Fiber-coupled pump diode modules", "U"],
        ["Pump diode current drivers", "L"],
        ["Pump/signal fiber combiner", "E"],
        ["Ytterbium-doped double-clad fiber", "U"],
        ["High-reflector fiber Bragg grating", "E"],
        ["Output-coupler fiber Bragg grating", "E"],
        ["Passive double-clad signal fiber", "U"],
        ["Cladding-light stripper", "E"],
        ["Fiber splices and protectors", "L"],
        ["Beam sampler and monitor photodiode", "U"],
      ] },
      { name: "Power, cooling and process head", parts: [
        ["High-power delivery fiber cable", "U"],
        ["Delivery connector and end cap", "E"],
        ["Output collimator assembly", "L"],
        ["Focusing lens group", "E"],
        ["Replaceable protective window", "U"],
        ["Cold plates and cooling manifold", "L"],
        ["Chiller, pump and heat exchanger", "U"],
        ["Power supply and laser controller", "L"],
        ["Interlock and emission safety circuit", "L"],
        ["Process-head nozzle and gas hardware", "L"],
      ] },
    ],
  },
  {
    key: "camera",
    slide: "industrial-camera",
    name: "Machine-vision camera",
    role: "Inspection",
    summary: "Converts an optical image into data for automated inspection.",
    reference: "Reference global-shutter area-scan camera with GigE Vision and optional PoE",
    groups: [
      { name: "Sensor, optics and mechanics", parts: [
        ["Global-shutter CMOS image sensor", "U"],
        ["Sensor carrier PCB assembly", "L"],
        ["Sensor positioning frame", "L"],
        ["Imaging lens elements", "E"],
        ["Lens barrel and focus mechanism", "L"],
        ["C-mount lens flange", "L"],
        ["Optical filter or IR-cut element", "U"],
        ["Protective optical window", "U"],
        ["Sealed housing and gaskets", "L"],
        ["Heat spreader and thermal interface", "L"],
      ] },
      { name: "Processing, network and power", parts: [
        ["Image processor FPGA or SoC", "U"],
        ["Frame-buffer DRAM", "U"],
        ["Firmware flash memory", "U"],
        ["Image processor and I/O board", "L"],
        ["Ethernet PHY and port magnetics", "U"],
        ["Locking Ethernet connector", "U"],
        ["Power-over-Ethernet front end", "U"],
        ["Sensor power regulators", "U"],
        ["Trigger and strobe I/O circuitry", "L"],
        ["GigE Vision and GenICam firmware", "L"],
      ] },
    ],
  },
];

export const partsOf = (component: UtahComponent) => component.groups.flatMap((group) => group.parts);
export const routeCounts = (parts: [string, Route][]) =>
  Object.fromEntries((["L", "U", "E"] as const).map((route) => [route, parts.filter(([, r]) => r === route).length])) as Record<Route, number>;

/** 2024 industrial robot installations, IFR World Robotics 2025 (src/data/robotics-summary.json). */
export const INSTALLS = { china: 295045, us: 34168, world: 542188 };

export interface Stage { name: string; when: string; what: string; lead: string; gate: string }
/** The pipeline: each stage ends at a gate, and nothing later is funded until it is met. */
export const stages: Stage[] = [
  {
    name: "Demand",
    when: "To January 29, 2027",
    what: "Recruit anchor buyers among robot builders and integrators. Each signs target cost, annual volume and a paid qualification for one product.",
    lead: "Proposers, with GOED",
    gate: "Buyer terms signed for one motion pilot and one optics pilot",
  },
  {
    name: "Session",
    when: "January 19 to March 5, 2027",
    what: "Request a one-time appropriation for diligence, pilot matching and training.",
    lead: "Legislative sponsor",
    gate: "Funding passes by March 5, 2027",
  },
  {
    name: "Pilots and diligence",
    when: "From July 2027",
    what: "An open solicitation picks the pilot manufacturers. Motion: wind and assemble motors, machine planetary gears, build and test drive boards. Optics: build around qualified sensors, optics and pump modules. In parallel, screen parcels and run the FTZ feasibility review.",
    lead: "GOED, with World Trade Center Utah on the FTZ",
    gate: "Tenant and buyer commitments, a costed site plan and the FTZ review",
  },
  {
    name: "Shared labs",
    when: "After gate 3",
    what: "Open shared gear inspection, motor dynamometers and endurance stands; board assembly, electrical test and EMC screening; camera calibration and enclosed laser test cells.",
    lead: "GOED and the site partner",
    gate: "The two-year review",
  },
  {
    name: "Expansion",
    when: "After gate 4",
    what: "Add strain-wave gears, precision optics and fiber components. Chips and raw magnet material stay bought.",
    lead: "Manufacturers",
    gate: "Each new line needs orders that justify it",
  },
];

export const roles: string[][] = [
  ["Governor’s Office of Economic Development (GOED)", "Runs the solicitation, signs milestone contracts, checks gate evidence and publishes the yearly report."],
  ["Economic Development Council", "Created by HB 475 in 2026. Keeps agencies aligned with the Utah Elevated plan."],
  ["Legislature", "Appropriates in 2027. Receives the two-year review before any expansion."],
  ["World Trade Center Utah", "Grantee of Foreign-Trade Zone 30 since October 2024. Confirms site designation, CBP activation and any production approval."],
  ["Utah Inland Port Authority", "Candidate site vehicle. Its project areas already offer post-performance rebates on new property tax."],
  ["Utah System of Higher Education", "Custom Fit employer training and Talent Ready Utah apprenticeships, through the technical colleges, for winding, gear cutting, electronics test and optical assembly."],
  ["Anchor buyers", "Sign cost, volume and paid qualification. Accept or reject first articles."],
  ["Pilot manufacturers", "Put up matching money, make the parts and report the metrics."],
  ["Build Robots", "Proposer. Members who are buyers or manufacturers disclose that and compete in the open solicitation."],
];

export const funding: string[][] = [
  ["Diligence", "Parcel screen on six criteria, FTZ feasibility review and a costed site plan.", "July 1, 2027, when fiscal 2028 money becomes available.", "One-time appropriation to GOED"],
  ["Pilot tooling match", "Equipment, fixtures and engineering for the motion and optics pilots.", "A buyer’s signed qualification commitment, plus the manufacturer’s own match.", "A robotics-components track in the Manufacturing Modernization Grant"],
  ["Milestone payments", "The rest of each pilot award.", "In three steps: first article accepted by the buyer, production validated, first lot delivered.", "Milestone contract with GOED"],
  ["Training", "Paid pathways in winding, gear cutting, electronics test and optical assembly.", "Pilot manufacturers commit to hire the trainees.", "Custom Fit and Talent Ready Utah"],
  ["Facility reserve", "Shared labs and campus utilities.", "Gate 3: tenant and buyer commitments, a costed site plan and the FTZ review.", "Appropriation held by GOED, or inland port tax differential"],
  ["Expansion", "More capacity and the later inputs.", "Gate 4: the two-year review.", "A later session"],
];

export const metrics: string[][] = [
  ["Utah production", "Qualified part numbers, units shipped and first-pass yield.", "Pilot manufacturers"],
  ["Domestic sourcing", "U.S.-origin parts spend and qualified alternate suppliers.", "Pilot manufacturers"],
  ["Customer demand", "Repeat orders, out-of-state sales and actual lead times.", "Buyers and manufacturers"],
  ["Workforce", "Production jobs, wages and apprenticeship completions.", "Manufacturers and the technical colleges"],
  ["Return to the state", "Public dollars per qualified part number, and private dollars matched per public dollar.", "GOED"],
];

export const timeline: string[][] = [
  ["November 16, 2026", "First priority bill-request deadline. It matters only if the policy needs a bill, not just an appropriation.", "Sponsor"],
  ["December 3, 2026", "Second priority bill-request deadline.", "Sponsor"],
  ["January 19, 2027", "The General Session opens.", "Legislature"],
  ["January 29, 2027, noon", "Last day to request bills and appropriations without floor approval. Buyer terms should be signed by now.", "Sponsor and proposers"],
  ["March 5, 2027", "The session ends.", "Legislature"],
  ["About April 26, 2027", "The federal update on the robotics trade negotiations is due.", "Commerce and USTR"],
  ["July 1, 2027", "Fiscal 2028 money is available. The solicitation and site diligence start.", "GOED"],
  ["July 2029", "Two-year review, reported before the 2030 session.", "GOED"],
];

export const risks: string[][] = [
  ["Buyers do not commit", "No pilot money before signed buyer terms. The appropriation request is not filed without them."],
  ["The program favors its proposer", "GOED runs an open solicitation. Build Robots and its members disclose their roles."],
  ["A campus is built ahead of demand", "Facility money sits in reserve until gate 3. Expansion waits for the two-year review."],
  ["Key inputs stay imported", "Sintered magnets and 14 of the drive’s 20 parts are bought. Require two qualified sources for each critical part and report alternates yearly."],
  ["Federal trade policy moves", "The October 2026 proclamation set no tariffs and left them possible. Model each product with and without tariffs, and do not let the base case depend on them."],
  ["The foreign-trade zone does not pay", "Compare duty deferral and export benefits with tariff restrictions and zone operating costs for each product before any designation."],
  ["The site fails on power, water or permits", "Screen parcels on all six criteria, in more than one county, before any land spending."],
  ["Trained workers are not hired", "Training money follows hiring commitments from pilot manufacturers."],
  ["The laser is too hard for a first optics pilot", "Start optics with the camera. Add the laser when a buyer commits."],
];

export const sources: [label: string, href: string][] = [
  ["World Robotics 2025, International Federation of Robotics (2024 installations)", "https://ifr.org/worldrobotics/report-2025"],
  ["Utah Elevated plan launch and the return to the GOED name, May 21, 2026", "https://business.utah.gov/news/gov-cox-launches-utah-elevated-strategic-economic-plan/"],
  ["HB 475, 2026 General Session, enrolled text", "https://le.utah.gov/Session/2026/bills/enrolled/HB0475.pdf"],
  ["2027 General Session significant dates, Utah Legislature", "https://le.utah.gov/sessionSchedule/sessdates.jsp?selyear=2027&seltype=2"],
  ["Proclamation on imports of robotics and industrial machinery, October 28, 2026", "https://www.whitehouse.gov/presidential-actions/2026/10/adjusting-imports-of-robotics-industrial-machinery-and-their-parts-and-components-into-the-united-states/"],
  ["Foreign-Trade Zone 30, designation of new grantee, Federal Register, October 9, 2024", "https://www.federalregister.gov/d/2024-23378"],
  ["Manufacturing Modernization Grant awards, October 2023", "https://business.utah.gov/grants/manufacturing-modernization-grant"],
  ["Pony Express project area incentives, Utah Inland Port Authority", "https://inlandportauthority.utah.gov/pony-express"],
  ["Custom Fit results, Utah System of Higher Education", "https://ushe.edu/custom-fit-program-trains-nearly-17000-utah-workers-supports-statewide-economic-growth/"],
];
