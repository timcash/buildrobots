// Benchmark-only strategies for the homepage videos. The harness serves this module in place of
// /src/home.ts on the real homepage; the site itself ships only "near" (src/home.ts).
import { startHome } from "../../src/home-page.ts";

const strategy = new URLSearchParams(location.search).get("strategy") ?? "near";
document.documentElement.dataset.strategy = strategy;

if (strategy === "near") {
  // Exactly what src/home.ts does.
  startHome();
} else if (strategy === "active") {
  // Active-clip-only playback: attach on activation, detach (pause, remove src, load()) on deactivation.
  startHome({ media: { loadOn: "active", maxLoaded: 1, unloadInactive: true } });
} else if (strategy === "eager") {
  // Baseline only: every video downloads and plays from the start, as a naive page would.
  startHome({ media: false });
  const portrait = matchMedia("(max-aspect-ratio: 1/1)").matches;
  for (const figure of document.querySelectorAll<HTMLElement>(".landing-main [data-slide-media]")) {
    const video = figure.querySelector("video")!;
    video.muted = true;
    video.preload = "auto";
    video.autoplay = true;
    video.src = portrait && figure.dataset.portrait ? figure.dataset.portrait : figure.dataset.landscape ?? (innerWidth >= 900 ? figure.dataset.large! : figure.dataset.small!);
    video.addEventListener("loadeddata", () => (figure.dataset.ready = "true"));
    void video.play().catch(() => {});
  }
} else throw new Error(`Unknown strategy ${strategy}`);
