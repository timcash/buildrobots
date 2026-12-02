// Loads, plays, pauses and unloads the homepage videos, each in its own section of the page.
// planMedia is pure so the policy can be unit tested; setupSlideMedia applies it to the DOM.

export type Choice = "play" | "pause" | null;

export interface SlideMediaState {
  /**
   * How much of the media box is on screen, 0..1: its visible height over the smaller of its own
   * height and the viewport's, so a box taller than the screen can still count as fully in view.
   */
  ratio: number;
  /** Inside the preload margin around the viewport. */
  near: boolean;
  /** Distance from the frame's centre to the reading line (35% down the viewport), in pixels. */
  distance: number;
  loaded: boolean;
  /** Last time the slide was active; the least recent loaded slide is unloaded first. */
  lastActive: number;
  /** Explicit visitor choice from the play/pause button. */
  choice: Choice;
  failed: boolean;
}

export interface MediaPolicy {
  /** Start videos without a click: false for reduced motion, data saving, or a blocked autoplay. */
  autoplay: boolean;
  hidden: boolean;
  /** Most sources kept attached at once; the rest are unloaded. */
  maxLoaded: number;
  /** "near" preloads slides inside the margin; "active" loads only the active slide. */
  loadOn: "near" | "active";
  /** Detach a source as soon as its slide stops being active. */
  unloadInactive: boolean;
  /** Opt-in: also detach an inactive source once its slide is outside the preload margin. Off by default. */
  unloadFar?: boolean;
  /** Smallest visible fraction for a slide to become active. */
  minActiveRatio: number;
  /** The active slide stays active down to this fraction, unless another slide is more in view. */
  keepRatio: number;
  /** The slide active in the previous pass, or -1. */
  current?: number;
  /** The slide the visitor last pressed play on wins while any of it is visible. */
  hint: number;
  /**
   * The active slide only just became active (a fast scroll may carry on past it): attach nothing new,
   * but keep playing a source that is already attached.
   */
  settling?: boolean;
}

export interface MediaPlan {
  active: number;
  load: number[];
  unload: number[];
  play: number;
}

/** The buffer chosen by the strategy comparison in test/bench/README.md. */
export const NEAR_BUFFER: Pick<MediaPolicy, "maxLoaded" | "loadOn" | "unloadInactive" | "minActiveRatio" | "keepRatio"> = {
  maxLoaded: 3,
  loadOn: "near",
  unloadInactive: false,
  minActiveRatio: 0.5,
  keepRatio: 0.25,
};

const wantsPlayback = (slide: SlideMediaState, policy: MediaPolicy) =>
  !slide.failed && (slide.choice === "play" || (slide.choice === null && policy.autoplay));

export function planMedia(slides: SlideMediaState[], policy: MediaPolicy): MediaPlan {
  let active = -1;
  const hinted = slides[policy.hint];
  // Two pictures equally in view (short renders can both be whole on a tall screen): the current clip
  // keeps playing unless the visitor paused it; otherwise the one nearer the reading line wins.
  const holds = (index: number) => index === policy.current && wantsPlayback(slides[index], policy);
  if (hinted && hinted.ratio > 0.2) active = policy.hint;
  else
    slides.forEach((slide, index) => {
      // The current clip keeps playing while a quarter of it is in view; a new one needs half.
      if (slide.ratio < (index === policy.current ? policy.keepRatio : policy.minActiveRatio) || slide.ratio === 0) return;
      const best = slides[active];
      const tie = best && Math.abs(slide.ratio - best.ratio) <= 0.02;
      if (!best || (!tie && slide.ratio > best.ratio) || (tie && !holds(active) && (holds(index) || slide.distance < best.distance))) active = index;
    });

  const unload: number[] = [];
  const kept = new Set<number>();
  slides.forEach((slide, index) => {
    if (!slide.loaded) return;
    if (slide.failed || (index !== active && (policy.unloadInactive || (policy.unloadFar && !slide.near)))) unload.push(index);
    else kept.add(index);
  });
  const load: number[] = [];
  // Least recently active first; prefetched slides that were never viewed go before any viewed one.
  const victims = () => [...kept].filter((index) => index !== active).sort((a, b) => slides[a].lastActive - slides[b].lastActive);
  const add = (index: number, evict: (victim: number) => boolean) => {
    if (kept.has(index) || !wantsPlayback(slides[index], policy)) return;
    if (kept.size >= policy.maxLoaded) {
      const victim = victims().find(evict);
      if (victim === undefined) return;
      kept.delete(victim);
      unload.push(victim);
    }
    kept.add(index);
    load.push(index);
  };
  // Nothing new is requested from a hidden page.
  if (!policy.hidden && !policy.settling) {
    // The active slide may displace any other source.
    if (active >= 0) add(active, () => true);
    // Prefetch never displaces a nearby or recently viewed source, so quick back-and-forth scrolling
    // does not reload anything that is still in the buffer.
    if (policy.loadOn === "near")
      slides
        .map((slide, index) => ({ slide, index }))
        .filter(({ slide, index }) => slide.near && index !== active)
        .sort((a, b) => a.slide.distance - b.slide.distance)
        .forEach(({ index }) => add(index, (victim) => !slides[victim].near && slides[victim].lastActive === 0));
  }

  const play = !policy.hidden && active >= 0 && kept.has(active) && wantsPlayback(slides[active], policy) ? active : -1;
  return { active, load, unload, play };
}

export interface SlideMediaOptions extends Partial<Omit<MediaPolicy, "autoplay" | "hidden" | "hint" | "current">> {
  /** IntersectionObserver rootMargin for preloading. */
  nearMargin?: string;
  /** Called when the active slide changes, with -1 when no clip is in view. */
  onActive?: (index: number) => void;
  /**
   * How long a slide must stay active before a new source is attached for it. A fast scroll carries
   * every render through the screen; without this each would start (and abort) a download.
   */
  settleMs?: number;
  /**
   * Opt-in, off by default: attach nothing new (prefetch included) until the page has stopped scrolling
   * for settleMs, so a fast scroll past many videos requests none of them. A press is never delayed.
   */
  settleScroll?: boolean;
  /**
   * Opt-in page-level preference (for example a remembered page-wide pause): automatic playback also
   * needs this to return true. Re-read on every refresh(). Defaults to always true.
   */
  autoplayAllowed?: () => boolean;
}

/** The teardown function, plus refresh() to re-apply preferences synchronously (safe inside a click). */
export type SlideMediaController = (() => void) & {
  /** Re-read autoplayAllowed, forget the last pressed clip, optionally forget every per-clip play/pause choice, then reconcile now. Ignored after teardown. */
  refresh(clearChoices?: boolean): void;
};

type Connection = EventTarget & { saveData?: boolean };

const setAttribute = (element: Element, name: string, value: string) => {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
};

/**
 * Wire every `[data-slide-media]` box under root. Returns a teardown function.
 *
 * Each box (poster and video) is observed itself, so the clip that plays is the one whose picture is
 * actually on screen, not one whose section text happens to be. Its play/pause button is the
 * `[data-media-toggle]` inside the box, or else the first in its section. A box with `data-portrait` and `data-landscape` sources follows
 * the screen orientation; otherwise `data-small`/`data-large` are chosen by the size the video is shown at.
 */
export function setupSlideMedia(root: ParentNode, options: SlideMediaOptions = {}): SlideMediaController {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const data = matchMedia("(prefers-reduced-data: reduce)");
  const portrait = matchMedia("(max-aspect-ratio: 1/1)");
  const connection = (navigator as Navigator & { connection?: Connection }).connection;
  const figures = [...root.querySelectorAll<HTMLElement>("[data-slide-media]")];
  const videos = figures.map((figure) => figure.querySelector("video")!);
  // A button inside the box is its own (several videos may share a section, as on /utah/); otherwise
  // the first in its section (the homepage's single video per section).
  const buttons = figures.map((figure) =>
    figure.querySelector<HTMLButtonElement>("[data-media-toggle]") ?? (figure.closest("section") ?? figure).querySelector<HTMLButtonElement>("[data-media-toggle]"));
  const indexOf = new Map<Element, number>(figures.map((figure, index) => [figure, index]));
  const states: SlideMediaState[] = figures.map(() => ({ ratio: 0, near: false, distance: Infinity, loaded: false, lastActive: 0, choice: null, failed: false }));
  let autoplayBlocked = false;
  const { settleMs = 180, settleScroll = false, autoplayAllowed = () => true, nearMargin, onActive, ...overrides } = options;
  const autoplay = () => !autoplayBlocked && !motion.matches && !data.matches && !connection?.saveData && autoplayAllowed();
  const policy: MediaPolicy = { ...NEAR_BUFFER, ...overrides, autoplay: autoplay(), hidden: document.hidden, hint: -1, current: -1 };
  let active = -1;
  let scheduled = false;
  // The slide that is active now and since when, so a source is attached only once it has settled.
  let candidate = -1;
  let candidateSince = 0;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastScroll = -Infinity;
  // Teardown aborts every listener and turns queued or in-flight work into no-ops.
  let disposed = false;
  const cleanup = new AbortController();
  const listen = { signal: cleanup.signal };

  const label = (index: number) => {
    const state = states[index];
    const name = figures[index].dataset.name;
    const playing = state.loaded && !videos[index].paused;
    return { playing, label: state.failed ? `Retry ${name} video` : playing ? `Pause ${name} video` : `Play ${name} video` };
  };

  function render(index: number) {
    const state = states[index];
    const { playing, label: text } = label(index);
    setAttribute(figures[index], "data-media", state.failed ? "error" : playing ? "playing" : state.loaded ? "loaded" : "idle");
    const button = buttons[index];
    if (button) {
      setAttribute(button, "data-paused", String(!playing));
      setAttribute(button, "aria-label", text);
    }
  }

  function chooseSource(index: number) {
    const figure = figures[index];
    if (figure.dataset.portrait && portrait.matches) return figure.dataset.portrait;
    if (figure.dataset.landscape) return figure.dataset.landscape;
    // Use the displayed width of the source, including the cropped portion of a cover image.
    // The smaller rendition is sufficient for a small contained picture.
    const video = videos[index];
    const ratio = Number(figure.dataset.ar) || 0;
    const fit = getComputedStyle(video).objectFit === "cover" ? Math.max : Math.min;
    const shown = ratio ? fit(video.clientWidth, video.clientHeight * ratio) : figure.clientWidth;
    return shown >= 560 ? figure.dataset.large! : figure.dataset.small!;
  }

  function attach(index: number, preload: "auto" | "metadata") {
    const video = videos[index];
    video.preload = preload;
    video.src = chooseSource(index);
    states[index].loaded = true;
  }

  function detach(index: number) {
    const video = videos[index];
    video.pause();
    // Releasing the source frees the decoder and buffered data; the poster stays underneath.
    video.removeAttribute("src");
    video.load();
    states[index].loaded = false;
    delete figures[index].dataset.ready;
  }

  // The observers only say which boxes are near or crossing a threshold; the exact visible share of each
  // nearby box is read here, at most a few rectangles per pass.
  function measure() {
    const height = innerHeight;
    // An observer entry may have been queued before an anchor jump or resize.
    // Recheck its preload range against the current rectangle before fetching.
    // Like IntersectionObserver, vertical % margins resolve against root width.
    const width = document.documentElement?.clientWidth ?? figures[0]?.clientWidth ?? 0;
    const margins = (nearMargin ?? "100% 0px").trim().split(/\s+/);
    const pixels = (value: string) => parseFloat(value) * (value.endsWith("%") ? width / 100 : 1);
    const above = pixels(margins[0]), below = pixels(margins[2] ?? margins[0]);
    figures.forEach((figure, index) => {
      const state = states[index];
      const deckSection = typeof figure.closest === "function" ? figure.closest<HTMLElement>("section") : null;
      if (deckSection?.dataset?.slideActive !== undefined) {
        const isActive = deckSection.dataset.slideActive === "true";
        const isNear = isActive || deckSection.dataset.slideNear === "true";
        state.near = isNear;
        state.ratio = isActive ? 1 : 0;
        state.distance = isActive ? 0 : isNear ? 400 : Infinity;
        return;
      }
      if (!state.near && state.ratio === 0) return void (state.distance = Infinity);
      const box = figure.getBoundingClientRect();
      state.near = box.top + box.height > -above && box.top < height + below;
      const shown = Math.min(box.top + box.height, height) - Math.max(box.top, 0);
      state.ratio = box.height > 0 && shown > 0 ? Math.min(1, shown / Math.min(box.height, height)) : 0;
      state.distance = Math.abs(box.top + box.height / 2 - height * 0.35);
    });
  }

  function reconcile(immediate = false) {
    scheduled = false;
    if (disposed) return;
    measure();
    policy.current = active;
    let plan = planMedia(states, { ...policy, settling: false });
    const now = performance.now();
    if (plan.active !== candidate) {
      candidate = plan.active;
      candidateSince = now;
    }
    // A slide that has only just become active, and has no source yet, waits until it has settled.
    // A visitor's press (the hint) never waits: play() must run inside the click.
    const waiting = settleMs - (now - candidateSince);
    const scrolling = settleScroll ? settleMs - (now - lastScroll) : 0;
    if (!immediate && waiting > 0 && plan.active >= 0 && plan.active !== policy.hint && plan.load.includes(plan.active)) {
      plan = planMedia(states, { ...policy, settling: true });
      clearTimeout(settleTimer);
      settleTimer = setTimeout(schedule, waiting);
    } else if (!immediate && scrolling > 0 && plan.load.length && !plan.load.includes(policy.hint)) {
      plan = planMedia(states, { ...policy, settling: true });
      clearTimeout(settleTimer);
      settleTimer = setTimeout(schedule, scrolling);
    }
    if (plan.active !== active) {
      active = plan.active;
      if (active >= 0) states[active].lastActive = performance.now();
      onActive?.(active);
    }
    if (policy.hint >= 0 && plan.active !== policy.hint) policy.hint = -1;
    for (const index of plan.unload) detach(index);
    for (const index of plan.load) attach(index, index === plan.active ? "auto" : "metadata");
    videos.forEach((video, index) => {
      if (index === plan.play) {
        video.preload = "auto";
        if (video.paused)
          void video.play().catch((error: DOMException) => {
            if (disposed) return;
            // A blocked autoplay leaves the poster and a working play button; other errors arrive as "error" events.
            if (error.name === "NotAllowedError" && states[index].choice !== "play") {
              autoplayBlocked = true;
              policy.autoplay = false;
            }
            render(index);
          });
      } else if (!video.paused) video.pause();
      render(index);
    });
  }

  function schedule() {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(reconcile);
  }

  const near = new IntersectionObserver(
    (entries) => {
      if (disposed) return;
      for (const entry of entries) states[indexOf.get(entry.target)!].near = entry.isIntersecting;
      schedule();
    },
    { rootMargin: nearMargin ?? "100% 0px" },
  );
  // A box leaving the screen reports 0 at once, so its clip pauses in the same frame.
  const visible = new IntersectionObserver(
    (entries) => {
      if (disposed) return;
      for (const entry of entries) states[indexOf.get(entry.target)!].ratio = entry.isIntersecting ? Math.max(entry.intersectionRatio, 0.001) : 0;
      schedule();
    },
    { threshold: [0, 0.05, 0.15, 0.25, 0.35, 0.5, 0.65, 0.8, 0.95, 1] },
  );

  function press(index: number) {
    const state = states[index];
    if (state.failed) {
      state.failed = false;
      state.choice = "play";
    } else state.choice = state.loaded && !videos[index].paused ? "pause" : "play";
    if (state.choice === "play") policy.hint = index;
    // A paused clip no longer claims the screen from another render in view.
    else if (policy.hint === index) policy.hint = -1;
    // Reconcile inside the click so play() keeps the visitor's activation where autoplay is blocked.
    reconcile();
  }

  figures.forEach((figure, index) => {
    const video = videos[index];
    near.observe(figure);
    visible.observe(figure);
    video.muted = true;
    video.addEventListener("loadeddata", () => (figure.dataset.ready = "true"), listen);
    video.addEventListener("playing", () => render(index), listen);
    video.addEventListener("pause", () => render(index), listen);
    video.addEventListener("error", () => {
      // Errors after a detach are expected and ignored.
      if (!video.getAttribute("src")) return;
      states[index].failed = true;
      schedule();
    }, listen);
    buttons[index]?.addEventListener("click", () => press(index), listen);
    render(index);
  });

  const onVisibility = () => {
    policy.hidden = document.hidden;
    // Pause synchronously; a hidden tab may not run later callbacks promptly.
    reconcile();
  };
  const onPageHide = () => {
    policy.hidden = true;
    reconcile();
  };
  const onPageShow = () => onVisibility();
  const onPreference = () => {
    policy.autoplay = autoplay();
    schedule();
  };
  // Re-evaluate every loaded source after rotation or resize. A component can
  // switch between portrait and either desktop size; unloaded clips stay lazy.
  const onOrientation = () => {
    figures.forEach((figure, index) => {
      if (!states[index].loaded) return;
      const next = chooseSource(index);
      if (videos[index].getAttribute("src") === next) return;
      if (!states[index].near && states[index].ratio === 0) {
        detach(index);
        return;
      }
      videos[index].pause();
      delete figure.dataset.ready;
      attach(index, index === active ? "auto" : "metadata");
    });
    schedule();
  };
  if (settleScroll) addEventListener("scroll", () => (lastScroll = performance.now()), { passive: true, signal: cleanup.signal });
  document.addEventListener("visibilitychange", onVisibility, listen);
  portrait.addEventListener("change", onOrientation, listen);
  // Resizing moves boxes without always crossing an observer threshold.
  addEventListener("resize", onOrientation, listen);
  addEventListener("pagehide", onPageHide, listen);
  addEventListener("pageshow", onPageShow, listen);
  motion.addEventListener("change", onPreference, listen);
  data.addEventListener("change", onPreference, listen);
  connection?.addEventListener?.("change", onPreference, listen);

  const teardown = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(settleTimer);
    near.disconnect();
    visible.disconnect();
    cleanup.abort();
    videos.forEach((_, index) => states[index].loaded && detach(index));
  };
  return Object.assign(teardown, {
    refresh(clearChoices = false) {
      if (disposed) return;
      if (clearChoices) for (const state of states) state.choice = null;
      policy.autoplay = autoplay();
      policy.hint = -1;
      // An explicit page-level resume must keep the click's activation even for a newly visible source.
      // This only skips the loading delay; visibility, per-clip choices and autoplay preferences still apply.
      clearTimeout(settleTimer);
      reconcile(true);
    },
  });
}
