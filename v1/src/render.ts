import "./render.css";

interface BlendScene {
  id: string;
  name: string;
  category: string;
  source: string;
  local_path?: string;
  drive_url?: string;
  preview_url?: string;
  video_url?: string;
  preview_video_url?: string;
  youtube_id?: string;
  youtube_url?: string;
  size_bytes: number;
}

interface CustomThumbnail {
  frame_time: number;
  image_data: string;
  updated_at?: string;
}

interface JobOutput {
  name: string;
  url: string;
  kind: "image" | "video";
}

interface RenderJob {
  id: string;
  status: "running" | "completed" | "failed";
  exitCode?: number | null;
  log?: string;
  logTail?: string;
  outputs?: JobOutput[];
}

type AgentKey = "antigravity" | "claude" | "codex" | "grok-build";

interface AgentSpec {
  id: AgentKey;
  label: string;
  models: Array<{ value: string; label: string }>;
  modes: Array<{ value: string; label: string }>;
}

const THUMB_STORAGE_KEY = "buildrobots.render.thumbnails.v1";
const HIDDEN_STORAGE_KEY = "buildrobots.render.hidden.v1";
const FRAME_STEP = 1 / 24;

const AGENTS: AgentSpec[] = [
  {
    id: "antigravity",
    label: "Antigravity (agy)",
    models: [
      { value: "neon", label: "Neon (gemini-4-neon-high)" },
      { value: "gemini-2.5-pro", label: "gemini-2.5-pro" },
      { value: "gemini-2.5-flash", label: "gemini-2.5-flash" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "auto", label: "auto" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
  {
    id: "claude",
    label: "Claude",
    models: [
      { value: "claude-opus-4-6", label: "claude-opus-4-6" },
      { value: "claude-sonnet-4-6", label: "claude-sonnet-4-6" },
      { value: "claude-haiku-4-5", label: "claude-haiku-4-5" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
  {
    id: "codex",
    label: "Codex",
    models: [
      { value: "gpt-5.4", label: "gpt-5.4" },
      { value: "o3", label: "o3" },
      { value: "gpt-5.3-codex", label: "gpt-5.3-codex" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
  {
    id: "grok-build",
    label: "Grok Build",
    models: [
      { value: "grok-4", label: "grok-4" },
      { value: "grok-code-fast-1", label: "grok-code-fast-1" },
    ],
    modes: [
      { value: "full-access", label: "full-access" },
      { value: "safe", label: "safe" },
      { value: "plan", label: "plan" },
    ],
  },
];

const root = document.getElementById("render-app");
if (!root) throw new Error("Missing #render-app");

let scenes: BlendScene[] = [];
let customThumbnails: Record<string, CustomThumbnail> = loadLocalThumbnails();
let hiddenScenes: Set<string> = loadLocalHidden();
let viewingHidden = false;
let galleryLoopAll = false;
let activeScene: BlendScene | null = null;
let activeMedia: { url: string; kind: "image" | "video" } | null = null;
let selectedAgent: AgentKey = "antigravity";
let selectedModel = AGENTS[0].models[0].value;
let selectedMode = AGENTS[0].modes[0].value;
let promptText = "";
let sending = false;
let activeJob: RenderJob | null = null;
let showLog = false;
let errorText = "";
let thumbPickerOpen = false;
let thumbFeedback = "";
let pollTimer: number | null = null;
let galleryObserver: IntersectionObserver | null = null;

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

function getAgentSpec(id: AgentKey): AgentSpec {
  return AGENTS.find((a) => a.id === id) ?? AGENTS[0];
}

function sceneKey(scene: BlendScene): string {
  return scene.name.toLowerCase();
}

function loadLocalThumbnails(): Record<string, CustomThumbnail> {
  try {
    const raw = localStorage.getItem(THUMB_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CustomThumbnail>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalThumbnails(): void {
  try {
    localStorage.setItem(THUMB_STORAGE_KEY, JSON.stringify(customThumbnails));
  } catch {
    // Ignore quota errors; D1 holds authoritative thumbnails.
  }
}

function loadLocalHidden(): Set<string> {
  try {
    const raw = localStorage.getItem(HIDDEN_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0));
  } catch {
    return new Set();
  }
}

function saveLocalHidden(): void {
  try {
    localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify([...hiddenScenes]));
  } catch {
    // Ignore storage errors; D1 holds authoritative hidden list.
  }
}

function isSceneHidden(scene: BlendScene): boolean {
  return hiddenScenes.has(sceneKey(scene)) || hiddenScenes.has(scene.id.toLowerCase());
}

async function setSceneHidden(scene: BlendScene, hidden: boolean): Promise<void> {
  const key = sceneKey(scene);
  if (hidden) {
    hiddenScenes.add(key);
  } else {
    hiddenScenes.delete(key);
    hiddenScenes.delete(scene.id.toLowerCase());
  }
  saveLocalHidden();
  render();
  try {
    const res = await fetch("/api/render/hidden", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: key, hidden }),
    });
    if (res.ok) {
      const data = (await res.json()) as { hidden?: string[] };
      if (Array.isArray(data.hidden)) {
        hiddenScenes = new Set(data.hidden.map((s) => s.toLowerCase()));
        saveLocalHidden();
        render();
      }
    }
  } catch {
    // Keep local update active when offline.
  }
}

function getCustomThumbnail(scene: BlendScene): CustomThumbnail | null {
  return customThumbnails[sceneKey(scene)] || customThumbnails[scene.id] || null;
}

function scenePreview(scene: BlendScene): string {
  return getCustomThumbnail(scene)?.image_data || scene.preview_url || "/media/war-machine-poster.jpg";
}

function sceneVideo(scene: BlendScene): string | null {
  return scene.video_url || null;
}

function sceneTileVideo(scene: BlendScene): string | null {
  return scene.preview_video_url || scene.video_url || null;
}

function configureLoopVideo(video: HTMLVideoElement): void {
  video.muted = true;
  video.defaultMuted = true;
  video.loop = true;
  video.playsInline = true;
  video.autoplay = true;
}

function disconnectGalleryObserver(): void {
  if (galleryObserver) {
    galleryObserver.disconnect();
    galleryObserver = null;
  }
}

function playTileVideo(video: HTMLVideoElement): void {
  const src = video.dataset.src;
  if (!src) return;
  configureLoopVideo(video);
  const startTime = Number(video.dataset.startTime || "0");
  if (video.getAttribute("src") !== src) {
    if (startTime > 0) {
      video.addEventListener(
        "loadedmetadata",
        () => {
          if (Number.isFinite(video.duration) && startTime < video.duration) {
            try {
              video.currentTime = startTime;
            } catch {
              // ignore seek errors before ready
            }
          }
        },
        { once: true },
      );
    }
    video.src = src;
  }
  void video.play().catch(() => {});
}

function stopTileVideo(video: HTMLVideoElement): void {
  if (!video.hasAttribute("src")) return;
  video.pause();
  video.removeAttribute("src");
  video.load();
}

function observeGalleryVideos(): void {
  disconnectGalleryObserver();
  if (!root || !galleryLoopAll) return;
  const videos = root.querySelectorAll<HTMLVideoElement>("video.scene-tile-video[data-src]");
  if (videos.length === 0) return;
  galleryObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const video = entry.target as HTMLVideoElement;
        if (entry.isIntersecting) {
          playTileVideo(video);
        } else {
          stopTileVideo(video);
        }
      }
    },
    { rootMargin: "240px 0px" },
  );
  videos.forEach((video) => galleryObserver?.observe(video));
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(2).padStart(5, "0");
  const frame = Math.round(safe * 24);
  return `${String(mins).padStart(2, "0")}:${secs} · f${frame}`;
}

function captureVideoFrame(video: HTMLVideoElement): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const maxWidth = 960;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);
  return canvas.toDataURL("image/jpeg", 0.86);
}

async function persistThumbnail(scene: BlendScene, frameTime: number, imageData: string): Promise<boolean> {
  const key = sceneKey(scene);
  const entry: CustomThumbnail = { frame_time: frameTime, image_data: imageData, updated_at: new Date().toISOString() };
  customThumbnails[key] = entry;
  saveLocalThumbnails();
  try {
    const res = await fetch("/api/render/thumbnails", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: key, frame_time: frameTime, image_data: imageData }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function resetThumbnail(scene: BlendScene): Promise<void> {
  const key = sceneKey(scene);
  delete customThumbnails[key];
  delete customThumbnails[scene.id];
  saveLocalThumbnails();
  try {
    await fetch("/api/render/thumbnails", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scene_id: key, reset: true }),
    });
  } catch {
    // ignore network failure; local state already cleared
  }
}

function wireStageVideo(video: HTMLVideoElement, scene: BlendScene): void {
  configureLoopVideo(video);
  const custom = getCustomThumbnail(scene);
  const scrubber = root?.querySelector<HTMLInputElement>("#thumb-scrubber");
  const readout = root?.querySelector<HTMLElement>("#thumb-readout");
  const playPauseBtn = root?.querySelector<HTMLButtonElement>("#thumb-play-pause");

  const syncReadout = () => {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (scrubber) {
      if (duration > 0) scrubber.max = String(duration);
      scrubber.value = String(Math.min(duration || video.currentTime, video.currentTime));
    }
    if (readout) {
      readout.textContent = formatTime(video.currentTime);
    }
    if (playPauseBtn) {
      playPauseBtn.textContent = video.paused ? "Play" : "Pause";
    }
  };

  video.addEventListener("loadedmetadata", () => {
    if (custom && custom.frame_time > 0 && Number.isFinite(video.duration) && custom.frame_time < video.duration) {
      try {
        video.currentTime = custom.frame_time;
      } catch {
        // ignore
      }
    }
    syncReadout();
    if (!thumbPickerOpen) {
      void video.play().catch(() => {});
    }
  });
  video.addEventListener("timeupdate", syncReadout);
  video.addEventListener("seeked", syncReadout);
  video.addEventListener("play", syncReadout);
  video.addEventListener("pause", syncReadout);

  if (!thumbPickerOpen) {
    void video.play().catch(() => {});
  }
}

function openScene(scene: BlendScene): void {
  disconnectGalleryObserver();
  activeScene = scene;
  const videoUrl = sceneVideo(scene);
  activeMedia = videoUrl ? { url: videoUrl, kind: "video" } : { url: scenePreview(scene), kind: "image" };
  activeJob = null;
  showLog = false;
  errorText = "";
  thumbPickerOpen = false;
  thumbFeedback = "";
  stopPolling();
  history.replaceState(null, "", `#scene=${encodeURIComponent(scene.id)}`);
  render();
  root?.querySelector<HTMLInputElement>("#hud-prompt")?.focus();
}

function closeScene(): void {
  activeScene = null;
  activeMedia = null;
  activeJob = null;
  showLog = false;
  errorText = "";
  thumbPickerOpen = false;
  thumbFeedback = "";
  stopPolling();
  history.replaceState(null, "", location.pathname);
  render();
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling(jobId: string): void {
  stopPolling();
  pollTimer = window.setInterval(() => {
    void pollJob(jobId);
  }, 1800);
}

async function pollJob(jobId: string): Promise<void> {
  try {
    const res = await fetch(`/api/render/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { job?: RenderJob };
    if (!data.job) return;
    activeJob = data.job;
    const latestOutput = data.job.outputs?.at(-1);
    if (latestOutput) {
      activeMedia = { url: latestOutput.url, kind: latestOutput.kind };
    }
    if (data.job.status !== "running") {
      stopPolling();
      sending = false;
    }
    renderStageStatus();
  } catch {
    // ignore transient poll errors
  }
}

async function submitPrompt(): Promise<void> {
  if (!activeScene || !promptText.trim() || sending) return;
  sending = true;
  errorText = "";
  activeJob = null;
  renderStageStatus();
  try {
    const blendRef = activeScene.local_path || activeScene.drive_url || activeScene.name;
    const res = await fetch("/api/render/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scene_id: activeScene.id,
        agent: selectedAgent,
        model: selectedModel,
        mode: selectedMode,
        blend: blendRef,
        prompt: promptText.trim(),
      }),
    });
    const payload = (await res.json()) as { job?: RenderJob; error?: string };
    if (!res.ok) {
      throw new Error(payload.error || `HTTP ${res.status}`);
    }
    promptText = "";
    const inputEl = root?.querySelector<HTMLInputElement>("#hud-prompt");
    if (inputEl) inputEl.value = "";
    if (payload.job) {
      activeJob = payload.job;
      startPolling(payload.job.id);
    } else {
      sending = false;
    }
  } catch (err) {
    errorText = err instanceof Error ? err.message : String(err);
    sending = false;
  }
  renderStageStatus();
}

function renderStageStatus(): void {
  if (!activeScene || !root) return;
  const mediaWrap = root.querySelector<HTMLElement>("#stage-media");
  if (mediaWrap && activeMedia) {
    const currentSrc = mediaWrap.dataset.mediaUrl || "";
    if (currentSrc !== activeMedia.url) {
      mediaWrap.dataset.mediaUrl = activeMedia.url;
      if (activeMedia.kind === "video") {
        mediaWrap.innerHTML = `<video id="stage-video" src="${esc(activeMedia.url)}" poster="${esc(scenePreview(activeScene))}" autoplay loop muted playsinline crossorigin="anonymous"></video>`;
        const video = mediaWrap.querySelector<HTMLVideoElement>("#stage-video");
        if (video) wireStageVideo(video, activeScene);
      } else {
        mediaWrap.innerHTML = `<img src="${esc(activeMedia.url)}" alt="${esc(activeScene.name)}" />`;
      }
    }
  }

  const statusSlot = root.querySelector<HTMLElement>("#hud-status-slot");
  if (statusSlot) {
    const logText = activeJob?.log || activeJob?.logTail || "";
    if (errorText) {
      statusSlot.innerHTML = `<button type="button" class="hud-status error" id="toggle-log">${esc(errorText)}</button>`;
    } else if (activeJob?.status === "running" || sending) {
      statusSlot.innerHTML = `
        <button type="button" class="hud-status" id="toggle-log">
          <span class="hud-pulse"></span>
          <span>Running ${esc(getAgentSpec(selectedAgent).label)}…</span>
        </button>
        ${showLog && logText ? `<pre class="hud-log">${esc(logText)}</pre>` : ""}
      `;
    } else if (activeJob?.status === "completed") {
      statusSlot.innerHTML = `
        <button type="button" class="hud-status" id="toggle-log">
          <span>Done · click for output</span>
        </button>
        ${showLog && logText ? `<pre class="hud-log">${esc(logText)}</pre>` : ""}
      `;
    } else if (activeJob?.status === "failed") {
      statusSlot.innerHTML = `
        <button type="button" class="hud-status error" id="toggle-log">
          <span>Run failed · click for log</span>
        </button>
        ${showLog && logText ? `<pre class="hud-log">${esc(logText)}</pre>` : ""}
      `;
    } else {
      statusSlot.innerHTML = "";
    }
    statusSlot.querySelector<HTMLButtonElement>("#toggle-log")?.addEventListener("click", () => {
      showLog = !showLog;
      renderStageStatus();
    });
  }

  const sendBtn = root.querySelector<HTMLButtonElement>("#hud-send");
  if (sendBtn) {
    sendBtn.disabled = sending;
    sendBtn.textContent = sending ? "…" : "Send";
  }
}

function render(): void {
  if (!root) return;

  if (!activeScene) {
    disconnectGalleryObserver();
    const indexed = scenes.map((scene, idx) => ({ scene, idx }));
    const hiddenItems = indexed.filter(({ scene }) => isSceneHidden(scene));
    const visibleItems = viewingHidden
      ? hiddenItems
      : indexed.filter(({ scene }) => !isSceneHidden(scene));

    root.innerHTML = `
      <div class="gallery-toolbar">
        ${
          viewingHidden
            ? `<button type="button" class="gallery-pill" id="back-to-index">← Back to scenes</button>
               <span class="gallery-status">Hidden items (${hiddenItems.length})</span>`
            : ""
        }
        <button type="button" class="gallery-pill" id="toggle-gallery-loops" aria-pressed="${galleryLoopAll ? "true" : "false"}">
          ${galleryLoopAll ? "Loops: All" : "Loops: Hover"}
        </button>
      </div>
      ${
        visibleItems.length === 0
          ? `<main class="gallery-empty"><p>${viewingHidden ? "No hidden items." : "All items are hidden."}</p></main>`
          : `<main class="gallery" aria-label="${viewingHidden ? "Hidden Blender scenes" : "Blender scenes"}">
              ${visibleItems
                .map(({ scene, idx }, pos) => {
                  const tileVideo = sceneTileVideo(scene);
                  const custom = getCustomThumbnail(scene);
                  const poster = scenePreview(scene);
                  const mediaMarkup = tileVideo
                    ? `<video class="scene-tile-video" poster="${esc(poster)}" data-src="${esc(tileVideo)}" data-start-time="${custom ? custom.frame_time : 0}" muted loop playsinline preload="none" aria-hidden="true"></video>`
                    : `<img src="${esc(poster)}" alt="${esc(scene.name)}" loading="${pos < 9 ? "eager" : "lazy"}" decoding="async" />`;
                  return `
                    <article class="scene-card">
                      <button type="button" class="scene-tile" data-scene-idx="${idx}" aria-label="${esc(scene.name)}">
                        ${mediaMarkup}
                      </button>
                      <div class="scene-card-footer">
                        <button type="button" class="scene-tile-label" data-scene-idx="${idx}">${esc(scene.name)}</button>
                        <button type="button" class="scene-hide-btn" data-toggle-hide="${idx}" aria-label="${viewingHidden ? "Unhide" : "Hide"} ${esc(scene.name)}">
                          ${viewingHidden ? "Unhide" : "Hide"}
                        </button>
                      </div>
                    </article>
                  `;
                })
                .join("")}
            </main>`
      }
      <footer class="gallery-footer">
        ${
          viewingHidden
            ? `<a href="#index" class="gallery-footer-link" id="toggle-hidden-view">← Back to render index (${indexed.length - hiddenItems.length})</a>`
            : `<a href="#hidden" class="gallery-footer-link" id="toggle-hidden-view">View hidden items (${hiddenItems.length})</a>`
        }
      </footer>
    `;
    root.querySelector<HTMLButtonElement>("#toggle-gallery-loops")?.addEventListener("click", () => {
      galleryLoopAll = !galleryLoopAll;
      render();
    });
    const setHiddenView = (next: boolean) => {
      viewingHidden = next;
      history.replaceState(null, "", next ? "#hidden" : location.pathname);
      window.scrollTo({ top: 0, behavior: "instant" });
      render();
    };
    root.querySelector<HTMLButtonElement>("#back-to-index")?.addEventListener("click", () => setHiddenView(false));
    root.querySelector<HTMLAnchorElement>("#toggle-hidden-view")?.addEventListener("click", (e) => {
      e.preventDefault();
      setHiddenView(!viewingHidden);
    });
    root.querySelectorAll<HTMLElement>(".scene-card").forEach((card) => {
      const video = card.querySelector<HTMLVideoElement>("video.scene-tile-video[data-src]");
      const mediaBtn = card.querySelector<HTMLButtonElement>(".scene-tile[data-scene-idx]");
      if (video && mediaBtn) {
        const startPreview = () => {
          if (!galleryLoopAll) playTileVideo(video);
        };
        const stopPreview = () => {
          if (!galleryLoopAll) stopTileVideo(video);
        };
        mediaBtn.addEventListener("mouseenter", startPreview);
        mediaBtn.addEventListener("mouseleave", stopPreview);
        mediaBtn.addEventListener("focusin", startPreview);
        mediaBtn.addEventListener("focusout", stopPreview);
      }
    });
    root.querySelectorAll<HTMLButtonElement>("[data-scene-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.sceneIdx);
        const scene = scenes[idx];
        if (scene) openScene(scene);
      });
    });
    root.querySelectorAll<HTMLButtonElement>("[data-toggle-hide]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.toggleHide);
        const scene = scenes[idx];
        if (scene) void setSceneHidden(scene, !viewingHidden);
      });
    });
    observeGalleryVideos();
    return;
  }

  disconnectGalleryObserver();
  const scene = activeScene;
  const spec = getAgentSpec(selectedAgent);
  const defaultVideo = sceneVideo(scene);
  const media =
    activeMedia || (defaultVideo ? { url: defaultVideo, kind: "video" as const } : { url: scenePreview(scene), kind: "image" as const });
  const hasCustomThumb = Boolean(getCustomThumbnail(scene));

  root.innerHTML = `
    <div class="stage">
      <header class="stage-topbar">
        <button type="button" class="stage-back" id="stage-back" aria-label="Back to scenes">← Scenes</button>
        ${
          media.kind === "video"
            ? `
              <div class="thumb-controls">
                <div class="thumb-header-row">
                  ${scene.youtube_url ? `<a class="thumb-toggle thumb-yt-link" href="${esc(scene.youtube_url)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>` : ""}
                  <button type="button" class="thumb-toggle" id="thumb-toggle" aria-expanded="${thumbPickerOpen ? "true" : "false"}">
                    Set thumbnail
                  </button>
                </div>
                <div class="thumb-panel" id="thumb-panel" ${thumbPickerOpen ? "" : "hidden"}>
                  <div class="thumb-meta">
                    <span>Index thumbnail frame</span>
                    <span id="thumb-readout">00:00.00 · f0</span>
                  </div>
                  <input id="thumb-scrubber" class="thumb-scrubber" type="range" min="0" max="10" step="0.01" value="0" aria-label="Video frame timeline" />
                  <div class="thumb-actions">
                    <button type="button" class="thumb-btn" id="thumb-prev-frame">-1f</button>
                    <button type="button" class="thumb-btn" id="thumb-play-pause">Play</button>
                    <button type="button" class="thumb-btn" id="thumb-next-frame">+1f</button>
                    ${hasCustomThumb ? `<button type="button" class="thumb-btn" id="thumb-reset">Reset</button>` : ""}
                    <button type="button" class="thumb-btn thumb-btn-primary" id="thumb-save">Use frame</button>
                  </div>
                  <div class="thumb-feedback" id="thumb-feedback" aria-live="polite">${esc(thumbFeedback)}</div>
                </div>
              </div>
            `
            : ""
        }
      </header>
      <div class="stage-media" id="stage-media" data-media-url="${esc(media.url)}">
        ${
          media.kind === "video"
            ? `<video id="stage-video" src="${esc(media.url)}" poster="${esc(scenePreview(scene))}" autoplay loop muted playsinline crossorigin="anonymous"></video>`
            : `<img src="${esc(media.url)}" alt="${esc(scene.name)}" />`
        }
      </div>
      <div class="hud-dock">
        <div id="hud-status-slot"></div>
        <form class="hud-box" id="hud-form">
          <div class="hud-controls">
            <select id="hud-agent" class="hud-select" aria-label="Agent">
              ${AGENTS.map((a) => `<option value="${esc(a.id)}" ${a.id === selectedAgent ? "selected" : ""}>${esc(a.label)}</option>`).join("")}
            </select>
            <select id="hud-model" class="hud-select" aria-label="Model">
              ${spec.models.map((m) => `<option value="${esc(m.value)}" ${m.value === selectedModel ? "selected" : ""}>${esc(m.label)}</option>`).join("")}
            </select>
            <select id="hud-mode" class="hud-select" aria-label="Mode">
              ${spec.modes.map((m) => `<option value="${esc(m.value)}" ${m.value === selectedMode ? "selected" : ""}>${esc(m.label)}</option>`).join("")}
            </select>
          </div>
          <div class="hud-prompt-row">
            <input
              id="hud-prompt"
              class="hud-input"
              type="text"
              value="${esc(promptText)}"
              placeholder="Prompt edits for ${esc(scene.name)}…"
              autocomplete="off"
            />
            <button id="hud-send" class="hud-send" type="submit" ${sending ? "disabled" : ""}>${sending ? "…" : "Send"}</button>
          </div>
        </form>
      </div>
    </div>
  `;

  const stageVideo = root.querySelector<HTMLVideoElement>("#stage-video");
  if (stageVideo) {
    wireStageVideo(stageVideo, scene);
  }

  root.querySelector<HTMLButtonElement>("#stage-back")?.addEventListener("click", closeScene);

  const thumbPanel = root.querySelector<HTMLElement>("#thumb-panel");
  const thumbToggle = root.querySelector<HTMLButtonElement>("#thumb-toggle");
  const thumbFeedbackEl = root.querySelector<HTMLElement>("#thumb-feedback");
  const scrubber = root.querySelector<HTMLInputElement>("#thumb-scrubber");

  thumbToggle?.addEventListener("click", () => {
    thumbPickerOpen = !thumbPickerOpen;
    thumbToggle.setAttribute("aria-expanded", thumbPickerOpen ? "true" : "false");
    if (thumbPanel) thumbPanel.hidden = !thumbPickerOpen;
    if (stageVideo) {
      if (thumbPickerOpen) {
        stageVideo.pause();
      } else {
        void stageVideo.play().catch(() => {});
      }
    }
  });

  scrubber?.addEventListener("input", () => {
    if (!stageVideo) return;
    stageVideo.pause();
    const target = Number(scrubber.value);
    if (Number.isFinite(target)) {
      stageVideo.currentTime = target;
    }
  });

  root.querySelector<HTMLButtonElement>("#thumb-prev-frame")?.addEventListener("click", () => {
    if (!stageVideo) return;
    stageVideo.pause();
    stageVideo.currentTime = Math.max(0, stageVideo.currentTime - FRAME_STEP);
  });

  root.querySelector<HTMLButtonElement>("#thumb-next-frame")?.addEventListener("click", () => {
    if (!stageVideo) return;
    stageVideo.pause();
    const max = Number.isFinite(stageVideo.duration) ? stageVideo.duration : stageVideo.currentTime + FRAME_STEP;
    stageVideo.currentTime = Math.min(max, stageVideo.currentTime + FRAME_STEP);
  });

  root.querySelector<HTMLButtonElement>("#thumb-play-pause")?.addEventListener("click", () => {
    if (!stageVideo) return;
    if (stageVideo.paused) {
      void stageVideo.play().catch(() => {});
    } else {
      stageVideo.pause();
    }
  });

  root.querySelector<HTMLButtonElement>("#thumb-save")?.addEventListener("click", async () => {
    if (!stageVideo || !activeScene) return;
    const dataUrl = captureVideoFrame(stageVideo);
    if (!dataUrl) {
      if (thumbFeedbackEl) thumbFeedbackEl.textContent = "Wait for video frame to load…";
      return;
    }
    const savedTime = Number(stageVideo.currentTime.toFixed(3));
    if (thumbFeedbackEl) thumbFeedbackEl.textContent = "Saving…";
    const remoteOk = await persistThumbnail(activeScene, savedTime, dataUrl);
    stageVideo.poster = dataUrl;
    thumbFeedback = remoteOk ? `Saved frame ${formatTime(savedTime)}` : `Saved locally (${formatTime(savedTime)})`;
    if (thumbFeedbackEl) thumbFeedbackEl.textContent = thumbFeedback;
    if (!root?.querySelector("#thumb-reset")) {
      render();
    }
  });

  root.querySelector<HTMLButtonElement>("#thumb-reset")?.addEventListener("click", async () => {
    if (!activeScene) return;
    await resetThumbnail(activeScene);
    thumbFeedback = "Reset to default thumbnail";
    render();
  });

  root.querySelector<HTMLSelectElement>("#hud-agent")?.addEventListener("change", (e) => {
    selectedAgent = (e.target as HTMLSelectElement).value as AgentKey;
    const nextSpec = getAgentSpec(selectedAgent);
    selectedModel = nextSpec.models[0].value;
    selectedMode = nextSpec.modes[0].value;
    render();
    root.querySelector<HTMLInputElement>("#hud-prompt")?.focus();
  });

  root.querySelector<HTMLSelectElement>("#hud-model")?.addEventListener("change", (e) => {
    selectedModel = (e.target as HTMLSelectElement).value;
  });

  root.querySelector<HTMLSelectElement>("#hud-mode")?.addEventListener("change", (e) => {
    selectedMode = (e.target as HTMLSelectElement).value;
  });

  root.querySelector<HTMLInputElement>("#hud-prompt")?.addEventListener("input", (e) => {
    promptText = (e.target as HTMLInputElement).value;
  });

  root.querySelector<HTMLFormElement>("#hud-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    void submitPrompt();
  });

  renderStageStatus();
}

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && activeScene) {
    closeScene();
  }
});

async function loadRemoteThumbnails(): Promise<void> {
  try {
    const res = await fetch("/api/render/thumbnails", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { thumbnails?: Record<string, CustomThumbnail> };
    if (data.thumbnails && typeof data.thumbnails === "object") {
      customThumbnails = { ...customThumbnails, ...data.thumbnails };
      saveLocalThumbnails();
    }
  } catch {
    // ignore offline errors; localStorage cache remains active
  }
}

async function loadRemoteHidden(): Promise<void> {
  try {
    const res = await fetch("/api/render/hidden", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { hidden?: string[] };
    if (Array.isArray(data.hidden)) {
      hiddenScenes = new Set(data.hidden.map((s) => s.toLowerCase()));
      saveLocalHidden();
    }
  } catch {
    // ignore offline errors; localStorage cache remains active
  }
}

function applyLocationHash(): void {
  if (location.hash === "#hidden") {
    activeScene = null;
    activeMedia = null;
    stopPolling();
    viewingHidden = true;
    render();
    return;
  }

  // Support deep-linking directly to a scene via #scene=<id>
  const hashMatch = /^#scene=(.+)$/.exec(location.hash);
  if (hashMatch) {
    const wanted = decodeURIComponent(hashMatch[1]);
    const hit = scenes.find((s) => s.id === wanted || s.name === wanted);
    if (hit) {
      viewingHidden = false;
      openScene(hit);
      return;
    }
  }
  activeScene = null;
  activeMedia = null;
  stopPolling();
  viewingHidden = false;
  render();
}

window.addEventListener("hashchange", () => {
  if (scenes.length > 0) applyLocationHash();
});

async function loadScenes(): Promise<void> {
  let loaded: BlendScene[] = [];
  const [, , catalogResult] = await Promise.all([
    loadRemoteThumbnails(),
    loadRemoteHidden(),
    (async () => {
      try {
        const res = await fetch("/api/render/catalog", { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as { files?: BlendScene[] };
          if (Array.isArray(data.files)) return data.files;
        }
      } catch {
        // fallback below
      }
      return [] as BlendScene[];
    })(),
  ]);
  loaded = catalogResult;

  // Merge preview_url, video_url, and preview_video_url from bundled static index when live catalog lacks them
  try {
    const staticRes = await fetch("/render/blender-index.json", { cache: "no-store" });
    if (staticRes.ok) {
      const staticData = (await staticRes.json()) as { files?: BlendScene[] };
      const staticFiles = Array.isArray(staticData.files) ? staticData.files : [];
      if (loaded.length === 0) {
        loaded = staticFiles;
      } else {
        const staticByName = new Map<string, BlendScene>();
        for (const f of staticFiles) {
          staticByName.set(f.name.toLowerCase(), f);
          const base = f.name.split(/[\\/]/).pop()?.toLowerCase();
          if (base) staticByName.set(base, f);
        }
        loaded = loaded.map((f) => {
          const base = f.name.split(/[\\/]/).pop()?.toLowerCase() || f.name.toLowerCase();
          const fallback = staticByName.get(f.name.toLowerCase()) || staticByName.get(base);
          return {
            ...f,
            preview_url: f.preview_url || fallback?.preview_url,
            video_url: f.video_url || fallback?.video_url,
            preview_video_url: f.preview_video_url || fallback?.preview_video_url,
            youtube_id: f.youtube_id || fallback?.youtube_id,
            youtube_url: f.youtube_url || fallback?.youtube_url,
          };
        });
      }
    }
  } catch {
    // ignore
  }

  scenes = loaded;
  applyLocationHash();
}

void loadScenes();
