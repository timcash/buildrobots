import "./document.ts";
import "./home.css";
import { asset } from "./paths.ts";
import { setupJoinForm } from "./join-form.ts";
import { setupSiteEditor } from "./site-editor.ts";
import { setupSiteMenu } from "./site-menu.ts";
import { setupSlideshow } from "./slideshow.ts";
import { setupSlideMedia, type SlideMediaOptions } from "./slide-media.ts";
import { stops } from "./tour.ts";

// Old tour bookmarks (/#china, /#site/...) open the tour; homepage anchors never collide with them.
export function openTourBookmark() {
  if (stops.some((stop) => location.hash === `#${stop.id}`) || location.hash.startsWith("#site/") || new URLSearchParams(location.search).has("video")) {
    location.replace(`${asset("tour/")}${location.search}${location.hash}`);
    return true;
  }
  return false;
}

export interface HomeOptions {
  /** Media controller options; `false` leaves the video unattached (benchmark baselines only). */
  media?: SlideMediaOptions | false;
}

/** Attach and continuously loop the single composite background video behind all slides. */
function setupBackgroundReel(): () => void {
  const frame = document.querySelector<HTMLElement>("[data-bg-reel-frame]");
  const video = frame?.querySelector<HTMLVideoElement>("video");
  if (!frame || !video) return () => {};

  const portrait = matchMedia("(max-aspect-ratio: 3/4)");
  const square = matchMedia("(max-aspect-ratio: 4/3)");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const reducedData = matchMedia("(prefers-reduced-data: reduce)");
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;

  let currentSrc = "";
  const syncSource = () => {
    if (reducedMotion.matches || reducedData.matches || connection?.saveData) {
      video.pause();
      return;
    }
    const raw = portrait.matches
      ? frame.dataset.portrait
      : square.matches
        ? frame.dataset.square || frame.dataset.landscape
        : frame.dataset.landscape;
    if (!raw) return;
    const resolved = asset(raw);
    if (currentSrc !== resolved) {
      currentSrc = resolved;
      delete frame.dataset.ready;
      video.src = resolved;
      video.load();
    }
    void video.play().catch(() => {
      // Autoplay blocked: static poster remains cleanly visible.
    });
  };

  const onReady = () => {
    frame.dataset.ready = "true";
  };
  const onVisibility = () => {
    if (document.hidden) video.pause();
    else syncSource();
  };

  video.addEventListener("loadeddata", onReady);
  video.addEventListener("playing", onReady);
  portrait.addEventListener("change", syncSource);
  square.addEventListener("change", syncSource);
  reducedMotion.addEventListener("change", syncSource);
  document.addEventListener("visibilitychange", onVisibility);

  syncSource();

  return () => {
    video.removeEventListener("loadeddata", onReady);
    video.removeEventListener("playing", onReady);
    portrait.removeEventListener("change", syncSource);
    square.removeEventListener("change", syncSource);
    reducedMotion.removeEventListener("change", syncSource);
    document.removeEventListener("visibilitychange", onVisibility);
    video.pause();
  };
}

/** Wire the minimal white/greyscale deck with auto-advancing slides and a single looping background video. */
export function startHome(options: HomeOptions = {}) {
  window.addEventListener("hashchange", openTourBookmark);
  if (openTourBookmark()) return null;

  setupJoinForm();
  setupSiteEditor();

  let slideshow: ReturnType<typeof setupSlideshow> | undefined;
  slideshow = setupSlideshow(document, {
    autoAdvanceMs: 7000,
    loop: true,
    onChange: (_index, section) => {
      document.body.dataset.activeSlide = section.id;
      if (section.id !== "join") {
        slideshow?.resumeAuto();
      }
    },
  });

  setupSiteMenu((slideId) => {
    if (slideId === "join") slideshow?.pauseAuto();
    slideshow?.goToId(slideId);
  });

  // Pause auto-advance while the visitor interacts with the join form.
  const joinForm = document.getElementById("join-form");
  joinForm?.addEventListener("focusin", () => slideshow?.pauseAuto());
  joinForm?.addEventListener("pointerdown", () => slideshow?.pauseAuto());

  // Join links jump straight to the #join slide, pause auto-advance, and focus the relevant field.
  const buildingField = document.getElementById("join-building") as HTMLTextAreaElement | null;
  const emailField = document.getElementById("join-email") as HTMLInputElement | null;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="#join"]'))
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const topic = link.dataset.joinTopic?.trim();
      if (topic && buildingField) {
        buildingField.placeholder = `Collaborating on ${topic}…`;
      }
      slideshow?.pauseAuto();
      slideshow?.goToId("join");
      window.setTimeout(() => {
        if (topic && buildingField) {
          buildingField.focus({ preventScroll: true });
        } else {
          emailField?.focus({ preventScroll: true });
        }
      }, 120);
    });

  if (options.media === false) return null;
  const stopReel = setupBackgroundReel();
  const hasSlideMedia = Boolean(document.querySelector(".landing-main [data-slide-media]"));
  const mediaCtrl = hasSlideMedia ? setupSlideMedia(document.querySelector(".landing-main")!, options.media) : null;
  return () => {
    slideshow?.();
    stopReel();
    mediaCtrl?.();
  };
}
