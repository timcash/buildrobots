/**
 * Full-viewport sci-fi robotics deck controller.
 *
 * Replaces vertical scroll-snap with a deterministic slide state machine:
 * - GPU-accelerated deck transitions (prev / active / next) with zero scroll-snap fights
 * - Debounced wheel/trackpad gesture handling (strictly 1 slide per gesture, respects inner scroll areas)
 * - 14-segment interactive top telemetry rail + bottom-right slide nav + slide index drawer
 * - Keyboard (Arrows / Page / Space / Home / End), touch swipe, and deep-link hash navigation
 */

export interface SlideRect {
  top: number;
  height: number;
}

export interface SlideshowOptions {
  onChange?: (index: number, section: HTMLElement) => void;
  /** Automatic slide advance interval in milliseconds (0 disables auto-advance). */
  autoAdvanceMs?: number;
  /** Wrap around from the last slide back to the first (and vice versa). */
  loop?: boolean;
}

export type SlideshowHandle = (() => void) & {
  goTo: (index: number) => void;
  goToId: (id: string) => boolean;
  pauseAuto: () => void;
  resumeAuto: () => void;
};

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Clamps a slide step within [0, total - 1]. */
export function nextSlideIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, current + delta));
}

/**
 * Picks the slide occupying the largest visible share of the viewport, breaking
 * ties in favor of the slide whose top is closest to the viewport top.
 */
export function resolveActiveSlideIndex(rects: SlideRect[], viewportHeight: number): number {
  if (rects.length === 0) return 0;
  const vh = Math.max(1, viewportHeight);
  let bestIndex = 0;
  let bestVisible = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < rects.length; i++) {
    const { top, height } = rects[i];
    const bottom = top + height;
    const visible = Math.max(0, Math.min(bottom, vh) - Math.max(top, 0));
    const distance = Math.abs(top);
    if (visible > bestVisible + 1 || (Math.abs(visible - bestVisible) <= 1 && distance < bestDistance)) {
      bestVisible = visible;
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true'], dialog[open]"));
}

function canInnerScroll(target: EventTarget | null, deltaY: number): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const scroller = target.closest<HTMLElement>("[data-slide-scroll], .site-menu-panel, .slide-index-panel");
  if (!scroller) return false;
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  if (maxScroll <= 2) return false;
  if (deltaY > 0) return scroller.scrollTop < maxScroll - 2;
  if (deltaY < 0) return scroller.scrollTop > 2;
  return false;
}

export function setupSlideshow(doc: Document = document, options: SlideshowOptions = {}): SlideshowHandle {
  const deck = doc.querySelector<HTMLElement>("[data-slideshow]");
  const noop = Object.assign(() => {}, { goTo: () => {}, goToId: () => false, pauseAuto: () => {}, resumeAuto: () => {} });
  if (!deck) return noop;
  const sections = [...deck.querySelectorAll<HTMLElement>(":scope > section")];
  if (sections.length === 0) return noop;

  const prevBtn = doc.querySelector<HTMLButtonElement>("[data-slide-prev]");
  const nextBtn = doc.querySelector<HTMLButtonElement>("[data-slide-next]");
  const homeLink = doc.querySelector<HTMLAnchorElement>("[data-slide-home]");
  const indexToggle = doc.querySelector<HTMLButtonElement>("[data-slide-index-toggle]");
  const indexPanel = doc.querySelector<HTMLElement>("[data-slide-index-panel]");
  const indexList = doc.querySelector<HTMLOListElement>("[data-slide-index-list]");
  const railHost = doc.querySelector<HTMLElement>("[data-slide-rail]");
  const chapterLabel = doc.querySelector<HTMLElement>("[data-slide-chapter-label]");
  const aspectLabel = doc.querySelector<HTMLElement>("[data-slide-aspect]");
  const currentLabel = doc.querySelector<HTMLElement>("[data-slide-current]");
  const totalLabel = doc.querySelector<HTMLElement>("[data-slide-total]");
  const progressFill = doc.querySelector<HTMLElement>("[data-slide-progress-fill]");

  const cleanup = new AbortController();
  const listen = { signal: cleanup.signal };

  doc.documentElement.classList.add("slide-deck-ready");
  if (totalLabel) totalLabel.textContent = pad2(sections.length);

  const indexButtons: HTMLButtonElement[] = [];
  const railButtons: HTMLButtonElement[] = [];

  if (indexList) indexList.innerHTML = "";
  if (railHost) railHost.innerHTML = "";

  sections.forEach((section, idx) => {
    const titleText =
      section.querySelector<HTMLElement>(".corner-title")?.textContent?.trim() || section.id || `Slide ${idx + 1}`;
    const chapter = section.dataset.slideChapter?.trim() || "";

    if (indexList) {
      const li = doc.createElement("li");
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "slide-index-item";
      const num = doc.createElement("span");
      num.className = "slide-index-num";
      num.textContent = pad2(idx + 1);
      const textWrap = doc.createElement("span");
      textWrap.className = "slide-index-copy";
      const titleSpan = doc.createElement("span");
      titleSpan.className = "slide-index-title";
      titleSpan.textContent = titleText;
      textWrap.append(titleSpan);
      if (chapter) {
        const tag = doc.createElement("span");
        tag.className = "slide-index-chapter";
        tag.textContent = chapter;
        textWrap.append(tag);
      }
      btn.append(num, textWrap);
      btn.addEventListener(
        "click",
        () => {
          setIndexOpen(false);
          goTo(idx);
        },
        listen,
      );
      li.append(btn);
      indexList.append(li);
      indexButtons.push(btn);
    }

    if (railHost) {
      const seg = doc.createElement("button");
      seg.type = "button";
      seg.className = "deck-rail-seg";
      seg.setAttribute("role", "tab");
      seg.setAttribute("aria-label", `Slide ${pad2(idx + 1)}: ${titleText}`);
      seg.title = `${pad2(idx + 1)} · ${titleText}`;
      seg.addEventListener("click", () => goTo(idx), listen);
      railHost.append(seg);
      railButtons.push(seg);
    }
  });

  let active = 0;
  let lastWheelStep = 0;
  let wheelAccum = 0;
  let wheelResetTimer = 0;
  let autoTimer = 0;
  let autoPaused = false;
  const autoMs = Math.max(0, options.autoAdvanceMs ?? 0);
  const loopDeck = Boolean(options.loop || autoMs > 0);
  const reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

  function canAutoAdvance(): boolean {
    if (autoMs <= 0 || autoPaused || doc.hidden) return false;
    if (reducedMotion?.matches) return false;
    if (isEditableTarget(doc.activeElement)) return false;
    if (doc.querySelector("dialog[open]")) return false;
    if (indexPanel && !indexPanel.hidden) return false;
    const menuPanel = doc.querySelector<HTMLElement>("[data-site-menu-panel]");
    if (menuPanel && !menuPanel.hidden) return false;
    return true;
  }

  function scheduleAuto() {
    clearTimeout(autoTimer);
    if (autoMs <= 0) return;
    autoTimer = window.setTimeout(() => {
      if (canAutoAdvance()) {
        applyActive((active + 1) % sections.length, true);
      }
      scheduleAuto();
    }, autoMs);
  }

  function pauseAuto() {
    autoPaused = true;
    clearTimeout(autoTimer);
  }

  function resumeAuto() {
    autoPaused = false;
    scheduleAuto();
  }

  function setIndexOpen(open: boolean) {
    if (!indexToggle || !indexPanel) return;
    indexPanel.hidden = !open;
    indexToggle.setAttribute("aria-expanded", String(open));
    indexToggle.setAttribute("aria-label", open ? "Close slide index" : "Open slide index");
    if (open) {
      const menuPanel = doc.querySelector<HTMLElement>("[data-site-menu-panel]");
      const menuToggle = doc.querySelector<HTMLButtonElement>("[data-site-menu-toggle]");
      if (menuPanel && !menuPanel.hidden) {
        menuPanel.hidden = true;
        menuToggle?.setAttribute("aria-expanded", "false");
        menuToggle?.setAttribute("aria-label", "Open menu");
      }
    }
  }

  function applyActive(next: number, notify = true) {
    active = next;
    const total = sections.length;
    const currentSection = sections[active];

    if (currentLabel) currentLabel.textContent = pad2(active + 1);
    if (prevBtn) prevBtn.disabled = !loopDeck && active <= 0;
    if (nextBtn) nextBtn.disabled = !loopDeck && active >= total - 1;
    if (progressFill) {
      progressFill.style.transform = `scaleX(${((active + 1) / total).toFixed(4)})`;
    }
    if (chapterLabel) {
      chapterLabel.textContent = currentSection?.dataset.slideChapter?.trim() || `Slide ${pad2(active + 1)}`;
    }
    if (aspectLabel) {
      aspectLabel.textContent = currentSection?.dataset.aspectLabel?.trim() || "SYSTEM BAY";
    }

    sections.forEach((section, idx) => {
      const isCurrent = idx === active;
      const isNear = Math.abs(idx - active) <= 1;
      section.dataset.slideActive = isCurrent ? "true" : "false";
      section.dataset.slideNear = isNear ? "true" : "false";
      section.dataset.slideState = isCurrent ? "active" : idx < active ? "prev" : "next";
      section.setAttribute("aria-hidden", String(!isCurrent));
      if (isCurrent) {
        const scroller = section.querySelector<HTMLElement>("[data-slide-scroll]");
        if (scroller) scroller.scrollTop = 0;
      }
    });

    indexButtons.forEach((btn, idx) => {
      if (idx === active) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
    });

    railButtons.forEach((btn, idx) => {
      btn.setAttribute("aria-selected", String(idx === active));
      btn.dataset.state = idx === active ? "active" : idx < active ? "past" : "future";
    });

    if (notify && currentSection) {
      options.onChange?.(active, currentSection);
      window.dispatchEvent(new CustomEvent("buildrobots:slidechange", { detail: { index: active, id: currentSection.id } }));
    }
    if (!autoPaused) scheduleAuto();
  }

  function goTo(targetIndex: number) {
    const total = sections.length;
    const resolved = loopDeck
      ? ((targetIndex % total) + total) % total
      : nextSlideIndex(targetIndex, 0, total);
    if (resolved === active && sections[active]?.dataset.slideActive === "true") return;
    applyActive(resolved, true);
  }

  function findIndexById(rawId: string): number {
    const id = rawId.replace(/^#/, "").trim();
    if (!id) return -1;
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].id === id) return i;
      if (sections[i].querySelector(`#${CSS.escape(id)}`)) return i;
    }
    return -1;
  }

  function goToId(id: string): boolean {
    const idx = findIndexById(id);
    if (idx < 0) return false;
    goTo(idx);
    return true;
  }

  prevBtn?.addEventListener("click", () => goTo(active - 1), listen);
  nextBtn?.addEventListener("click", () => goTo(active + 1), listen);
  homeLink?.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      goTo(0);
    },
    listen,
  );

  indexToggle?.addEventListener(
    "click",
    (event) => {
      event.stopPropagation();
      setIndexOpen(Boolean(indexPanel?.hidden));
    },
    listen,
  );

  doc.addEventListener(
    "click",
    (event) => {
      if (!indexPanel || indexPanel.hidden) return;
      const target = event.target as Node | null;
      if (target && !doc.querySelector("[data-slide-nav]")?.contains(target)) {
        setIndexOpen(false);
      }
    },
    listen,
  );

  // Debounced wheel/trackpad stepping: strictly 1 slide per gesture, respecting scrollable panels & dialogs.
  window.addEventListener(
    "wheel",
    (event) => {
      if (doc.querySelector("dialog[open]")) return;
      if (Math.abs(event.deltaY) < 4 && Math.abs(event.deltaX) < 4) return;
      const primaryDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (canInnerScroll(event.target, primaryDelta)) return;

      event.preventDefault();
      const now = performance.now();
      if (now - lastWheelStep < 420) return;

      wheelAccum += primaryDelta;
      clearTimeout(wheelResetTimer);
      wheelResetTimer = window.setTimeout(() => {
        wheelAccum = 0;
      }, 140);

      if (Math.abs(wheelAccum) >= 36) {
        const dir = wheelAccum > 0 ? 1 : -1;
        wheelAccum = 0;
        lastWheelStep = now;
        goTo(active + dir);
      }
    },
    { ...listen, passive: false },
  );

  doc.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && indexPanel && !indexPanel.hidden) {
        setIndexOpen(false);
        indexToggle?.focus();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (indexPanel && !indexPanel.hidden) return;
      const menuPanel = doc.querySelector<HTMLElement>("[data-site-menu-panel]");
      if (menuPanel && !menuPanel.hidden) return;

      if (event.key === "ArrowRight" || event.key === "ArrowDown" || event.key === "PageDown") {
        event.preventDefault();
        goTo(active + 1);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "PageUp") {
        event.preventDefault();
        goTo(active - 1);
      } else if (event.key === " " && !(event.target instanceof HTMLElement && event.target.closest("button, a"))) {
        event.preventDefault();
        goTo(active + (event.shiftKey ? -1 : 1));
      } else if (event.key === "Home") {
        event.preventDefault();
        goTo(0);
      } else if (event.key === "End") {
        event.preventDefault();
        goTo(sections.length - 1);
      }
    },
    listen,
  );

  // Horizontal touch swipe to advance or rewind slides cleanly on mobile/tablets.
  let touchStartX = 0;
  let touchStartY = 0;
  let touchTracking = false;
  deck.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length !== 1 || isEditableTarget(event.target)) {
        touchTracking = false;
        return;
      }
      touchStartX = event.touches[0].clientX;
      touchStartY = event.touches[0].clientY;
      touchTracking = true;
    },
    { ...listen, passive: true },
  );
  deck.addEventListener(
    "touchend",
    (event) => {
      if (!touchTracking || event.changedTouches.length !== 1) return;
      touchTracking = false;
      const dx = event.changedTouches[0].clientX - touchStartX;
      const dy = event.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        goTo(active + (dx < 0 ? 1 : -1));
      }
    },
    { ...listen, passive: true },
  );

  window.addEventListener(
    "hashchange",
    () => {
      if (location.hash) goToId(location.hash);
    },
    listen,
  );

  // Initial slide from URL hash (e.g. /#join) or Slide 01.
  const initialIdx = location.hash ? findIndexById(location.hash) : -1;
  applyActive(initialIdx >= 0 ? initialIdx : 0, true);
  if (autoMs > 0) {
    doc.addEventListener(
      "visibilitychange",
      () => {
        if (doc.hidden) clearTimeout(autoTimer);
        else if (!autoPaused) scheduleAuto();
      },
      listen,
    );
  }

  const teardown = () => {
    clearTimeout(autoTimer);
    clearTimeout(wheelResetTimer);
    cleanup.abort();
    doc.documentElement.classList.remove("slide-deck-ready");
  };
  return Object.assign(teardown, { goTo, goToId, pauseAuto, resumeAuto });
}
