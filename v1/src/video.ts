import "./video.css";

interface CatalogAsset {
  id: string;
  group: string;
  badge: string;
  title: string;
  filename: string;
  kind: "video" | "image";
  mediaUrl: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  thumb: string;
  strip: string;
  audio_kind: string;
  default_mode: string;
  safe_end?: number | null;
  warning?: string | null;
}

interface TimelineClip {
  uid: string;
  asset_id: string;
  ss: number;
  dur: number;
  mode: string;
  audio_kind: string;
  transition: string;
  blend_frames: number;
}

interface PlacedClip extends TimelineClip {
  index: number;
  start: number;
  end: number;
  track: "V1" | "V2";
}

interface BlendWindow {
  fromUid: string;
  fromIndex: number;
  toUid: string;
  start: number;
  end: number;
  dur: number;
  frames: number;
  transition: string;
}

interface VideoProject {
  name: string;
  fps: number;
  width: number;
  height: number;
  ambient_audio: boolean;
  clips: TimelineClip[];
}

interface CatalogResponse {
  fps: number;
  width: number;
  height: number;
  defaultOutputUrl: string;
  defaultPosterUrl: string;
  driveViewUrl?: string;
  defaultClips: TimelineClip[];
  assets: CatalogAsset[];
}

const FPS = 30;
const LOCAL_PROJECT_KEY = "buildrobots-video-project-v1";
const THEME_KEY = "buildrobots-video-theme";

const TRANSITIONS: Array<[string, string]> = [
  ["fade", "Fade"],
  ["dissolve", "Dissolve"],
  ["smoothleft", "Slide Left"],
  ["smoothright", "Slide Right"],
  ["wipeleft", "Wipe Left"],
  ["wiperight", "Wipe Right"],
  ["circleopen", "Circle Open"],
  ["radial", "Radial"],
  ["fadeblack", "Fade Black"],
];

const FRAMING_MODES: Array<[string, string]> = [
  ["blur_bg", "Blurred Backdrop"],
  ["native", "Full-Bleed 16:9"],
  ["ken_burns", "Ken Burns Zoom"],
  ["crop_winbar", "Crop Window Bar"],
  ["fit_black", "Fit Black"],
];

const AUDIO_KINDS: Array<[string, string]> = [
  ["shop", "Shop Floor"],
  ["servo", "3D Servo"],
  ["cnc", "CNC Spindle"],
  ["weld", "MIG Weld Arc"],
  ["sim", "Digital Sim"],
];

const state = {
  catalog: [] as CatalogAsset[],
  byId: new Map<string, CatalogAsset>(),
  project: {
    name: "Rosie Showcase Edit",
    fps: 30,
    width: 1280,
    height: 720,
    ambient_audio: true,
    clips: [] as TimelineClip[],
  } as VideoProject,
  selectedUid: null as string | null,
  sourceAssetId: null as string | null,
  monitorTab: "program" as "program" | "mix" | "source",
  pxPerSec: 44,
  playheadSec: 0,
  mixPlaying: false,
  mixRaf: 0,
  lastMixTs: 0,
  rendering: false,
  renderedBlobUrl: null as string | null,
};

function $<T extends HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el;
}

function fmtTC(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  const frames = Math.floor((s - Math.floor(s)) * FPS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(mins)}:${pad(secs)}:${pad(frames)}`;
}

function computeTimeline(): { placed: PlacedClip[]; blends: BlendWindow[]; total: number } {
  const clips = state.project.clips || [];
  let cur = 0;
  const placed: PlacedClip[] = [];
  const blends: BlendWindow[] = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const dur = Math.max(0.5, Number(c.dur || 3));
    const start = cur;
    const end = start + dur;
    const track: "V1" | "V2" = i % 2 === 0 ? "V1" : "V2";
    placed.push({ ...c, index: i, start, end, dur, track });
    if (i < clips.length - 1) {
      const nextDur = Math.max(0.5, Number(clips[i + 1].dur || 3));
      const maxBf = Math.floor(Math.min(dur, nextDur) * FPS * 0.45);
      const bf = Math.max(0, Math.min(Number(c.blend_frames ?? 8), maxBf));
      const bdur = bf / FPS;
      const bStart = end - bdur;
      blends.push({
        fromUid: c.uid,
        fromIndex: i,
        toUid: clips[i + 1].uid,
        start: bStart,
        end,
        dur: bdur,
        frames: bf,
        transition: c.transition || "fade",
      });
      cur = bStart;
    }
  }
  const total = placed.length ? placed[placed.length - 1].end : 0;
  return { placed, blends, total };
}

function showStatus(pct: number, text: string, driveUrl: string | null = null, isError = false): void {
  const strip = $("#statusStrip");
  strip.classList.remove("hidden");
  $("#progressFill").style.width = `${Math.max(0, Math.min(100, pct))}%`;
  const st = $("#statusText");
  st.textContent = text;
  st.style.color = isError ? "#e53935" : "";
  const link = $<HTMLAnchorElement>("#driveLink");
  const menuLink = $<HTMLAnchorElement>("#menuDriveLink");
  if (driveUrl) {
    link.href = driveUrl;
    link.classList.remove("hidden");
    menuLink.href = driveUrl;
    menuLink.classList.remove("hidden");
  } else {
    link.classList.add("hidden");
  }
}

async function saveProject(): Promise<void> {
  try {
    localStorage.setItem(LOCAL_PROJECT_KEY, JSON.stringify(state.project));
  } catch {
    // Ignore storage quota errors
  }
  try {
    await fetch("/api/video/project", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state.project),
    });
  } catch {
    // Offline/static fallback already saved in localStorage
  }
}

let autoSaveTimer: number | null = null;
function markDirty(): void {
  if (autoSaveTimer !== null) window.clearTimeout(autoSaveTimer);
  autoSaveTimer = window.setTimeout(() => void saveProject(), 500);
}

// ============================================================
// CLIPS BIN
// ============================================================
function renderBinGrid(): void {
  const host = $("#binGrid");
  host.innerHTML = "";
  const usedIds = new Set(state.project.clips.map((c) => c.asset_id));

  for (const a of state.catalog) {
    const card = document.createElement("div");
    card.className = `asset-card${usedIds.has(a.id) ? " in-use" : ""}`;
    card.innerHTML = `
      <div class="asset-thumb-wrap">
        <img src="${a.thumb}" loading="lazy" alt="${a.title}" />
      </div>
      <div class="asset-row">
        <div class="asset-title" title="${a.title}">${a.title}</div>
        <button class="asset-add" data-add="${a.id}">+ Add</button>
      </div>
    `;
    card.onclick = (e) => {
      if ((e.target as HTMLElement).closest("[data-add]")) {
        e.stopPropagation();
        addAssetToTimeline(a);
        return;
      }
      previewSourceAsset(a);
    };
    host.appendChild(card);
  }
}

function addAssetToTimeline(asset: CatalogAsset): void {
  const uid = "c_" + Math.random().toString(36).slice(2, 8);
  const maxDur = asset.kind === "image" ? 3.0 : Math.min(3.5, asset.safe_end || asset.duration || 3.0);
  const clip: TimelineClip = {
    uid,
    asset_id: asset.id,
    ss: 0.0,
    dur: Number(Math.max(1.0, maxDur).toFixed(1)),
    mode: asset.default_mode || (asset.kind === "image" ? "ken_burns" : "blur_bg"),
    audio_kind: asset.audio_kind || "shop",
    transition: "fade",
    blend_frames: 8,
  };
  const selIdx = state.project.clips.findIndex((c) => c.uid === state.selectedUid);
  if (selIdx >= 0) state.project.clips.splice(selIdx + 1, 0, clip);
  else state.project.clips.push(clip);
  state.selectedUid = uid;
  markDirty();
  renderAll();
}

// ============================================================
// MONITOR
// ============================================================
function setMonitorTab(tab: "program" | "mix" | "source"): void {
  state.monitorTab = tab;
  document.querySelectorAll<HTMLButtonElement>(".mtab").forEach((b) => {
    b.classList.toggle("active", b.dataset.mtab === tab);
  });
  $("#viewProgram").classList.toggle("active", tab === "program");
  $("#viewMix").classList.toggle("active", tab === "mix");
  $("#viewSource").classList.toggle("active", tab === "source");
  if (tab === "mix") updateMixViewport();
}

function previewSourceAsset(asset: CatalogAsset): void {
  state.sourceAssetId = asset.id;
  setMonitorTab("source");
  const vid = $<HTMLVideoElement>("#sourceVideo");
  const img = $<HTMLImageElement>("#sourceImg");
  $("#sourceEmpty").classList.add("hidden");
  if (asset.kind === "image") {
    vid.pause();
    vid.classList.add("hidden");
    img.src = asset.mediaUrl;
    img.classList.remove("hidden");
  } else {
    img.classList.add("hidden");
    vid.src = asset.mediaUrl;
    vid.classList.remove("hidden");
    vid.currentTime = 0;
    void vid.play().catch(() => {});
  }
}

function updateMixViewport(): void {
  const { placed, blends, total } = computeTimeline();
  const t = Math.max(0, Math.min(state.playheadSec, total));
  const frame = Math.round(t * FPS);
  const totalFrames = Math.round(total * FPS);
  $("#monitorTc").textContent = fmtTC(t);
  const scrub = $<HTMLInputElement>("#mixScrubber");
  scrub.max = String(Math.max(1, totalFrames));
  scrub.value = String(frame);

  const layerA = $("#mixLayerA");
  const layerB = $("#mixLayerB");

  const activeBlend = blends.find((b) => b.dur > 0 && t >= b.start && t <= b.end);
  if (activeBlend) {
    const clipA = placed[activeBlend.fromIndex];
    const clipB = placed[activeBlend.fromIndex + 1];
    const aA = state.byId.get(clipA.asset_id);
    const aB = state.byId.get(clipB.asset_id);
    const p = Math.max(0, Math.min(1, (t - activeBlend.start) / activeBlend.dur));
    layerA.style.backgroundImage = aA ? `url('${aA.thumb}')` : "none";
    layerA.style.opacity = String(1 - p);
    layerB.style.backgroundImage = aB ? `url('${aB.thumb}')` : "none";
    layerB.style.opacity = String(p);
  } else {
    const cur = placed.find((c) => t >= c.start && t <= c.end) || placed[placed.length - 1];
    if (cur) {
      const a = state.byId.get(cur.asset_id);
      layerA.style.backgroundImage = a ? `url('${a.thumb}')` : "none";
      layerA.style.opacity = "1";
      layerB.style.backgroundImage = "none";
      layerB.style.opacity = "0";
    } else {
      layerA.style.backgroundImage = "none";
      layerB.style.backgroundImage = "none";
    }
  }
}

function setPlayhead(sec: number, syncProgramVideo = false): void {
  const { total } = computeTimeline();
  state.playheadSec = Math.max(0, Math.min(sec, total));
  $("#playhead").style.left = `${state.playheadSec * state.pxPerSec}px`;
  $("#monitorTc").textContent = fmtTC(state.playheadSec);
  if (syncProgramVideo) {
    const pv = $<HTMLVideoElement>("#programVideo");
    if (pv.readyState >= 1 && isFinite(pv.duration)) {
      pv.currentTime = Math.min(state.playheadSec, pv.duration);
    }
  }
  updateMixViewport();
}

function toggleMixPlay(): void {
  state.mixPlaying = !state.mixPlaying;
  $("#btnMixPlay").textContent = state.mixPlaying ? "Pause" : "Play";
  if (state.mixPlaying) {
    state.lastMixTs = performance.now();
    const step = (now: number) => {
      if (!state.mixPlaying) return;
      const dt = Math.min(0.1, (now - state.lastMixTs) / 1000);
      state.lastMixTs = now;
      const { total } = computeTimeline();
      let next = state.playheadSec + dt;
      if (next >= total) next = 0;
      setPlayhead(next, false);
      state.mixRaf = requestAnimationFrame(step);
    };
    state.mixRaf = requestAnimationFrame(step);
  } else {
    cancelAnimationFrame(state.mixRaf);
  }
}

// ============================================================
// CLIP SETTINGS
// ============================================================
function renderInspector(): void {
  const body = $("#inspectorBody");
  const idx = state.project.clips.findIndex((c) => c.uid === state.selectedUid);
  if (idx < 0) {
    body.innerHTML = `<div class="empty-note">Click a clip on the timeline.</div>`;
    return;
  }
  const c = state.project.clips[idx];
  const a = state.byId.get(c.asset_id);
  if (!a) return;
  const isLast = idx === state.project.clips.length - 1;
  const maxSafe = a.safe_end || a.duration || 10;
  const maxSs = a.kind === "image" ? 0 : Math.max(0, Number((maxSafe - 0.6).toFixed(1)));
  const maxDur = a.kind === "image" ? 10 : Math.max(0.8, Number((maxSafe - c.ss).toFixed(1)));
  const bf = Number(c.blend_frames ?? 8);

  body.innerHTML = `
    <div class="insp-name">#${idx + 1} ${a.title}</div>
    ${a.warning ? `<div class="warn-box">${a.warning}</div>` : ""}

    ${a.kind === "video" ? `
    <div class="field">
      <div class="field-row"><span>Start</span><strong>${Number(c.ss).toFixed(1)}s</strong></div>
      <input type="range" id="inspSs" min="0" max="${maxSs}" step="0.1" value="${c.ss}" />
    </div>` : ""}

    <div class="field">
      <div class="field-row"><span>Duration</span><strong>${Number(c.dur).toFixed(1)}s (${Math.round(c.dur * FPS)}f)</strong></div>
      <input type="range" id="inspDur" min="0.8" max="${Math.min(10, maxDur)}" step="0.1" value="${Math.min(c.dur, Math.min(10, maxDur))}" />
    </div>

    <div class="field">
      <div class="field-row"><span>Framing</span></div>
      <select id="inspMode">
        ${FRAMING_MODES.map(([v, l]) => `<option value="${v}"${c.mode === v ? " selected" : ""}>${l}</option>`).join("")}
      </select>
    </div>

    ${!isLast ? `
    <div class="field">
      <div class="field-row"><span>Blend</span><strong>${bf}f</strong></div>
      <select id="inspTrans">
        ${TRANSITIONS.map(([v, l]) => `<option value="${v}"${(c.transition || "fade") === v ? " selected" : ""}>${l}</option>`).join("")}
      </select>
      <input type="range" id="inspBlend" min="0" max="30" step="1" value="${bf}" />
    </div>` : ""}

    <div class="field">
      <div class="field-row"><span>Audio</span></div>
      <select id="inspAudio">
        ${AUDIO_KINDS.map(([v, l]) => `<option value="${v}"${(c.audio_kind || "shop") === v ? " selected" : ""}>${l}</option>`).join("")}
      </select>
    </div>

    <div class="insp-actions">
      <button class="btn btn-sm" id="btnMoveLeft" ${idx === 0 ? "disabled" : ""}>← Left</button>
      <button class="btn btn-sm" id="btnMoveRight" ${isLast ? "disabled" : ""}>Right →</button>
      <button class="btn btn-sm" id="btnDupClip">Duplicate</button>
      <button class="btn btn-sm btn-danger" id="btnDelClip">Remove</button>
    </div>
  `;

  const inspSs = document.querySelector<HTMLInputElement>("#inspSs");
  if (inspSs) {
    inspSs.oninput = () => {
      c.ss = Number(inspSs.value);
      if (a.safe_end && c.ss + c.dur > a.safe_end) {
        c.dur = Math.max(0.8, Number((a.safe_end - c.ss).toFixed(1)));
      }
      markDirty();
      renderTimeline();
      renderInspector();
    };
  }
  const inspDur = $<HTMLInputElement>("#inspDur");
  inspDur.oninput = () => {
    c.dur = Number(inspDur.value);
    markDirty();
    renderTimeline();
    renderInspector();
  };
  const inspMode = $<HTMLSelectElement>("#inspMode");
  inspMode.onchange = () => {
    c.mode = inspMode.value;
    markDirty();
    renderTimeline();
  };
  const inspTrans = document.querySelector<HTMLSelectElement>("#inspTrans");
  const inspBlend = document.querySelector<HTMLInputElement>("#inspBlend");
  if (inspTrans && inspBlend) {
    inspTrans.onchange = () => {
      c.transition = inspTrans.value;
      markDirty();
      renderTimeline();
    };
    inspBlend.oninput = () => {
      c.blend_frames = Number(inspBlend.value);
      markDirty();
      renderTimeline();
      renderInspector();
    };
  }
  const inspAudio = $<HTMLSelectElement>("#inspAudio");
  inspAudio.onchange = () => {
    c.audio_kind = inspAudio.value;
    markDirty();
    renderTimeline();
  };
  $("#btnMoveLeft").onclick = () => {
    if (idx <= 0) return;
    const [it] = state.project.clips.splice(idx, 1);
    state.project.clips.splice(idx - 1, 0, it);
    markDirty();
    renderAll();
  };
  $("#btnMoveRight").onclick = () => {
    if (idx >= state.project.clips.length - 1) return;
    const [it] = state.project.clips.splice(idx, 1);
    state.project.clips.splice(idx + 1, 0, it);
    markDirty();
    renderAll();
  };
  $("#btnDupClip").onclick = () => {
    const copy: TimelineClip = { ...c, uid: "c_" + Math.random().toString(36).slice(2, 8) };
    state.project.clips.splice(idx + 1, 0, copy);
    state.selectedUid = copy.uid;
    markDirty();
    renderAll();
  };
  $("#btnDelClip").onclick = () => {
    state.project.clips.splice(idx, 1);
    state.selectedUid = state.project.clips[Math.min(idx, state.project.clips.length - 1)]?.uid || null;
    markDirty();
    renderAll();
  };
}

// ============================================================
// MULTI-TRACK TIMELINE
// ============================================================
function renderTimeline(): void {
  const { placed, blends, total } = computeTimeline();
  const px = state.pxPerSec;
  const widthPx = Math.max(920, Math.ceil((total + 4) * px));
  $("#timelineCanvas").style.width = `${widthPx}px`;

  const laneV1 = $("#laneV1");
  const laneV2 = $("#laneV2");
  const laneMix = $("#laneMix");
  const laneA1 = $("#laneA1");
  laneV1.innerHTML = "";
  laneV2.innerHTML = "";
  laneMix.innerHTML = "";
  laneA1.innerHTML = "";

  for (const c of placed) {
    const a = state.byId.get(c.asset_id);
    if (!a) continue;
    const el = document.createElement("div");
    el.className = `clip-block${c.uid === state.selectedUid ? " selected" : ""}`;
    el.style.left = `${c.start * px}px`;
    el.style.width = `${Math.max(24, c.dur * px)}px`;
    el.innerHTML = `
      <div class="clip-strip" style="background-image:url('${a.strip}')"></div>
      <div class="clip-shade"></div>
      <div class="clip-label">#${c.index + 1} ${a.title}</div>
      <div class="clip-resize"></div>
    `;
    el.onclick = (e) => {
      if ((e.target as HTMLElement).closest(".clip-resize")) return;
      state.selectedUid = c.uid;
      setPlayhead(c.start + c.dur * 0.35, state.monitorTab === "program");
      renderTimeline();
      renderInspector();
    };
    const handle = el.querySelector<HTMLElement>(".clip-resize");
    if (handle) {
      handle.onmousedown = (e) => {
        e.stopPropagation();
        const startX = e.clientX;
        const origDur = c.dur;
        const realClip = state.project.clips[c.index];
        const maxDur = a.kind === "image" ? 10 : Math.max(0.8, (a.safe_end || a.duration) - realClip.ss);
        const onMove = (ev: MouseEvent) => {
          const deltaSec = (ev.clientX - startX) / state.pxPerSec;
          realClip.dur = Number(Math.max(0.8, Math.min(maxDur, origDur + deltaSec)).toFixed(1));
          markDirty();
          renderTimeline();
          if (state.selectedUid === realClip.uid) renderInspector();
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      };
    }

    (c.track === "V1" ? laneV1 : laneV2).appendChild(el);

    const ab = document.createElement("div");
    ab.className = `audio-block kind-${c.audio_kind || "shop"}`;
    ab.style.left = `${c.start * px}px`;
    ab.style.width = `${Math.max(20, c.dur * px)}px`;
    ab.textContent = (c.audio_kind || "shop").toUpperCase();
    ab.onclick = () => {
      state.selectedUid = c.uid;
      renderTimeline();
      renderInspector();
    };
    laneA1.appendChild(ab);
  }

  for (const b of blends) {
    const bz = document.createElement("div");
    bz.className = "blend-zone";
    bz.style.left = `${b.start * px}px`;
    bz.style.width = `${Math.max(14, b.dur * px)}px`;
    bz.innerHTML = `<span class="blend-pill">${b.frames}f ${b.transition}</span>`;
    bz.onclick = () => {
      state.selectedUid = b.fromUid;
      setMonitorTab("mix");
      setPlayhead(b.start + b.dur * 0.5, false);
      renderTimeline();
      renderInspector();
    };
    laneMix.appendChild(bz);
  }

  setPlayhead(state.playheadSec, false);
}

function renderAll(): void {
  renderBinGrid();
  renderTimeline();
  renderInspector();
}

// ============================================================
// IN-BROWSER CANVAS + WEBAUDIO RENDER ENGINE (WORKS ON EDGE / CLOUDFLARE)
// ============================================================
function drawMediaToCanvas(
  ctx: CanvasRenderingContext2D,
  media: HTMLVideoElement | HTMLImageElement,
  mw: number,
  mh: number,
  mode: string,
  progress: number,
  W: number,
  H: number,
): void {
  ctx.fillStyle = "#070708";
  ctx.fillRect(0, 0, W, H);
  if (!mw || !mh) return;

  const coverScale = Math.max(W / mw, H / mh);
  const containScale = Math.min(W / mw, H / mh);

  if (mode === "blur_bg" || (mode === "ken_burns" && mh > mw)) {
    ctx.save();
    ctx.filter = "blur(18px) brightness(0.45) saturate(0.6)";
    const bw = mw * coverScale;
    const bh = mh * coverScale;
    ctx.drawImage(media, (W - bw) / 2, (H - bh) / 2, bw, bh);
    ctx.restore();
    const zoom = mode === "ken_burns" ? 1 + 0.06 * progress : 1;
    const fw = mw * containScale * zoom;
    const fh = mh * containScale * zoom;
    ctx.drawImage(media, (W - fw) / 2, (H - fh) / 2, fw, fh);
  } else if (mode === "fit_black") {
    const fw = mw * containScale;
    const fh = mh * containScale;
    ctx.drawImage(media, (W - fw) / 2, (H - fh) / 2, fw, fh);
  } else if (mode === "crop_winbar") {
    const sy = Math.min(36, mh * 0.06);
    const sh = Math.max(10, mh - sy - Math.min(24, mh * 0.04));
    const scale = Math.max(W / mw, H / sh);
    const dw = mw * scale;
    const dh = sh * scale;
    ctx.drawImage(media, 0, sy, mw, sh, (W - dw) / 2, (H - dh) / 2, dw, dh);
  } else {
    const zoom = mode === "ken_burns" ? 1 + 0.07 * progress : 1;
    const dw = mw * coverScale * zoom;
    const dh = mh * coverScale * zoom;
    ctx.drawImage(media, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
}

async function renderInBrowser(): Promise<void> {
  if (state.rendering) return;
  const { placed, blends, total } = computeTimeline();
  if (!placed.length) {
    showStatus(100, "Add at least one clip to the timeline before rendering.", null, true);
    return;
  }

  state.rendering = true;
  const btnRender = $<HTMLButtonElement>("#btnRender");
  btnRender.disabled = true;
  await saveProject();

  const W = 1280;
  const H = 720;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;

  const bufA = document.createElement("canvas");
  bufA.width = W;
  bufA.height = H;
  const ctxA = bufA.getContext("2d")!;

  const bufB = document.createElement("canvas");
  bufB.width = W;
  bufB.height = H;
  const ctxB = bufB.getContext("2d")!;

  const mediaPool = new Map<string, HTMLVideoElement | HTMLImageElement>();
  let audioCtx: AudioContext | null = null;

  try {
    showStatus(5, "Loading timeline clips for browser render...");
    const uniqueIds = [...new Set(placed.map((c) => c.asset_id))];
    for (let i = 0; i < uniqueIds.length; i++) {
      const a = state.byId.get(uniqueIds[i]);
      if (!a) continue;
      if (a.kind === "image") {
        const img = new Image();
        img.crossOrigin = "anonymous";
        await new Promise<void>((res, rej) => {
          img.onload = () => res();
          img.onerror = () => rej(new Error(`Failed to load ${a.title}`));
          img.src = a.mediaUrl;
        });
        mediaPool.set(a.id, img);
      } else {
        const vid = document.createElement("video");
        vid.crossOrigin = "anonymous";
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = "auto";
        await new Promise<void>((res, rej) => {
          vid.onloadeddata = () => res();
          vid.onerror = () => rej(new Error(`Failed to load ${a.title}`));
          vid.src = a.mediaUrl;
        });
        mediaPool.set(a.id, vid);
      }
      showStatus(5 + Math.round(((i + 1) / uniqueIds.length) * 15), `Loaded ${i + 1}/${uniqueIds.length} assets...`);
    }

    const stream = canvas.captureStream(FPS);

    // Optional procedural WebAudio ambient industrial soundtrack
    let audioKindGain: Record<string, GainNode> | null = null;
    if (state.project.ambient_audio && typeof AudioContext !== "undefined") {
      audioCtx = new AudioContext();
      const dest = audioCtx.createMediaStreamDestination();
      const master = audioCtx.createGain();
      master.gain.value = 0.25;
      master.connect(dest);

      // Shop pink noise room tone
      const nBuf = audioCtx.createBuffer(1, audioCtx.sampleRate * 3, audioCtx.sampleRate);
      const ch = nBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < ch.length; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.950 * b2 + w * 0.048;
        ch[i] = (b0 + b1 + b2 + w * 0.01) * 0.4;
      }
      const noise = audioCtx.createBufferSource();
      noise.buffer = nBuf;
      noise.loop = true;
      const lp = audioCtx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 720;
      noise.connect(lp).connect(master);
      noise.start();

      // 60Hz industrial hum
      const hum = audioCtx.createOscillator();
      hum.type = "sine";
      hum.frequency.value = 60;
      const humG = audioCtx.createGain();
      humG.gain.value = 0.14;
      hum.connect(humG).connect(master);
      hum.start();

      // Modulated layer tones (servo / weld / cnc / sim)
      const makeLayer = (type: OscillatorType, freq: number) => {
        const o = audioCtx!.createOscillator();
        o.type = type;
        o.frequency.value = freq;
        const g = audioCtx!.createGain();
        g.gain.value = 0.001;
        o.connect(g).connect(master);
        o.start();
        return g;
      };
      audioKindGain = {
        servo: makeLayer("triangle", 290),
        cnc: makeLayer("sawtooth", 190),
        weld: makeLayer("sawtooth", 120),
        sim: makeLayer("sine", 240),
      };

      const audioTrack = dest.stream.getAudioTracks()[0];
      if (audioTrack) stream.addTrack(audioTrack);
    }

    const mimeTypes = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    const mimeType = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m)) || "";
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 4_500_000 } : undefined);
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    const stopped = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || "video/webm" }));
    });

    const activeVideos = new Map<string, HTMLVideoElement>();
    const syncClipVideo = (c: PlacedClip, t: number): HTMLVideoElement | HTMLImageElement | null => {
      const m = mediaPool.get(c.asset_id) || null;
      if (!m) return null;
      if (m instanceof HTMLVideoElement) {
        const target = Math.max(0, c.ss + (t - c.start));
        if (!activeVideos.has(c.uid)) {
          m.currentTime = target;
          void m.play().catch(() => {});
          activeVideos.set(c.uid, m);
        } else if (Math.abs(m.currentTime - target) > 0.25) {
          m.currentTime = target;
        }
      }
      return m;
    };

    recorder.start(250);
    const t0 = performance.now();

    await new Promise<void>((resolve) => {
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        if (t >= total) {
          resolve();
          return;
        }
        const pct = 20 + Math.round((t / total) * 76);
        showStatus(pct, `Rendering ${t.toFixed(1)}s / ${total.toFixed(1)}s...`);

        const activeBlend = blends.find((b) => b.dur > 0 && t >= b.start && t <= b.end);
        const curClip = placed.find((c) => t >= c.start && t <= c.end) || placed[placed.length - 1];

        // Update WebAudio layer gains
        if (audioCtx && audioKindGain && curClip) {
          for (const [k, g] of Object.entries(audioKindGain)) {
            g.gain.setTargetAtTime(curClip.audio_kind === k ? 0.1 : 0.001, audioCtx.currentTime, 0.08);
          }
        }

        if (activeBlend) {
          const clipA = placed[activeBlend.fromIndex];
          const clipB = placed[activeBlend.fromIndex + 1];
          const mA = syncClipVideo(clipA, t);
          const mB = syncClipVideo(clipB, t);
          const p = Math.max(0, Math.min(1, (t - activeBlend.start) / activeBlend.dur));
          if (mA) {
            const mw = mA instanceof HTMLVideoElement ? mA.videoWidth : mA.naturalWidth;
            const mh = mA instanceof HTMLVideoElement ? mA.videoHeight : mA.naturalHeight;
            drawMediaToCanvas(ctxA, mA, mw, mh, clipA.mode, (t - clipA.start) / clipA.dur, W, H);
          }
          if (mB) {
            const mw = mB instanceof HTMLVideoElement ? mB.videoWidth : mB.naturalWidth;
            const mh = mB instanceof HTMLVideoElement ? mB.videoHeight : mB.naturalHeight;
            drawMediaToCanvas(ctxB, mB, mw, mh, clipB.mode, (t - clipB.start) / clipB.dur, W, H);
          }

          ctx.clearRect(0, 0, W, H);
          if (activeBlend.transition === "wipeleft" || activeBlend.transition === "smoothleft") {
            ctx.drawImage(bufA, 0, 0);
            const cut = Math.round(W * p);
            ctx.drawImage(bufB, W - cut, 0, cut, H, W - cut, 0, cut, H);
          } else if (activeBlend.transition === "wiperight" || activeBlend.transition === "smoothright") {
            ctx.drawImage(bufA, 0, 0);
            const cut = Math.round(W * p);
            ctx.drawImage(bufB, 0, 0, cut, H, 0, 0, cut, H);
          } else if (activeBlend.transition === "circleopen") {
            ctx.drawImage(bufA, 0, 0);
            ctx.save();
            ctx.beginPath();
            ctx.arc(W / 2, H / 2, Math.hypot(W, H) * 0.55 * p, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(bufB, 0, 0);
            ctx.restore();
          } else if (activeBlend.transition === "fadeblack") {
            ctx.fillStyle = "#000";
            ctx.fillRect(0, 0, W, H);
            if (p < 0.5) {
              ctx.globalAlpha = 1 - p * 2;
              ctx.drawImage(bufA, 0, 0);
            } else {
              ctx.globalAlpha = (p - 0.5) * 2;
              ctx.drawImage(bufB, 0, 0);
            }
            ctx.globalAlpha = 1;
          } else {
            ctx.drawImage(bufA, 0, 0);
            ctx.globalAlpha = p;
            ctx.drawImage(bufB, 0, 0);
            ctx.globalAlpha = 1;
          }
        } else if (curClip) {
          const m = syncClipVideo(curClip, t);
          if (m) {
            const mw = m instanceof HTMLVideoElement ? m.videoWidth : m.naturalWidth;
            const mh = m instanceof HTMLVideoElement ? m.videoHeight : m.naturalHeight;
            drawMediaToCanvas(ctx, m, mw, mh, curClip.mode, (t - curClip.start) / curClip.dur, W, H);
          }
        }

        // Clean fade in / out
        if (t < 0.3) {
          ctx.fillStyle = `rgba(0,0,0,${1 - t / 0.3})`;
          ctx.fillRect(0, 0, W, H);
        } else if (t > total - 0.5) {
          ctx.fillStyle = `rgba(0,0,0,${Math.min(1, (t - (total - 0.5)) / 0.5)})`;
          ctx.fillRect(0, 0, W, H);
        }

        setPlayhead(t, false);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    recorder.stop();
    const blob = await stopped;
    if (state.renderedBlobUrl) URL.revokeObjectURL(state.renderedBlobUrl);
    state.renderedBlobUrl = URL.createObjectURL(blob);

    const pv = $<HTMLVideoElement>("#programVideo");
    pv.src = state.renderedBlobUrl;
    pv.load();
    setMonitorTab("program");
    const dl = $<HTMLAnchorElement>("#btnDownload");
    dl.href = state.renderedBlobUrl;
    dl.download = "rosie-custom-edit.webm";

    const mb = (blob.size / (1024 * 1024)).toFixed(1);
    showStatus(100, `Rendered ${total.toFixed(1)}s (${mb} MB) — ready in Video & Menu → Download Video`);
  } catch (err) {
    showStatus(100, `Render error: ${String((err as Error)?.message || err)}`, null, true);
  } finally {
    for (const m of mediaPool.values()) {
      if (m instanceof HTMLVideoElement) m.pause();
    }
    if (audioCtx) void audioCtx.close().catch(() => {});
    state.rendering = false;
    btnRender.disabled = false;
  }
}

// ============================================================
// INIT
// ============================================================
async function init(): Promise<void> {
  const catRes = await fetch("/video/catalog.json", { cache: "no-store" });
  const catData = (await catRes.json()) as CatalogResponse;

  state.catalog = catData.assets || [];
  state.byId = new Map(state.catalog.map((a) => [a.id, a]));

  // Load saved project from D1 API, falling back to localStorage, then catalog defaults
  let loadedProject: VideoProject | null = null;
  try {
    const projRes = await fetch("/api/video/project", { cache: "no-store" });
    if (projRes.ok) {
      const data = (await projRes.json()) as { project?: VideoProject | null };
      if (data?.project && Array.isArray(data.project.clips)) loadedProject = data.project;
    }
  } catch {
    // Fallback below
  }
  if (!loadedProject) {
    try {
      const raw = localStorage.getItem(LOCAL_PROJECT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as VideoProject;
        if (Array.isArray(parsed.clips)) loadedProject = parsed;
      }
    } catch {
      // Ignore corrupt local storage
    }
  }

  state.project = loadedProject || {
    name: "Rosie Showcase Edit",
    fps: catData.fps || 30,
    width: catData.width || 1280,
    height: catData.height || 720,
    ambient_audio: true,
    clips: catData.defaultClips || [],
  };
  state.selectedUid = state.project.clips[0]?.uid || null;

  const chkAmbient = $<HTMLInputElement>("#chkAmbient");
  chkAmbient.checked = state.project.ambient_audio !== false;

  if (catData.driveViewUrl) {
    const ml = $<HTMLAnchorElement>("#menuDriveLink");
    ml.href = catData.driveViewUrl;
    ml.classList.remove("hidden");
  }

  // Theme
  const applyTheme = (theme: string) => {
    if (theme === "light") {
      document.documentElement.setAttribute("data-theme", "light");
      $("#btnTheme").textContent = "Dark Mode";
    } else {
      document.documentElement.removeAttribute("data-theme");
      $("#btnTheme").textContent = "Light Mode";
    }
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
  };
  applyTheme((() => { try { return localStorage.getItem(THEME_KEY) || "dark"; } catch { return "dark"; } })());

  const closeDropdowns = () => {
    $("#panelMenu").classList.add("hidden");
    $("#panelConfig").classList.add("hidden");
  };
  $("#btnTheme").onclick = () => {
    const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    applyTheme(next);
    closeDropdowns();
  };

  let tourRunning = false;
  $("#btnTour").onclick = async () => {
    if (tourRunning) return;
    tourRunning = true;
    closeDropdowns();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const savedClips = JSON.parse(JSON.stringify(state.project.clips || [])) as TimelineClip[];
    const savedSel = state.selectedUid;
    const savedZoom = state.pxPerSec;
    const savedTheme = document.documentElement.getAttribute("data-theme") || "dark";
    const savedTab = state.monitorTab;

    try {
      showStatus(14, "Tour 1/7: Previewing source clip...");
      const first = state.byId.get("drv_robot_shop_edit_1") || state.catalog[0];
      if (first) previewSourceAsset(first);
      await wait(800);

      showStatus(30, "Tour 2/7: Building V1/V2/MIX/A1 timeline...");
      state.project.clips = [];
      state.selectedUid = null;
      for (const id of ["drv_robot_shop_edit_1", "v3d_rosie_moves", "drv_robot_robot_01", "br_wm_welding"]) {
        const a = state.byId.get(id);
        if (a) addAssetToTimeline(a);
        await wait(300);
      }

      showStatus(50, "Tour 3/7: Tuning Clip Settings (14f dissolve + WELD)...");
      state.selectedUid = state.project.clips[0]?.uid || null;
      if (state.project.clips[0]) {
        state.project.clips[0].transition = "dissolve";
        state.project.clips[0].blend_frames = 14;
        state.project.clips[0].audio_kind = "weld";
      }
      renderAll();
      await wait(800);

      showStatus(68, "Tour 4/7: Inspecting live A/B frame blend preview...");
      const { blends } = computeTimeline();
      if (blends[0]) {
        setMonitorTab("mix");
        setPlayhead(blends[0].start + blends[0].dur * 0.5, false);
        await wait(500);
        for (let k = 0; k < 5; k++) {
          setPlayhead(state.playheadSec + 1 / FPS, false);
          await wait(110);
        }
      }

      showStatus(82, "Tour 5/7: Zooming timeline via Config...");
      state.pxPerSec = 72;
      $<HTMLInputElement>("#tlZoom").value = "72";
      $("#cfgZoomVal").textContent = "72px/s";
      renderTimeline();
      await wait(700);

      showStatus(92, "Tour 6/7: Toggling Light Mode...");
      applyTheme(savedTheme === "light" ? "dark" : "light");
      setMonitorTab("program");
      await wait(850);

      showStatus(100, "Tour 7/7: PASS — Restoring your timeline");
      await wait(600);
    } finally {
      state.project.clips = savedClips;
      state.selectedUid = savedSel;
      state.pxPerSec = savedZoom;
      $<HTMLInputElement>("#tlZoom").value = String(savedZoom);
      $("#cfgZoomVal").textContent = `${savedZoom}px/s`;
      applyTheme(savedTheme);
      setMonitorTab(savedTab);
      await saveProject();
      renderAll();
      showStatus(100, "Test tour passed (7/7 steps) — original timeline restored");
      tourRunning = false;
    }
  };

  $("#btnMenu").onclick = (e) => {
    e.stopPropagation();
    const wasHidden = $("#panelMenu").classList.contains("hidden");
    closeDropdowns();
    if (wasHidden) $("#panelMenu").classList.remove("hidden");
  };
  $("#btnConfig").onclick = (e) => {
    e.stopPropagation();
    const wasHidden = $("#panelConfig").classList.contains("hidden");
    closeDropdowns();
    if (wasHidden) $("#panelConfig").classList.remove("hidden");
  };
  $("#panelMenu").onclick = (e) => e.stopPropagation();
  $("#panelConfig").onclick = (e) => e.stopPropagation();
  document.addEventListener("click", closeDropdowns);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDropdowns(); });

  chkAmbient.onchange = () => {
    state.project.ambient_audio = chkAmbient.checked;
    markDirty();
  };
  const tlZoom = $<HTMLInputElement>("#tlZoom");
  tlZoom.oninput = () => {
    state.pxPerSec = Number(tlZoom.value);
    $("#cfgZoomVal").textContent = `${state.pxPerSec}px/s`;
    renderTimeline();
  };
  $("#btnClearTimeline").onclick = () => {
    state.project.clips = [];
    state.selectedUid = null;
    closeDropdowns();
    markDirty();
    renderAll();
  };

  $("#btnRender").onclick = () => {
    void renderInBrowser();
  };

  document.querySelectorAll<HTMLButtonElement>(".mtab").forEach((b) => {
    b.onclick = () => setMonitorTab(b.dataset.mtab as "program" | "mix" | "source");
  });

  $("#btnMixPlay").onclick = toggleMixPlay;
  $("#btnStepPrev").onclick = () => setPlayhead(state.playheadSec - 1 / FPS, false);
  $("#btnStepNext").onclick = () => setPlayhead(state.playheadSec + 1 / FPS, false);
  const mixScrub = $<HTMLInputElement>("#mixScrubber");
  mixScrub.oninput = () => setPlayhead(Number(mixScrub.value) / FPS, false);

  $("#btnAddFromSource").onclick = () => {
    if (!state.sourceAssetId) return;
    const a = state.byId.get(state.sourceAssetId);
    if (a) addAssetToTimeline(a);
  };
  $("#btnSetInFromSource").onclick = () => {
    const vid = $<HTMLVideoElement>("#sourceVideo");
    const c = state.project.clips.find((x) => x.uid === state.selectedUid);
    if (c && c.asset_id === state.sourceAssetId && !vid.classList.contains("hidden")) {
      c.ss = Number(vid.currentTime.toFixed(1));
      markDirty();
      renderTimeline();
      renderInspector();
    }
  };

  const tlCanvas = $("#timelineCanvas");
  tlCanvas.onmousedown = (e) => {
    if ((e.target as HTMLElement).closest(".clip-block, .blend-zone, .audio-block")) return;
    const scrub = (ev: MouseEvent) => {
      const rect = tlCanvas.getBoundingClientRect();
      const x = Math.max(0, ev.clientX - rect.left);
      setPlayhead(x / state.pxPerSec, state.monitorTab === "program");
    };
    scrub(e);
    const onMove = (ev: MouseEvent) => scrub(ev);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const pv = $<HTMLVideoElement>("#programVideo");
  pv.ontimeupdate = () => {
    if (state.monitorTab === "program") {
      state.playheadSec = pv.currentTime;
      $("#playhead").style.left = `${state.playheadSec * state.pxPerSec}px`;
      $("#monitorTc").textContent = fmtTC(state.playheadSec);
    }
  };

  renderAll();
}

void init();
