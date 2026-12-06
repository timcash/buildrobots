"""Generate the 1-arm + 3-mobile-robots modular workcell scene (Welding -> Cleaning -> Cutting).

Replaces the legacy 3-simultaneous-arms render with a single fixed 6-DOF industrial robot arm
servicing 3 visually distinct autonomous mobile robots (AMRs) that sequentially drive in under
the arm, dock, carry their workpiece through Welding, Cleaning, and Cutting, and drive out
carrying the finished part.

Run with Blender 5.1+:
  blender -b --disable-autoexec blender/components/rosie/rosie.blend --python-exit-code 1 \
      --python blender/components/rosie-tasks/create_amr_cell_scene.py -- \
      --output blender/components/rosie-tasks/rosie-tasks-amr.blend
"""

import argparse
import sys
from math import cos, pi, radians, sin, tau
from pathlib import Path
from random import Random

import bpy
import numpy as np
from mathutils import Matrix, Vector

PHASE_LEN = 96
TOTAL_FRAMES = PHASE_LEN * 3  # 288 frames @ 24 fps = 12.0s seamless loop
DOCK_X = 1.08
LANE_TRAVEL = 3.15
BENCH_Z = 0.42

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
HOME_ANGLES = np.radians((0.0, -8.0, 20.0, 0.0, -24.0, 0.0))


def linear(hex_color):
    channels = [int(hex_color[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c < 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels) + (1,)


def finish(name, color, metal=0.0, roughness=0.4):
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


def ease_out(t):
    t = min(1.0, max(0.0, t))
    return 1.0 - (1.0 - t) ** 3


def ease_in(t):
    t = min(1.0, max(0.0, t))
    return t ** 3


def set_key(owner, prop, value, frame):
    setattr(owner, prop, value)
    owner.keyframe_insert(data_path=prop, frame=frame)


def set_visibility_window(obj, f_start, f_end):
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


def cylinder(group, name, parent, center, radius, depth, material, rotation=(0, 0, 0), vertices=28):
    obj = primitive(
        group,
        name,
        parent,
        center,
        material,
        bpy.ops.mesh.primitive_cylinder_add,
        vertices=vertices,
        radius=radius,
        depth=depth,
    )
    obj.rotation_euler = rotation
    for face in obj.data.polygons:
        face.use_smooth = len(face.vertices) == 4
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
    for _ in range(90):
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


def streak_pose(streak, start, end, frame):
    direction = end - start
    set_key(streak, "location", start, frame)
    set_key(streak, "rotation_quaternion", direction.to_track_quat("Z", "Y"), frame)
    set_key(streak, "scale", (1, 1, direction.length), frame)


def weld_path_local(t):
    """Weld seam path in AMR local coordinates (AMR docked at (DOCK_X, 0, 0))."""
    return Vector((-0.05, -0.32 + 0.64 * t, BENCH_Z + 0.032))


def clean_path_local(t):
    """Laser cleaning sweep path in AMR local coordinates."""
    return Vector((0.0, -0.32 + 0.64 * t, BENCH_Z + 0.032))


def cut_path_local(t):
    """Elliptical plasma cut kerf in AMR local coordinates."""
    angle = tau * t - pi / 2
    return Vector((0.15 * cos(angle), 0.28 * sin(angle), BENCH_Z + 0.026))


def add_wheel_pair(group, prefix, parent, x_half, y_pos, wheel_r, wheel_w, mat_tire, mat_hub):
    """Add left/right wheels rotating around local X axis (driving along Y)."""
    wheels = []
    for side, sx in (("L", -1), ("R", 1)):
        pivot = object_in(group, f"{prefix} | Wheel pivot {side} {y_pos:+.2f}", None)
        pivot.parent = parent
        pivot.location = (sx * x_half, y_pos, wheel_r)
        # Tire cylinder aligned along X axis (rotation Y = 90 deg)
        tire = cylinder(group, f"{prefix} | Tire {side} {y_pos:+.2f}", pivot, (0, 0, 0), wheel_r, wheel_w, mat_tire, rotation=(0, pi / 2, 0))
        hub = cylinder(group, f"{prefix} | Hub {side} {y_pos:+.2f}", pivot, (sx * (wheel_w * 0.28), 0, 0), wheel_r * 0.56, wheel_w * 0.62, mat_hub, rotation=(0, pi / 2, 0))
        # Hub spoke bar so wheel rotation is visibly legible during drive-in/out!
        spoke = block(group, f"{prefix} | Spoke {side} {y_pos:+.2f}", pivot, (sx * (wheel_w * 0.52), 0, 0), (0.014, wheel_r * 1.05, 0.024), mat_tire, bevel=0.002)
        wheels.append((pivot, wheel_r))
        _ = (tire, hub, spoke)
    return wheels


def build_amr_weld(group, amr_root, metal):
    """AMR-01: Heavy-duty 4-wheel armored weld carrier holding a structural steel T-joint weldment."""
    prefix = "AMR-01 Weld"
    # Main rugged graphite chassis + alloy side bumpers
    block(group, f"{prefix} | Lower chassis", amr_root, (0, 0, 0.145), (0.64, 0.96, 0.17), metal["ink"], bevel=0.012)
    block(group, f"{prefix} | Upper deck", amr_root, (0, 0, 0.255), (0.68, 1.00, 0.055), metal["alloy"], bevel=0.008)
    for sx in (-0.345, 0.345):
        block(group, f"{prefix} | Side rail", amr_root, (sx, 0, 0.155), (0.035, 0.88, 0.06), metal["dark"], bevel=0.005)
    # Front/rear safety bumpers + LiDAR scanner dome + status light strips
    for sy in (-0.50, 0.50):
        block(group, f"{prefix} | Bumper", amr_root, (0, sy, 0.10), (0.58, 0.045, 0.065), metal["dark"], bevel=0.006)
        block(group, f"{prefix} | Status strip", amr_root, (0, sy * 1.03, 0.165), (0.44, 0.018, 0.022), metal["status_amber"], bevel=0.002)
    cylinder(group, f"{prefix} | Front LiDAR", amr_root, (0, 0.44, 0.295), 0.048, 0.055, metal["ink"])
    cylinder(group, f"{prefix} | LiDAR optic", amr_root, (0, 0.44, 0.30), 0.050, 0.018, metal["dark"])

    # Heavy weld platen riser & clamps carrying the steel T-joint workpiece
    block(group, f"{prefix} | Platen riser", amr_root, (0, 0, 0.335), (0.52, 0.84, 0.115), metal["dark"], bevel=0.006)
    block(group, f"{prefix} | Weld platen", amr_root, (0, 0, BENCH_Z - 0.012), (0.58, 0.90, 0.032), metal["alloy"], bevel=0.004)
    for sy in (-0.41, 0.41):
        block(group, f"{prefix} | Clamp", amr_root, (0.04, sy, BENCH_Z + 0.032), (0.24, 0.038, 0.042), metal["ink"], bevel=0.004)
    # Steel T-joint weldment (base plate + upright flange + end gussets)
    block(group, f"{prefix} | Base plate", amr_root, (0.0, 0, BENCH_Z + 0.016), (0.48, 0.78, 0.024), metal["steel"], bevel=0.003)
    block(group, f"{prefix} | Fillet upright", amr_root, (-0.08, 0, BENCH_Z + 0.090), (0.052, 0.74, 0.125), metal["steel"], bevel=0.003)
    for sy in (-0.28, 0.28):
        block(group, f"{prefix} | Gusset", amr_root, (-0.155, sy, BENCH_Z + 0.068), (0.095, 0.022, 0.082), metal["alloy"], bevel=0.002)

    wheels = []
    for y_pos in (-0.31, 0.31):
        wheels.extend(add_wheel_pair(group, prefix, amr_root, 0.34, y_pos, 0.105, 0.075, metal["rubber"], metal["alloy"]))
    return wheels


def build_amr_clean(group, amr_root, metal):
    """AMR-02: Sleek silver-white omnidirectional shuttle carrying an oxidized steel panel for laser cleaning."""
    prefix = "AMR-02 Clean"
    # Wide cleanroom chamfered shell (distinct silhouette & light-silver finish!)
    block(group, f"{prefix} | Omni deck", amr_root, (0, 0, 0.125), (0.76, 0.94, 0.13), metal["shell"], bevel=0.024)
    block(group, f"{prefix} | Top shroud", amr_root, (0, 0, 0.215), (0.64, 0.82, 0.06), metal["alloy"], bevel=0.016)
    for sx in (-0.35, 0.35):
        block(group, f"{prefix} | Wheel skirt", amr_root, (sx, 0, 0.105), (0.07, 0.72, 0.07), metal["dark"], bevel=0.010)
    # Corner dual-optic LiDAR pods + status lightbars
    for sx, sy in ((-0.33, 0.42), (0.33, -0.42)):
        cylinder(group, f"{prefix} | Corner LiDAR", amr_root, (sx, sy, 0.20), 0.042, 0.052, metal["ink"])
    for sy in (-0.475, 0.475):
        block(group, f"{prefix} | Status bar", amr_root, (0, sy, 0.135), (0.50, 0.018, 0.020), metal["status_cyan"], bevel=0.002)

    # Raised vacuum-extraction fixture stanchions carrying an oxidized steel panel
    for sx in (-0.19, 0.19):
        for sy in (-0.30, 0.30):
            cylinder(group, f"{prefix} | Stanchion", amr_root, (sx, sy, 0.32), 0.024, 0.18, metal["dark"])
    block(group, f"{prefix} | Fixture frame", amr_root, (0, 0, BENCH_Z - 0.008), (0.52, 0.84, 0.022), metal["dark"], bevel=0.004)
    # Oxidized dark steel panel to be laser-cleaned to bright bare metal
    block(group, f"{prefix} | Oxidized panel", amr_root, (0, 0, BENCH_Z + 0.016), (0.50, 0.80, 0.026), metal["oxide"], bevel=0.008)
    for sx in (-0.23, 0.23):
        block(group, f"{prefix} | Edge clamp", amr_root, (sx, 0, BENCH_Z + 0.032), (0.028, 0.78, 0.014), metal["alloy"], bevel=0.003)

    wheels = []
    for y_pos in (-0.30, 0.30):
        wheels.extend(add_wheel_pair(group, prefix, amr_root, 0.36, y_pos, 0.088, 0.085, metal["rubber"], metal["steel"]))
    return wheels


def build_amr_cut(group, amr_root, metal):
    """AMR-03: Heavy 6-wheel flatbed plasma-slat rover carrying a steel blank over a fume-capture tray."""
    prefix = "AMR-03 Cut"
    # Open-frame rugged rover bed with 6 wheels & fume tray
    block(group, f"{prefix} | Rover frame", amr_root, (0, 0, 0.155), (0.62, 1.04, 0.13), metal["dark"], bevel=0.010)
    block(group, f"{prefix} | Slag catch pan", amr_root, (0, 0, 0.275), (0.60, 0.94, 0.11), metal["ink"], bevel=0.006)
    for sx in (-0.32, 0.32):
        block(group, f"{prefix} | Louver housing", amr_root, (sx, 0, 0.22), (0.045, 0.76, 0.10), metal["alloy"], bevel=0.005)
    # Twin front/rear safety beacons + LiDAR block
    for sx in (-0.24, 0.24):
        cylinder(group, f"{prefix} | Beacon base", amr_root, (sx, 0.49, 0.24), 0.028, 0.035, metal["ink"])
        cylinder(group, f"{prefix} | Beacon lens", amr_root, (sx, 0.49, 0.27), 0.022, 0.032, metal["status_amber"])
    block(group, f"{prefix} | Front LiDAR", amr_root, (0, 0.525, 0.14), (0.24, 0.04, 0.055), metal["ink"], bevel=0.005)

    # 10-bar plasma cutting slat bed + brushed steel cutting blank
    block(group, f"{prefix} | Slat rim", amr_root, (0, 0, 0.365), (0.58, 0.90, 0.055), metal["alloy"], bevel=0.004)
    for idx in range(10):
        block(
            group,
            f"{prefix} | Slat {idx + 1:02}",
            amr_root,
            (0.0, -0.38 + idx * 0.084, BENCH_Z - 0.012),
            (0.54, 0.018, 0.026),
            metal["ink"],
            bevel=0.002,
        )
    block(group, f"{prefix} | Steel blank", amr_root, (0.0, 0, BENCH_Z + 0.010), (0.44, 0.76, 0.014), metal["steel"], bevel=0.003)

    wheels = []
    for y_pos in (-0.36, 0.0, 0.36):
        wheels.extend(add_wheel_pair(group, prefix, amr_root, 0.34, y_pos, 0.092, 0.068, metal["rubber"], metal["alloy"]))
    return wheels


def build_docking_bay(group, station, metal):
    """Minimal subtle floor guide strips and docking registration marks under the arm."""
    # Two whisper-thin flush guide tracks along the mobile robot lane (pure light grey on white floor)
    for sx in (DOCK_X - 0.38, DOCK_X + 0.38):
        block(group, f"Lane guide {sx:.2f}", station, (sx, 0.0, 0.003), (0.024, 4.8, 0.006), metal["floor_line"], bevel=0.0)
    # 4 corner docking registration ticks around the active bay at (DOCK_X, 0)
    for sx in (DOCK_X - 0.44, DOCK_X + 0.44):
        for sy in (-0.56, 0.56):
            block(group, f"Dock pad {sx:.2f} {sy:+.2f}", station, (sx, sy, 0.004), (0.09, 0.09, 0.008), metal["alloy"], bevel=0.002)
    # Arm floor anchor plate
    cylinder(group, "Arm anchor plate", station, (0.0, 0.0, 0.012), 0.32, 0.024, metal["dark"])


def build_phase(group, station, base, links, tool, kind, label_prefix, local_path, f_start, f_end, metal):
    """Build one mobile robot + matching toolhead + process mark + effects and animate the full drive-in/process/drive-out cycle."""
    amr_root = object_in(group, f"{label_prefix} | Mobile Robot", None)
    amr_root.parent = station
    amr_root.location = (DOCK_X, -LANE_TRAVEL, 0.0)

    if kind == "weld":
        wheels = build_amr_weld(group, amr_root, metal)
    elif kind == "clean":
        wheels = build_amr_clean(group, amr_root, metal)
    else:
        wheels = build_amr_cut(group, amr_root, metal)

    # Modular end-of-arm tooling mounted on the single arm's tool0 (visible strictly during this phase)
    tool_objs = []
    tool_flange = nozzle(group, f"{label_prefix} | ISO flange", tool, (0, 0, 0), (0, 0, 0.035), 0.061, 0.052, metal["ink"])
    tool_objs.append(tool_flange)
    if kind == "weld":
        tool_objs.append(nozzle(group, f"{label_prefix} | MIG handle", tool, (0, 0, 0.027), (0, 0, 0.103), 0.045, 0.032, metal["ink"]))
        tool_objs.append(nozzle(group, f"{label_prefix} | MIG neck", tool, (0, 0, 0.101), (0, 0, 0.168), 0.027, 0.017, metal["dark"]))
        tool_objs.append(nozzle(group, f"{label_prefix} | Copper shroud", tool, (0, 0, 0.162), (0, 0, 0.211), 0.024, 0.023, metal["copper"]))
        length = 0.211
    elif kind == "clean":
        tool_objs.append(block(group, f"{label_prefix} | Laser optics housing", tool, (0, 0, 0.072), (0.125, 0.092, 0.082), metal["dark"]))
        tool_objs.append(nozzle(group, f"{label_prefix} | Collimator barrel", tool, (0, 0, 0.108), (0, 0, 0.165), 0.036, 0.028, metal["alloy"]))
        tool_objs.append(nozzle(group, f"{label_prefix} | Fume suction port", tool, (0.058, 0, 0.062), (0.105, 0, 0.105), 0.022, 0.018, metal["ink"]))
        length = 0.165
    else:
        tool_objs.append(nozzle(group, f"{label_prefix} | Plasma body", tool, (0, 0, 0.032), (0, 0, 0.127), 0.046, 0.035, metal["ink"]))
        tool_objs.append(nozzle(group, f"{label_prefix} | Ceramic shield", tool, (0, 0, 0.115), (0, 0, 0.157), 0.038, 0.028, metal["primer"]))
        tool_objs.append(nozzle(group, f"{label_prefix} | Copper orifice", tool, (0, 0, 0.155), (0, 0, 0.182), 0.027, 0.012, metal["copper"]))
        length = 0.182

    for obj in tool_objs:
        set_visibility_window(obj, f_start, f_end)

    # Process mark parented directly to amr_root so the newly welded/cleaned/cut feature rides away ON the mobile robot!
    if kind == "clean":
        mark_mat = metal["clean_metal"].copy()
        mark_mat.name = f"{label_prefix} | Cleaned steel swath"
        mark = block(group, f"{label_prefix} | Clean swath", amr_root, (0.0, -0.32, BENCH_Z + 0.031), (0.34, 0.64, 0.004), mark_mat, bevel=0)
    else:
        mark_mat = metal["ink" if kind == "cut" else "bead"].copy()
        mark_mat.name = f"{label_prefix} | {'Cut kerf' if kind == 'cut' else 'Weld bead'}"
        mark = line(
            group,
            mark_mat.name,
            [local_path(i / 72) for i in range(73)],
            0.009 if kind == "cut" else 0.015,
            mark_mat,
        )
        mark.parent = amr_root

    # Hide AMR & its entire hierarchy outside its active phase window (already offscreen at +-LANE_TRAVEL)
    def collect_hierarchy(root):
        out = [root]
        for child in root.children:
            out.extend(collect_hierarchy(child))
        return out

    for obj in collect_hierarchy(amr_root):
        set_visibility_window(obj, f_start, f_end)

    # Process effects (sparks / laser cleaning scan rays / plasma arc + point lamp) in station space
    eff_mat = metal[{"clean": "clean_beam", "cut": "amber", "weld": "spark"}[kind]]
    streaks = []
    for idx in range(20):
        st = line(group, f"{label_prefix} | streak {idx + 1:02}", [(0, 0, 0), (0, 0, 1)], 0.0038 if kind == "clean" else 0.0032, eff_mat)
        st.parent = station
        st.rotation_mode = "QUATERNION"
        streaks.append(st)
    core_key = {"cut": "cut_core", "clean": "clean_core", "weld": "weld_core"}[kind]
    core = line(group, f"{label_prefix} | Process core", [(0, 0, 0), (0, 0, 1)], 0.009 if kind == "clean" else 0.011, metal[core_key])
    core.parent = station
    core.rotation_mode = "QUATERNION"
    lamp_data = bpy.data.lights.new(f"{label_prefix} | Arc spill", "POINT")
    lamp_data.color = (0.32, 0.78, 1.0) if kind == "clean" else (1.0, 0.42, 0.22)
    lamp_data.shadow_soft_size = 0.07
    lamp = object_in(group, lamp_data.name, lamp_data)
    lamp.parent = station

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

    # Pre-solve start and end arm poses so arm smoothly transitions between HOME_ANGLES and active work
    tilt = {"clean": -6, "cut": 0, "weld": 26}[kind]
    orientation = Matrix.Rotation(radians(tilt), 3, "Y") @ Matrix.Rotation(pi, 3, "X")
    axis = orientation @ Vector((0, 0, 1))
    clearance = {"clean": 0.16, "cut": 0.024, "weld": 0.036}[kind]

    def station_contact(t):
        p = local_path(t)
        return Vector((DOCK_X + p.x, p.y, p.z))

    seed = np.radians((0, 34, 14, 0, -48 + tilt, 0))
    start_contact = station_contact(0.0)
    start_tip = start_contact - axis * clearance
    start_angles = solve_pose(base, links, tool, seed, start_tip - axis * length, orientation)

    # Compute full work-stroke IK sequence for docked frames [21..74]
    work_frames = list(range(21, 75))
    work_angles = []
    cur_seed = start_angles.copy()
    for i, _ in enumerate(work_frames):
        t = smooth(i / float(len(work_frames) - 1))
        c = station_contact(t)
        tip = c - axis * clearance
        cur_seed = solve_pose(base, links, tool, cur_seed, tip - axis * length, orientation)
        work_angles.append(cur_seed.copy())
    end_angles = work_angles[-1]

    rng = Random(100 + f_start)
    rays = [(rng.random(), rng.uniform(-1, 1), rng.uniform(-1, 1)) for _ in streaks]

    for local_idx in range(PHASE_LEN):
        frame = f_start + local_idx

        # 1. Mobile robot position along Y lane + accurate wheel rolling
        if local_idx <= 20:
            u = ease_out(local_idx / 20.0)
            amr_y = -LANE_TRAVEL * (1.0 - u)
        elif local_idx < 75:
            amr_y = 0.0
        else:
            u = ease_in((local_idx - 75) / 20.0)
            amr_y = LANE_TRAVEL * u

        set_key(amr_root, "location", (DOCK_X, amr_y, 0.0), frame)
        for pivot, wheel_r in wheels:
            # Driving in +Y rolls wheels negatively around local +X
            set_key(pivot, "rotation_euler", (-amr_y / wheel_r, 0.0, 0.0), frame)

        # 2. Robot arm joint angles: stay poised high during drive-in, dip once docked, retract cleanly before drive-out
        if local_idx <= 20:
            blend = smooth((local_idx - 13) / 8.0)
            angles = HOME_ANGLES * (1.0 - blend) + start_angles * blend
            deposit = 0.0
            active = False
            contact = start_contact
            tip = start_tip
        elif local_idx < 75:
            w_idx = local_idx - 21
            angles = work_angles[w_idx]
            deposit = smooth(w_idx / float(len(work_frames) - 1))
            active = 1 <= w_idx <= len(work_frames) - 2
            contact = station_contact(deposit)
            tip = contact - axis * clearance
        else:
            blend = smooth((local_idx - 75) / 10.0)
            angles = end_angles * (1.0 - blend) + HOME_ANGLES * blend
            deposit = 1.0
            active = False
            contact = station_contact(1.0)
            tip = contact - axis * clearance

        for link, j_axis, angle in zip(links, JOINT_AXES, angles):
            set_key(link, "rotation_euler", j_axis * angle, frame)

        # 3. Deposit mark (stays at 1.0 as mobile robot drives out carrying finished workpiece!)
        if kind == "clean":
            set_key(mark, "location", (0.0, -0.32 + 0.32 * deposit, BENCH_Z + 0.031), frame)
            set_key(mark, "scale", (1.0, max(0.001, deposit), 1.0), frame)
            mark_hidden = deposit <= 0.002
            set_key(mark, "hide_render", mark_hidden, frame)
            set_key(mark, "hide_viewport", mark_hidden, frame)
        else:
            set_key(mark.data, "bevel_factor_end", deposit, frame)
            mark_hidden = deposit <= 0.002
            set_key(mark, "hide_render", mark_hidden, frame)
            set_key(mark, "hide_viewport", mark_hidden, frame)

        # 4. Process sparks / laser cleaning fan / arc spill
        for st, (po, sx, sy) in zip(streaks, rays):
            age = (local_idx / (4.0 if kind == "clean" else 8.0) + po) % 1.0
            if kind == "clean":
                dest = contact + Vector((0.16 * sx, 0.025 * sy, 0.004))
                s_pt = tip.lerp(dest, age * 0.65)
                e_pt = tip.lerp(dest, min(1.0, age * 0.65 + 0.35))
            else:
                prev_t = max(0.0, deposit - age * 0.14)
                orig = station_contact(prev_t)
                reach = 0.20 if kind == "cut" else 0.25
                rise = 0.08 if kind == "cut" else 0.32
                s_pt = orig + Vector((reach * age * (0.8 + 0.5 * sx), reach * age * sy, rise * age * (1 - age) + 0.012))
                e_pt = s_pt + Vector((0.034, 0.025 * sy, 0.018 * (1 - 2 * age)))
            streak_pose(st, s_pt, e_pt, frame)
            set_key(st, "hide_render", not active, frame)
            set_key(st, "hide_viewport", not active, frame)

        arc_active = active
        streak_pose(core, contact, tip, frame)
        set_key(core, "hide_render", not arc_active, frame)
        set_key(core, "hide_viewport", not arc_active, frame)
        set_key(lamp, "location", contact + Vector((0, 0, 0.05)), frame)
        set_key(lamp_data, "energy", (7.0 if kind == "clean" else (9.5 + 3.0 * cos(local_idx * 2.1))) if arc_active else 0.0, frame)


def add_shadow_floor(studio):
    """Add an invisible shadow-catcher floor so mobile robots & arm cast crisp soft shadows onto pure white."""
    bpy.ops.mesh.primitive_plane_add(size=16.0, location=(0.4, 0.0, 0.0))
    plane = bpy.context.object
    for existing in list(plane.users_collection):
        existing.objects.unlink(plane)
    studio.objects.link(plane)
    plane.name = "Studio shadow catcher"
    plane.is_shadow_catcher = True
    return plane


def configure_white_compositor(scene):
    """Ensure transparent Cycles film renders clean RGBA (composited onto pure #FFFFFF white)."""
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 0.0
    # Strip any off-white compositor background from rosie.blend so RGBA alpha is pure & clean.
    if hasattr(scene, "compositing_node_group") and scene.compositing_node_group:
        scene.compositing_node_group = None
    if hasattr(scene, "use_nodes"):
        scene.use_nodes = False


def main(output_path, orientation="landscape"):
    scene = bpy.context.scene
    guides_col = bpy.data.collections.get("03 | Illustrative joint and floor marks")
    if guides_col:
        for o in list(guides_col.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.collections.remove(guides_col)

    studio = bpy.data.collections["02 | Camera and lighting"]
    arm_col = bpy.data.collections["01 | AMR CAD and joint hierarchy"]

    # Rotate station slightly so the AMR drive-in/drive-out lane runs cleanly diagonally across frame!
    station = object_in(arm_col, "AMR Cell Station", None)
    station.location = (-0.28, 0.0, 0.0)
    station.rotation_euler.z = radians(-28)

    root_arm = bpy.data.objects.get("Rosie 1400 | AMR simulation CAD")
    if root_arm:
        root_arm.animation_data_clear()
        root_arm.parent = station
    base = bpy.data.objects["base_link"]
    links = [bpy.data.objects[f"link_{i}"] for i in range(1, 7)]
    tool = bpy.data.objects["tool0"]
    for obj in [base, *links, tool]:
        obj.animation_data_clear()

    # Palette matching the clean greyscale + industrial hardware aesthetic with dull-red accent
    metal = {
        "ink": finish("Graphite chassis | #1d1f23", "1d1f23", 0.30, 0.42),
        "dark": finish("Charcoal housing | #383e47", "383e47", 0.48, 0.38),
        "alloy": finish("Machined aluminum | #969fa8", "969fa8", 0.62, 0.30),
        "steel": finish("Brushed steel blank | #b4bcc4", "b4bcc4", 0.68, 0.28),
        "shell": finish("Cleanroom silver shell | #d6dbe0", "d6dbe0", 0.22, 0.28),
        "primer": finish("Matte primer panel | #e6e9ec", "e6e9ec", 0.08, 0.45),
        "oxide": finish("Oxidized steel panel | #4a4f57", "4a4f57", 0.35, 0.65),
        "clean_metal": finish("Laser-cleaned bright steel | #eef2f6", "eef2f6", 0.78, 0.18),
        "rubber": finish("Industrial wheel tread | #141517", "141517", 0.04, 0.78),
        "floor_line": finish("Floor lane guide | #d0d4d8", "d0d4d8", 0.05, 0.55),
        "red": finish("Dull red coating | #a63d36", "a63d36", 0.14, 0.32),
        "copper": finish("Copper torch tips | #bc7046", "bc7046", 0.60, 0.32),
        "bead": finish("Cooling weld bead | #505864", "505864", 0.45, 0.35),
        "status_amber": emission("AMR status amber", "e8942c", 1.8),
        "status_cyan": emission("AMR status cyan", "28a8e8", 1.8),
        "clean_beam": emission("Laser cleaning fan", "38c4ff", 2.6),
        "clean_core": emission("Laser cleaning core", "a6ecff", 4.5),
        "amber": emission("Plasma ejecta", "f87920", 2.2),
        "spark": emission("Weld spatter", "ffba57", 2.0),
        "cut_core": emission("Plasma core", "ff9c46", 4.2),
        "weld_core": emission("Weld arc core", "ffd9a8", 5.0),
    }

    bay_col = collection("00 | Docking Bay")
    build_docking_bay(bay_col, station, metal)
    add_shadow_floor(studio)
    configure_white_compositor(scene)

    for idx, (label_prefix, kind, local_path) in enumerate(
        (
            ("Welding", "weld", weld_path_local),
            ("Cleaning", "clean", clean_path_local),
            ("Cutting", "cut", cut_path_local),
        )
    ):
        grp = collection(f"{idx + 1:02} | {label_prefix} AMR")
        f_start = idx * PHASE_LEN + 1
        f_end = (idx + 1) * PHASE_LEN
        build_phase(grp, station, base, links, tool, kind, label_prefix, local_path, f_start, f_end, metal)

    # Frame clean orthographic 3/4 view showing both the single arm AND the full AMR drive-in/dock/drive-out lane!
    cam = scene.camera
    cam.animation_data_clear()
    cam.data.type = "ORTHO"
    if orientation == "portrait":
        scene.render.resolution_x, scene.render.resolution_y = 720, 1280
        cam.data.ortho_scale = 3.15
        cam.data.shift_x = 0.0
        cam.data.shift_y = -0.06
        cam.location = (2.10, -5.30, 2.65)
        aim(cam, (0.30, -0.08, 0.44))
    else:
        scene.render.resolution_x, scene.render.resolution_y = 1280, 720
        cam.data.ortho_scale = 3.25
        cam.data.shift_x = 0.0
        cam.data.shift_y = 0.0
        cam.location = (2.15, -5.30, 2.55)
        aim(cam, (0.42, -0.12, 0.44))

    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 1, TOTAL_FRAMES
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.frame_set(1)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output_path.resolve()), compress=True)
    print(f"SAVED {output_path} ({scene.render.resolution_x}x{scene.render.resolution_y}, {TOTAL_FRAMES} frames)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--orientation", choices=("landscape", "portrait"), default="landscape")
    args = ap.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    main(args.output, args.orientation)
