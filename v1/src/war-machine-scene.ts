import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { asset } from "./paths.ts";
import { stops, type Stop, type Site } from "./tour.ts";
import { createDrawingPart, outlineResolution, setDrawingMode } from "./line-drawing.ts";

/** One model and one synchronized native Blender clip across every story slide. */
export function createScene(
  host: HTMLElement,
  onError: (message: string) => void,
  _onSite: (site: Site) => void,
) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setClearColor(0xffffff, 0);
  host.append(renderer.domElement);
  renderer.domElement.setAttribute("aria-label", "War Machine: two animated Rosie robot arms welding and loading a production cell. Drag to orbit.");

  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-5, 5, 5, -5, 0.01, 100);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = Math.PI * 0.8;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const params = new URLSearchParams(location.search);
  const videoMode = params.has("video");
  const profiling = params.has("profile");
  let mixer: T.AnimationMixer | undefined;
  let duration = 0;
  let clock = 12;
  let videoTimeS: number | undefined;
  let previous = 0;
  let profileAt = 0;
  const center = new T.Vector3();
  const size = new T.Vector3(8, 3, 5);

  function resize() {
    const { width, height } = host.getBoundingClientRect();
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    renderer.getDrawingBufferSize(outlineResolution);
    const aspect = width / height;
    const span = Math.max(size.length() * 0.60, (size.x + size.z) * 0.39 / aspect);
    camera.left = -span * aspect;
    camera.right = span * aspect;
    camera.top = span;
    camera.bottom = -span;
    camera.setViewOffset(width, height, 0, -height * 0.085, width, height);
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(host);

  const draco = new DRACOLoader().setDecoderPath(asset("models/draco/"));
  new GLTFLoader().setDRACOLoader(draco).load(asset("models/war-machine.glb"), (gltf) => {
    try {
      if (gltf.animations.length !== 1) throw new Error("Expected the synchronized War Machine production loop.");
      const model = gltf.scene;
      const meshes: T.Mesh[] = [];
      model.traverse((object) => { if (object instanceof T.Mesh) meshes.push(object); });
      for (const mesh of meshes) {
        if (mesh.name.startsWith("Weld_arc")) {
          mesh.material = new T.MeshBasicMaterial({ color: 0x72caff, toneMapped: false });
          continue;
        }
        const part = createDrawingPart(mesh);
        part.enclosure = Boolean(mesh.userData["ISO display"]);
        setDrawingMode(part, part.enclosure ? "context" : "overview", 0.24);
        if (mesh.name.startsWith("MIG_")) {
          part.edge.material.color.setHex(0xc51920);
          part.outline?.material.color.setHex(0xc51920);
        }
      }
      scene.add(model);
      mixer = new T.AnimationMixer(model);
      const clip = gltf.animations[0];
      duration = clip.duration;
      mixer.clipAction(clip).setLoop(T.LoopRepeat, Infinity).play();
      mixer.setTime(clock);
      model.updateMatrixWorld(true);
      const bounds = new T.Box3().setFromObject(model);
      bounds.getCenter(center);
      bounds.getSize(size);
      controls.target.copy(center);
      camera.position.copy(center).add(new T.Vector3(1, 0.62, 0.85).normalize().multiplyScalar(18));
      camera.lookAt(center);
      resize();
      host.dataset.models = "ready";
      host.dataset.model = "war-machine";
      host.dataset.modelCount = "1";
      host.dataset.animationClips = String(gltf.animations.length);
      host.dataset.animationDuration = String(duration);
      host.dataset.drawingMode = "hidden-line";
      host.dataset.migHead = String(meshes.some((mesh) => mesh.name.startsWith("MIG_welding_head")));
    } catch (error) {
      host.dataset.models = "error";
      onError(error instanceof Error ? error.message : "War Machine could not load.");
    }
  }, undefined, () => {
    host.dataset.models = "error";
    onError("The War Machine model could not load. Check your connection and reload.");
  });

  function show(stop: Stop, _site?: Site) {
    host.dataset.layer = String(stop.layer);
    host.dataset.focus = stop.focus ?? stop.geo ?? "globe";
    // Story navigation never swaps the model or restarts its production cycle.
  }
  show(stops[0]);
  function frame(now: number) {
    requestAnimationFrame(frame);
    const delta = previous ? Math.min((now - previous) / 1000, 0.1) : 0;
    previous = now;
    if (document.hidden) return;
    if (mixer) {
      if (videoTimeS !== undefined) clock = videoTimeS;
      else if (!reduced.matches && !videoMode) clock += delta;
      mixer.setTime(clock);
      host.dataset.animationTime = (clock % duration).toFixed(3);
      host.dataset.animationPlaying = String(!reduced.matches && !videoMode && videoTimeS === undefined);
      if (videoTimeS !== undefined) host.dataset.weldVideoTimeS = String(videoTimeS);
    }
    controls.update();
    renderer.render(scene, camera);
    if (profiling && now - profileAt >= 1000) {
      host.dataset.renderStats = JSON.stringify({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries, pixelRatio: renderer.getPixelRatio(), near: camera.near });
      profileAt = now;
    }
  }
  resize();
  requestAnimationFrame(frame);
  return {
    show,
    canvas: renderer.domElement,
    setVideoTime(timeS: number) {
      if (videoMode && Number.isFinite(timeS) && timeS >= 0) videoTimeS = timeS;
    },
  };
}
