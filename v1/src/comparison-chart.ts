import { comparisons, exactValue, type Comparison } from "./comparison-data.ts";

// SVG overlay follows deployrobotic/src/comparison-chart.ts: one shared chart
// above the existing globe, China in red and the U.S. in gray. Values here are
// annual flows on a shared zero baseline, with source links and a CSV export.
export function createComparisonChart(panel: HTMLElement) {
  const heading = document.createElement("h2");
  heading.id = "comparison-title";
  const summary = document.createElement("p");
  summary.className = "comparison-summary";
  const legend = document.createElement("p");
  legend.className = "comparison-legend";
  legend.innerHTML = '<span class="legend-china">China</span><span class="legend-us">United States</span>';
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 840 310");
  svg.setAttribute("role", "img");
  svg.classList.add("comparison-chart");
  const sources = document.createElement("p");
  sources.className = "comparison-sources";
  const source = document.createElement("a");
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  const download = document.createElement("a");
  download.textContent = "Download annual data";
  const note = document.createElement("p");
  note.className = "comparison-note";
  sources.append(source, " · ", download);
  panel.append(heading, summary, legend, svg, sources, note);

  function draw(data: Comparison) {
    const rows = data.series, first = rows[0], last = rows.at(-1)!;
    heading.textContent = `${data.title}${data.unit === "TWh" ? " · TWh" : ""} · ${first.year}–${last.year}`;
    summary.textContent = `${last.year}: China ${exactValue(last.china)} · U.S. ${exactValue(last.us)} ${data.unit} · ${(last.china / last.us).toFixed(1)}× the U.S.`;
    source.textContent = data.source;
    source.href = data.url;
    note.textContent = data.note;
    download.download = `china-us-${data.unit === "TWh" ? "electricity-generation" : "robot-installations"}.csv`;
    const csv = `year,china,us,unit\n${rows.map((row) => `${row.year},${row.china},${row.us},${data.unit}`).join("\n")}\n`;
    download.href = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
    svg.replaceChildren();
    svg.setAttribute("aria-label", `${data.title}, ${first.year} to ${last.year}, in ${data.unit}. China red, United States dashed gray. ${rows.map((row) => `${row.year}: China ${exactValue(row.china)}, United States ${exactValue(row.us)}`).join("; ")}. ${data.note}`);
    const element = (tag: string, attrs: Record<string, string | number>, text?: string) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
      if (text) node.textContent = text;
      svg.append(node);
      return node;
    };
    const maximum = Math.max(...rows.flatMap((row) => [row.china, row.us]));
    const step = 10 ** Math.floor(Math.log10(maximum)) / 5;
    const ceiling = Math.ceil(maximum / step) * step;
    const x = (year: number) => 70 + (year - first.year) / (last.year - first.year) * 670;
    const y = (value: number) => 260 - value / ceiling * 230;
    for (let i = 0; i <= 4; i++) {
      const value = ceiling * i / 4;
      element("line", { x1: 70, x2: 740, y1: y(value), y2: y(value), class: "chart-grid" });
      element("text", { x: 58, y: y(value) + 5, "text-anchor": "end", class: "chart-axis" }, value >= 1000 ? `${value / 1000}k` : String(value));
    }
    for (const year of [first.year, Math.round((first.year + last.year) / 2), last.year])
      element("text", { x: x(year), y: 290, "text-anchor": "middle", class: "chart-axis" }, String(year));
    for (const key of ["us", "china"] as const) {
      element("polyline", {
        points: rows.map((row) => `${x(row.year)},${y(row[key])}`).join(" "),
        class: `chart-line chart-${key}`,
        "data-country": key,
      });
      for (const row of rows) {
        const dot = element("circle", { cx: x(row.year), cy: y(row[key]), r: row === last ? 5 : 3, class: `chart-dot chart-${key}` });
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = `${row.year}: ${key === "china" ? "China" : "United States"} ${exactValue(row[key])} ${data.unit}`;
        dot.append(title);
      }
      element("text", { x: 754, y: y(last[key]) + 5, class: `chart-end chart-${key}` }, key === "china" ? "China" : "U.S.");
    }
  }
  return {
    show(id: string) {
      const data = comparisons[id];
      panel.hidden = !data;
      document.body.classList.toggle("comparison-active", Boolean(data));
      if (data) draw(data);
    },
  };
}
