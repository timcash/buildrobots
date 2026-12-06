"""Convert any Build Robots .blend scene into a shaded greyscale mechanical-drawing render
with calibrated floor scale grid and a camera-locked lower-left engineering scale bar.

Visual reference: advanced-metal-research/amr-website drawings
(under-left-graphite.webp, war-machine-hero.webp, side-dims-white.webp):
  - Pure #FFFFFF drafting background
  - Rich monochrome greyscale CAD shading (Principled BSDF + crevice AO + 3-point studio lighting)
    preserving original part luminance tiers (charcoal chassis, machined aluminum, light housings)
  - Jet-black / graphite ink Freestyle silhouettes & mechanical creases
  - Vivid emissive accents preserved for active processes (weld, laser clean, cut)
  - Calibrated 3D floor grid directly underneath the object with major/minor lines
  - Camera-locked engineering scale bar in the lower-left (mathematically exact to ortho_scale)

Usage (Blender 5.x --background):
  blender -b --disable-autoexec scene.blend --python-exit-code 1 \
      --python blender/mech-drawing/apply_mech_style.py -- \
      --out ./out/rosie --frames 1:60 --label "ROSIE 1400"
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector


def srgb_to_linear(hex_str: str):
    h = hex_str.lstrip("#")
    vals = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c < 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in vals) + (1.0,)


def lum_to_linear_rgba(srgb_lum: float):
    c = max(0.0, min(1.0, srgb_lum))
    lin = c / 12.92 if c < 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (lin, lin, lin, 1.0)


def make_flat_emission_mat(name: str, hex_color: str):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = srgb_to_linear(hex_color)
    em.inputs["Strength"].default_value = 1.0
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return mat


def make_greyscale_shaded_mat(name: str, base_lum: float, ao_lum: float, metallic: float, roughness: float, ao_dist: float):
    """Monochrome greyscale Principled BSDF with crevice Ambient Occlusion for technical shaded CAD look."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.45

    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 8
    ao.inputs["Distance"].default_value = ao_dist

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.12
    ramp.color_ramp.elements[0].color = lum_to_linear_rgba(ao_lum)
    ramp.color_ramp.elements[1].position = 0.88
    ramp.color_ramp.elements[1].color = lum_to_linear_rgba(base_lum)

    nt.links.new(ao.outputs["AO"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def extract_material_luminance(mat) -> tuple[float, float, float]:
    """Return (srgb_luminance, metallic, roughness) from an existing Blender material."""
    col = (0.72, 0.72, 0.72)
    metal = 0.25
    rough = 0.42
    if mat and mat.use_nodes and mat.node_tree:
        for node in mat.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                bc = node.inputs["Base Color"].default_value
                col = (bc[0], bc[1], bc[2])
                metal = float(node.inputs["Metallic"].default_value)
                rough = float(node.inputs["Roughness"].default_value)
                break
    elif mat:
        bc = mat.diffuse_color
        col = (bc[0], bc[1], bc[2])
    # Linear RGB to approximate sRGB luminance
    lin_l = 0.2126 * col[0] + 0.7152 * col[1] + 0.0722 * col[2]
    srgb_l = 12.92 * lin_l if lin_l <= 0.0031308 else 1.055 * (lin_l ** (1.0 / 2.4)) - 0.055
    return max(0.18, min(0.95, srgb_l)), min(0.55, metal), max(0.28, min(0.75, rough))


def is_emissive_accent(mat) -> bool:
    if not mat or not mat.use_nodes or not mat.node_tree:
        return False
    lname = mat.name.lower()
    if any(k in lname for k in ("spark", "arc", "core", "plasma", "ejecta", "clean", "laser", "status", "glow", "beam", "mist")):
        if "cleaned" not in lname and "cleanroom" not in lname:
            return True
    for node in mat.node_tree.nodes:
        if node.type == "EMISSION":
            if node.inputs["Strength"].default_value > 0.35:
                return True
        if node.type == "BSDF_PRINCIPLED":
            es = node.inputs.get("Emission Strength")
            if es and es.default_value > 0.35:
                return True
    return False


def convert_materials_to_greyscale_cad(ao_dist: float):
    """Convert non-emissive solid materials to rich monochrome greyscale CAD shading."""
    default_light = make_greyscale_shaded_mat("MechCAD_Light", 0.84, 0.56, 0.20, 0.42, ao_dist)
    oxide_mat = make_greyscale_shaded_mat("MechCAD_Oxide", 0.36, 0.20, 0.25, 0.65, ao_dist)
    clean_mat = make_greyscale_shaded_mat("MechCAD_CleanSteel", 0.94, 0.78, 0.45, 0.22, ao_dist)
    mat_cache = {}

    for obj in bpy.data.objects:
        if obj.type not in ("MESH", "CURVE", "SURFACE"):
            continue
        lname = obj.name.lower()
        if obj.is_shadow_catcher or "shadow catcher" in lname or "backdrop" in lname or "cyclorama" in lname or "studio floor" in lname:
            obj.hide_render = True
            obj.hide_viewport = True
            continue
        if not obj.data or not hasattr(obj.data, "materials"):
            continue
        if len(obj.data.materials) == 0:
            obj.data.materials.append(default_light)
            continue
        for idx, mat in enumerate(list(obj.data.materials)):
            if mat is None:
                obj.data.materials[idx] = default_light
            elif is_emissive_accent(mat):
                continue
            elif "oxide" in mat.name.lower() or "oxidized" in lname:
                obj.data.materials[idx] = oxide_mat
            elif "cleaned" in mat.name.lower() or "clean swath" in lname:
                obj.data.materials[idx] = clean_mat
            else:
                if mat.name not in mat_cache:
                    lum, metal, rough = extract_material_luminance(mat)
                    # Lift very dark blacks slightly so Freestyle ink lines remain legible against dark chassis
                    base_lum = max(0.32, min(0.90, 0.24 + lum * 0.72))
                    ao_lum = max(0.16, base_lum * 0.64)
                    mat_cache[mat.name] = make_greyscale_shaded_mat(
                        f"MechCAD_{len(mat_cache):03d}", base_lum, ao_lum, metal * 0.65, rough, ao_dist
                    )
                obj.data.materials[idx] = mat_cache[mat.name]


def setup_cad_studio_lights(scene, center: Vector, span: float):
    """Add crisp 3-point monochrome studio lighting for rich greyscale 3D shading."""
    col = bpy.data.collections.new("MechLights")
    scene.collection.children.link(col)

    # Disable old harsh colored/mismatched lights (keep active arc point lamps!)
    for obj in list(scene.objects):
        if obj.type == "LIGHT" and "arc spill" not in obj.name.lower():
            obj.hide_render = True
            obj.hide_viewport = True

    d = max(1.0, span * 2.4)
    specs = [
        ("KeyLight", center + Vector((d * 0.9, -d * 1.1, d * 1.25)), d * 0.85, 220.0 * (d * d / 6.0)),
        ("FillLight", center + Vector((-d * 1.1, -d * 0.6, d * 0.75)), d * 1.15, 95.0 * (d * d / 6.0)),
        ("RimLight", center + Vector((-d * 0.4, d * 1.2, d * 0.95)), d * 0.90, 120.0 * (d * d / 6.0)),
    ]
    for name, loc, size, energy in specs:
        ldata = bpy.data.lights.new(name, "AREA")
        ldata.shape = "RECTANGLE"
        ldata.size = size
        ldata.size_y = size * 0.75
        ldata.energy = energy
        ldata.color = (1.0, 1.0, 1.0)
        lobj = bpy.data.objects.new(name, ldata)
        lobj.location = loc
        lobj.rotation_euler = (center - loc).to_track_quat("-Z", "Y").to_euler()
        col.objects.link(lobj)


def compute_scene_bounds(scene, sample_frames):
    """Compute world-space bounding box of visible subject geometry across sample frames."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    xs, ys, zs = [], [], []
    orig_frame = scene.frame_current
    for f in sample_frames:
        scene.frame_set(f)
        depsgraph.update()
        for obj in scene.objects:
            if obj.type not in ("MESH", "CURVE") or obj.hide_render:
                continue
            if obj.is_shadow_catcher:
                continue
            lname = obj.name.lower()
            if any(k in lname for k in ("shadow", "backdrop", "cyclorama", "studio", "mechgrid", "mechhud", "lane guide", "floor")):
                continue
            dims = obj.dimensions
            if max(dims.x, dims.y) > 8.0 and dims.z < 0.05:
                continue
            ev = obj.evaluated_get(depsgraph)
            if not ev.bound_box:
                continue
            for corner in ev.bound_box:
                w = ev.matrix_world @ Vector(corner)
                xs.append(w.x)
                ys.append(w.y)
                zs.append(w.z)
    scene.frame_set(orig_frame)
    if not xs:
        return Vector((-0.5, -0.5, 0.0)), Vector((0.5, 0.5, 1.0))
    return Vector((min(xs), min(ys), min(zs))), Vector((max(xs), max(ys), max(zs)))


def choose_grid_spec(span_m: float):
    """Choose clean engineering minor/major grid step and scale bar length in meters."""
    if span_m <= 0.16:
        return 0.01, 0.05, 0.05, "mm"
    if span_m <= 0.40:
        return 0.02, 0.10, 0.10, "mm"
    if span_m <= 1.20:
        return 0.05, 0.25, 0.50, "mm"
    return 0.10, 0.50, 1.00, "mm"


def format_dim(meters: float, unit: str = "mm") -> str:
    if unit == "mm":
        mm = round(meters * 1000.0)
        return f"{mm} mm"
    return f"{meters:.2f} m"


def add_flat_strip(col, name, p1: Vector, p2: Vector, width: float, z: float, mat):
    d = Vector((p2.x - p1.x, p2.y - p1.y, 0.0))
    length = d.length
    if length < 1e-6:
        return None
    ux = d / length
    uy = Vector((-ux.y, ux.x, 0.0)) * (width * 0.5)
    v0 = Vector((p1.x, p1.y, z)) - uy
    v1 = Vector((p2.x, p2.y, z)) - uy
    v2 = Vector((p2.x, p2.y, z)) + uy
    v3 = Vector((p1.x, p1.y, z)) + uy
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([v0, v1, v2, v3], [], [(0, 1, 2, 3)])
    mesh.update()
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    obj.visible_shadow = False
    col.objects.link(obj)
    return obj


def add_hud_rect(col, cam, name, x0: float, y0: float, x1: float, y1: float, depth: float, mat):
    """Add a razor-sharp rectangle in camera-local space at z = -depth."""
    mesh = bpy.data.meshes.new(name)
    verts = [(x0, y0, -depth), (x1, y0, -depth), (x1, y1, -depth), (x0, y1, -depth)]
    mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
    mesh.update()
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    obj.parent = cam
    obj.visible_shadow = False
    col.objects.link(obj)
    return obj


def add_hud_text(col, cam, name, text: str, x: float, y: float, size: float, depth: float, mat, align_x="LEFT"):
    curve = bpy.data.curves.new(name=name, type="FONT")
    curve.body = text
    curve.size = size
    curve.align_x = align_x
    curve.align_y = "BOTTOM"
    curve.materials.append(mat)
    obj = bpy.data.objects.new(name, curve)
    obj.parent = cam
    obj.location = (x, y, -depth)
    obj.rotation_euler = (0.0, 0.0, 0.0)
    obj.visible_shadow = False
    col.objects.link(obj)
    return obj


def make_procedural_grid_mat(name: str, minor_step: float, major_step: float, w_minor: float, w_major: float):
    """Single-quad procedural world-space calibrated drafting grid (2 triangles total -> 10x faster Freestyle!)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 1.0
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])

    def axis_mask(coord_sock, step: float, half_w: float):
        # dist = abs(((coord + step/2) mod step) - step/2)  (using PINGPONG for clean wrap around 0!)
        # With PINGPONG(abs(coord), step/2): 0 at multiples of step, step/2 at midpoints!
        ab = nt.nodes.new("ShaderNodeMath")
        ab.operation = "ABSOLUTE"
        nt.links.new(coord_sock, ab.inputs[0])

        pp = nt.nodes.new("ShaderNodeMath")
        pp.operation = "PINGPONG"
        pp.inputs[1].default_value = step * 0.5
        nt.links.new(ab.outputs["Value"], pp.inputs[0])

        lt = nt.nodes.new("ShaderNodeMath")
        lt.operation = "LESS_THAN"
        lt.inputs[1].default_value = half_w
        nt.links.new(pp.outputs["Value"], lt.inputs[0])
        return lt.outputs["Value"]

    def grid_mask(step: float, half_w: float):
        mx = axis_mask(sep.outputs["X"], step, half_w)
        my = axis_mask(sep.outputs["Y"], step, half_w)
        m = nt.nodes.new("ShaderNodeMath")
        m.operation = "MAXIMUM"
        nt.links.new(mx, m.inputs[0])
        nt.links.new(my, m.inputs[1])
        return m.outputs["Value"]

    minor_m = grid_mask(minor_step, w_minor * 0.5)
    major_m = grid_mask(major_step, w_major * 0.5)

    # Mix white -> minor grey -> major grey
    mix1 = nt.nodes.new("ShaderNodeMix")
    mix1.data_type = "RGBA"
    mix1.inputs[6].default_value = srgb_to_linear("ffffff")
    mix1.inputs[7].default_value = srgb_to_linear("dcdfe4")
    nt.links.new(minor_m, mix1.inputs[0])

    mix2 = nt.nodes.new("ShaderNodeMix")
    mix2.data_type = "RGBA"
    mix2.inputs[7].default_value = srgb_to_linear("8f97a3")
    nt.links.new(major_m, mix2.inputs[0])
    nt.links.new(mix1.outputs[2], mix2.inputs[6])

    nt.links.new(mix2.outputs[2], em.inputs["Color"])
    return mat


def build_calibrated_grid_and_scalebar(scene, bmin: Vector, bmax: Vector, label: str, width: int, height: int):
    """Build 1-quad procedural calibrated floor grid + compute exact scaleBarPx for 2D scale bar."""
    col = bpy.data.collections.new("MechGrid")
    scene.collection.children.link(col)

    dx = max(0.05, bmax.x - bmin.x)
    dy = max(0.05, bmax.y - bmin.y)
    span = max(dx, dy)
    minor_step, major_step, bar_len, unit = choose_grid_spec(span)

    cx = 0.5 * (bmin.x + bmax.x)
    cy = 0.5 * (bmin.y + bmax.y)
    floor_z = 0.0 if abs(bmin.z) < 0.03 else (bmin.z - 0.002)

    pad = max(major_step * 2.0, span * 0.45)
    hx = math.ceil((dx * 0.5 + pad) / major_step) * major_step
    hy = math.ceil((dy * 0.5 + pad) / major_step) * major_step

    x0 = math.floor((cx - hx) / major_step) * major_step
    x1 = math.ceil((cx + hx) / major_step) * major_step
    y0 = math.floor((cy - hy) / major_step) * major_step
    y1 = math.ceil((cy + hy) / major_step) * major_step

    w_minor = max(0.0008, span * 0.0018)
    w_major = max(0.0016, span * 0.0036)

    grid_mat = make_procedural_grid_mat("MechGrid_Procedural", minor_step, major_step, w_minor, w_major)
    mesh = bpy.data.meshes.new("MechGrid_Plane")
    mesh.from_pydata([(x0, y0, floor_z), (x1, y0, floor_z), (x1, y1, floor_z), (x0, y1, floor_z)], [], [(0, 1, 2, 3)])
    mesh.update()
    mesh.materials.append(grid_mat)
    grid_obj = bpy.data.objects.new("MechGrid_Plane", mesh)
    grid_obj.visible_shadow = False
    col.objects.link(grid_obj)

    # Compute exact pixel width of the engineering scale bar for crisp 2D compositing (avoids slow Freestyle CPU raycasting on 3D font curves)
    cam = scene.camera
    bar_px = int(width * 0.20)
    if cam:
        if cam.data.type == "ORTHO":
            view_w = cam.data.ortho_scale
            for cand in (0.05, 0.10, 0.20, 0.25, 0.50, 1.00, 2.00):
                if 0.14 * view_w <= cand <= 0.32 * view_w:
                    bar_len = cand
                    break
            bar_px = max(80, int(round((bar_len / view_w) * width)))
        else:
            dist = (cam.location - Vector((cx, cy, floor_z))).length
            subj_w = 2.0 * dist * math.tan(cam.data.angle_x * 0.5)
            for cand in (0.05, 0.10, 0.20, 0.25, 0.50, 1.00, 2.00):
                if 0.14 * subj_w <= cand <= 0.32 * subj_w:
                    bar_len = cand
                    break
            bar_px = max(80, int(round((bar_len / subj_w) * width)))

    return col, {
        "boundsMin": [round(bmin.x, 4), round(bmin.y, 4), round(bmin.z, 4)],
        "boundsMax": [round(bmax.x, 4), round(bmax.y, 4), round(bmax.z, 4)],
        "minorGridM": minor_step,
        "majorGridM": major_step,
        "scaleBarM": bar_len,
        "scaleBarPx": bar_px,
        "unit": unit,
        "label": label,
        "width": width,
        "height": height,
    }


def configure_freestyle_and_render(scene, grid_col, width: int, height: int, samples: int):
    """Configure pure white drafting background + crisp Freestyle mechanical ink lines + Cycles GPU."""
    if not scene.world:
        scene.world = bpy.data.worlds.new("MechWhiteWorld")
    scene.world.use_nodes = True
    nt = scene.world.node_tree
    nt.nodes.clear()
    wout = nt.nodes.new("ShaderNodeOutputWorld")
    wlp = nt.nodes.new("ShaderNodeLightPath")
    wmix = nt.nodes.new("ShaderNodeMixShader")
    # Camera sees pure #FFFFFF white; diffuse/glossy bounces see soft neutral grey-white studio fill!
    bg_cam = nt.nodes.new("ShaderNodeBackground")
    bg_cam.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
    bg_cam.inputs["Strength"].default_value = 1.0
    bg_env = nt.nodes.new("ShaderNodeBackground")
    bg_env.inputs["Color"].default_value = (0.78, 0.80, 0.82, 1.0)
    bg_env.inputs["Strength"].default_value = 0.42
    nt.links.new(wlp.outputs["Is Camera Ray"], wmix.inputs["Fac"])
    nt.links.new(bg_env.outputs["Background"], wmix.inputs[1])
    nt.links.new(bg_cam.outputs["Background"], wmix.inputs[2])
    nt.links.new(wmix.outputs["Shader"], wout.inputs["Surface"])

    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.render.film_transparent = False
    if hasattr(scene, "compositing_node_group") and scene.compositing_node_group:
        scene.compositing_node_group = None
    if hasattr(scene, "use_nodes"):
        scene.use_nodes = False

    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = "8"

    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    gpu_ready = False
    for backend in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == backend]
            if gpus:
                for d in prefs.devices:
                    d.use = d in gpus
                scene.cycles.device = "GPU"
                gpu_ready = True
                print(f"CYCLES GPU: {backend} ({len(gpus)} device(s))", flush=True)
                break
        except Exception:
            continue
    if not gpu_ready:
        scene.cycles.device = "CPU"
        print("CYCLES: CPU fallback", flush=True)

    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 3
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2

    scene.render.use_freestyle = True
    scene.render.line_thickness_mode = "ABSOLUTE"
    scene.render.line_thickness = 1.4

    vl = bpy.context.view_layer
    vl.use_freestyle = True
    fs = vl.freestyle_settings
    fs.crease_angle = math.radians(132.0)

    while fs.linesets:
        fs.linesets.remove(fs.linesets[0])

    ls_main = fs.linesets.new("MechInk_Main")
    ls_main.select_silhouette = True
    ls_main.select_border = True
    ls_main.select_contour = True
    ls_main.select_external_contour = True
    ls_main.select_crease = False
    ls_main.select_by_collection = True
    ls_main.collection = grid_col
    ls_main.collection_negation = "EXCLUSIVE"
    st_main = bpy.data.linestyles.new("MechInk_MainStyle")
    st_main.color = (0.06, 0.06, 0.07)
    st_main.thickness = 1.55
    st_main.caps = "ROUND"
    ls_main.linestyle = st_main

    ls_crease = fs.linesets.new("MechInk_Crease")
    ls_crease.select_silhouette = False
    ls_crease.select_border = False
    ls_crease.select_contour = False
    ls_crease.select_external_contour = False
    ls_crease.select_crease = True
    ls_crease.select_edge_mark = True
    ls_crease.select_by_collection = True
    ls_crease.collection = grid_col
    ls_crease.collection_negation = "EXCLUSIVE"
    st_crease = bpy.data.linestyles.new("MechInk_CreaseStyle")
    st_crease.color = (0.14, 0.15, 0.17)
    st_crease.thickness = 0.90
    st_crease.caps = "ROUND"
    ls_crease.linestyle = st_crease


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--frames", default="1", help="Comma-separated frame numbers or start:end[:step]")
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--height", type=int, default=720)
    ap.add_argument("--samples", type=int, default=16)
    ap.add_argument("--label", default="")
    ap.add_argument("--zoom-out", type=float, default=1.16)
    args = ap.parse_args(sys.argv[sys.argv.index("--") + 1 :])

    if ":" in args.frames:
        parts = [int(p) for p in args.frames.split(":")]
        if len(parts) == 2:
            frames = list(range(parts[0], parts[1] + 1))
        else:
            frames = list(range(parts[0], parts[1] + 1, parts[2]))
    else:
        frames = [int(x.strip()) for x in args.frames.split(",") if x.strip()]

    scene = bpy.context.scene
    args.out.mkdir(parents=True, exist_ok=True)

    cam = scene.camera
    if cam and args.zoom_out != 1.0:
        if cam.data.type == "ORTHO":
            cam.data.ortho_scale *= args.zoom_out
        else:
            cam.data.lens /= args.zoom_out

    sample_for_bounds = frames[:4] if len(frames) <= 4 else [frames[0], frames[len(frames) // 2], frames[-1]]
    bmin, bmax = compute_scene_bounds(scene, sample_for_bounds)
    center = 0.5 * (bmin + bmax)
    span = max(bmax.x - bmin.x, bmax.y - bmin.y, bmax.z - bmin.z, 0.1)

    convert_materials_to_greyscale_cad(ao_dist=max(0.03, span * 0.08))
    setup_cad_studio_lights(scene, center, span)
    grid_col, meta = build_calibrated_grid_and_scalebar(scene, bmin, bmax, args.label, args.width, args.height)
    configure_freestyle_and_render(scene, grid_col, args.width, args.height, args.samples)

    rendered = []
    for f in frames:
        scene.frame_set(f)
        out_png = args.out / f"frame_{f:04d}.png"
        scene.render.filepath = str(out_png.resolve())
        bpy.ops.render.render(write_still=True)
        rendered.append(out_png.name)
        print(f"RENDERED {out_png.name}", flush=True)

    meta["frames"] = frames
    meta["files"] = rendered
    (args.out / "render-meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"DONE {args.out} ({len(rendered)} frames)", flush=True)


if __name__ == "__main__":
    main()
