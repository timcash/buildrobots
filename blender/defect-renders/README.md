# BuildRobots.us — Defect Render Pipeline & Slide Design Guidelines

Reproducible Blender 5.2+ Cycles GPU pipeline and Google Slides design rules for creating precision-metrology defect animations, the 12-cell factory ecosystem view, and executive keynote slides.

---

## 1. Repository Layout (`blender/defect-renders/`)

| File | Purpose |
| --- | --- |
| `defect_specs.py` | Specifications for all 12 component defect animations (frame ranges, target defect parts, GD&T callout copy, defect highlight windows). |
| `render_defect_scene.py` | Headless Blender 5.2+ Cycles `OPTIX`/`CUDA` renderer with Fresnel red rim-glow/outline shader, 3D `BVHTree` collision detection & auto-separation, matte-black H-frame turntable + centroid-locked red weld seams, and automated 2/3-right slide camera framing. |
| `overlay_engineering_callout.py` | 2×-supersampled Pillow compositor that draws **only** the red target reticle, CAD leader line, and GD&T defect callout card (no borders, no baked titles/footers/counters), then encodes H.264 MP4 and 2-pass palette-optimized looping GIFs. |
| `create_cnc_links.py` | Procedurally builds `generated-blends/cnc-links.blend` (#6 5-axis CNC billet robot linkage with exploded bearings/busbars and red J3 bore defect). |
| `create_gas_generator.py` | Procedurally builds `generated-blends/gas-generator.blend` (#9 micro-turbine gas generator with exploded casing/rotor and red blade-tip clearance defect). |
| `create_rosie_tasks_seq.py` | Procedurally builds `generated-blends/rosie-tasks-seq.blend` (#11 single robot arm executing Welding → Painting → Cutting sequentially with zero arm expansion and process-effect defect highlights). |
| `create_factory_ecosystem.py` | Procedurally builds the 12-cell 3D U.S. robotics factory ecosystem (`18` arms, `108` servos, `108` strainwave gears, `108` EtherCAT drives, `72` CNC links, `24` cameras, `18` AI chips, `6` battery packs, `4` fiber lasers, `3` H-frame cells, `2` gas generators, `1` shared CMM metrology hub). |
| `overlay_factory_ecosystem.py` | Composites zone callout pins and the 12-item BOM count strip onto the hero factory render (title-free so slide titles remain editable). |
| `reframe_factory_slide.py` | Applies the same 2/3-right, vertically-centered camera framing heuristic to `factory-ecosystem.blend` for Slides 1 & 10. |

---

## 2. How to Make the Renders (Vast.ai GPU Workflow)

### Step A — Rent a Vast.ai GPU (RTX 4090 / RTX 5090)

Search for a high-reliability single-GPU machine with fast network and at least 30 GB disk:

```bash
vastai search offers \
  'gpu_name in [RTX_4090, RTX_5090] num_gpus=1 rentable=true reliability>0.97 inet_down>300 inet_up>200 disk_space>=30 dph<=0.55' \
  -o 'dph+'

vastai create instance <OFFER_ID> \
  --image nvidia/cuda:12.4.1-runtime-ubuntu22.04 \
  --disk 35 --ssh --direct --raw
```

### Step B — Install Blender 5.2.4 LTS & Dependencies on the GPU Host

> **Note:** `download.blender.org` frequently returns HTTP `403` to datacenter IPs. Use the OCF Berkeley mirror with a browser `User-Agent`.

```bash
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl xz-utils ca-certificates ffmpeg python3 python3-pil python3-numpy \
  fontconfig fonts-dejavu-core \
  libx11-6 libxext6 libxrender1 libxxf86vm1 libxfixes3 libxi6 libxkbcommon0 libsm6 libice6 \
  libgl1 libglx0 libegl1 libgomp1

mkdir -p /opt/blender
curl -fsSL -A "Mozilla/5.0" \
  "https://mirrors.ocf.berkeley.edu/blender/release/Blender5.2/blender-5.2.4-linux-x64.tar.xz" \
  | tar -xJ -C /opt/blender
ln -sf /opt/blender/blender-5.2.4-linux-x64/blender /usr/local/bin/blender
```

### Step C — Build Generated Scenes (If Needed)

```bash
blender -b --factory-startup --python-exit-code 1 \
  --python blender/defect-renders/create_cnc_links.py -- \
  --output blender/defect-renders/generated-blends/cnc-links.blend

blender -b --factory-startup --python-exit-code 1 \
  --python blender/defect-renders/create_gas_generator.py -- \
  --output blender/defect-renders/generated-blends/gas-generator.blend

blender -b --factory-startup --python-exit-code 1 \
  --python blender/defect-renders/create_rosie_tasks_seq.py -- \
  --rosie-blend blender/components/rosie/rosie.blend \
  --output blender/defect-renders/generated-blends/rosie-tasks-seq.blend
```

### Step D — Preview-Validate Before Full Renders

Always render 3 key frames first (assembled, mid-explode, peak defect) and visually inspect the contact sheet before committing to a full 216–240 frame render:

```bash
blender -b --disable-autoexec --python-exit-code 1 \
  --python blender/defect-renders/render_defect_scene.py -- \
  --slug 03-strainwave-gear \
  --outdir /work/preview/03-strainwave-gear \
  --frames 1,60,140 \
  --samples 10 \
  --layout slide-right

python3 blender/defect-renders/overlay_engineering_callout.py \
  --slug 03-strainwave-gear \
  --outdir /work/preview/03-strainwave-gear \
  --no-mp4
```

### Step E — Full Production Render, Callout Composite & GIF/MP4 Encoding

```bash
blender -b --disable-autoexec --python-exit-code 1 \
  --python blender/defect-renders/render_defect_scene.py -- \
  --slug <SLUG> \
  --outdir /work/output/<SLUG> \
  --save-blend /work/output/blends/<SLUG>.blend \
  --layout slide-right   # use `slide-right` for full-slide videos, `center` for grid tiles

python3 blender/defect-renders/overlay_engineering_callout.py \
  --slug <SLUG> \
  --outdir /work/output/<SLUG> \
  --gif --gif-width 920
```

Supported `<SLUG>` values (`1`–`12`):
`01-servo`, `02-ethercat-drive`, `03-strainwave-gear`, `04-industrial-camera`, `05-industrial-laser`, `06-cnc-links`, `07-large-battery-pack`, `08-ai-chip`, `09-gas-generator`, `10-industrial-robot-arm`, `11-robot-arm-weld-paint-cut`, `12-dual-arm-h-frame`.

### Step F — Factory Ecosystem Hero & Orbit Loop

```bash
# Build 12-cell factory & annotated 2560x1440 hero (Slide 3)
blender -b --factory-startup --python-exit-code 1 \
  --python blender/defect-renders/create_factory_ecosystem.py -- \
  --output-blend /work/factory/factory-ecosystem.blend \
  --outdir /work/factory \
  --hero-only

python3 blender/defect-renders/overlay_factory_ecosystem.py \
  --outdir /work/factory \
  --saira /work/output/Saira.ttf

# Reframe 2/3-right for Slide 1 hero still & Slide 10 looping orbit
blender -b --disable-autoexec --python-exit-code 1 \
  --python blender/defect-renders/reframe_factory_slide.py -- \
  --blend /work/factory/factory-ecosystem.blend \
  --outdir /work/output/factory

ffmpeg -nostdin -y -framerate 24 -i /work/output/factory/raw/frame_%04d.png \
  -c:v libx264 -crf 17 -preset medium -pix_fmt yuv420p -movflags +faststart \
  /work/output/factory/factory-ecosystem.mp4

ffmpeg -nostdin -y -i /work/output/factory/factory-ecosystem.mp4 \
  -vf "fps=12,scale=920:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=192:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3" \
  /work/output/factory/factory-ecosystem.gif
```

### Step G — Always Destroy Vast.ai Instances Immediately

```bash
vastai destroy instance <INSTANCE_ID> -y
vastai show instances --raw   # confirm returns []
```

---

## 3. Technical Rendering Standards & Heuristics

1. **Red Rim-Glow / Outline Defect Highlight (No Flat Red Paint):**
   - Preserve the defective part's realistic metal/copper/silicon interior via its `Principled BSDF`.
   - Add a `ShaderNodeLayerWeight (Facing)^2.6` → `ColorRamp` → `AddShader` crimson emission (`#FF2E22`) so silhouette and grazing edges glow crisp CAD red while the part's real surface stays readable.
   - Strip all legacy blue highlights (using tight saturation gating `b > 0.28`, `b - r > 0.18`, `b > 2.2 * r` so cool-slate gray metals are never falsely turned red).
2. **3D `BVHTree` Collision Detection on Exploding Assemblies:**
   - Every expanding component runs exact world-space polygon `BVHTree.overlap()` across moving subcomponent groups at peak expansion (`verify_and_resolve_collisions`), automatically scaling outward displacement vectors until `0` mesh collisions remain.
3. **Zero Expansion on Active Task Arms (#11 & #12):**
   - Never explode a robot arm while it is welding, painting, or cutting—focus the red highlight and defect callout strictly on the **process effect** (weld seam porosity/undercut, paint film under-build, plasma kerf taper).
   - For the dual-arm H-frame cell (#12): render the H-frame turntable matte black (`#1C2026`), keep both arms locked on the exact joint, and thicken weld seam meshes (`Cycle part N / seam 1`, `seam 2`) around each seam's own **local centroid `(cx, cz)`** (never around object origin `(0, 0, 0)`) so the glowing red weld stays aligned within `0.33 mm` of the MIG torch TCP.
4. **2/3-Right, Vertically-Centered Camera Framing Heuristic (`auto_frame_camera_for_slide`):**
   - Projects every visible foreground mesh vertex into camera space across sampled frames (assembled through peak expansion).
   - Solves exact orthographic `ortho_scale`, `shift_x`, and `shift_y` so the subject stays inside:
     - **Horizontal safe box:** `u ∈ [0.35, 0.96]` (center `u ≈ 0.655`, leaving `> 1/3` clean open studio space on the left for slide text).
     - **Vertical safe box:** `v ∈ [0.12, 0.88]` (center `v ≈ 0.50`, leaving `12%` padding top and bottom).
   - Applies bounded adaptive zoom (`max_zoom_ratio = 1.28`) with Gaussian temporal smoothing plus hard margin clamping so assembled and exploded states never clip, and scales studio ground/shadow catchers `4.5×` horizontally so shifting right never exposes a floor edge.
5. **Borderless, Callout-Only Video Composites:**
   - Render **only** the 3D part/scene + 2×-supersampled red target reticle, CAD leader line, and bottom-right GD&T defect callout card.
   - **Never** bake drawing borders, corner ticks, progress bars, frame counters, slide titles, or subtitles into videos—keep all typography editable in Google Slides.
   - Avoid exotic Unicode GD&T glyphs missing from `DejaVuSansMono` (use `TIR`, `±`, `Ø`, `µm`, `°`, `≤`).
6. **Shell / Remote Execution Gotchas:**
   - Always pass `-nostdin` and `</dev/null` to `ffmpeg` and `blender` in remote scripts so they never swallow loop stdin.
   - Use `LANCZOS = getattr(getattr(Image, "Resampling", Image), "LANCZOS")` for Ubuntu Pillow 9.x / 10.x compatibility.

---

## 4. Google Slides Design Guidelines

1. **Word Budget:** **Strictly ≤ 30 words per slide** (target 16–23 words: short red mono kicker + punchy 1-sentence headline + concise 1-sentence subtitle).
2. **Full-Bleed 16:9 Visuals:** Every featured animation or hero image fills the full `720 × 405 pt` slide canvas edge-to-edge on matching `#EBEBEB` studio background.
3. **1/3 Left Text / 2/3 Right Visual Focus:**
   - Place all editable slide text cleanly in the open left 1/3 column (`x = 16..236 pt`, vertically centered around `y = 112..292 pt`), with a `4 pt` crimson accent bar (`#D92D20`).
   - All featured 3D animations occupy the right 2/3 (`u ∈ [0.35, 0.96]`, `v ∈ [0.12, 0.88]`), eliminating any text-over-geometry overlap.
4. **No Dark Banners or Text Backing Cards:**
   - Remove all dark scrims and frosted backing rectangles behind text elements.
   - Omit `background_color` on `add-textbox` (in `gslides` CLI, passing `"transparent"` on `add-textbox` renders black; omitting it leaves textboxes genuinely transparent).
   - Use high-contrast dark charcoal typography (`#181B20` headline, `#4B5560` subtext, `#D92D20` uppercase `Roboto Mono` kicker) directly over the clean studio paper background.
5. **Editable Native Text Only:** Every slide title, kicker, and subtitle lives as native Google Slides text boxes on top of the visual layer (insert background media first, add text layer second so z-order is guaranteed).
6. **Auto-Playing Looping Animations:**
   - Embed 2-pass palette-optimized looping GIFs (`920×518`, 12 fps) directly into slides via `insert-image-from-file` so animations auto-play seamlessly in presentation mode without requiring clicks.
   - Host full 24 fps H.264 MP4 masters in Google Drive and link each in the corresponding slide's speaker notes.
7. **Component Focus Clarity:**
   - Keep component slides single-subject (e.g., CNC billet linkage slide shows only the billet linkage, not a competing full robot arm).
   - Use the full-slide annotated factory ecosystem map (with all 12 cell types and part counts in a clean BOM strip) to anchor the shared-tooling and shared-metrology story.
8. **Visual QA Loop:** Always export every modified slide via `gslides readonly export-thumbnail` and visually inspect every PNG for text overlap, fill bugs, clipping, and balance before sharing.
