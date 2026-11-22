import "./document.ts";
import "./home.css";
import { asset } from "./paths.ts";
import { setupJoinForm } from "./join-form.ts";
import { setupSiteEditor } from "./site-editor.ts";
import { setupSiteMenu } from "./site-menu.ts";
import { setupSlideMedia, type SlideMediaOptions } from "./slide-media.ts";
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

/** Wire the single-page homepage. Returns the media teardown, or null when it forwarded to the tour. */
export function startHome(options: HomeOptions = {}) {
  window.addEventListener("hashchange", openTourBookmark);
  if (openTourBookmark()) return null;
  setupJoinForm();
  setupSiteMenu();
  setupSiteEditor();
  const globeHost = document.querySelector<HTMLElement>("[data-h3-globe]");
  if (globeHost) {
    let mounted = false;
    const mount = () => {
      if (mounted) return;
      mounted = true;
      void import("./h3-globe.ts").then(({ mountH3Globe }) => {
        mountH3Globe(globeHost);
      });
    };
    if (typeof IntersectionObserver === "function") {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            mount();
          }
        },
        { rootMargin: "350px 0px" },
      );
      observer.observe(globeHost);
    } else {
      mount();
    }
  }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const figures = [...document.querySelectorAll<HTMLElement>(".landing-main [data-slide-media]")];
  for (const figure of figures)
    for (const key of ["small", "large", "portrait", "landscape"] as const) if (figure.dataset[key]) figure.dataset[key] = asset(figure.dataset[key]!);

  // Join links scroll to the form and focus the email field; without
  // JavaScript they are plain #join anchors.
  const join = document.getElementById("join")!;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('.landing-main a[href="#join"]'))
    link.addEventListener("click", (event) => {
      event.preventDefault();
      join.scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "start" });
      (document.getElementById("join-email") as HTMLInputElement).focus({ preventScroll: true });
    });

  if (options.media === false) return null;
  return setupSlideMedia(document.querySelector(".landing-main")!, options.media);
}
