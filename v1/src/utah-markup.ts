// Static markup for /utah/, injected into utah/index.html at build time (vite.config.ts) so every
// heading, table and poster is present before any script runs. The video sections are the homepage's.
import { slides } from "./components-data.ts";
import { escape, renderVideoScreen, screenActions } from "./components-markup.ts";
import {
  INSTALLS, ROUTES, components, funding, metrics, partsOf, risks, roles, routeCounts, sources, stages, timeline,
  type Route, type UtahComponent,
} from "./utah-data.ts";

const pad = (index: number) => String(index + 1).padStart(2, "0");
const slideFor = (id: string) => slides.find((slide) => slide.id === id)!;
const number = (value: number) => value.toLocaleString("en-US");
const ROUTE_ORDER: Route[] = ["L", "U", "E"];

/** "8 made in Utah, 11 bought from U.S. suppliers, 1 added later" for a component's 20 parts. */
export function routeSentence(component: UtahComponent) {
  const { L, U, E } = routeCounts(partsOf(component));
  return `Of its ${partsOf(component).length} parts, ${L} are made or integrated in Utah, ${U} come from U.S. suppliers${E ? ` and ${E} ${E === 1 ? "is" : "are"} added later` : ""}.`;
}

/** The first screen: the welding cell render behind the page title. */
export function renderUtahHero(base = "/") {
  return renderVideoScreen(slideFor("h-frame"), {
    id: "top",
    title: "Robotics in Utah",
    hero: true,
    base,
    copy: `<p class="panel-index">A proposed state policy</p>
          <p class="panel-summary">Utah has the opportunity to lead the nation in turning robotics into the new economy, by making the parts robots are built from.</p>
          <a class="utah-home" href="${escape(base)}">Build Robots</a>`,
    actions: screenActions("#policy", "The policy", "H-frame welding cell"),
  });
}

/** 2024 installations, as three figures. */
export function renderInstalls() {
  const figure = (label: string, value: string) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  return `<dl class="utah-stats">
          ${figure("China, robots installed in 2024", number(INSTALLS.china))}
          ${figure("United States", number(INSTALLS.us))}
          ${figure("China’s share of the world", `${Math.round((INSTALLS.china / INSTALLS.world) * 100)}%`)}
        </dl>`;
}

export function renderUtahIndex() {
  return components
    .map((component, index) => `<li><a href="#${component.key}"><span>${pad(index)}</span>${escape(component.name)}<small>${routeCounts(partsOf(component)).L} of ${partsOf(component).length} parts Utah-made</small></a></li>`)
    .join("");
}

/** One video section per component, with its sourcing split and a link to its part list. */
export function renderUtahComponents(base = "/") {
  return components.map((component, index) => renderVideoScreen(slideFor(component.slide), {
    id: component.key,
    title: component.name,
    base,
    copy: `<p class="panel-index"><span>${pad(index)}</span> / ${pad(components.length - 1)} · ${escape(component.role)}</p>
          <p class="panel-summary">${escape(component.summary)} ${escape(routeSentence(component))}</p>`,
    actions: screenActions(`#parts-${component.key}`, `${component.name} parts`, slideFor(component.slide).name),
  })).join("");
}

/** A table whose cells carry their column name, so narrow screens can stack each row (utah.css). */
export function renderTable(label: string, headers: string[], rows: string[][]) {
  const cell = (text: string, index: number) => index === 0
    ? `<th scope="row">${escape(text)}</th>`
    : `<td data-label="${escape(headers[index])}">${escape(text)}</td>`;
  return `<table class="utah-table" aria-label="${escape(label)}">
          <thead><tr>${headers.map((header) => `<th scope="col">${escape(header)}</th>`).join("")}</tr></thead>
          <tbody>${rows.map((row) => `<tr>${row.map(cell).join("")}</tr>`).join("")}</tbody>
        </table>`;
}

export function renderPipeline() {
  return `<ol class="gate-flow">${stages.map((stage, index) => `
          <li>
            <h3>${escape(stage.name)}</h3>
            <p class="gate-when">${escape(stage.when)} · ${escape(stage.lead)}</p>
            <p>${escape(stage.what)}</p>
            <p class="gate"><strong>${index < stages.length - 1 ? `Gate ${index + 1}` : "Rule"}</strong> ${escape(stage.gate)}</p>
          </li>`).join("")}
        </ol>`;
}

export function renderRouteCounts() {
  const row = (name: string, parts: [string, Route][]) => [name, ...ROUTE_ORDER.map((route) => String(routeCounts(parts)[route]))];
  return renderTable("Parts by sourcing route", ["Component", ...ROUTE_ORDER.map((route) => ROUTES[route])], [
    ...components.map((component) => row(component.name, partsOf(component))),
    row("All 100 parts", components.flatMap(partsOf)),
  ]);
}

/** Every part, numbered 1 to 100 across the five components, each with its sourcing route. */
export function renderParts() {
  let first = 1;
  return components.map((component) => {
    const { L, U, E } = routeCounts(partsOf(component));
    const groups = component.groups.map((group) => {
      const start = first;
      first += group.parts.length;
      return `<div class="part-group">
            <h4>${escape(group.name)}</h4>
            <ol start="${start}">${group.parts.map(([name, route]) => `<li><span>${escape(name)}</span><em data-route="${route}">${ROUTES[route]}</em></li>`).join("")}</ol>
          </div>`;
    }).join("");
    return `<details class="part-list" id="parts-${component.key}">
          <summary><span>${escape(component.name)}</span><small>${L} Utah · ${U} U.S. · ${E} later</small></summary>
          <p class="part-reference">${escape(component.reference)}</p>
          <div class="part-groups">${groups}</div>
        </details>`;
  }).join("");
}

export function renderSources() {
  return `<ul class="utah-sources">${sources.map(([label, href]) => `<li><a href="${escape(href)}" rel="noopener">${escape(label)}</a></li>`).join("")}</ul>`;
}

/** Markers in utah/index.html replaced at build time. */
export function renderUtahPage(html: string, base = "/") {
  const fill = (name: string, content: () => string) => { html = html.replace(`<!-- utah:${name} -->`, content); };
  fill("hero", () => renderUtahHero(base));
  fill("installs", renderInstalls);
  fill("index", renderUtahIndex);
  fill("components", () => renderUtahComponents(base));
  fill("pipeline", renderPipeline);
  fill("roles", () => renderTable("Who does what", ["Who", "Job"], roles));
  fill("funding", () => renderTable("Funding and gates", ["Tranche", "Pays for", "Released when", "Tool"], funding));
  fill("metrics", () => renderTable("Yearly measures", ["Group", "Measures", "Reported by"], metrics));
  fill("timeline", () => renderTable("Timeline", ["Date", "Step", "Who"], timeline));
  fill("risks", () => renderTable("Risks and guardrails", ["Risk", "Guardrail"], risks));
  fill("route-counts", renderRouteCounts);
  fill("parts", renderParts);
  fill("sources", renderSources);
  return html;
}
