import { componentNodes, type ComponentNode } from "./component-details-data.ts";
import { componentUrl, escape, renderVideoScreen, screenActions } from "./components-markup.ts";

const allComponents = (base: string) => `<a class="detail-home" href="${escape(`${base}#components`)}">All components</a>`;

function renderNode(slug: string, node: ComponentNode, base: string, { hero = false, first = false } = {}) {
  const id = hero ? "top" : first ? "breakdown" : slug;
  const heading = hero ? "h1" : "h2";
  const name = escape(node.name);
  const copy = `<p class="panel-index">${escape(node.kind)}</p>
    <p class="panel-summary">${escape(node.summary)}</p>
    ${hero && node.children.length ? `<p class="detail-note">Illustrative breakdown. Materials and designs vary by product.</p>` : ""}
    ${hero ? allComponents(base) : ""}`;
  const actions = hero
    ? (node.children.length ? screenActions("#breakdown", `${node.name} breakdown`, node.slide?.name) : "")
    : screenActions(componentUrl(slug, base), node.name, node.slide?.name);

  if (node.slide) return renderVideoScreen(node.slide, { id, copy, actions, hero, base });

  // A composition graphic names the represented materials; it never stands in for a hardware render.
  const graphic = node.sourceLabel
    ? `<p class="source-label">${escape(node.sourceLabel)}</p>`
    : `<p class="material-label">${node.kind === "Subpart" ? "Example constituents" : "Example sources"}</p>
       <ul>${node.children.map((child) => `<li>${escape(componentNodes.get(child)!.name)}</li>`).join("")}</ul>`;
  return `<section class="backdrop-section detail-still" id="${id}" aria-labelledby="${id}-title">
    <${heading} id="${id}-title" class="corner-title">${name}</${heading}>
    <div class="material-graphic${node.sourceLabel ? " material-source" : ""}">${graphic}</div>
    <div class="panel corner-copy">${copy}</div>
    ${actions}
  </section>`;
}

export function renderDetailPage(template: string, slug: string, base = "/") {
  const node = componentNodes.get(slug);
  const title = node?.name ?? "Page not found";
  const main = node
    ? renderNode(slug, node, base, { hero: true }) + node.children.map((child, index) =>
      renderNode(child, componentNodes.get(child)!, base, { first: index === 0 })).join("")
    : `<section class="backdrop-section detail-still" aria-labelledby="not-found-title">
        <h1 id="not-found-title" class="corner-title">${title}</h1>
        <div class="panel corner-copy">${allComponents(base)}</div>
      </section>`;
  return template
    .replace("<!-- detail:meta -->", () => node ? "" : `<meta name="robots" content="noindex" />`)
    .replace("<!-- detail:title -->", () => escape(title))
    .replace("<!-- detail:main -->", () => main);
}
