import "./document.ts";
import "./home.css";
import { asset } from "./paths.ts";
import { setupJoinForm } from "./join-form.ts";
import { setupSiteEditor } from "./site-editor.ts";
import { setupSiteMenu } from "./site-menu.ts";
import { setupSlideshow } from "./slideshow.ts";
import { setupSlideMedia, type SlideMediaController, type SlideMediaOptions } from "./slide-media.ts";
import { stops } from "./tour.ts";

// Old tour bookmarks (/#china, /#site/...) open the tour; component anchors never collide with them.
export function openTourBookmark() {
  if (stops.some((stop) => location.hash === `#${stop.id}`) || location.hash.startsWith("#site/") || new URLSearchParams(location.search).has("video")) {
    location.replace(`${asset("tour/")}${location.search}${location.hash}`);
    return true;
  }
  return false;
}

export interface HomeOptions {
  /** Media controller options; `false` leaves the videos to the caller (the benchmark's baselines only). */
  media?: SlideMediaOptions | false;
}

/** Wire the sci-fi robotics marketing deck. Returns the media teardown, or null when it forwarded to the tour. */
export function startHome(options: HomeOptions = {}) {
  window.addEventListener("hashchange", openTourBookmark);
  if (openTourBookmark()) return null;

  const figures = [...document.querySelectorAll<HTMLElement>(".landing-main [data-slide-media]")];
  for (const figure of figures)
    for (const key of ["small", "large", "portrait", "landscape"] as const) if (figure.dataset[key]) figure.dataset[key] = asset(figure.dataset[key]!);

  setupJoinForm();
  setupSiteMenu();
  setupSiteEditor();

  const globeHost = document.querySelector<HTMLElement>("[data-h3-globe]");
  let globeMounted = false;
  const mountGlobeOnce = () => {
    if (!globeHost || globeMounted) return;
    globeMounted = true;
    void import("./h3-globe.ts").then(({ mountH3Globe }) => {
      mountH3Globe(globeHost);
    });
  };

  let mediaController: SlideMediaController | null = null;

  const slideshow = setupSlideshow(document, {
    onChange: (_index, section) => {
      // Refresh slide media immediately so the active optical bay starts playing right away.
      mediaController?.refresh(false);
      // Pre-mount the 3D H3 globe as soon as the visitor approaches or lands on #join.
      if (section.id === "join" || section.id === "membership") {
        mountGlobeOnce();
      }
    },
  });

  if (options.media !== false) {
    mediaController = setupSlideMedia(document.querySelector(".landing-main")!, {
      settleMs: 60,
      ...options.media,
    });
    // Kick off initial active slide playback immediately.
    mediaController.refresh(false);
  }

  // Fallback observer if JS deck is ever inactive.
  if (globeHost && !globeMounted && typeof IntersectionObserver === "function") {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          mountGlobeOnce();
        }
      },
      { rootMargin: "350px 0px" },
    );
    observer.observe(globeHost);
  }

  // Join links jump straight to the #join deck slide and focus the building or email field.
  const buildingField = document.getElementById("join-building") as HTMLTextAreaElement | null;
  const emailField = document.getElementById("join-email") as HTMLInputElement | null;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="#join"]'))
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const topic = link.dataset.joinTopic?.trim();
      if (topic && buildingField) {
        buildingField.placeholder = `Collaborating on ${topic}…`;
      }
      slideshow.goToId("join");
      mountGlobeOnce();
      window.setTimeout(() => {
        if (topic && buildingField) {
          buildingField.focus({ preventScroll: true });
        } else {
          emailField?.focus({ preventScroll: true });
        }
      }, 120);
    });

  return mediaController;
}
