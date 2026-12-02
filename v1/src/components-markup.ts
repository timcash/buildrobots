// Static homepage markup for the ten component renders, injected into index.html at build time so
// names, text and posters are present before any script runs.
import { mediaFor, slides, type Slide } from "./components-data.ts";

export const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const pad = (index: number) => String(index + 1).padStart(2, "0");
const TOTAL = String(slides.length).padStart(2, "0");
const DECK_TOTAL = String(slides.length + 4).padStart(2, "0");
export const componentUrl = (slug: string, base = "/") => `${base}components/${slug}/`;

export const altText = (slide: Slide) => `${slide.name} render showing the ${slide.parts.join(", ").replace(/, ([^,]*)$/, " and $1").toLowerCase()}`;

/** The play/pause button; slide-media.ts keeps its label and icon in step with the clip. */
export const mediaToggle = (name: string, id = "") =>
  `<button${id ? ` id="${id}"` : ""} class="media-toggle" type="button" data-media-toggle aria-label="Play ${escape(name)} video" data-paused="true">
            <svg class="icon-play" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z" /></svg>
            <svg class="icon-pause" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          </button>`;

export const detailsLink = (href: string, name: string) =>
  `<a class="details-link" href="${escape(href)}" aria-label="Details: ${escape(name)}" title="Details: ${escape(name)}"><svg class="icon-details" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 6h3v2.5H4zM9 6h11v2.5H9zM4 10.75h3v2.5H4zM9 10.75h11v2.5H9zM4 15.5h3V18H4zM9 15.5h11V18H9z" /></svg></a>`;

export const screenActions = (href: string, label: string, videoName?: string, buttonId?: string) =>
  `<div class="screen-actions">
    ${detailsLink(href, label)}${videoName ? `\n    ${mediaToggle(videoName, buttonId)}` : ""}
  </div>`;

/** The compact sequence linking to every component section. */
export function renderComponentIndex(prefix = "") {
  return slides
    .map((slide, i) => `<li><a href="${prefix}#${slide.id}"><span>${pad(i)}</span>${escape(slide.name)}<small>${slide.kind}</small></a></li>`)
    .join("");
}

/**
 * One section per render, in the page flow: the render (poster and video) and its copy scroll together.
 * The title sits in the section's top left with the play button in the bottom right; the render is the
 * backdrop behind them and the rest of the copy sits in its bottom left (home.css).
 * The box that slide-media.ts watches (data-slide-media) follows the visible canvas: the first
 * screen on mobile or the contained picture on desktop.
 * The poster is a native lazy image (eager and high priority on a detail page's hero), so it also serves visitors without JavaScript; slide-media.ts
 * attaches the video source only when the render is near or in view.
 */
export function renderVideoScreen(slide: Slide, options: {
  id: string;
  copy: string;
  actions: string;
  hero?: boolean;
  base?: string;
  /** The section's heading when it is not the render's own name (the Utah page). */
  title?: string;
  /** Optional chapter label shown in the homepage slide index. */
  chapter?: string;
  /** Optional content key for live owner-only inline editing on the homepage. */
  titleContentKey?: string;
  /** Optional anchor alias placed inside the section (e.g. legacy #components on the first render). */
  anchorAlias?: string;
}) {
  const { id, copy, actions, hero = false, base = "/", title = slide.name, chapter, titleContentKey, anchorAlias } = options;
  const url = (path: string) => `${base}${path}`;
  const { small, large, portrait } = mediaFor(slide.id).renditions;
  const ratio = (large.width / large.height).toFixed(4);
  const heading = hero ? "h1" : "h2";
  return `
      <section class="screen-render backdrop-section${portrait ? " mobile-hud" : ""}" id="${id}"${chapter ? ` data-slide-chapter="${escape(chapter)}"` : ""} aria-labelledby="${id}-title"${large.width / large.height > 2 ? " data-wide" : ""} style="--ar: ${ratio}">${anchorAlias ? `\n        <span id="${escape(anchorAlias)}" class="anchor-alias"></span>` : ""}
        <${heading} id="${id}-title" class="corner-title"${titleContentKey ? ` data-content-key="${escape(titleContentKey)}"` : ""}>${escape(title)}</${heading}>
        <figure class="render-media">
          <div class="render-frame" data-slide-media data-name="${escape(slide.name)}" data-small="${url(small.video)}" data-large="${url(large.video)}"${portrait ? ` data-portrait="${url(portrait.video)}"` : ""} data-ar="${ratio}" data-media="idle">
            <picture>
            ${portrait ? `<source media="(max-aspect-ratio: 1/1)" srcset="${url(portrait.poster)}" width="${portrait.width}" height="${portrait.height}" />` : ""}
            <img class="render-poster" src="${url(small.poster)}" srcset="${url(small.poster)} ${small.width}w, ${url(large.poster)} ${large.width}w" sizes="(max-width: 1000px) and (max-height: 480px) 100vw, (min-aspect-ratio: 1/1) and (min-width: 600px) 60vw, 100vw" width="${large.width}" height="${large.height}" alt="${escape(altText(slide))}" ${hero ? `loading="eager" fetchpriority="high"` : `loading="lazy" decoding="async"`} />
            </picture>
            <video muted loop playsinline preload="none" disablepictureinpicture disableremoteplayback tabindex="-1" aria-hidden="true"></video>
          </div>
        </figure>
        <div class="panel corner-copy">
          ${copy}
        </div>
        ${actions}
      </section>`;
}

function aspectLayout(ratio: number): { layout: "wide" | "cinema" | "specimen"; badge: string } {
  if (ratio > 2.0) return { layout: "wide", badge: `${ratio.toFixed(2)}:1` };
  if (ratio >= 1.65) return { layout: "cinema", badge: "16:9" };
  if (Math.abs(ratio - 4 / 3) < 0.04) return { layout: "specimen", badge: "4:3" };
  return { layout: "specimen", badge: "5:4" };
}

export function renderComponentScreens(base = "/") {
  return slides
    .map((slide, index) => {
      const url = (path: string) => `${base}${path}`;
      const { small, large, portrait } = mediaFor(slide.id).renditions;
      const ratio = large.width / large.height;
      const ratioStr = ratio.toFixed(4);
      const { layout, badge } = aspectLayout(ratio);
      const slideNum = pad(index + 1);
      const alias = index === 0 ? `\n        <span id="components" class="anchor-alias"></span>` : "";
      const partChips = slide.parts
        .map((part) => `<span class="spec-chip">${escape(part)}</span>`)
        .join("");
      const topic = `${slide.name}: ${slide.collaborate}`;
      return `
      <section class="screen-render backdrop-section deck-slide${portrait ? " mobile-hud" : ""}" id="${slide.id}" data-layout="${layout}" data-slide-chapter="${escape(slide.chapter)}" data-aspect-label="${badge}" aria-labelledby="${slide.id}-title"${ratio > 2 ? " data-wide" : ""} style="--ar: ${ratioStr}">${alias}
        <figure class="render-media full-video-stage" data-chamber="${layout}">
          <div class="render-frame" data-slide-media data-name="${escape(slide.name)}" data-small="${url(small.video)}" data-large="${url(large.video)}"${portrait ? ` data-portrait="${url(portrait.video)}"` : ""} data-ar="${ratioStr}" data-media="idle">
            <picture>
            ${portrait ? `<source media="(max-aspect-ratio: 1/1)" srcset="${url(portrait.poster)}" width="${portrait.width}" height="${portrait.height}" />` : ""}
            <img class="render-poster" src="${url(small.poster)}" srcset="${url(small.poster)} ${small.width}w, ${url(large.poster)} ${large.width}w" sizes="100vw" width="${large.width}" height="${large.height}" alt="${escape(altText(slide))}" loading="lazy" decoding="async" />
            </picture>
            <video muted loop playsinline preload="none" disablepictureinpicture disableremoteplayback tabindex="-1" aria-hidden="true"></video>
          </div>
        </figure>
        <div class="slide-overlay-top">
          <p class="panel-index"><span class="panel-num">${slideNum}</span> / ${DECK_TOTAL} <span class="panel-tag">${escape(slide.chapter)}</span> <span class="panel-part">${escape(slide.name)}</span></p>
          <h2 id="${slide.id}-title" class="corner-title" data-content-key="${escape(slide.id)}.title">${escape(slide.headline)}</h2>
        </div>
        <div class="panel corner-copy slide-overlay-bottom">
          <p class="panel-summary" data-content-key="${escape(slide.id)}.summary">${escape(slide.story)}</p>
          <div class="spec-chips" aria-label="Subsystem components">${partChips}</div>
          <div class="slide-collab">
            <span class="slide-collab-db">DB // ${escape(slide.database)}</span>
            <a class="slide-collab-link" href="#join" data-join-topic="${escape(topic)}">${escape(slide.collaborate)} <span aria-hidden="true">→</span></a>
          </div>
        </div>
      </section>`;
    })
    .join("");
}

/** Markers in index.html replaced at build time. */
export function renderHomepage(html: string, base = "/") {
  return html
    .replace("<!-- hero-toggle -->", () => "")
    .replace("<!-- component-index -->", () => renderComponentIndex())
    .replace("<!-- component-screens -->", () => renderComponentScreens(base))
    .replace("<!-- component-links -->", () => renderComponentIndex("../"));
}
