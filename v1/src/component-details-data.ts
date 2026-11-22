import { slides, type Slide } from "./components-data.ts";

type SourceKind = "Ore" | "Mineral" | "Feedstock";
type MaterialKind = "Metal" | "Alloy" | "Engineered material";

export interface ComponentNode {
  name: string;
  kind: Slide["kind"] | "Subpart" | MaterialKind | SourceKind;
  summary: string;
  children: readonly string[];
  slide?: Slide;
  sourceLabel?: string;
}

// Each list corresponds to the named parts of the existing render, in display order.
const breakdowns: Record<Slide["id"], string[]> = {
  servomotor: ["stator", "rotor", "shaft", "encoder"],
  reducer: ["wave-generator", "flexspline", "circular-spline", "output-flange"],
  "ethercat-servo-drive": ["ethercat-ports", "control-board", "three-phase-inverter"],
  "industrial-camera": ["strobe", "lens-elements", "global-shutter-cmos", "processing-board"],
  "industrial-fiber-laser": ["pump-diodes", "gain-fiber", "delivery-fiber", "processing-head"],
  "ai-chips": ["board-traces", "accelerator", "memory", "heat-sink"],
  batteries: ["cells", "busbars", "sense-leads", "bms"],
  rosie: ["base", "shoulder", "elbow", "wrist"],
  "rosie-tasks": ["painting", "cutting", "welding"],
  "h-frame": ["welder", "h-frame-positioner", "loader"],
};

const part = (name: string, summary: string, ...children: string[]): ComponentNode => ({ name, kind: "Subpart", summary, children });
const material = (kind: MaterialKind, name: string, summary: string, ...children: string[]): ComponentNode => ({ name, kind, summary, children });
const source = (kind: SourceKind, name: string, sourceLabel: string, summary: string): ComponentNode => ({ name, kind, sourceLabel, summary, children: [] });

// Selected engineering examples. A shared node describes the same material or function across many designs.
const examples = {
  stator: part("Stator", "Stationary windings create a rotating magnetic field. Copper wire carries current and thin electrical-steel laminations guide the field while limiting eddy currents.", "copper", "electrical-steel"),
  rotor: part("Rotor", "In a permanent-magnet servo, magnets carried by the rotor interact with the stator field and turn the shaft.", "permanent-magnet", "electrical-steel"),
  shaft: part("Shaft", "A shaft carries torque to the coupling or gear. Heat-treated steel is one common choice for strength and fatigue resistance.", "steel"),
  encoder: part("Encoder", "An optical encoder can use a patterned disc and a silicon photodetector to convert rotation into an electrical position signal.", "silica-glass", "silicon"),
  "permanent-magnet": part("Permanent magnet", "Sintered neodymium–iron–boron is one high-strength magnet family used in compact motors.", "ndfeb"),
  "wave-generator": part("Wave generator", "An oval cam and a flexible rolling bearing deform the flexspline as the input turns. Hardened steel can resist rolling contact wear.", "steel"),
  flexspline: part("Flexspline", "This thin toothed member flexes on each revolution. Steel can combine elastic deflection with a hardened tooth surface.", "steel"),
  "circular-spline": part("Circular spline", "The rigid toothed ring provides the mating gear surface. Hardened steel is an example chosen for tooth wear resistance.", "steel"),
  "output-flange": part("Output flange", "The flange transfers torque through the reducer’s mounting face to the next link. Steel is one option where joint stiffness matters.", "steel"),
  "ethercat-ports": part("EtherCAT ports", "These Ethernet ports bring motion data to the drive. Copper-alloy contacts conduct the signals and provide spring force in a mating connector.", "copper-alloy"),
  "control-board": part("Control board", "A controller reads feedback and commands the power switches. A typical board combines a silicon controller, copper traces and an insulating laminate.", "silicon", "board-traces", "board-laminate"),
  "three-phase-inverter": part("Three-phase inverter", "Power switches shape current in the motor’s three phases. Silicon devices are one option, with copper conductors and a heat sink carrying current and heat away.", "silicon", "copper", "heat-sink"),
  strobe: part("Strobe", "A short LED pulse lights moving work during the exposure. Some high-brightness LEDs use gallium nitride on a sapphire substrate.", "gallium-nitride", "alumina"),
  "lens-elements": part("Lens elements", "Shaped optical elements bring the image into focus. Silica-based optical glass is one material family that can be polished to a precise surface.", "silica-glass"),
  "global-shutter-cmos": part("Global-shutter CMOS", "Pixels integrate light over a common exposure window. Silicon is a typical base for the photodiodes and readout circuits.", "silicon"),
  "processing-board": part("Processing board", "The camera board packages image data for the network. Typical boards combine silicon devices with copper circuitry on an insulating laminate.", "silicon", "board-traces", "board-laminate"),
  "pump-diodes": part("Pump diodes", "Near-infrared semiconductor diodes supply light to excite the gain fiber. Gallium arsenide can be the base material for these diode structures.", "gallium-arsenide"),
  "gain-fiber": part("Gain fiber", "The fiber amplifies light along a glass core containing ytterbium ions. The surrounding glass helps guide the light.", "silica-glass", "ytterbium"),
  "delivery-fiber": part("Delivery fiber", "A glass core and cladding guide light to the processing head. Silica is a common base for the core and cladding.", "silica-glass"),
  "processing-head": part("Processing head", "A head holds beam-shaping optics and directs the beam to the work. Example materials include fused silica for optics and aluminum for the housing.", "silica-glass", "aluminum"),
  "board-traces": part("Board traces", "Patterned copper foil carries signals and power across a circuit board.", "copper"),
  accelerator: part("Accelerator", "The accelerator runs many calculations in parallel. A silicon die and copper interconnects are typical elements of this device class.", "silicon", "copper"),
  memory: part("Memory", "Memory devices hold weights and intermediate data close to the processor. Silicon is a common substrate for their integrated circuits.", "silicon"),
  "heat-sink": part("Heat sink", "Fins spread heat across a larger surface. Aluminum is commonly used because it conducts heat and can be formed into lightweight fins.", "aluminum"),
  cells: part("Cells", "Cells store energy electrochemically. Lithium iron phosphate and graphite are examples of active materials in one lithium-ion chemistry. The collector foils can be aluminum and copper.", "lithium-iron-phosphate", "graphite", "aluminum", "copper"),
  busbars: part("Busbars", "Bars or straps carry pack current between cells and terminals. Copper is one option where low resistance matters.", "copper"),
  "sense-leads": part("Sense leads", "Thin wires bring individual cell voltages to the monitoring board. Copper conductors can be covered with polymer insulation.", "copper", "polyethylene"),
  bms: part("BMS", "A battery management system monitors cell voltages and temperatures. A typical monitoring board uses silicon electronics and a copper circuit board.", "silicon", "board-traces", "board-laminate"),
  base: part("Base", "The base anchors the arm and transfers its loads to the mounting structure. Steel is one option for a stiff support.", "steel"),
  shoulder: part("Shoulder", "The shoulder lifts the moving arm against gravity. Its joint can pair a motor and reducer with a stiff structural link.", "servomotor", "reducer", "aluminum"),
  elbow: part("Elbow", "The elbow changes how far the tool can reach. Its drive system can pair a motor and reducer with position control.", "servomotor", "reducer", "ethercat-servo-drive"),
  wrist: part("Wrist", "The wrist orients the tool at the end of the arm. A compact actuator and gear stage can drive rotation through its housing.", "servomotor", "reducer", "aluminum"),
  painting: part("Painting", "The arm follows the surface with a coating tool. A metal nozzle and polymer feed tubing are example materials in the paint delivery system.", "rosie", "steel", "polyethylene"),
  cutting: part("Cutting", "The arm positions the cutting tool along a path. In an example laser-based cell, a fiber laser delivers light to the tool head.", "rosie", "industrial-fiber-laser"),
  welding: part("Welding", "An arc-welding arm carries a torch along the joint. The torch can use a copper contact tip to carry current into the wire.", "rosie", "copper", "steel"),
  welder: part("Welder", "One side of the cell carries a torch through the weld path. A common arc-torch design uses a copper contact tip to carry current into the wire.", "rosie", "copper"),
  "h-frame-positioner": part("H-frame positioner", "The positioner rotates two fixture bays between work areas. A steel frame and a geared drive are example ways to carry and index the load.", "steel", "servomotor", "reducer"),
  loader: part("Loader", "The loading arm moves parts into and out of the fixtures. A gripper can use steel fingers where the contact surfaces need wear resistance.", "rosie", "steel"),

  copper: material("Metal", "Copper", "Refined copper is drawn into wire or rolled into foil for low-resistance conductors. It can come from mined copper minerals or recovered scrap.", "chalcopyrite"),
  "copper-alloy": material("Alloy", "Copper alloy", "Connector contacts can use a copper alloy that keeps its spring shape under repeated mating. Phosphor bronze is one example based on copper and tin with a small phosphorus addition.", "copper", "tin", "phosphate-rock"),
  steel: material("Alloy", "Steel", "Steel is based on iron and carbon. Alloying and heat treatment can change its strength, hardness and toughness. Steelmaking can start with ore, scrap or both.", "iron", "metallurgical-coal"),
  "electrical-steel": material("Alloy", "Electrical steel", "Non-oriented silicon steel is used in many rotating machines. It combines iron and silicon to improve magnetic performance and reduce electrical losses in laminated cores. Steelmakers commonly add the silicon as ferrosilicon.", "iron", "ferrosilicon"),
  ferrosilicon: material("Alloy", "Ferrosilicon", "This iron–silicon alloy is a metallurgical-grade silicon addition for steelmaking, not semiconductor-grade silicon. Electric furnaces reduce quartz with carbon in the presence of iron.", "quartz", "iron", "metallurgical-coal"),
  iron: material("Metal", "Iron", "Iron is the base metal in steel. It can be recovered from iron oxides in ore before being refined and alloyed.", "hematite"),
  aluminum: material("Metal", "Aluminum", "This light, thermally conductive metal is widely used in heat sinks and housings. Primary production starts with alumina, which can be refined from bauxite.", "alumina"),
  alumina: material("Engineered material", "Alumina", "Aluminum oxide is an intermediate for primary aluminum production. In single-crystal form it is sapphire, which can also serve as a substrate in electronics.", "bauxite"),
  tin: material("Metal", "Tin", "Tin is added to some copper alloys and is also widely used in solder. Cassiterite is a principal tin ore mineral.", "cassiterite"),
  silicon: material("Engineered material", "Silicon", "Semiconductor-grade silicon is a highly purified form of the element. One production route begins by reducing silica from quartz or quartzite to silicon metal.", "quartz"),
  "silica-glass": material("Engineered material", "Silica glass", "Silica is the network-forming ingredient in many optical glasses. The highest-purity forms can use synthetic precursors. Quartz is a natural source of silica.", "quartz"),
  "board-laminate": material("Engineered material", "Circuit board laminate", "A typical rigid board uses woven glass in an epoxy matrix for stiffness and electrical insulation. Quartz supplies silica for glass and petrochemical feedstocks can supply resin precursors.", "quartz", "petrochemical-feedstock"),
  ndfeb: material("Alloy", "Neodymium–iron–boron", "The main magnetic phase combines neodymium, iron and boron. Rare-earth ores, iron ore and borate minerals are example upstream sources.", "neodymium", "iron", "borax"),
  neodymium: material("Metal", "Neodymium", "This rare-earth element helps give neodymium–iron–boron magnets their strong magnetic properties. It can be separated from rare-earth mineral concentrates.", "bastnasite"),
  ytterbium: material("Metal", "Ytterbium", "Ytterbium is a rare-earth element. Fiber lasers use it as ions in glass rather than as metal; separated ytterbium compounds, such as the oxide, supply the dopant.", "xenotime"),
  "gallium-nitride": material("Engineered material", "Gallium nitride", "This compound semiconductor is used in LEDs. Gallium can be recovered during alumina refining, and nitrogen can be separated from air.", "gallium", "air"),
  "gallium-arsenide": material("Engineered material", "Gallium arsenide", "This compound semiconductor supports optoelectronic devices, including some near-infrared diodes. Arsenic can be recovered from byproducts of processing arsenic-bearing ores.", "gallium", "arsenopyrite"),
  gallium: material("Metal", "Gallium", "Gallium occurs in trace amounts in other ores. A major recovery route uses process liquor from refining bauxite to make alumina.", "bauxite"),
  "lithium-iron-phosphate": material("Engineered material", "Lithium iron phosphate", "This compound can store and release lithium ions at a battery’s positive electrode. Its constituents can be sourced from lithium compounds, iron compounds and phosphates.", "lithium", "iron", "phosphate-rock"),
  lithium: material("Metal", "Lithium", "Lithium is an alkali metal. Battery cathodes use it in refined compounds such as lithium carbonate or hydroxide, not as metal. Hard-rock spodumene and lithium-bearing brines are example upstream sources.", "spodumene", "lithium-brine"),
  polyethylene: material("Engineered material", "Polyethylene", "Polyethylene is an electrical insulator used in some wire and tubing designs. It is made from ethylene, commonly produced from natural gas liquids or petroleum fractions.", "petrochemical-feedstock"),

  chalcopyrite: source("Mineral", "Chalcopyrite", "CuFeS₂", "A copper–iron sulfide and an important mineral in copper ores. Concentrating and processing the sulfides can recover copper."),
  hematite: source("Mineral", "Hematite", "Fe₂O₃", "An iron oxide and one of the main minerals mined for iron. Ironmaking removes oxygen from iron oxides before the metal is refined into steel."),
  bauxite: source("Ore", "Bauxite", "Al-rich ore", "A rock rich in aluminum hydroxide minerals such as gibbsite. Refiners extract alumina from it before primary aluminum smelting."),
  cassiterite: source("Mineral", "Cassiterite", "SnO₂", "A tin oxide mineral and a principal source of mined tin. Concentrates can be smelted to recover the metal."),
  quartz: source("Mineral", "Quartz", "SiO₂", "A crystalline form of silica. Selected quartz sand and quartzite can feed glassmaking or silicon production."),
  bastnasite: source("Mineral", "Bastnäsite", "Rare-earth mineral", "A rare-earth fluorocarbonate mineral group. Some deposits supply concentrates that can be processed to separate neodymium and other light rare earths."),
  xenotime: source("Mineral", "Xenotime", "Rare-earth mineral", "A yttrium phosphate mineral that can host heavy rare-earth elements, including ytterbium."),
  borax: source("Mineral", "Borax", "Borate mineral", "A naturally occurring sodium borate. Refined borate minerals can provide the boron used in industrial materials."),
  arsenopyrite: source("Mineral", "Arsenopyrite", "FeAsS", "An iron arsenic sulfide found in some metal ores. Arsenic-bearing material separated during ore processing can be an upstream arsenic source."),
  graphite: source("Mineral", "Natural graphite", "C", "A layered form of carbon that can be mined, purified and shaped into anode material. Battery anodes can also use synthetic graphite."),
  spodumene: source("Mineral", "Spodumene", "LiAlSi₂O₆", "A lithium-bearing silicate found in some pegmatites. Processed concentrates can supply lithium compounds."),
  "lithium-brine": source("Feedstock", "Lithium-bearing brine", "Dissolved lithium", "Natural saline water can contain dissolved lithium. Some brine deposits are processed to recover lithium compounds."),
  "phosphate-rock": source("Ore", "Phosphate rock", "Phosphate ore", "Rock rich in phosphate minerals, often apatite. Processing it can provide phosphate compounds used in industrial materials."),
  "metallurgical-coal": source("Feedstock", "Metallurgical coal", "Carbon-rich rock", "Coal suitable for making coke. In conventional blast furnaces, coke helps remove oxygen from iron ore and supplies carbon to the process."),
  "petrochemical-feedstock": source("Feedstock", "Petrochemical feedstocks", "Hydrocarbons", "Natural gas liquids and petroleum fractions supply molecules that can be converted into monomers for resins and plastics."),
  air: source("Feedstock", "Air", "About 78% N₂","Nitrogen makes up most of dry air. Industrial air separation can provide nitrogen for chemical processing."),
};

// /components/models/ holds the previous tour's local model files, so no entry may take that address.
export const reservedComponentSlugs: ReadonlySet<string> = new Set(["models"]);

export const componentNodes: ReadonlyMap<string, ComponentNode> = new Map([
  ...slides.map((slide): [string, ComponentNode] => {
    const { id, name, kind, summary } = slide;
    return [id, { name, kind, summary, slide, children: breakdowns[id] }];
  }),
  ...Object.entries(examples),
]);
for (const slug of reservedComponentSlugs)
  if (componentNodes.has(slug)) throw new Error(`Component slug "${slug}" is reserved`);
