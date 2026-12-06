import * as THREE from "three";
import { createAssemblerScenes, type AssemblerSceneController } from "./assembler/scenes.ts";
import {
  encodeAssemblerReelMp4,
  encodeClipToSerializable,
  muxSerializedClipsToMp4,
  type AssemblerReelSpec,
  type SerializedCachedClip,
} from "./assembler/video-encoder.ts";

const SCENES_VERSION = "mech-cad-v1";

const canvas = document.getElementById("stage") as HTMLCanvasElement;
const selectEl = document.getElementById("scene-select") as HTMLSelectElement | null;
const exportBtn = document.getElementById("export-btn") as HTMLButtonElement | null;
const statusEl = document.getElementById("status") as HTMLElement | null;

const params = new URLSearchParams(location.search);
if (params.get("headless") === "1") {
  document.body.classList.add("headless");
}

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  preserveDrawingBuffer: true,
  powerPreference: "high-performance",
});
renderer.setClearColor(0xffffff, 1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xffffff);

// Crisp 3-point monochrome CAD studio lighting
scene.add(new THREE.AmbientLight(0xffffff, 0.72));
const key = new THREE.DirectionalLight(0xffffff, 1.35);
key.position.set(4, 6, 5);
scene.add(key);
const fill = new THREE.DirectionalLight(0xf2f5fa, 0.65);
fill.position.set(-5, 3, 2);
scene.add(fill);
const rim = new THREE.DirectionalLight(0xffffff, 0.55);
rim.position.set(-2, 4, -5);
scene.add(rim);

const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
const controllers = createAssemblerScenes();
const byId = new Map<string, AssemblerSceneController>();
for (const c of controllers) {
  c.group.visible = false;
  scene.add(c.group);
  byId.set(c.id, c);
  if (selectEl) {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.label;
    selectEl.append(opt);
  }
}

let activeId = controllers[0].id;
let renderW = Number(params.get("w") || window.innerWidth || 1280);
let renderH = Number(params.get("h") || window.innerHeight || 720);

function setViewport(w: number, h: number) {
  renderW = w;
  renderH = h;
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
}

function renderSceneAt(sceneId: string, tNorm: number): HTMLCanvasElement {
  const ctrl = byId.get(sceneId) ?? controllers[0];
  for (const c of controllers) c.group.visible = c === ctrl;

  const aspect = renderW / renderH;
  // Slightly wider framing on portrait so the horizontal workplane + scale bar fit cleanly
  const halfH = aspect < 1 ? (ctrl.orthoHeight * 0.5) / Math.max(0.58, aspect) : ctrl.orthoHeight * 0.5;
  const halfW = halfH * aspect;
  camera.left = -halfW;
  camera.right = halfW;
  camera.top = halfH;
  camera.bottom = -halfH;
  camera.position.set(ctrl.cameraPos[0], ctrl.cameraPos[1], ctrl.cameraPos[2]);
  camera.lookAt(ctrl.cameraTarget[0], ctrl.cameraTarget[1], ctrl.cameraTarget[2]);
  camera.updateProjectionMatrix();

  ctrl.update(tNorm);
  renderer.render(scene, camera);
  return canvas;
}

function defaultReel(width: number, height: number, fps = 24): AssemblerReelSpec {
  return {
    name: `buildrobots-assembler-${width}x${height}`,
    filename: width >= height ? "buildrobots-reel-landscape.mp4" : "buildrobots-reel-portrait.mp4",
    width,
    height,
    fps,
    clips: [
      { id: "workcell-weld", sceneId: "workcell-weld", title: "AMR Workcell — Weld", durationSec: 4.0, versionHash: SCENES_VERSION },
      { id: "workcell-clean", sceneId: "workcell-clean", title: "AMR Workcell — Clean", durationSec: 4.0, versionHash: SCENES_VERSION },
      { id: "workcell-cut", sceneId: "workcell-cut", title: "AMR Workcell — Cut", durationSec: 4.0, versionHash: SCENES_VERSION },
      { id: "rosie-arm", sceneId: "rosie-arm", title: "6-DOF Industrial Arm", durationSec: 3.0, versionHash: SCENES_VERSION },
      { id: "servomotor", sceneId: "servomotor", title: "AC Servomotor 130 mm", durationSec: 3.0, versionHash: SCENES_VERSION },
    ],
  };
}

// Expose deterministic headless API for zero-Blender CLI video generation & persistent per-clip caching
declare global {
  interface Window {
    __assemblerVideo?: {
      listScenes: () => string[];
      getDefaultClips: () => { id: string; sceneId: string; title: string; durationSec: number }[];
      renderFrame: (sceneId: string, tNorm: number, w: number, h: number) => string;
      encodeClip: (clip: { id: string; sceneId: string; title: string; durationSec: number }, w: number, h: number, fps: number, fingerprint: string) => Promise<SerializedCachedClip>;
      muxClipsBase64: (clips: readonly SerializedCachedClip[], fps: number) => Promise<{ base64: string; frameCount: number; durationSec: number; muxTimeMs: number }>;
      exportReelBase64: (w: number, h: number, fps?: number, sceneIds?: string[]) => Promise<{
        base64: string;
        frameCount: number;
        durationSec: number;
        encodeTimeMs: number;
        cachedClips: number;
        encodedClips: number;
      }>;
    };
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

window.__assemblerVideo = {
  listScenes: () => controllers.map((c) => c.id),
  getDefaultClips: () => defaultReel(1280, 720, 24).clips.map(({ id, sceneId, title, durationSec }) => ({ id, sceneId, title, durationSec })),
  renderFrame: (sceneId: string, tNorm: number, w: number, h: number) => {
    setViewport(w, h);
    renderSceneAt(sceneId, tNorm);
    return canvas.toDataURL("image/jpeg", 0.92);
  },
  encodeClip: async (clip, w, h, fps, fingerprint) => {
    setViewport(w, h);
    return encodeClipToSerializable({
      clip: { ...clip, versionHash: fingerprint },
      width: w,
      height: h,
      fps,
      fingerprint,
      renderFrame: (sid, t) => renderSceneAt(sid, t),
    });
  },
  muxClipsBase64: async (clips, fps) => {
    const t0 = performance.now();
    const res = await muxSerializedClipsToMp4(clips, fps);
    return {
      base64: bytesToBase64(res.bytes),
      frameCount: res.frameCount,
      durationSec: res.durationSec,
      muxTimeMs: Math.round(performance.now() - t0),
    };
  },
  exportReelBase64: async (w: number, h: number, fps = 24, sceneIds?: string[]) => {
    setViewport(w, h);
    const full = defaultReel(w, h, fps);
    const clips = sceneIds?.length ? full.clips.filter((c) => sceneIds.includes(c.sceneId)) : full.clips;
    const res = await encodeAssemblerReelMp4({
      reel: { ...full, clips },
      renderFrame: (sid, t) => renderSceneAt(sid, t),
      useCache: true,
    });
    return {
      base64: bytesToBase64(res.bytes),
      frameCount: res.frameCount,
      durationSec: res.durationSec,
      encodeTimeMs: res.encodeTimeMs,
      cachedClips: res.cachedClips,
      encodedClips: res.encodedClips,
    };
  },
};

setViewport(renderW, renderH);

if (selectEl) {
  selectEl.addEventListener("change", () => {
    activeId = selectEl.value;
  });
}

if (exportBtn) {
  exportBtn.addEventListener("click", async () => {
    if (statusEl) statusEl.textContent = "Encoding H.264 MP4...";
    exportBtn.disabled = true;
    try {
      setViewport(1280, 720);
      const res = await encodeAssemblerReelMp4({
        reel: defaultReel(1280, 720, 24),
        renderFrame: (sid, t) => renderSceneAt(sid, t),
      });
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      if (statusEl) {
        statusEl.textContent = `Done (${(res.bytes.length / 1024).toFixed(0)} KB, ${res.encodeTimeMs}ms, cached=${res.cachedClips})`;
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      exportBtn.disabled = false;
    }
  });
}

if (params.get("headless") !== "1") {
  const start = performance.now();
  const tick = (now: number) => {
    const t = ((now - start) / 4000) % 1;
    renderSceneAt(activeId, t);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
} else {
  renderSceneAt(activeId, 0.5);
}
