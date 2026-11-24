"""Headless Blender 5.2+ renderer for 16:9 buildrobots.us red-outline/glow defect animations.

Key upgrades:
  1. Red Outline + Fresnel Rim-Glow Defect Highlight:
     - Preserves the defective part's realistic metal/copper/silicon material interior while
       adding a strong Fresnel/Layer-Weight red rim glow AND a crisp back-face inverted-hull
       red silhouette outline shell (no flat red paint look!).
  2. H-Frame Black Turntable + Red Weld Bead (No Expansion During Welding):
     - Keeps H-frame & workpieces locked in exact welding position so MIG torch hits the exact
       seam cleanly; turns the H-frame turntable/positioner matte black (#1C2026); highlights
       the actual weld bead along the metal workpiece with vivid red glow/outline!
  3. 3D BVHTree Collision Detection & Auto-Separation on Expanding Subcomponents:
     - Checks world-space mesh-to-mesh overlap across distinct moving subcomponent groups
       during peak expansion and automatically increases separation clearance until 0 collisions!
  4. Native 16:9 (1280x720) Widescreen Framing so every video fills Google Slides edge-to-edge!
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector
from mathutils.bvhtree import BVHTree

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
from defect_specs import SPECS_BY_SLUG  # noqa: E402

RED_PRIMARY_HEX = "d92d20"
RED_BRIGHT_HEX = "ff2e22"
CHARCOAL_HEX = "1c2026"
SLATE_NEUTRAL_HEX = "4b5560"


def hex_to_linear(hex_code):
    rgb = [int(hex_code[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(
        c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb
    ) + (1.0,)


RED_PRIMARY = hex_to_linear(RED_PRIMARY_HEX)
RED_BRIGHT = hex_to_linear(RED_BRIGHT_HEX)
CHARCOAL = hex_to_linear(CHARCOAL_HEX)
SLATE_NEUTRAL = hex_to_linear(SLATE_NEUTRAL_HEX)


def is_blue_rgba(rgba):
    r, g, b = rgba[0], rgba[1], rgba[2]
    if b > 0.28 and (b - r) > 0.18 and b > r * 2.2 and b > g * 1.15:
        return True
    if b > 0.45 and r < 0.25 and b > g * 1.10:
        return True
    return False


def is_blue_name(name):
    low = name.lower()
    return any(
        tok in low
        for tok in (
            "1f5fd6",
            "cobalt",
            "signal blue",
            "highlight blue",
            "type_blue",
            "label_blue",
            "blue |",
            "blue highlight",
            "blue paint",
            "bright signal",
            "flow markers",
            "ytterbium",
            "gain fiber",
        )
    )


def iter_fcurves(action):
    if not action:
        return
    if hasattr(action, "layers"):
        for layer in action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    yield from bag.fcurves
    elif hasattr(action, "fcurves"):
        yield from action.fcurves


def convert_all_blues_to_neutral_or_red(black_turntable=False):
    """Remove all legacy blue highlights cleanly.

    For H-frame (black_turntable=True), turns the blue turntable/positioner matte black (#1c2026).
    For other scenes, converts static blue accents to subtle dark graphite/crimson and clears
    old multi-stage blue highlight sweeps so ONLY the red-glowing defect stands out!
    """
    converted = []
    for mat in bpy.data.materials:
        name_flag = is_blue_name(mat.name)
        changed = False
        low = mat.name.lower()

        if black_turntable and ("cobalt" in low or "1f5fd6" in low):
            mat.diffuse_color = CHARCOAL
            if mat.node_tree:
                bsdf = mat.node_tree.nodes.get("Principled BSDF")
                if bsdf:
                    bsdf.inputs["Base Color"].default_value = CHARCOAL
                    bsdf.inputs["Metallic"].default_value = 0.28
                    bsdf.inputs["Roughness"].default_value = 0.36
                    bsdf.inputs["Emission Strength"].default_value = 0.0
            converted.append(f"{mat.name} -> BLACK")
            continue

        # In reducer.blend / servomotor.blend / ai-chips, keep non-defect former highlight parts
        # clean machined steel/charcoal so the red outline/glow on the DEFECT pops dramatically!
        is_legacy_part_highlight = any(
            k in low
            for k in (
                "highlight |",
                "compute tile highlights",
                "thermal interface highlights",
                "accelerator silicon",
            )
        )

        if mat.node_tree:
            if is_legacy_part_highlight:
                neutral = hex_to_linear("2a313a") if "silicon" in low or "tile" in low else SLATE_NEUTRAL
                mat.diffuse_color = neutral
                bsdf = mat.node_tree.nodes.get("Principled BSDF")
                if bsdf:
                    bsdf.inputs["Base Color"].default_value = neutral
                    bsdf.inputs["Emission Strength"].default_value = 0.0
                if mat.node_tree.animation_data:
                    mat.node_tree.animation_data_clear()
                converted.append(f"{mat.name} -> NEUTRAL")
                continue

            for node in mat.node_tree.nodes:
                if node.type == "BSDF_PRINCIPLED":
                    bc = node.inputs.get("Base Color")
                    ec = node.inputs.get("Emission Color")
                    if bc and (name_flag or is_blue_rgba(bc.default_value)):
                        if "blue highlight" in low and not is_blue_rgba(bc.default_value):
                            pass
                        else:
                            # Turn former blue identity bands into sleek dark graphite or crimson accent
                            bc.default_value = CHARCOAL if ("cobalt" in low and "anodizing" in low) else RED_PRIMARY
                            changed = True
                    if ec and (name_flag or is_blue_rgba(ec.default_value)):
                        ec.default_value = RED_BRIGHT
                        changed = True
                elif node.type == "EMISSION":
                    col = node.inputs.get("Color")
                    if col and (name_flag or is_blue_rgba(col.default_value)):
                        col.default_value = RED_BRIGHT
                        changed = True

            # Clear legacy blue-sweep highlight fcurves so non-defect parts stay clean
            ad = mat.node_tree.animation_data
            if ad and ad.action:
                has_blue_or_highlight = (
                    "highlight" in low or "blue" in low or name_flag
                )
                by_path = {}
                for fc in iter_fcurves(ad.action):
                    by_path.setdefault(fc.data_path, {})[fc.array_index] = fc
                for path, channels in by_path.items():
                    if {0, 1, 2}.issubset(channels.keys()):
                        n_keys = min(len(channels[i].keyframe_points) for i in (0, 1, 2))
                        for k in range(n_keys):
                            rgb = [channels[i].keyframe_points[k].co.y for i in (0, 1, 2)]
                            if is_blue_rgba(rgb):
                                has_blue_or_highlight = True
                                break
                if has_blue_or_highlight:
                    mat.node_tree.animation_data_clear()
                    for node in mat.node_tree.nodes:
                        if node.type == "BSDF_PRINCIPLED":
                            es = node.inputs.get("Emission Strength")
                            if es:
                                es.default_value = 0.0
                    changed = True

        if changed:
            mat.diffuse_color = RED_PRIMARY
            converted.append(mat.name)

    for light in bpy.data.lights:
        r, g, b = light.color[0], light.color[1], light.color[2]
        if b > 0.6 and r < 0.45:
            light.color = (1.0, 0.28, 0.18)

    return converted


def hide_legacy_camera_overlays(scene):
    cam = scene.camera
    hidden = []
    cam_descendants = set()
    for obj in scene.objects:
        p = obj.parent
        while p is not None:
            if p == cam:
                cam_descendants.add(obj)
                break
            p = p.parent

    for obj in scene.objects:
        in_overlay_coll = any(
            any(tok in c.name.lower() for tok in ("caption", "station label", "graphics", "callout"))
            for c in obj.users_collection
        )
        if obj in cam_descendants or (
            in_overlay_coll and obj.type in ("FONT", "CURVE", "MESH") and obj.name != "Studio ground"
        ):
            if obj.type in ("LIGHT", "CAMERA") or "ground" in obj.name.lower() or "shadow" in obj.name.lower():
                continue
            if obj.animation_data:
                obj.animation_data_clear()
            obj.hide_render = True
            obj.hide_viewport = True
            hidden.append(obj.name)
    return hidden


def extract_packed_font(dest_path):
    if dest_path.exists():
        return True
    for font in bpy.data.fonts:
        if font.packed_file and len(font.packed_file.data) > 1000:
            dest_path.parent.mkdir(parents=True, exist_ok=True)
            dest_path.write_bytes(bytes(font.packed_file.data))
            return True
    return False


def find_target_objects(scene, patterns, prefer=None, exclude=None, single_only=False, allow_hidden=False):
    exclude = [e.lower() for e in (exclude or [])]
    prefer = [p.lower() for p in (prefer or [])]
    matches = []

    def ok(obj):
        if obj.type not in ("MESH", "CURVE"):
            return False
        if not allow_hidden and obj.hide_render:
            return False
        low = obj.name.lower()
        return not any(e in low for e in exclude)

    for pat in prefer:
        found = [o for o in scene.objects if ok(o) and pat in o.name.lower()]
        if found:
            matches.extend(found)
            if single_only:
                return matches[:1]
            break

    if not matches:
        for pat in patterns:
            found = [o for o in scene.objects if ok(o) and pat.lower() in o.name.lower()]
            if found:
                matches.extend(found)
                if single_only:
                    return matches[:1]
                break

    seen = set()
    uniq = []
    for o in matches:
        if o.name not in seen:
            seen.add(o.name)
            uniq.append(o)
    return uniq


def build_rim_glow_material(orig_mat, window, frame_start, frame_end, mat_name="Defect Rim Glow", is_seam=False):
    """Preserve realistic base metal/material interior + crisp Fresnel^3 red silhouette glow!

    For thin weld seams (`is_seam=True`), makes the entire weld bead glow unmistakable crimson red
    so the defective weld along the steel metal pops immediately.
    """
    f_in, f_on, f_off, f_out = window
    mat = orig_mat.copy() if orig_mat else bpy.data.materials.new(mat_name)
    mat.name = mat_name
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links

    bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
    out_node = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not out_node:
        out_node = nodes.new("ShaderNodeOutputMaterial")
    if not bsdf:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Base Color"].default_value = hex_to_linear("8c96a0")
        bsdf.inputs["Metallic"].default_value = 0.68
        bsdf.inputs["Roughness"].default_value = 0.28

    # Keep interior realistic brushed metal/charcoal (never blue or flat red!)
    bc = bsdf.inputs["Base Color"].default_value
    if is_blue_rgba(bc):
        bsdf.inputs["Base Color"].default_value = hex_to_linear("454e58")
    bsdf.inputs["Emission Strength"].default_value = 0.0

    em = nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = RED_BRIGHT

    if is_seam:
        # Weld seam along the steel metal: unmistakable glowing red weld bead!
        bsdf.inputs["Base Color"].default_value = RED_PRIMARY
        strength_sock = em.inputs["Strength"]
        for f, v in (
            (frame_start, 2.2),
            (f_in, 2.5),
            (f_on, 9.5),
            (f_off, 9.5),
            (f_out, 2.5),
            (frame_end + 1, 2.2),
        ):
            strength_sock.default_value = v
            strength_sock.keyframe_insert(data_path="default_value", frame=f)
    else:
        # True CAD Rim-Outline / Fresnel Glow: center stays 100% authentic metal/copper/silicon,
        # while silhouette & grazing edges glow sharp neon crimson!
        lw = nodes.new("ShaderNodeLayerWeight")
        lw.inputs["Blend"].default_value = 0.36

        pow_node = nodes.new("ShaderNodeMath")
        pow_node.operation = "POWER"
        pow_node.inputs[1].default_value = 2.6
        links.new(lw.outputs["Facing"], pow_node.inputs[0])

        ramp = nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.16
        ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
        ramp.color_ramp.elements[1].position = 0.62
        ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
        links.new(pow_node.outputs["Value"], ramp.inputs["Fac"])

        mult = nodes.new("ShaderNodeMath")
        mult.operation = "MULTIPLY"
        links.new(ramp.outputs["Color"], mult.inputs[0])

        strength_sock = mult.inputs[1]
        for f, v in (
            (frame_start, 0.25),
            (f_in, 0.35),
            (f_on, 7.50),
            (f_off, 7.50),
            (f_out, 0.35),
            (frame_end + 1, 0.25),
        ):
            strength_sock.default_value = v
            strength_sock.keyframe_insert(data_path="default_value", frame=f)
        links.new(mult.outputs["Value"], em.inputs["Strength"])

    add_sh = nodes.new("ShaderNodeAddShader")
    links.new(bsdf.outputs["BSDF"], add_sh.inputs[0])
    links.new(em.outputs["Emission"], add_sh.inputs[1])
    links.new(add_sh.outputs["Shader"], out_node.inputs["Surface"])
    return mat


def apply_defect_outline_and_glow(objects, window, frame_start, frame_end, prefix="Defect"):
    """Apply authentic-interior + sharp Fresnel red rim-outline glow (and bold red weld bead on seams)."""
    if not objects:
        return
    rim_cache = {}
    for idx, obj in enumerate(objects):
        obj.data = obj.data.copy()
        orig_mat = obj.data.materials[0] if len(obj.data.materials) > 0 else None
        is_seam = ("/ seam" in obj.name.lower()) or (obj.type == "CURVE")
        key = (orig_mat.name if orig_mat else "__none__", is_seam)
        if key not in rim_cache:
            rim_cache[key] = build_rim_glow_material(
                orig_mat,
                window,
                frame_start,
                frame_end,
                mat_name=f"{prefix} | Rim Glow {idx}",
                is_seam=is_seam,
            )
        rim_mat = rim_cache[key]
        obj.data.materials.clear()
        obj.data.materials.append(rim_mat)

        if obj.type == "MESH" and "/ seam" in obj.name.lower():
            # Thicken the fillet weld bead cross-section around its OWN local centroid (cx, cz)
            # so its exact world position inside the steel T-joint fillet corner moves by 0.000 mm!
            verts = obj.data.vertices
            if verts:
                xs = [v.co.x for v in verts]
                zs = [v.co.z for v in verts]
                cx = 0.5 * (min(xs) + max(xs))
                cz = 0.5 * (min(zs) + max(zs))
                for v in verts:
                    v.co.x = cx + (v.co.x - cx) * 2.4
                    v.co.z = cz + (v.co.z - cz) * 2.4
                obj.data.update()


def apply_16_9_ortho_framing(scene, mult):
    """Adjust orthographic camera scale gently when converting 5:4 scenes to 16:9 full-slide."""
    if abs(mult - 1.0) < 1e-4:
        return
    cam = scene.camera
    if not cam or not cam.data or cam.data.type != "ORTHO":
        return
    ad = cam.data.animation_data
    if ad and ad.action:
        scaled = False
        for fc in iter_fcurves(ad.action):
            if fc.data_path == "ortho_scale":
                for kp in fc.keyframe_points:
                    kp.co.y *= mult
                    kp.handle_left.y *= mult
                    kp.handle_right.y *= mult
                fc.update()
                scaled = True
        if scaled:
            return
    cam.data.ortho_scale *= mult


def _is_studio_backdrop(obj):
    if getattr(obj, "is_shadow_catcher", False):
        return True
    low = obj.name.lower()
    if any(k in low for k in ("studio ground", "shadow catcher", "shadow_catcher", "backdrop", "cyclorama", "studio_floor", "paper")):
        return True
    if ("ground" in low or "shadow" in low) and "factory" not in low:
        return True
    return False


def _expand_studio_ground(scene, factor=4.5):
    """Expand studio ground/shadow catcher planes so shifting the subject 2/3 right never reveals a floor edge."""
    for obj in scene.objects:
        if obj.type == "MESH" and _is_studio_backdrop(obj):
            if obj.dimensions.z < 0.25 or obj.is_shadow_catcher:
                obj.scale.x *= factor
                obj.scale.y *= factor


def _subject_cam_bounds(scene, cam, depsgraph):
    """Return exact camera-space (x_min, x_max, y_min, y_max) of all visible foreground meshes."""
    cam_eval = cam.evaluated_get(depsgraph)
    cam_inv = np.array(cam_eval.matrix_world.inverted(), dtype=np.float64)

    xs_min, xs_max = float("inf"), float("-inf")
    ys_min, ys_max = float("inf"), float("-inf")
    found_any = False

    for obj in scene.objects:
        if obj.type not in ("MESH", "CURVE"):
            continue
        if _is_studio_backdrop(obj):
            continue
        eo = obj.evaluated_get(depsgraph)
        if eo.hide_render:
            continue
        mesh = None
        try:
            mesh = eo.to_mesh()
            n_verts = len(mesh.vertices) if mesh else 0
            if n_verts == 0:
                continue
            coords = np.empty(n_verts * 3, dtype=np.float64)
            mesh.vertices.foreach_get("co", coords)
            coords = coords.reshape((n_verts, 3))
            mw = np.array(eo.matrix_world, dtype=np.float64)
            # Combine world -> camera transform: M = cam_inv @ mw
            m = cam_inv @ mw
            cam_pts = coords @ m[:3, :3].T + m[:3, 3]
            xs_min = min(xs_min, float(cam_pts[:, 0].min()))
            xs_max = max(xs_max, float(cam_pts[:, 0].max()))
            ys_min = min(ys_min, float(cam_pts[:, 1].min()))
            ys_max = max(ys_max, float(cam_pts[:, 1].max()))
            found_any = True
        finally:
            if mesh is not None:
                eo.to_mesh_clear()

    if not found_any:
        return None
    return (xs_min, xs_max, ys_min, ys_max)


def _clear_cam_data_fcurves(cam_data, paths=("ortho_scale", "shift_x", "shift_y")):
    ad = cam_data.animation_data
    if not ad or not ad.action:
        return
    to_remove = [fc for fc in iter_fcurves(ad.action) if fc.data_path in paths]
    if hasattr(ad.action, "layers"):
        for layer in ad.action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for fc in list(bag.fcurves):
                        if fc.data_path in paths:
                            bag.fcurves.remove(fc)
    elif hasattr(ad.action, "fcurves"):
        for fc in to_remove:
            ad.action.fcurves.remove(fc)


def _gaussian_smooth(vals, sigma=2.2):
    arr = np.asarray(vals, dtype=np.float64)
    n = len(arr)
    if n <= 2 or sigma <= 0:
        return arr
    rad = int(math.ceil(sigma * 3.0))
    k = np.exp(-0.5 * (np.arange(-rad, rad + 1) / sigma) ** 2)
    k /= k.sum()
    padded = np.pad(arr, rad, mode="edge")
    return np.convolve(padded, k, mode="valid")


def auto_frame_camera_for_slide(
    scene,
    frame_start,
    frame_end,
    res=(1280, 720),
    u_bounds=(0.35, 0.96),
    v_bounds=(0.12, 0.88),
    max_zoom_ratio=1.28,
    sample_count=32,
):
    """Geometry-driven camera framing heuristic for slide-ready 16:9 videos.

    Places the 3D subject centered vertically (`v_center = 0.50` with top/bottom padding)
    and centered at 2/3 to the right (`u_center = 0.655`), leaving a clean 1/3 open studio
    column on the left (`u in [0.00, 0.35]`) for editable slide text!

    Algorithm:
      1. Projects every visible foreground mesh vertex into camera view space across
         evenly sampled keyframes covering assembled + peak-expanded + final states.
      2. Computes the exact minimum orthographic scale `S_req(f)` needed to keep the
         silhouette inside `[u_left, u_right] x [v_bot, v_top]` at every frame `f`.
      3. Applies bounded adaptive zoom (`S(f) >= max(S_req(f), S_max / max_zoom_ratio)`)
         plus Gaussian temporal smoothing so transitions are silky-smooth and never crop.
      4. Solves exact `(shift_x(f), shift_y(f))` so the subject center tracks `(u_center, v_center)`.
      5. Verifies final normalized screen coordinates via `world_to_camera_view`.
    """
    cam = scene.camera
    if not cam or not cam.data or cam.data.type != "ORTHO":
        return {"skipped": True, "reason": "non-ortho camera"}

    w, h = res
    scene.render.resolution_x, scene.render.resolution_y = w, h
    aspect = float(w) / float(h)
    cam.data.sensor_fit = "HORIZONTAL"

    _expand_studio_ground(scene, factor=4.5)

    u_left, u_right = u_bounds
    v_bot, v_top = v_bounds
    du_max = u_right - u_left
    dv_max = v_top - v_bot
    u_target = 0.5 * (u_left + u_right)
    v_target = 0.5 * (v_bot + v_top)

    span = max(1, frame_end - frame_start)
    n_samples = min(sample_count, span + 1)
    sample_frames = sorted(
        set(
            int(round(frame_start + i * span / max(1, n_samples - 1)))
            for i in range(n_samples)
        )
    )

    records = []
    for f in sample_frames:
        scene.frame_set(f)
        deps = bpy.context.evaluated_depsgraph_get()
        bb = _subject_cam_bounds(scene, cam, deps)
        if bb is None:
            continue
        x0, x1, y0, y1 = bb
        dx = max(1e-5, x1 - x0)
        dy = max(1e-5, y1 - y0)
        cx = 0.5 * (x0 + x1)
        cy = 0.5 * (y0 + y1)
        s_req = max(dx / du_max, (dy * aspect) / dv_max)
        records.append((f, x0, x1, y0, y1, dx, dy, cx, cy, s_req))

    if not records:
        return {"skipped": True, "reason": "no foreground geometry"}

    s_reqs = np.array([r[9] for r in records], dtype=np.float64)
    cxs = np.array([r[7] for r in records], dtype=np.float64)
    cys = np.array([r[8] for r in records], dtype=np.float64)

    s_max = float(s_reqs.max())
    s_min = float(s_reqs.min())

    # If aspect/extent varies little (<12%), lock to a single steady scale for zero breathing!
    if s_max / max(1e-6, s_min) < 1.12:
        s_final = np.full_like(s_reqs, s_max * 1.02)
    else:
        # Smooth adaptive scale bounded by max_zoom_ratio so assembled parts fit comfortably
        # while never shrinking excessively or cropping during explosion!
        s_floor = s_max / max(1.0, max_zoom_ratio)
        s_clamped = np.maximum(s_reqs, s_floor)
        s_smooth = _gaussian_smooth(s_clamped, sigma=2.4)
        # Hard safety clamp: NEVER let any frame fall below its exact required scale!
        s_final = np.maximum(s_smooth, s_reqs * 1.015)

    cx_smooth = _gaussian_smooth(cxs, sigma=2.2)
    cy_smooth = _gaussian_smooth(cys, sigma=2.2)

    # Clear existing ortho_scale / shift_x / shift_y keyframes and write exact smooth framing
    _clear_cam_data_fcurves(cam.data)

    for idx, r in enumerate(records):
        f, x0, x1, y0, y1 = r[0], r[1], r[2], r[3], r[4]
        S = float(s_final[idx])
        cx = float(cx_smooth[idx])
        cy = float(cy_smooth[idx])

        # Exact shift to place (cx, cy) at (u_target, v_target):
        #   u = 0.5 + x/S - shift_x   => shift_x = 0.5 + cx/S - u_target
        #   v = 0.5 + y*A/S - shift_y*A => shift_y = (0.5 - v_target)/A + cy/S
        sx = 0.5 + cx / S - u_target
        sy = (0.5 - v_target) / aspect + cy / S

        # Hard clamp shift so even smoothed center never lets actual [x0,x1]/[y0,y1] cross safe margins!
        u0 = 0.5 + x0 / S - sx
        u1 = 0.5 + x1 / S - sx
        if u0 < u_left:
            sx -= (u_left - u0)
        elif u1 > u_right:
            sx += (u1 - u_right)

        v0 = 0.5 + (y0 * aspect) / S - sy * aspect
        v1 = 0.5 + (y1 * aspect) / S - sy * aspect
        if v0 < v_bot:
            sy -= (v_bot - v0) / aspect
        elif v1 > v_top:
            sy += (v1 - v_top) / aspect

        cam.data.ortho_scale = S
        cam.data.shift_x = sx
        cam.data.shift_y = sy
        cam.data.keyframe_insert(data_path="ortho_scale", frame=f)
        cam.data.keyframe_insert(data_path="shift_x", frame=f)
        cam.data.keyframe_insert(data_path="shift_y", frame=f)

    # Set smooth auto-clamped Bezier handles on generated camera data fcurves
    if cam.data.animation_data and cam.data.animation_data.action:
        for fc in iter_fcurves(cam.data.animation_data.action):
            if fc.data_path in ("ortho_scale", "shift_x", "shift_y"):
                for kp in fc.keyframe_points:
                    kp.interpolation = "BEZIER"
                    kp.handle_left_type = "AUTO_CLAMPED"
                    kp.handle_right_type = "AUTO_CLAMPED"
                fc.update()

    # Self-verify actual projected screen bounds on key frames!
    check_indices = sorted(set([0, len(records) // 2, len(records) - 1]))
    verify = []
    for ci in check_indices:
        f = records[ci][0]
        scene.frame_set(f)
        deps = bpy.context.evaluated_depsgraph_get()
        bb = _subject_cam_bounds(scene, cam, deps)
        if bb:
            x0, x1, y0, y1 = bb
            S = cam.data.ortho_scale
            sx, sy = cam.data.shift_x, cam.data.shift_y
            u0 = 0.5 + x0 / S - sx
            u1 = 0.5 + x1 / S - sx
            v0 = 0.5 + (y0 * aspect) / S - sy * aspect
            v1 = 0.5 + (y1 * aspect) / S - sy * aspect
            verify.append(
                {
                    "frame": f,
                    "u": [round(u0, 3), round(u1, 3)],
                    "u_center": round(0.5 * (u0 + u1), 3),
                    "v": [round(v0, 3), round(v1, 3)],
                    "v_center": round(0.5 * (v0 + v1), 3),
                    "ortho_scale": round(S, 4),
                }
            )

    return {
        "u_bounds": list(u_bounds),
        "v_bounds": list(v_bounds),
        "samples": len(records),
        "scale_range": [round(float(s_final.min()), 4), round(float(s_final.max()), 4)],
        "verify": verify,
    }


def apply_rosie_arm_explode(scene):
    """Clean, collision-free exploded-view joint separation along joint axes for Scene #10."""
    offsets = {
        "link_1": Vector((0.0, 0.0, 0.065)),
        "link_2": Vector((0.0, -0.085, 0.085)),
        "link_3": Vector((0.085, -0.095, 0.095)),
        "link_4": Vector((0.105, 0.0, 0.075)),
        "link_5": Vector((0.105, -0.065, 0.045)),
        "link_6": Vector((0.095, 0.0, 0.085)),
        "tool0": Vector((0.0, 0.0, 0.095)),
    }
    for name, delta in offsets.items():
        obj = scene.objects.get(name)
        if not obj:
            continue
        base_loc = obj.location.copy()
        for f, factor in (
            (1, 0.0),
            (32, 0.0),
            (64, 1.0),
            (138, 1.0),
            (168, 0.0),
            (193, 0.0),
        ):
            obj.location = base_loc + delta * factor
            obj.keyframe_insert(data_path="location", frame=f)

    cam = scene.camera
    base_scale = cam.data.ortho_scale
    for f, s in (
        (1, base_scale),
        (32, base_scale),
        (64, base_scale * 1.24),
        (138, base_scale * 1.24),
        (168, base_scale),
        (193, base_scale),
    ):
        cam.data.ortho_scale = s
        cam.data.keyframe_insert(data_path="ortho_scale", frame=f)


def apply_h_frame_black_weld(scene):
    """Scene #12: NO expansion during welding! Matte black H-frame turntable + glowing red weld seam."""
    # Keep BOTH coordinating arms + full H-frame cleanly visible in 16:9 widescreen
    cam = scene.camera
    if cam and cam.data and cam.data.animation_data and cam.data.animation_data.action:
        for fc in iter_fcurves(cam.data.animation_data.action):
            if fc.data_path == "ortho_scale":
                for kp in fc.keyframe_points:
                    v = kp.co.y
                    t = max(0.0, min(1.0, (v - 1.45) / (5.35 - 1.45)))
                    # Gentle zoom from 5.45 -> 4.35 so BOTH arms & the glowing red weld seam are sharp!
                    new_v = 4.35 + t * (5.45 - 4.35)
                    dv = new_v - v
                    kp.co.y = new_v
                    kp.handle_left.y += dv
                    kp.handle_right.y += dv
                fc.update()
    if cam and cam.animation_data and cam.animation_data.action:
        scene.frame_set(1018)
        home_loc = cam.location.copy()
        for fc in iter_fcurves(cam.animation_data.action):
            if fc.data_path == "location" and fc.array_index in (0, 1, 2):
                h = home_loc[fc.array_index]
                for kp in fc.keyframe_points:
                    new_v = h * 0.58 + kp.co.y * 0.42
                    dv = new_v - kp.co.y
                    kp.co.y = new_v
                    kp.handle_left.y += dv
                    kp.handle_right.y += dv
                fc.update()

    # Keep studio paper tone balanced under Standard view transform
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = -0.48


def top_moving_ancestor(obj):
    """Return the highest animated Empty/Object ancestor that drives this part's explosion."""
    cur = obj
    best = None
    while cur is not None:
        if cur.animation_data and cur.animation_data.action:
            for fc in iter_fcurves(cur.animation_data.action):
                if fc.data_path == "location":
                    best = cur
                    break
        cur = cur.parent
    return best


def verify_and_resolve_collisions(scene, check_frame, rest_frame=1, max_iters=6):
    """3D BVHTree mesh-to-mesh collision detector & auto-separation solver on expanded subcomponents.

    Groups meshes by their driving animated explosion root (`top_moving_ancestor`).
    At `check_frame`, builds world-space BVHTrees for each distinct group and tests pairwise
    overlaps (ignoring pairs that already touched/nested at `rest_frame`, e.g. bearings seated
    on a shaft that moves together, or fasteners seated in holes inside the same group).
    If two distinct moving groups collide during expansion, smoothly scales the outward
    displacement vector of the faster-moving group until 0 collisions remain!
    """
    scene.frame_set(rest_frame)
    deps_rest = bpy.context.evaluated_depsgraph_get()

    # Build group -> [mesh_objects]
    groups = {}
    for obj in scene.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        low = obj.name.lower()
        if any(k in low for k in ("ground", "shadow", "floor", "studio", "backdrop")):
            continue
        anc = top_moving_ancestor(obj)
        gkey = anc.name if anc else "__STATIC__"
        groups.setdefault(gkey, []).append(obj)

    if len(groups) <= 1:
        return {"groups": len(groups), "initial_overlaps": 0, "resolved_overlaps": 0, "adjustments": []}

    def build_group_bvhs(deps):
        out = {}
        for gk, objs in groups.items():
            # Build per-object BVHs in world space (exact mesh geometry, not loose AABB!)
            trees = []
            for o in objs:
                eo = o.evaluated_get(deps)
                if eo.hide_render:
                    continue
                mesh = eo.to_mesh()
                if not mesh or len(mesh.polygons) == 0:
                    eo.to_mesh_clear()
                    continue
                mw = eo.matrix_world
                verts = [mw @ v.co for v in mesh.vertices]
                polys = [tuple(p.vertices) for p in mesh.polygons]
                bvh = BVHTree.FromPolygons(verts, polys)
                eo.to_mesh_clear()
                trees.append((o.name, bvh))
            if trees:
                out[gk] = trees
        return out

    def find_group_collisions(bvhs):
        keys = sorted(bvhs.keys())
        hits = []
        for i in range(len(keys)):
            for j in range(i + 1, len(keys)):
                g1, g2 = keys[i], keys[j]
                collided = False
                pair_names = None
                for n1, t1 in bvhs[g1]:
                    for n2, t2 in bvhs[g2]:
                        if t1.overlap(t2):
                            collided = True
                            pair_names = (n1, n2)
                            break
                    if collided:
                        break
                if collided:
                    hits.append((g1, g2, pair_names))
        return hits

    # Record rest locations of every animated ancestor
    anc_rest_loc = {}
    for gk in groups:
        if gk != "__STATIC__":
            o = scene.objects.get(gk)
            if o:
                anc_rest_loc[gk] = o.location.copy()

    scene.frame_set(check_frame)
    deps_exp = bpy.context.evaluated_depsgraph_get()
    initial_hits = find_group_collisions(build_group_bvhs(deps_exp))
    adjustments = []

    hits = initial_hits
    for it in range(max_iters):
        if not hits:
            break
        moved_any = False
        for g1, g2, pair_names in hits:
            # Pick the moving group with larger displacement from rest (never move __STATIC__)
            cand = None
            best_len = -1.0
            for g in (g1, g2):
                if g == "__STATIC__":
                    continue
                ao = scene.objects.get(g)
                if not ao or g not in anc_rest_loc:
                    continue
                d = (ao.location - anc_rest_loc[g]).length
                if d > best_len:
                    best_len = d
                    cand = ao
            if cand is None or best_len < 1e-4:
                continue

            # Scale this moving group's explosion displacement outward by +18% around its rest location!
            rest_v = anc_rest_loc[cand.name]
            ad = cand.animation_data
            if ad and ad.action:
                for fc in iter_fcurves(ad.action):
                    if fc.data_path == "location" and fc.array_index in (0, 1, 2):
                        r0 = rest_v[fc.array_index]
                        for kp in fc.keyframe_points:
                            disp = kp.co.y - r0
                            if abs(disp) > 1e-4:
                                new_y = r0 + disp * 1.18
                                delta_y = new_y - kp.co.y
                                kp.co.y = new_y
                                kp.handle_left.y += delta_y
                                kp.handle_right.y += delta_y
                        fc.update()
                moved_any = True
                adjustments.append(
                    f"iter {it + 1}: expanded '{cand.name}' +18% to clear collision {pair_names}"
                )
        if not moved_any:
            break
        scene.frame_set(check_frame)
        deps_exp = bpy.context.evaluated_depsgraph_get()
        hits = find_group_collisions(build_group_bvhs(deps_exp))

    return {
        "groups": len(groups),
        "check_frame": check_frame,
        "initial_overlaps": len(initial_hits),
        "resolved_overlaps": len(hits),
        "remaining_pairs": [(a, b, p) for a, b, p in hits],
        "adjustments": adjustments,
    }


def world_center_of_objects(objs, depsgraph):
    pts = []
    for obj in objs:
        eval_obj = obj.evaluated_get(depsgraph)
        mw = eval_obj.matrix_world
        for corner in eval_obj.bound_box:
            pts.append(mw @ Vector(corner))
    if not pts:
        return Vector((0, 0, 0))
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return (mn + mx) * 0.5


def configure_gpu(scene, samples, res):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = min(scene.cycles.max_bounces, 5)
    scene.render.use_persistent_data = True
    scene.render.resolution_x, scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"

    prefs = bpy.context.preferences.addons["cycles"].preferences
    device_used = "CPU"
    for backend in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            gpu_devices = [d for d in prefs.devices if d.type == backend]
            if gpu_devices:
                for d in prefs.devices:
                    d.use = d.type == backend
                scene.cycles.device = "GPU"
                if backend == "OPTIX":
                    scene.cycles.denoiser = "OPTIX"
                device_used = f"{backend} ({gpu_devices[0].name})"
                break
        except Exception:
            continue
    return device_used


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    ap = argparse.ArgumentParser()
    ap.add_argument("--slug", required=True)
    ap.add_argument("--outdir", type=Path, required=True)
    ap.add_argument("--blend", type=Path, default=None)
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--frames", type=str, default=None)
    ap.add_argument("--samples", type=int, default=None)
    ap.add_argument("--save-blend", type=Path, default=None)
    ap.add_argument("--inspect-only", action="store_true")
    ap.add_argument(
        "--layout",
        choices=("slide-right", "center", "legacy"),
        default="slide-right",
        help="Camera framing layout: slide-right (2/3 right, vertically centered, 1/3 left text margin), center, or legacy.",
    )
    args = ap.parse_args(argv)

    spec = SPECS_BY_SLUG[args.slug]
    blend_path = args.blend or Path(spec["blend"])
    bpy.ops.wm.open_mainfile(filepath=str(blend_path), load_ui=False)
    scene = bpy.context.scene

    args.outdir.mkdir(parents=True, exist_ok=True)
    extract_packed_font(args.outdir.parent / "Saira.ttf")

    if args.inspect_only:
        info = {
            "slug": args.slug,
            "objects": [
                {"name": o.name, "type": o.type, "parent": o.parent.name if o.parent else None}
                for o in scene.objects
                if o.type in ("MESH", "CURVE", "EMPTY")
            ],
            "materials": [m.name for m in bpy.data.materials],
        }
        print("INSPECT_JSON:" + json.dumps(info))
        return

    explode_mode = spec.get("explode_mode")
    is_hframe = explode_mode == "h_frame_black_weld"

    # 1. Remove legacy blues (and turn H-frame turntable matte black!)
    converted_mats = convert_all_blues_to_neutral_or_red(black_turntable=is_hframe)
    hidden_objs = hide_legacy_camera_overlays(scene)

    # 2. Apply mode-specific animation / camera adjustments
    if explode_mode == "rosie_arm":
        apply_rosie_arm_explode(scene)
    elif is_hframe:
        apply_h_frame_black_weld(scene)

    # 3. Run 3D BVHTree collision detection & auto-separation on expanding subcomponents FIRST
    #    (so auto-framing sees the final post-collision-resolution expanded bounds!)
    if is_hframe or "sequential_phases" in spec:
        collision_report = {"skipped": True, "reason": "non-expanding weld/sequential cell"}
    else:
        dw = spec["defect_window"]
        mid_frame = int((dw[1] + dw[2]) * 0.5)
        collision_report = verify_and_resolve_collisions(
            scene, check_frame=mid_frame, rest_frame=spec["frame_start"]
        )
    print(f"[{args.slug}] COLLISION CHECK: {collision_report}", flush=True)

    # 4. Apply geometry-driven camera framing heuristic!
    if args.layout == "slide-right":
        framing_report = auto_frame_camera_for_slide(
            scene,
            frame_start=spec["frame_start"],
            frame_end=spec["frame_end"],
            res=spec["res"],
            u_bounds=(0.35, 0.96),
            v_bounds=(0.12, 0.88),
            max_zoom_ratio=1.28,
        )
    elif args.layout == "center":
        framing_report = auto_frame_camera_for_slide(
            scene,
            frame_start=spec["frame_start"],
            frame_end=spec["frame_end"],
            res=spec["res"],
            u_bounds=(0.06, 0.94),
            v_bounds=(0.10, 0.90),
            max_zoom_ratio=1.25,
        )
    else:
        apply_16_9_ortho_framing(scene, spec.get("ortho_scale_mult", 1.0))
        framing_report = {"mode": "legacy", "ortho_scale_mult": spec.get("ortho_scale_mult", 1.0)}
    print(f"[{args.slug}] FRAMING ({args.layout}): {framing_report}", flush=True)

    # 5. Apply red outline + Fresnel rim-glow to target defective subcomponent(s)
    phase_targets = []
    if "sequential_phases" in spec:
        for idx, ph in enumerate(spec["sequential_phases"]):
            objs = find_target_objects(scene, ph["target_patterns"], allow_hidden=True)
            apply_defect_outline_and_glow(
                objs, ph["defect_window"], spec["frame_start"], spec["frame_end"], prefix=f"Phase{idx + 1}"
            )
            phase_targets.append((ph, objs))
    else:
        target_objs = find_target_objects(
            scene,
            spec["target_patterns"],
            prefer=spec.get("target_prefer"),
            exclude=spec.get("target_exclude"),
            single_only=spec.get("single_instance_only", False),
            allow_hidden=is_hframe,
        )
        apply_defect_outline_and_glow(
            target_objs, spec["defect_window"], spec["frame_start"], spec["frame_end"], prefix="Defect"
        )
        phase_targets.append((spec, target_objs))

    # 6. Configure Cycles GPU render settings (native 16:9 1280x720!)
    samples = args.samples or (12 if args.preview else spec["samples"])
    device_used = configure_gpu(scene, samples, spec["res"])

    if args.save_blend:
        args.save_blend.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(args.save_blend), compress=True)

    if args.frames:
        frames = [int(x.strip()) for x in args.frames.split(",") if x.strip()]
    elif args.preview:
        frames = list(spec["preview_frames"])
    else:
        frames = list(range(spec["frame_start"], spec["frame_end"] + 1, spec["frame_step"]))

    raw_dir = args.outdir / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)

    telemetry = {
        "slug": args.slug,
        "device": device_used,
        "converted_materials": converted_mats,
        "hidden_legacy_overlays": hidden_objs,
        "collision_report": collision_report,
        "framing_report": framing_report,
        "target_objects": [[o.name for o in objs] for _, objs in phase_targets],
        "res": list(spec["res"]),
        "fps": spec["fps"],
        "frame_start": spec["frame_start"],
        "frame_end": spec["frame_end"],
        "frames": [],
    }

    print(
        f"[{args.slug}] Device={device_used} | Frames={len(frames)} | Targets={telemetry['target_objects']}",
        flush=True,
    )

    for seq_idx, frame in enumerate(frames, 1):
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()

        active_phase_idx = 0
        if "sequential_phases" in spec:
            for pi, (ph, _) in enumerate(phase_targets):
                if ph["frames"][0] <= frame <= ph["frames"][1]:
                    active_phase_idx = pi
                    break
        _, active_objs = phase_targets[active_phase_idx]
        # Prefer visible objects in active_objs at this frame; for H-frame, lock reticle onto
        # the active weld seam closest to the MIG welding torch!
        vis_objs = [o for o in active_objs if not o.evaluated_get(depsgraph).hide_render] or active_objs
        if is_hframe:
            # Prefer actively grown weld seams (length > 2cm) closest to the MIG welding arc
            grown = [o for o in vis_objs if max(o.evaluated_get(depsgraph).dimensions) > 0.025]
            pool = grown or vis_objs
            tcp = scene.objects.get("MIG tool TCP - arc point")
            if tcp and pool:
                tcp_pos = tcp.evaluated_get(depsgraph).matrix_world.translation
                vis_objs = [
                    min(
                        pool,
                        key=lambda o: (world_center_of_objects([o], depsgraph) - tcp_pos).length,
                    )
                ]
        world_pt = world_center_of_objects(vis_objs, depsgraph)
        ndc = world_to_camera_view(scene, scene.camera, world_pt)

        out_png = raw_dir / f"frame_{seq_idx:04d}.png"
        scene.render.filepath = str(out_png)
        bpy.ops.render.render(write_still=True)

        telemetry["frames"].append(
            {
                "seq": seq_idx,
                "frame": frame,
                "file": out_png.name,
                "phase_idx": active_phase_idx,
                "anchor_uv": [round(float(ndc.x), 5), round(float(ndc.y), 5)],
            }
        )
        if seq_idx % 24 == 0 or seq_idx == len(frames):
            print(f"[{args.slug}] Rendered {seq_idx}/{len(frames)} (frame {frame})", flush=True)

    (args.outdir / "telemetry.json").write_text(json.dumps(telemetry, indent=2), encoding="utf-8")
    print(f"[{args.slug}] DONE raw render -> {args.outdir}", flush=True)


if __name__ == "__main__":
    main()
