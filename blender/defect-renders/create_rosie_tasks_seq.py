"""Generate Scene #11: Industrial Robot Arm performing Welding, Painting, Cutting IN SEQUENCE one at a time.

Run with:
  blender -b --disable-autoexec rosie.blend --python-exit-code 1 \
      --python create_rosie_tasks_seq.py -- --output rosie-tasks-seq.blend

Timeline (216 frames @ 24 fps = 9.0 seconds):
  - Frames   1..72 : STAGE 1/3 WELDING  (MIG torch, fillet weld bead, sparks, expanding nozzle & fixture)
  - Frames  73..144: STAGE 2/3 PAINTING (HVLP spray gun, red/crimson coating stripe, mist, expanding air cap & fixture)
  - Frames 145..216: STAGE 3/3 CUTTING  (Plasma torch, elliptical kerf on slat bed, sparks, expanding shield/orifice & fixture)
Only ONE station / operation is visible and active at a time, filling the 1280x720 frame cleanly!
"""

import argparse
import sys
from math import cos, pi, radians, sin, tau
from pathlib import Path
from random import Random

import bpy
import numpy as np
from mathutils import Matrix, Vector

PHASE_LEN = 72
TOTAL_FRAMES = PHASE_LEN * 3  # 216
JOINT_AXES = tuple(
    Vector(axis)
    for axis in (
        (0, 0, 1),
        (0, 1, 0),
        (0, 1, 0),
        (1, 0, 0),
        (0, 1, 0),
        (0, 0, 1),
    )
)
JOINT_LIMITS = np.radians((177.617, 108.862, 148.969, 177.617, 126.051, 177.617))
BENCH_Z = 0.40


def linear(hex_color):
    channels = [int(hex_color[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c < 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels) + (1,)


def finish(name, color, metal=0, roughness=0.4):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = linear(color)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = mat.diffuse_color
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = roughness
    return mat


def emission(name, color, strength):
    mat = finish(name, color)
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Emission Color"].default_value = linear(color)
    shader.inputs["Emission Strength"].default_value = strength
    return mat


def collection(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


def object_in(group, name, data):
    obj = bpy.data.objects.new(name, data)
    group.objects.link(obj)
    return obj


def line(group, name, points, thickness, material):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = thickness
    curve.bevel_resolution = 3
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for point, coords in zip(spline.points, points):
        point.co = (*coords, 1)
    curve.materials.append(material)
    return object_in(group, name, curve)


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def smooth(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3.0 - 2.0 * t)


def set_key(owner, prop, value, frame):
    setattr(owner, prop, value)
    owner.keyframe_insert(data_path=prop, frame=frame)


def set_visibility_window(obj, f_start, f_end):
    """Make object visible ONLY during [f_start, f_end] across 1..TOTAL_FRAMES+1."""
    marks = sorted({1, max(1, f_start - 1), f_start, f_end, min(TOTAL_FRAMES + 1, f_end + 1), TOTAL_FRAMES + 1})
    for f in marks:
        hidden = not (f_start <= f <= f_end)
        set_key(obj, "hide_render", hidden, f)
        set_key(obj, "hide_viewport", hidden, f)


def primitive(group, name, parent, location, material, add, **kwargs):
    add(**kwargs)
    obj = bpy.context.object
    for existing in list(obj.users_collection):
        existing.objects.unlink(obj)
    group.objects.link(obj)
    obj.name, obj.parent, obj.location = name, parent, location
    obj.data.materials.append(material)
    return obj


def block(group, name, parent, center, dimensions, material, bevel=0.008):
    obj = primitive(group, name, parent, center, material, bpy.ops.mesh.primitive_cube_add, size=1)
    obj.data.transform(Matrix.Diagonal((*dimensions, 1)))
    if bevel:
        edges = obj.modifiers.new("Machined edges", "BEVEL")
        edges.width, edges.segments = bevel, 2
        obj.modifiers.new("Corner normals", "WEIGHTED_NORMAL")
    return obj


def nozzle(group, name, parent, start, end, radius_start, radius_end, material):
    start, end = Vector(start), Vector(end)
    direction = end - start
    obj = primitive(
        group,
        name,
        parent,
        (start + end) / 2,
        material,
        bpy.ops.mesh.primitive_cone_add,
        vertices=24,
        radius1=radius_start,
        radius2=radius_end,
        depth=direction.length,
    )
    obj.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    for face in obj.data.polygons:
        face.use_smooth = len(face.vertices) == 4
    return obj


def tool_pose(base, links, tool, angles):
    rotation = Matrix.Identity(3)
    position = base.location.copy()
    centers, directions = [], []
    for link, axis, angle in zip(links, JOINT_AXES, angles):
        position = position + rotation @ link.location
        centers.append(position)
        directions.append(rotation @ axis)
        rotation = rotation @ Matrix.Rotation(angle, 3, axis)
    position = position + rotation @ tool.location
    rotation = rotation @ tool.rotation_euler.to_matrix()
    jacobian = np.array([(*axis.cross(position - center), *axis) for center, axis in zip(centers, directions)]).T
    return position, rotation, jacobian


def solve_pose(base, links, tool, seed, target, orientation):
    angles = seed.copy()
    for _ in range(80):
        position, rotation, jacobian = tool_pose(base, links, tool, angles)
        difference = (orientation @ rotation.transposed()).to_quaternion()
        difference.make_compatible(Matrix.Identity(3).to_quaternion())
        axis, angle = difference.to_axis_angle()
        error = np.array([*(target - position), *(axis * angle)])
        if np.linalg.norm(error) < 2e-5:
            return angles
        step = jacobian.T @ np.linalg.solve(jacobian @ jacobian.T + np.eye(6) * 0.0025, error)
        angles = np.clip(angles + np.clip(step, -0.22, 0.22), -JOINT_LIMITS, JOINT_LIMITS)
    return angles


def progress(phase):
    stroke = smooth((phase - 0.05) / 0.55)
    retract = smooth((phase - 0.65) / 0.30)
    height = 0.14 * sin(pi * retract)
    return stroke * (1.0 - 0.25 * retract), height


def weld_path(t):
    return Vector((1.035, -0.35 + 0.70 * t, BENCH_Z + 0.033))


def paint_path(t):
    return Vector((1.09, -0.34 + 0.68 * t, BENCH_Z + 0.033))


def cut_path(t):
    angle = tau * t - pi / 2
    return Vector((1.08 + 0.17 * cos(angle), 0.31 * sin(angle), BENCH_Z + 0.028))


def streak_pose(streak, start, end, frame):
    direction = end - start
    set_key(streak, "location", start, frame)
    set_key(streak, "rotation_quaternion", direction.to_track_quat("Z", "Y"), frame)
    set_key(streak, "scale", (1, 1, direction.length), frame)


def build_phase_station(group, station, base, links, tool, kind, label_prefix, path, f_start, f_end, metal):
    """Build fixture, expandable end-effector, process mark, effects & keyframe arm for one sequential phase."""
    phase_objs = []

    # Fixture bench (clamps & workpiece expand slightly during inspection window!)
    bench_base = block(group, f"{label_prefix} | Fixture frame", station, (1.10, 0, 0.205), (0.52, 0.89, 0.33), metal["ink"])
    bench_rail = block(group, f"{label_prefix} | Fixture rail", station, (1.10, 0, 0.38), (0.61, 0.94, 0.055), metal["alloy"])
    bench_foot = block(group, f"{label_prefix} | Fixture foot", station, (1.10, 0, 0.035), (0.65, 0.98, 0.07), metal["alloy"])
    phase_objs.extend([bench_base, bench_rail, bench_foot])
    for y in (-0.28, 0.28):
        phase_objs.append(block(group, f"{label_prefix} | Fixture upright", station, (1.367, y, 0.20), (0.033, 0.082, 0.27), metal["dark"]))

    clamps = []
    for y in (-0.45, 0.45):
        c = block(group, f"{label_prefix} | Fixture clamp", station, (1.14, y, 0.432), (0.26, 0.038, 0.043), metal["dark"])
        clamps.append((c, y))
        phase_objs.append(c)

    if kind == "cut":
        for idx in range(10):
            phase_objs.append(
                block(group, f"{label_prefix} | Slat bed", station, (1.10, -0.40 + idx * 0.089, 0.409), (0.56, 0.022, 0.024), metal["ink"], bevel=0.002)
            )
        wp = block(group, f"{label_prefix} | Cutting blank", station, (1.08, 0, 0.422), (0.43, 0.79, 0.012), metal["steel"], bevel=0.003)
        phase_objs.append(wp)
    else:
        surface = metal["primer"] if kind == "paint" else metal["steel"]
        wp = block(group, f"{label_prefix} | Workpiece", station, (1.10, 0, 0.417), (0.50, 0.83, 0.026), surface, bevel=0.004)
        phase_objs.append(wp)
    if kind == "weld":
        up = block(group, f"{label_prefix} | Fillet upright", station, (1.006, 0, 0.49), (0.054, 0.79, 0.114), metal["steel"], bevel=0.003)
        phase_objs.append(up)

    # Toolhead subcomponents (expand axially during defect inspection beat!)
    tool_flange = nozzle(group, f"{label_prefix} | ISO flange", tool, (0, 0, 0), (0, 0, 0.035), 0.061, 0.052, metal["ink"])
    phase_objs.append(tool_flange)
    expand_parts = []
    if kind == "weld":
        t1 = nozzle(group, f"{label_prefix} | MIG torch handle", tool, (0, 0, 0.027), (0, 0, 0.103), 0.045, 0.032, metal["ink"])
        t2 = nozzle(group, f"{label_prefix} | Insulated neck", tool, (0, 0, 0.101), (0, 0, 0.168), 0.027, 0.017, metal["dark"])
        t3 = nozzle(group, f"{label_prefix} | Copper gas shroud", tool, (0, 0, 0.162), (0, 0, 0.211), 0.024, 0.023, metal["copper"])
        expand_parts = [(t2, Vector((0, 0, 0.045))), (t3, Vector((0, 0, 0.095)))]
        phase_objs.extend([t1, t2, t3])
        length = 0.211
    elif kind == "paint":
        t1 = block(group, f"{label_prefix} | Spray gun body", tool, (0, 0, 0.072), (0.13, 0.093, 0.078), metal["red"])
        t2 = nozzle(group, f"{label_prefix} | Spray air cap", tool, (0, 0, 0.105), (0, 0, 0.162), 0.041, 0.024, metal["steel"])
        t3 = nozzle(group, f"{label_prefix} | Fluid feed", tool, (0.055, 0, 0.058), (0.11, 0, 0.094), 0.022, 0.017, metal["ink"])
        expand_parts = [(t2, Vector((0, 0, 0.075))), (t3, Vector((0.065, 0, 0.03)))]
        phase_objs.extend([t1, t2, t3])
        length = 0.162
    else:
        t1 = nozzle(group, f"{label_prefix} | Plasma torch body", tool, (0, 0, 0.032), (0, 0, 0.127), 0.046, 0.035, metal["ink"])
        t2 = nozzle(group, f"{label_prefix} | Ceramic shield", tool, (0, 0, 0.115), (0, 0, 0.157), 0.038, 0.028, metal["primer"])
        t3 = nozzle(group, f"{label_prefix} | Copper orifice", tool, (0, 0, 0.155), (0, 0, 0.182), 0.027, 0.012, metal["copper"])
        expand_parts = [(t2, Vector((0, 0, 0.055))), (t3, Vector((0, 0, 0.105)))]
        phase_objs.extend([t1, t2, t3])
        length = 0.182

    # Process mark
    if kind == "paint":
        mark_mat = metal["red"].copy()
        mark_mat.name = f"{label_prefix} | Paint coat"
        mark = block(group, f"{label_prefix} | Growing paint stripe", station, (1.09, -0.34, BENCH_Z + 0.033), (0.36, 0.68, 0.003), mark_mat, bevel=0)
    else:
        mark_mat = metal["ink" if kind == "cut" else "bead"].copy()
        mark_mat.name = f"{label_prefix} | {'Cut kerf' if kind == 'cut' else 'Cooling weld bead'}"
        mark = line(
            group,
            mark_mat.name,
            [path(i / 72) for i in range(73)],
            0.008 if kind == "cut" else 0.014,
            mark_mat,
        )
        mark.parent = station
    phase_objs.append(mark)

    # Effects (streaks + arc core + point lamp)
    eff_mat = metal[{"paint": "mist", "cut": "amber", "weld": "spark"}[kind]]
    streaks = []
    for idx in range(20):
        st = line(group, f"{label_prefix} | streak {idx + 1:02}", [(0, 0, 0), (0, 0, 1)], 0.004 if kind == "paint" else 0.003, eff_mat)
        st.parent = station
        st.rotation_mode = "QUATERNION"
        streaks.append(st)
    core = line(group, f"{label_prefix} | Process core", [(0, 0, 0), (0, 0, 1)], 0.011, metal["cut_core" if kind == "cut" else "weld_core"])
    core.parent = station
    core.rotation_mode = "QUATERNION"
    lamp_data = bpy.data.lights.new(f"{label_prefix} | Arc spill", "POINT")
    lamp_data.color = (1.0, 0.35, 0.18)
    lamp_data.shadow_soft_size = 0.065
    lamp = object_in(group, lamp_data.name, lamp_data)
    lamp.parent = station

    # Visibility strictly scoped to this sequential phase
    for obj in phase_objs:
        set_visibility_window(obj, f_start, f_end)

    # Keep toolheads & fixture clamps 100% locked (zero expansion while arm executes weld/paint/cut!)
    # so the robot accurately performs each task and the red defect callout focuses strictly
    # on the task result (weld seam, paint film, cut kerf).

    # Solve IK & animate robot arm + effects across this phase [f_start..f_end]
    rng = Random(42 + f_start)
    rays = [(rng.random(), rng.uniform(-1, 1), rng.uniform(-1, 1)) for _ in streaks]
    tilt = {"paint": -7, "cut": 0, "weld": 27}[kind]
    orientation = Matrix.Rotation(radians(tilt), 3, "Y") @ Matrix.Rotation(pi, 3, "X")
    axis = orientation @ Vector((0, 0, 1))
    clearance = {"paint": 0.19, "cut": 0.025, "weld": 0.037}[kind]
    seed = np.radians((0, 35, 13, 0, -48 + tilt, 0))

    # Ensure streaks/core/lamp are hidden outside phase
    for obj in [*streaks, core]:
        set_key(obj, "hide_render", True, 1)
        set_key(obj, "hide_viewport", True, 1)
        set_key(obj, "hide_render", True, max(1, f_start - 1))
        set_key(obj, "hide_viewport", True, max(1, f_start - 1))
        set_key(obj, "hide_render", True, min(TOTAL_FRAMES + 1, f_end + 1))
        set_key(obj, "hide_viewport", True, min(TOTAL_FRAMES + 1, f_end + 1))
    set_key(lamp_data, "energy", 0.0, 1)
    set_key(lamp_data, "energy", 0.0, max(1, f_start - 1))
    set_key(lamp_data, "energy", 0.0, min(TOTAL_FRAMES + 1, f_end + 1))

    for local_idx in range(PHASE_LEN):
        frame = f_start + local_idx
        phase = local_idx / float(PHASE_LEN - 1)
        t, lift = progress(phase)
        contact = path(t)
        tip = contact - axis * clearance + Vector((0, 0, lift))
        seed = solve_pose(base, links, tool, seed, tip - axis * length, orientation)
        for link, j_axis, angle in zip(links, JOINT_AXES, seed):
            set_key(link, "rotation_euler", j_axis * angle, frame)

        deposit = smooth((phase - 0.05) / 0.55)
        if kind == "paint":
            set_key(mark, "location", (1.09, -0.34 + 0.34 * deposit, BENCH_Z + 0.033), frame)
            set_key(mark, "scale", (1, max(0.001, deposit), 1), frame)
        else:
            set_key(mark.data, "bevel_factor_end", deposit, frame)

        active = 0.06 < phase < 0.60
        for st, (po, sx, sy) in zip(streaks, rays):
            age = (local_idx / (5.0 if kind == "paint" else 8.0) + po) % 1.0
            if kind == "paint":
                dest = contact + Vector((0.18 * sx, 0.028 * sy, 0.005))
                s_pt = tip.lerp(dest, age)
                e_pt = tip.lerp(dest, min(1.0, age + 0.14))
            else:
                orig = path(progress(max(0.0, (local_idx - age * 7.0) / PHASE_LEN))[0])
                reach = 0.18 if kind == "cut" else 0.24
                rise = 0.065 if kind == "cut" else 0.34
                s_pt = orig + Vector((reach * age * (0.8 + 0.5 * sx), reach * age * sy, rise * age * (1 - age) + 0.012))
                e_pt = s_pt + Vector((0.032, 0.025 * sy, 0.017 * (1 - 2 * age)))
            streak_pose(st, s_pt, e_pt, frame)
            set_key(st, "hide_render", not active, frame)
            set_key(st, "hide_viewport", not active, frame)

        arc_active = active and kind != "paint"
        streak_pose(core, contact, tip, frame)
        set_key(core, "hide_render", not arc_active, frame)
        set_key(core, "hide_viewport", not arc_active, frame)
        set_key(lamp, "location", contact + Vector((0, 0, 0.045)), frame)
        set_key(lamp_data, "energy", (8.5 + 3.0 * cos(local_idx * 2.1)) if arc_active else 0.0, frame)


def main(output_path):
    scene = bpy.context.scene
    # Remove floor guides from rosie.blend
    guides_col = bpy.data.collections.get("03 | Illustrative joint and floor marks")
    if guides_col:
        for o in list(guides_col.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(guides_col)

    studio = bpy.data.collections["02 | Camera and lighting"]
    arm_col = bpy.data.collections["01 | AMR CAD and joint hierarchy"]

    # Clear original arm joint animation and re-parent under single rotated station root
    station = object_in(arm_col, "Sequential Task Station", None)
    station.location = (-0.28, 0.05, 0.0)
    station.rotation_euler.z = radians(-48)

    root_arm = bpy.data.objects.get("Rosie 1400 | AMR simulation CAD")
    if root_arm:
        root_arm.animation_data_clear()
        root_arm.parent = station
    base = bpy.data.objects["base_link"]
    links = [bpy.data.objects[f"link_{i}"] for i in range(1, 7)]
    tool = bpy.data.objects["tool0"]
    for obj in [base, *links, tool]:
        obj.animation_data_clear()

    # Replace cobalt link_2 material with clean graphite/red-accent studio finish
    for mat in bpy.data.materials:
        if "cobalt" in mat.name.lower() or "1f5fd6" in mat.name.lower():
            mat.diffuse_color = linear("d92d20")
            bsdf = mat.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                bsdf.inputs["Base Color"].default_value = linear("d92d20")

    metal = {
        "ink": finish("Graphite fixture | #1a1a1a", "1a1a1a", 0.27),
        "dark": finish("Charcoal clamps", "39424d", 0.45),
        "alloy": finish("Fixture rails", "8a95a2", 0.50),
        "steel": finish("Brushed steel workpiece", "a6b1bf", 0.58, 0.31),
        "primer": finish("White primer and ceramic", "e1e6ec", 0.13),
        "red": finish("Crimson coating | #d92d20", "d92d20", 0.16, 0.29),
        "copper": finish("Copper torch tips", "bc7046", 0.54),
        "bead": finish("Weld bead", "495363", 0.44),
        "mist": emission("Crimson paint mist", "e12d20", 0.55),
        "amber": emission("Hot cut ejecta", "f87920", 1.9),
        "spark": emission("Weld spatter", "ffba57", 1.5),
        "cut_core": emission("Plasma core", "ff9c46", 3.8),
        "weld_core": emission("Welding arc core", "ffd9a8", 4.5),
    }

    # Build the 3 sequential stages ONE AT A TIME on the single arm
    for idx, (label_prefix, kind, path) in enumerate(
        (
            ("Welding", "weld", weld_path),
            ("Painting", "paint", paint_path),
            ("Cutting", "cut", cut_path),
        )
    ):
        grp = collection(f"{idx + 1:02} | {label_prefix}")
        f_start = idx * PHASE_LEN + 1
        f_end = (idx + 1) * PHASE_LEN
        build_phase_station(grp, station, base, links, tool, kind, label_prefix, path, f_start, f_end, metal)

    # Set clean studio camera centering the full robot arm + complete workbench (zero bottom crop!)
    cam = scene.camera
    cam.animation_data_clear()
    cam.data.ortho_scale = 2.82
    cam.data.shift_x = 0.0
    cam.data.shift_y = 0.0
    for f in range(1, TOTAL_FRAMES + 2, 6):
        ang = tau * (f - 1) / TOTAL_FRAMES
        cam.location = (1.85 + 0.28 * sin(ang), -4.85, 2.35 + 0.14 * cos(ang))
        aim(cam, (0.30, -0.05, 0.36))
        cam.keyframe_insert("location", frame=f)
        cam.keyframe_insert("rotation_euler", frame=f)

    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 1, TOTAL_FRAMES
    scene.cycles.samples = 16
    scene.frame_set(1)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output_path.resolve()), compress=True)
    print(f"SAVED {output_path}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", type=Path, required=True)
    args = ap.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    main(args.output)
