/**
 * Homepage slideshow deck controller: tracks the active slide, updates the top
 * progress bar and bottom-right counter/index dock, and provides deterministic
 * 1-slide-at-a-time navigation via buttons, keyboard (Arrow/Page/Space/Home/End),
 * slide-index jumper, and horizontal touch swipe without CSS scroll-snap races.
 */

export interface SlideRect {
  top: number;
  height: number;
}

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

export function setupSlideshow(doc: Document = document): () => void {
  const deck = doc.querySelector<HTMLElement>("[data-slideshow]");
  if (!deck) return () => {};
  const sections = [...deck.querySelectorAll<HTMLElement>(":scope > section")];
  if (sections.length === 0) return () => {};

  const prevBtn = doc.querySelector<HTMLButtonElement>("[data-slide-prev]");
  const nextBtn = doc.querySelector<HTMLButtonElement>("[data-slide-next]");
  const indexToggle = doc.querySelector<HTMLButtonElement>("[data-slide-index-toggle]");
  const indexPanel = doc.querySelector<HTMLElement>("[data-slide-index-panel]");
  const indexList = doc.querySelector<HTMLOListElement>("[data-slide-index-list]");
  const currentLabel = doc.querySelector<HTMLElement>("[data-slide-current]");
  const totalLabel = doc.querySelector<HTMLElement>("[data-slide-total]");
  const progressFill = doc.querySelector<HTMLElement>("[data-slide-progress-fill]");
  const topJoin = doc.querySelector<HTMLAnchorElement>("[data-slide-join]");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const cleanup = new AbortController();
  const listen = { signal: cleanup.signal };

  doc.documentElement.classList.add("slide-deck-ready");
  if (totalLabel) totalLabel.textContent = pad2(sections.length);

  // Build slide index popover entries from the live sections.
  const indexButtons: HTMLButtonElement[] = [];
  if (indexList) {
    indexList.innerHTML = "";
    sections.forEach((section, idx) => {
      const li = doc.createElement("li");
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "slide-index-item";
      const titleText = section.querySelector<HTMLElement>(".corner-title")?.textContent?.trim() || section.id || `Slide ${idx + 1}`;
      const chapter = section.dataset.slideChapter?.trim() || "";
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
    });
  }

  let active = 0;
  let syncRafId = 0;
  let animRafId = 0;
  let isAnimating = false;

  function cancelScrollAnimation() {
    if (animRafId) {
      cancelAnimationFrame(animRafId);
      animRafId = 0;
    }
    isAnimating = false;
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

  function applyActive(next: number) {
    active = next;
    const total = sections.length;
    if (currentLabel) currentLabel.textContent = pad2(active + 1);
    if (prevBtn) prevBtn.disabled = active <= 0;
    if (nextBtn) nextBtn.disabled = active >= total - 1;
    if (progressFill) {
      progressFill.style.transform = `scaleX(${((active + 1) / total).toFixed(4)})`;
    }
    if (topJoin) {
      // Keep visible on slides 01..13; hide only when already on the #join slide.
      topJoin.hidden = active >= total - 1;
    }
    sections.forEach((section, idx) => {
      section.dataset.slideActive = idx === active ? "true" : "false";
    });
    indexButtons.forEach((btn, idx) => {
      if (idx === active) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
    });
  }

  function syncFromScroll() {
    syncRafId = 0;
    if (isAnimating) return;
    const rects = sections.map((section) => {
      const box = section.getBoundingClientRect();
      return { top: box.top, height: box.height };
    });
    const next = resolveActiveSlideIndex(rects, window.innerHeight);
    if (next !== active || sections[active]?.dataset.slideActive !== "true") {
      applyActive(next);
    }
  }

  function scheduleSync() {
    if (isAnimating || syncRafId) return;
    syncRafId = requestAnimationFrame(syncFromScroll);
  }

  function targetScrollTop(section: HTMLElement): number {
    const maxScroll = Math.max(0, doc.documentElement.scrollHeight - window.innerHeight);
    const rawTop = Math.round(section.getBoundingClientRect().top + window.scrollY);
    return Math.max(0, Math.min(maxScroll, rawTop));
  }

  function goTo(targetIndex: number) {
    const clamped = nextSlideIndex(targetIndex, 0, sections.length);
    cancelScrollAnimation();
    applyActive(clamped);

    const startY = window.scrollY;
    const endY = targetScrollTop(sections[clamped]);
    const distance = endY - startY;

    if (reduced.matches || Math.abs(distance) < 2) {
      window.scrollTo({ top: endY, behavior: "auto" });
      return;
    }

    isAnimating = true;
    const duration = Math.min(460, Math.max(260, Math.abs(distance) * 0.35));
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / duration);
      // Smooth cubic ease-out: fast response, crisp settle on target slide.
      const eased = 1 - Math.pow(1 - t, 3);
      window.scrollTo({ top: Math.round(startY + distance * eased), behavior: "auto" });
      if (t < 1) {
        animRafId = requestAnimationFrame(step);
      } else {
        animRafId = 0;
        window.scrollTo({ top: endY, behavior: "auto" });
        // Release sync lock on next frame after final scroll settles.
        requestAnimationFrame(() => {
          isAnimating = false;
        });
      }
    };

    animRafId = requestAnimationFrame(step);
  }

  // Cancel programmatic animation immediately if the user manually scrolls or touches.
  window.addEventListener("wheel", cancelScrollAnimation, { ...listen, passive: true });
  window.addEventListener("touchmove", cancelScrollAnimation, { ...listen, passive: true });

  prevBtn?.addEventListener("click", () => goTo(active - 1), listen);
  nextBtn?.addEventListener("click", () => goTo(active + 1), listen);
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

      const currentRect = sections[active]?.getBoundingClientRect();
      const tallerThanViewport = currentRect ? currentRect.height > window.innerHeight + 24 : false;
      const atBottomOfSlide = !tallerThanViewport || (currentRect ? currentRect.bottom <= window.innerHeight + 16 : true);
      const atTopOfSlide = !tallerThanViewport || (currentRect ? currentRect.top >= -16 : true);

      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        goTo(active + 1);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        goTo(active - 1);
      } else if (event.key === "ArrowDown" && atBottomOfSlide && active < sections.length - 1) {
        event.preventDefault();
        goTo(active + 1);
      } else if (event.key === "ArrowUp" && atTopOfSlide && active > 0) {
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

  // Horizontal touch swipe to advance or rewind slides without interfering with vertical scrolling.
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
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        goTo(active + (dx < 0 ? 1 : -1));
      }
    },
    { ...listen, passive: true },
  );

  window.addEventListener("scroll", scheduleSync, { ...listen, passive: true });
  window.addEventListener("resize", scheduleSync, { ...listen, passive: true });
  window.addEventListener("hashchange", scheduleSync, listen);

  // Initial sync.
  syncFromScroll();

  return () => {
    cancelScrollAnimation();
    cleanup.abort();
    if (syncRafId) cancelAnimationFrame(syncRafId);
    doc.documentElement.classList.remove("slide-deck-ready");
  };
}
