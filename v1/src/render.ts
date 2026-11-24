import "./render.css";
import { setupSiteMenu } from "./site-menu.ts";
import {
  EFFORT_LABELS,
  RENDER_MODELS,
  getRenderModelOption,
  type RenderEffort,
  type RenderModelOption,
} from "../worker/render-models.ts";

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
  status: "queued" | "running" | "completed" | "failed";
  exitCode?: number | null;
  log?: string;
  logTail?: string;
  outputs?: JobOutput[];
}

interface RenderChatEntry {
  id: string;
  created_at: string;
  updated_at: string;
  user_id: string;
  user_email: string;
  scene_id: string;
  blend: string;
  kind: "chat" | "render";
  agent: string;
  model: string;
  effort: string;
  mode: string;
  prompt: string;
  job_id: string;
  status: string;
  response_text: string;
  error: string;
}

interface RenderQueueItem {
  id: string;
  job_id: string;
  scene_id: string;
  blend: string;
  user_id: string;
  user_email: string;
  agent: string;
  model: string;
  effort: string;
  mode: string;
  prompt: string;
  status: string;
  created_at: string;
  updated_at: string;
}

const THUMB_STORAGE_KEY = "buildrobots.render.thumbnails.v1";
const HIDDEN_STORAGE_KEY = "buildrobots.render.hidden.v1";
const FRAME_STEP = 1 / 24;
const MODELS: RenderModelOption[] = RENDER_MODELS;

const root = document.getElementById("render-app");
if (!root) throw new Error("Missing #render-app");

let scenes: BlendScene[] = [];
let customThumbnails: Record<string, CustomThumbnail> = loadLocalThumbnails();
let hiddenScenes: Set<string> = loadLocalHidden();
let viewingHidden = false;
let galleryLoopAll = false;
let activeScene: BlendScene | null = null;
let activeMedia: { url: string; kind: "image" | "video" } | null = null;
let selectedModelId = MODELS[0].id;
let selectedEffort: RenderEffort = MODELS[0].defaultEffort;
let promptText = "";
let sending = false;
let sendingChat = false;
let activeJob: RenderJob | null = null;
let showLog = false;
let errorText = "";
let thumbPickerOpen = false;
let thumbFeedback = "";
let chatPanelOpen = false;
let sceneChats: RenderChatEntry[] = [];
let queueItems: RenderQueueItem[] = [];
let pollTimer: number | null = null;
let liveSyncTimer: number | null = null;
let galleryObserver: IntersectionObserver | null = null;

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] ?? ch));
}

function sceneKey(scene: BlendScene): string {
  return scene.name.toLowerCase();
}

function blendBaseName(value: string): string {
  return value.split(/[\\/]/).pop()?.trim().toLowerCase() || value.trim().toLowerCase();
}

function sceneMatchesQueueItem(scene: BlendScene, item: RenderQueueItem): boolean {
  if (item.scene_id && item.scene_id.toLowerCase() === scene.id.toLowerCase()) return true;
  if (item.blend && blendBaseName(item.blend) === scene.name.toLowerCase()) return true;
  return false;
}

function findSceneForQueueItem(item: RenderQueueItem): BlendScene | undefined {
  return scenes.find((s) => sceneMatchesQueueItem(s, item));
}

function formatClock(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function shortAuthor(email: string, userId: string): string {
  const clean = (email || "").trim();
  if (clean) return clean;
  const uid = (userId || "").trim();
  return uid ? uid.slice(0, 12) : "user";
}

function clipText(value: string, max = 140): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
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
  sceneChats = [];
  stopPolling();
  history.replaceState(null, "", `#scene=${encodeURIComponent(scene.id)}`);
  render();
  void refreshSceneChats();
  void refreshQueue();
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
  chatPanelOpen = false;
  sceneChats = [];
  stopPolling();
  history.replaceState(null, "", location.pathname);
  render();
  void refreshQueue();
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

async function readJsonPayload<T>(res: Response): Promise<{ data: T | null; rawText: string }> {
  const rawText = await res.text();
  if (!rawText.trim()) return { data: null, rawText };
  try {
    return { data: JSON.parse(rawText) as T, rawText };
  } catch {
    return { data: null, rawText };
  }
}

function formatApiError(status: number, payloadError: string | undefined, rawText: string): string {
  if (payloadError && payloadError.trim()) return payloadError.trim();
  const trimmed = rawText.replace(/\s+/g, " ").trim();
  const cfError = /^error code:\s*(\d+)/i.exec(trimmed);
  if (cfError) {
    return `Render backend is offline (Cloudflare error ${cfError[1]}, HTTP ${status}).`;
  }
  if (trimmed && !/^</.test(trimmed)) {
    return `HTTP ${status}: ${trimmed.slice(0, 180)}`;
  }
  return `Request failed (HTTP ${status}).`;
}

async function pollJob(jobId: string): Promise<void> {
  try {
    const res = await fetch(`/api/render/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
    if (!res.ok) return;
    const { data } = await readJsonPayload<{ job?: RenderJob }>(res);
    if (!data?.job) return;
    activeJob = data.job;
    const latestOutput = data.job.outputs?.at(-1);
    if (latestOutput) {
      activeMedia = { url: latestOutput.url, kind: latestOutput.kind };
      if (activeScene) {
        if (latestOutput.kind === "video") {
          activeScene.video_url = latestOutput.url;
          activeScene.preview_video_url = latestOutput.url;
        } else {
          activeScene.preview_url = latestOutput.url;
        }
      }
    }
    if (data.job.status !== "running" && data.job.status !== "queued") {
      stopPolling();
      sending = false;
      void refreshQueue();
      void refreshSceneChats();
    }
    renderStageStatus();
  } catch {
    // ignore transient poll errors
  }
}

async function refreshQueue(): Promise<void> {
  try {
    const res = await fetch("/api/render/queue", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { queue?: RenderQueueItem[] };
    if (Array.isArray(data.queue)) {
      queueItems = data.queue;
      renderQueueSlots();
    }
  } catch {
    // ignore transient network errors
  }
}

async function refreshSceneChats(): Promise<void> {
  const scene = activeScene;
  if (!scene) return;
  try {
    const qs = new URLSearchParams({ scene_id: scene.id, blend: scene.name, limit: "60" });
    const res = await fetch(`/api/render/chats?${qs.toString()}`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as { chats?: RenderChatEntry[] };
    if (activeScene?.id !== scene.id) return;
    if (Array.isArray(data.chats)) {
      sceneChats = [...data.chats].reverse();
      renderSceneChatSlot();
    }
  } catch {
    // ignore transient network errors
  }
}

function startLiveSync(): void {
  if (liveSyncTimer !== null) return;
  liveSyncTimer = window.setInterval(() => {
    if (document.hidden) return;
    void refreshQueue();
    if (activeScene) {
      void refreshSceneChats();
    }
  }, 4000);
}

async function submitTeamChat(): Promise<void> {
  if (!activeScene || !promptText.trim() || sendingChat) return;
  sendingChat = true;
  errorText = "";
  renderStageStatus();
  try {
    const res = await fetch("/api/render/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scene_id: activeScene.id,
        blend: activeScene.name,
        message: promptText.trim(),
      }),
    });
    const { data: payload, rawText } = await readJsonPayload<{ chat?: RenderChatEntry; error?: string }>(res);
    if (!res.ok || !payload) {
      throw new Error(formatApiError(res.status, payload?.error, rawText));
    }
    promptText = "";
    const inputEl = root?.querySelector<HTMLInputElement>("#hud-prompt");
    if (inputEl) inputEl.value = "";
    chatPanelOpen = true;
    if (payload.chat) {
      sceneChats = [...sceneChats, payload.chat];
    }
    renderSceneChatSlot();
    void refreshSceneChats();
  } catch (err) {
    errorText = err instanceof Error ? err.message : String(err);
  } finally {
    sendingChat = false;
    renderStageStatus();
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
        model: selectedModelId,
        effort: selectedEffort,
        blend: blendRef,
        prompt: promptText.trim(),
      }),
    });
    const { data: payload, rawText } = await readJsonPayload<{ job?: RenderJob; error?: string }>(res);
    if (!res.ok || !payload) {
      throw new Error(formatApiError(res.status, payload?.error, rawText));
    }
    promptText = "";
    const inputEl = root?.querySelector<HTMLInputElement>("#hud-prompt");
    if (inputEl) inputEl.value = "";
    if (payload.job) {
      activeJob = payload.job;
      if (payload.job.status === "queued") {
        sending = false;
      }
      startPolling(payload.job.id);
    } else {
      sending = false;
    }
    void refreshQueue();
    void refreshSceneChats();
  } catch (err) {
    errorText = err instanceof Error ? err.message : String(err);
    sending = false;
  }
  renderStageStatus();
}

function renderQueueSlots(): void {
  if (!root) return;

  // 1. Render page (gallery) bottom queue + per-card badges
  const galleryQueueSlot = root.querySelector<HTMLElement>("#gallery-queue-slot");
  if (galleryQueueSlot) {
    if (queueItems.length === 0) {
      galleryQueueSlot.innerHTML = `<div class="queue-bar queue-bar-idle"><span class="queue-label">Queue (0) · Idle</span></div>`;
    } else {
      galleryQueueSlot.innerHTML = `
        <section class="queue-panel" aria-label="Render processing queue">
          <div class="queue-header">
            <span class="hud-pulse"></span>
            <span class="queue-label">Processing Queue (${queueItems.length})</span>
          </div>
          <div class="queue-list">
            ${queueItems
              .map((item) => {
                const matched = findSceneForQueueItem(item);
                const label = matched?.name || blendBaseName(item.blend) || item.scene_id || "render";
                const meta = [item.status.toUpperCase(), item.model, item.effort, shortAuthor(item.user_email, item.user_id)]
                  .filter(Boolean)
                  .join(" · ");
                return `
                  <button type="button" class="queue-item" ${matched ? `data-queue-scene-id="${esc(matched.id)}"` : ""}>
                    <span class="queue-item-top">
                      <span class="queue-item-scene">${esc(label)}</span>
                      <span class="queue-item-meta">${esc(meta)}</span>
                    </span>
                    ${item.prompt ? `<span class="queue-item-prompt">${esc(clipText(item.prompt, 120))}</span>` : ""}
                  </button>
                `;
              })
              .join("")}
          </div>
        </section>
      `;
      galleryQueueSlot.querySelectorAll<HTMLButtonElement>("[data-queue-scene-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const targetId = btn.dataset.queueSceneId || "";
          const hit = scenes.find((s) => s.id === targetId);
          if (hit) openScene(hit);
        });
      });
    }
    root.querySelectorAll<HTMLElement>("[data-card-queue-scene]").forEach((badge) => {
      const id = badge.dataset.cardQueueScene || "";
      const scene = scenes.find((s) => s.id === id);
      const count = scene ? queueItems.filter((item) => sceneMatchesQueueItem(scene, item)).length : 0;
      if (count > 0) {
        badge.hidden = false;
        badge.textContent = `${count} queued`;
      } else {
        badge.hidden = true;
        badge.textContent = "";
      }
    });
  }

  // 2. Per-component stage page queue (only shown if THIS component has queued items)
  const stageQueueSlot = root.querySelector<HTMLElement>("#hud-queue-slot");
  if (stageQueueSlot && activeScene) {
    const componentQueue = queueItems.filter((item) => sceneMatchesQueueItem(activeScene!, item));
    if (componentQueue.length === 0) {
      stageQueueSlot.innerHTML = "";
    } else {
      stageQueueSlot.innerHTML = `
        <section class="queue-panel stage-queue-panel" aria-label="Queued items for ${esc(activeScene.name)}">
          <div class="queue-header">
            <span class="hud-pulse"></span>
            <span class="queue-label">Queued (${componentQueue.length})</span>
          </div>
          <div class="queue-list">
            ${componentQueue
              .map((item) => {
                const meta = [item.status.toUpperCase(), item.model, item.effort, shortAuthor(item.user_email, item.user_id)]
                  .filter(Boolean)
                  .join(" · ");
                return `
                  <div class="queue-item queue-item-static">
                    <span class="queue-item-top">
                      <span class="queue-item-meta">${esc(meta)}</span>
                    </span>
                    ${item.prompt ? `<span class="queue-item-prompt">${esc(clipText(item.prompt, 120))}</span>` : ""}
                  </div>
                `;
              })
              .join("")}
          </div>
        </section>
      `;
    }
  }
}

function renderSceneChatSlot(): void {
  if (!root || !activeScene) return;
  const chatToggle = root.querySelector<HTMLButtonElement>("#chat-toggle");
  if (chatToggle) {
    chatToggle.setAttribute("aria-expanded", chatPanelOpen ? "true" : "false");
    chatToggle.textContent = sceneChats.length > 0 ? `Chat (${sceneChats.length})` : "Chat";
  }
  const slot = root.querySelector<HTMLElement>("#hud-chat-slot");
  if (!slot) return;
  if (!chatPanelOpen) {
    slot.innerHTML = "";
    return;
  }
  slot.innerHTML = `
    <section class="chat-panel" id="chat-panel" aria-label="Component chat for ${esc(activeScene.name)}">
      <div class="chat-header">
        <span>Chat · ${esc(activeScene.name)} (${sceneChats.length})</span>
        <button type="button" class="chat-close" id="chat-close" aria-label="Close chat">Close</button>
      </div>
      <div class="chat-messages" id="chat-messages">
        ${
          sceneChats.length === 0
            ? `<div class="chat-empty">No messages yet. Click Chat to talk with teammates on this component, or Render to run an AI edit.</div>`
            : sceneChats
                .map((entry) => {
                  const isTeamChat = entry.kind === "chat";
                  const badge = isTeamChat
                    ? "CHAT"
                    : [entry.model || "render", entry.effort, entry.status].filter(Boolean).join(" · ").toUpperCase();
                  const reply = !isTeamChat ? entry.error || entry.response_text : "";
                  return `
                    <article class="chat-msg ${isTeamChat ? "chat-msg-team" : "chat-msg-render"}">
                      <div class="chat-msg-meta">
                        <span class="chat-msg-author">${esc(shortAuthor(entry.user_email, entry.user_id))}</span>
                        <span class="chat-msg-tag">${esc(badge)}</span>
                        <span class="chat-msg-time">${esc(formatClock(entry.created_at))}</span>
                      </div>
                      <div class="chat-msg-body">${esc(entry.prompt)}</div>
                      ${reply ? `<div class="chat-msg-reply">${esc(clipText(reply, 220))}</div>` : ""}
                    </article>
                  `;
                })
                .join("")
        }
      </div>
    </section>
  `;
  slot.querySelector<HTMLButtonElement>("#chat-close")?.addEventListener("click", () => {
    chatPanelOpen = false;
    renderSceneChatSlot();
  });
  const listEl = slot.querySelector<HTMLElement>("#chat-messages");
  if (listEl) {
    listEl.scrollTop = listEl.scrollHeight;
  }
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
    } else if (activeJob?.status === "queued") {
      const modelLabel = getRenderModelOption(selectedModelId).label;
      statusSlot.innerHTML = `
        <button type="button" class="hud-status" id="toggle-log">
          <span class="hud-pulse"></span>
          <span>Queued ${esc(modelLabel)} (${esc(EFFORT_LABELS[selectedEffort])}) · click for log</span>
        </button>
        ${showLog && logText ? `<pre class="hud-log">${esc(logText)}</pre>` : ""}
      `;
    } else if (activeJob?.status === "running" || sending) {
      const modelLabel = getRenderModelOption(selectedModelId).label;
      statusSlot.innerHTML = `
        <button type="button" class="hud-status" id="toggle-log">
          <span class="hud-pulse"></span>
          <span>Running ${esc(modelLabel)} (${esc(EFFORT_LABELS[selectedEffort])})…</span>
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
    sendBtn.textContent = sending ? "…" : "Render";
  }
  const chatSendBtn = root.querySelector<HTMLButtonElement>("#hud-chat-send");
  if (chatSendBtn) {
    chatSendBtn.disabled = sendingChat;
    chatSendBtn.textContent = sendingChat ? "…" : "Chat";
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
                        <span class="scene-queue-badge" data-card-queue-scene="${esc(scene.id)}" hidden></span>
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
      <div id="gallery-queue-slot" class="gallery-queue-slot"></div>
      <footer class="gallery-footer">
        ${
          viewingHidden
            ? `<button type="button" class="gallery-pill" id="back-to-index">← Back to scenes</button>
               <span class="gallery-status">Hidden items (${hiddenItems.length})</span>`
            : ""
        }
        <button type="button" class="gallery-pill" id="toggle-gallery-loops" aria-pressed="${galleryLoopAll ? "true" : "false"}">
          ${galleryLoopAll ? "Loops: All" : "Loops: Hover"}
        </button>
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
    renderQueueSlots();
    return;
  }

  disconnectGalleryObserver();
  const scene = activeScene;
  const modelSpec = getRenderModelOption(selectedModelId);
  if (!modelSpec.efforts.includes(selectedEffort)) {
    selectedEffort = modelSpec.defaultEffort;
  }
  const defaultVideo = sceneVideo(scene);
  const media =
    activeMedia || (defaultVideo ? { url: defaultVideo, kind: "video" as const } : { url: scenePreview(scene), kind: "image" as const });
  const hasCustomThumb = Boolean(getCustomThumbnail(scene));

  root.innerHTML = `
    <div class="stage">
      <div class="stage-media" id="stage-media" data-media-url="${esc(media.url)}">
        ${
          media.kind === "video"
            ? `<video id="stage-video" src="${esc(media.url)}" poster="${esc(scenePreview(scene))}" autoplay loop muted playsinline crossorigin="anonymous"></video>`
            : `<img src="${esc(media.url)}" alt="${esc(scene.name)}" />`
        }
      </div>
      <div class="hud-dock">
        <div id="hud-queue-slot"></div>
        <div id="hud-chat-slot"></div>
        <div id="hud-status-slot"></div>
        ${
          media.kind === "video"
            ? `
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
            `
            : ""
        }
        <form class="hud-box" id="hud-form">
          <div class="hud-actions-row">
            <button type="button" class="stage-back" id="stage-back" aria-label="Back to scenes">← Scenes</button>
            <button type="button" class="thumb-toggle" id="chat-toggle" aria-expanded="${chatPanelOpen ? "true" : "false"}">
              ${sceneChats.length > 0 ? `Chat (${sceneChats.length})` : "Chat"}
            </button>
            ${scene.youtube_url ? `<a class="thumb-toggle thumb-yt-link" href="${esc(scene.youtube_url)}" target="_blank" rel="noopener noreferrer">YouTube ↗</a>` : ""}
            ${
              media.kind === "video"
                ? `<button type="button" class="thumb-toggle" id="thumb-toggle" aria-expanded="${thumbPickerOpen ? "true" : "false"}">Set thumbnail</button>`
                : ""
            }
          </div>
          <div class="hud-controls">
            <select id="hud-model" class="hud-select" aria-label="Model">
              ${MODELS.map((m) => `<option value="${esc(m.id)}" ${m.id === selectedModelId ? "selected" : ""}>${esc(m.label)}</option>`).join("")}
            </select>
            <select id="hud-effort" class="hud-select" aria-label="Effort">
              ${modelSpec.efforts.map((eff) => `<option value="${esc(eff)}" ${eff === selectedEffort ? "selected" : ""}>Effort: ${esc(EFFORT_LABELS[eff])}</option>`).join("")}
            </select>
          </div>
          <div class="hud-prompt-row">
            <input
              id="hud-prompt"
              class="hud-input"
              type="text"
              value="${esc(promptText)}"
              placeholder="Chat with team or prompt edits for ${esc(scene.name)}…"
              autocomplete="off"
            />
            <button id="hud-chat-send" class="hud-chat-send" type="button" ${sendingChat ? "disabled" : ""}>${sendingChat ? "…" : "Chat"}</button>
            <button id="hud-send" class="hud-send" type="submit" ${sending ? "disabled" : ""}>${sending ? "…" : "Render"}</button>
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

  root.querySelector<HTMLButtonElement>("#chat-toggle")?.addEventListener("click", () => {
    chatPanelOpen = !chatPanelOpen;
    renderSceneChatSlot();
    if (chatPanelOpen) {
      void refreshSceneChats();
    }
  });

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

  root.querySelector<HTMLSelectElement>("#hud-model")?.addEventListener("change", (e) => {
    selectedModelId = (e.target as HTMLSelectElement).value;
    const nextSpec = getRenderModelOption(selectedModelId);
    if (!nextSpec.efforts.includes(selectedEffort)) {
      selectedEffort = nextSpec.defaultEffort;
    }
    render();
    root.querySelector<HTMLInputElement>("#hud-prompt")?.focus();
  });

  root.querySelector<HTMLSelectElement>("#hud-effort")?.addEventListener("change", (e) => {
    selectedEffort = (e.target as HTMLSelectElement).value as RenderEffort;
  });

  root.querySelector<HTMLInputElement>("#hud-prompt")?.addEventListener("input", (e) => {
    promptText = (e.target as HTMLInputElement).value;
  });

  root.querySelector<HTMLButtonElement>("#hud-chat-send")?.addEventListener("click", () => {
    void submitTeamChat();
  });

  root.querySelector<HTMLFormElement>("#hud-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    void submitPrompt();
  });

  renderStageStatus();
  renderQueueSlots();
  renderSceneChatSlot();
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

async function loadUserPreferences(): Promise<void> {
  try {
    const res = await fetch("/api/user/profile", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      profile?: {
        default_model?: string;
        default_effort?: string;
        gallery_loop_all?: boolean;
      };
    };
    const pref = data.profile;
    if (!pref) return;
    const modelOpt = RENDER_MODELS.find((m) => m.id === (pref.default_model || "").trim().toLowerCase());
    if (modelOpt) {
      selectedModelId = modelOpt.id;
      const effortCandidate = (pref.default_effort || "").toLowerCase() as RenderEffort;
      selectedEffort = modelOpt.efforts.includes(effortCandidate)
        ? effortCandidate
        : modelOpt.defaultEffort;
    }
    if (typeof pref.gallery_loop_all === "boolean") {
      galleryLoopAll = pref.gallery_loop_all;
    }
  } catch {
    // Keep defaults if profile endpoint is unavailable.
  }
}

async function loadScenes(): Promise<void> {
  let loaded: BlendScene[] = [];
  const [, , , catalogResult] = await Promise.all([
    loadRemoteThumbnails(),
    loadRemoteHidden(),
    loadUserPreferences(),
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
  void refreshQueue();
  startLiveSync();
}

setupSiteMenu();
void loadScenes();
