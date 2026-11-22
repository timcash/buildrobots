import "./style.css";
import { asset } from "./paths.ts";
import { createScene } from "./scene.ts";
import { createComparisonChart } from "./comparison-chart.ts";
import { stops, defaultStopIndex, indexForHash, routeForHash, type Stop, type Site } from "./tour.ts";

const $ = (id: string) => document.getElementById(id)!;
const host = $("scene");
const comparison = createComparisonChart($("comparison-panel"));
const story = document.querySelector<HTMLElement>(".story")!;
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--comparison-top", `${story.getBoundingClientRect().bottom + 24}px`);
}).observe(story);
$("join-trade-group").setAttribute("href", asset("#join"));
let index = indexForHash(location.hash);
let timer: ReturnType<typeof setInterval> | undefined;
let playbackEnabled = false;
let scene: ReturnType<typeof createScene> | undefined;
function reportError(message: string) {
  $("scene-status").textContent = message;
  $("subtitle").textContent = message;
}
try {
  scene = createScene(host, reportError, (site) => openSite(site));
} catch {
  reportError("The 3D view needs a browser with WebGL enabled.");
}
if (new URLSearchParams(location.search).has("video")) {
  document.body.classList.add("video-mode");
  Object.assign(window, { __buildrobotsWeldVideo: { seek: (timeS: number) => scene?.setVideoTime(timeS) } });
}
function clearPlayTimer() {
  if (timer) clearInterval(timer);
  timer = undefined;
}
function updatePlayback() {
  $("playback").textContent = playbackEnabled ? "Pause tour" : "Play tour";
  document.querySelector(".story")!.setAttribute("aria-live", playbackEnabled ? "off" : "polite");
}
function stopPlay() {
  playbackEnabled = false;
  clearPlayTimer();
  updatePlayback();
}
function startPlay() {
  playbackEnabled = true;
  clearPlayTimer();
  updatePlayback();
  if (scene && !document.hidden)
    timer = setInterval(() => jump(index + 1, true), 9000);
}
function togglePlay() {
  if (playbackEnabled) stopPlay();
  else startPlay();
}
function jump(next: number, playing = false) {
  if (!playing) stopPlay();
  index = (next + stops.length) % stops.length;
  if (playing) history.replaceState(null, "", `#${stops[index].id}`);
  else history.pushState(null, "", `#${stops[index].id}`);
  render(stops[index]);
}
function openSite(site: Site) {
  stopPlay();
  history.pushState(null, "", `#site/${site.id}`);
  fromHash();
}
function render(stop: Stop, site?: Site) {
  $("title").textContent = stop.title;
  $("subtitle").textContent = $("scene-status").textContent || stop.subtitle;
  document.title = `${stop.title} — Build Robots`;
  comparison.show(stop.id);
  void scene?.show(stop, site);
}
$("previous").addEventListener("click", () => jump(index - 1));
$("next").addEventListener("click", () => jump(index + 1));
$("playback").addEventListener("click", togglePlay);
document.addEventListener("keydown", (event) => {
  if ((event.target as HTMLElement).closest("button, a, input, textarea, summary"))
    return;
  if (["ArrowRight", "ArrowDown", "PageDown"].includes(event.key)) {
    event.preventDefault();
    jump(index + 1);
  }
  if (["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key)) {
    event.preventDefault();
    jump(index - 1);
  }
  if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    jump(event.key === "Home" ? defaultStopIndex : stops.length - 1);
  }
  if (event.code === "Space") {
    event.preventDefault();
    togglePlay();
  }
});
let wheelAt = -Infinity;
let wheel = 0;
host.addEventListener("wheel", (event) => {
  event.preventDefault();
  if (performance.now() - wheelAt < 900) return;
  wheel += event.deltaY;
  if (Math.abs(wheel) < 45) return;
  jump(index + Math.sign(wheel));
  wheel = 0;
  wheelAt = performance.now();
}, { passive: false });
host.addEventListener("pointerdown", stopPlay);
const touches = new Map<number, { x: number; y: number }>();
let pinchDistance = 0;
let pinched = false;
function touchDistance() {
  const [a, b] = [...touches.values()];
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
}
host.addEventListener("pointerdown", (event) => {
  if (event.pointerType !== "touch") return;
  touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (touches.size === 2) pinchDistance = touchDistance();
});
host.addEventListener("pointermove", (event) => {
  if (!touches.has(event.pointerId)) return;
  touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (touches.size !== 2 || !pinchDistance || pinched) return;
  const ratio = touchDistance() / pinchDistance;
  if (ratio > 1.18 || ratio < 0.82) {
    pinched = true;
    jump(index + (ratio > 1 ? 1 : -1));
  }
});
function releaseTouch(event: PointerEvent) {
  touches.delete(event.pointerId);
  if (touches.size < 2) {
    pinchDistance = 0;
    pinched = false;
  }
}
host.addEventListener("pointerup", releaseTouch);
host.addEventListener("pointercancel", releaseTouch);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearPlayTimer();
  else if (playbackEnabled) startPlay();
});
function fromHash() {
  stopPlay();
  const route = routeForHash(location.hash);
  index = route.index;
  render(route.stop, route.site);
}
window.addEventListener("popstate", fromHash);
window.addEventListener("hashchange", fromHash);
fromHash();
if (!document.body.classList.contains("video-mode")) startPlay();
