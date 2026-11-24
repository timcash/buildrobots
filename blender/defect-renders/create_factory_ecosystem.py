"""Generate the 3D Factory Ecosystem scene (factory-ecosystem.blend) in Blender 5.2+.

Opens rosie.blend to reuse the real AMR Rosie 1400 6-axis robot arm CAD, and constructs
a complete 12-cell US Robotics Component & Assembly Factory showing ALL 12 ecosystem parts
highlighted in place across distinct robotic cell variations around a central Shared
Precision Metrology & Tooling Hub:

  12 Robotic Cells (7 distinct variations):
    - 3x Dual-Arm H-Frame Welding Cells (6 Rosie arms, 3 H-frame positioners)
    - 1x Industrial Fiber Laser Welding Cell (1 Rosie arm, fiber laser source & head)
    - 2x 5-Axis CNC Link Machining Cells (2 Rosie tending arms, 2 enclosed CNC mills + billet links)
    - 1x Robotic Painting Cell (1 Rosie arm, HVLP spray booth & fixture)
    - 1x Robotic Plasma/Laser Cutting Cell (1 Rosie arm, slat bed & fiber laser)
    - 1x Actuator Assembly Cell (1 Rosie arm, trays of servos + strainwave gears + EtherCAT drives)
    - 1x Vision & Edge AI Electronics Cell (1 Rosie arm, industrial cameras + AI compute modules)
    - 1x Shared Precision CMM Metrology & Tooling Hub (2 Rosie transfer arms, granite bridge CMM)
    - 1x Power & Micro-Grid Bay (2 Rosie pack arms, 6 large battery packs, 2 gas turbine generators)

  Exact Factory Ecosystem BOM:
    12x Robotic Cells | 18x Industrial Robot Arms | 108x AC Servomotors | 108x Strainwave Gears
    108x EtherCAT Drives | 72x CNC Billet Links | 24x Industrial Cameras | 18x Edge AI Chips
    6x Large Battery Packs | 4x Industrial Fiber Lasers | 3x Dual-Arm H-Frames | 2x Gas Generators
"""

import argparse
import json
import math
import sys
from math import cos, pi, radians, sin, tau
from pathlib import Path

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Euler, Matrix, Vector

FRAMES = 144


def linear(hex_code):
    rgb = [int(hex_code[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb) + (1.0,)


def make_mat(name, hex_code, metallic=0.0, roughness=0.38, emit=0.0, emit_hex=None):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = linear(hex_code)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = mat.diffuse_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if emit > 0:
        bsdf.inputs["Emission Color"].default_value = linear(emit_hex or hex_code)
        bsdf.inputs["Emission Strength"].default_value = emit
    return mat


def make_empty(name, parent=None, loc=(0, 0, 0), rot=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = loc
    obj.rotation_euler = rot
    return obj


def finish(obj, name, mat, parent=None, bevel=0.0):
    obj.name = name
    obj.parent = parent
    if obj.data.materials:
        obj.data.materials.clear()
    obj.data.materials.append(mat)
    if bevel > 0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        obj.modifiers.new("WN", "WEIGHTED_NORMAL")
    return obj


def add_box(name, loc, dims, mat, parent=None, bevel=0.02, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.object
    for v in obj.data.vertices:
        v.co.x *= dims[0]
        v.co.y *= dims[1]
        v.co.z *= dims[2]
    return finish(obj, name, mat, parent, bevel)


def add_cyl(name, loc, r, depth, mat, parent=None, axis="Z", sides=28, bevel=0.0):
    rot = (0, pi / 2, 0) if axis == "X" else (pi / 2, 0, 0) if axis == "Y" else (0, 0, 0)
    bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=r, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.object
    for p in obj.data.polygons:
        p.use_smooth = len(p.vertices) == 4
    return finish(obj, name, mat, parent, bevel)


def add_line(name, points, radius, mat, parent=None):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 2
    sp = curve.splines.new("POLY")
    sp.points.add(len(points) - 1)
    for pt, xyz in zip(sp.points, points):
        pt.co = (*xyz, 1.0)
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    return finish(obj, name, mat, parent)


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def clone_rosie(source_objs, name_prefix, parent, loc, yaw_deg, pose_deg, red_mat, alloy_mat, dark_mat, joint_axes):
    """Clone the real Rosie 1400 CAD arm hierarchy cleanly at any factory cell."""
    mount = make_empty(f"{name_prefix} | Mount", parent, loc=loc, rot=(0, 0, radians(yaw_deg)))
    # Pedestal riser
    add_box(f"{name_prefix} | Pedestal", (0, 0, 0.24), (0.42, 0.42, 0.48), dark_mat, mount, bevel=0.015)

    copies = {}
    for orig in source_objs:
        c = orig.copy()
        if orig.data:
            c.data = orig.data.copy()
        c.animation_data_clear()
        bpy.context.collection.objects.link(c)
        c.name = f"{name_prefix} | {orig.name}"
        copies[orig] = c

    for orig, c in copies.items():
        if orig.parent in copies:
            c.parent = copies[orig.parent]
        else:
            c.parent = mount
            if orig.name == "Rosie 1400 | AMR simulation CAD":
                c.location = (0, 0, 0.48)

    # Apply red/slate factory finishes & pose
    links = [copies[o] for o in source_objs if o.name.startswith("link_")]
    links.sort(key=lambda o: o.name)
    for orig, c in copies.items():
        if c.type == "MESH":
            c.data.materials.clear()
            if orig.name in ("link_2", "link_3"):
                c.data.materials.append(red_mat)
            elif orig.name in ("base_link", "link_5"):
                c.data.materials.append(dark_mat)
            else:
                c.data.materials.append(alloy_mat)

    for idx, (lnk, axis, deg) in enumerate(zip(links, joint_axes, pose_deg)):
        lnk.rotation_mode = "XYZ"
        lnk.rotation_euler = Vector(axis) * radians(deg)

    # Animate subtle living motion on J1/J2/J3 across loop
    for f, sgn in ((1, 0.0), (48, 1.0), (96, -0.7), (FRAMES + 1, 0.0)):
        links[0].rotation_euler = Vector(joint_axes[0]) * radians(pose_deg[0] + 14.0 * sgn)
        links[1].rotation_euler = Vector(joint_axes[1]) * radians(pose_deg[1] + 7.0 * sgn)
        links[2].rotation_euler = Vector(joint_axes[2]) * radians(pose_deg[2] - 8.0 * sgn)
        links[0].keyframe_insert("rotation_euler", frame=f)
        links[1].keyframe_insert("rotation_euler", frame=f)
        links[2].keyframe_insert("rotation_euler", frame=f)

    return mount


def build_cell_pad(name, parent, center, size_xy, mats, tag_stripe=True):
    """Machined floor pad + corner vision arch with 2 industrial cameras + EtherCAT/AI control cabinet."""
    cell = make_empty(name, parent, loc=(center[0], center[1], 0.0))
    sx, sy = size_xy
    add_box(f"{name} | Deck", (0, 0, 0.04), (sx, sy, 0.08), mats["deck"], cell, bevel=0.02)
    # Perimeter safety border
    border = 0.06
    for y in (-sy / 2 + border / 2, sy / 2 - border / 2):
        add_box(f"{name} | Rail", (0, y, 0.085), (sx - 0.04, border, 0.02), mats["dark"], cell, bevel=0.005)
    if tag_stripe:
        add_box(f"{name} | Red datum strip", (0, -sy / 2 + 0.03, 0.098), (sx * 0.65, 0.035, 0.012), mats["red_glow"], cell, bevel=0.003)

    # Corner EtherCAT Drive + Edge AI Compute Cabinet (present in every cell)
    cab_x, cab_y = -sx / 2 + 0.38, sy / 2 - 0.34
    add_box(f"{name} | Control cabinet", (cab_x, cab_y, 0.68), (0.58, 0.44, 1.20), mats["dark"], cell, bevel=0.02)
    add_box(f"{name} | EtherCAT drives", (cab_x, cab_y - 0.225, 0.85), (0.44, 0.03, 0.38), mats["red"], cell, bevel=0.005)
    add_box(f"{name} | Edge AI module", (cab_x, cab_y - 0.225, 0.42), (0.38, 0.03, 0.22), mats["copper"], cell, bevel=0.005)

    # Overhead metrology vision gantry with 2x Industrial Cameras per cell (24 total!)
    gx = sx / 2 - 0.22
    for y in (-sy / 2 + 0.25, sy / 2 - 0.25):
        add_box(f"{name} | Vision post", (gx, y, 1.15), (0.09, 0.09, 2.22), mats["alloy"], cell, bevel=0.01)
    add_box(f"{name} | Vision crossbar", (gx, 0, 2.24), (0.10, sy - 0.42, 0.10), mats["alloy"], cell, bevel=0.01)
    for y in (-0.55, 0.55):
        add_box(f"{name} | Industrial camera", (gx - 0.10, y, 2.15), (0.20, 0.14, 0.14), mats["dark"], cell, bevel=0.012)
        add_cyl(f"{name} | Camera lens ring", (gx - 0.22, y, 2.15), 0.055, 0.09, mats["red_glow"], cell, axis="X", sides=18)
    return cell


def build_h_frame_cell(name, parent, center, rosie_src, joint_axes, mats):
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    # H-Frame rotary positioner in center
    add_box(f"{name} | H-Frame base", (0.15, 0, 0.22), (0.85, 0.72, 0.30), mats["dark"], cell, bevel=0.02)
    add_box(f"{name} | H-Frame crossbeam", (0.15, 0, 0.62), (1.75, 0.36, 0.24), mats["red"], cell, bevel=0.02)
    for x in (-0.65, 0.95):
        add_box(f"{name} | H-Frame side bar", (x, 0, 0.68), (0.30, 1.65, 0.26), mats["red"], cell, bevel=0.02)
        add_box(f"{name} | Weld workpiece", (x, 0, 0.88), (0.22, 1.05, 0.18), mats["steel"], cell, bevel=0.01)
    # 2x Coordinating Rosie 1400 arms
    clone_rosie(rosie_src, f"{name} Arm-L", cell, (-1.45, -0.35, 0.08), 10, (12, 22, -26, 0, -28, 15), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    clone_rosie(rosie_src, f"{name} Arm-R", cell, (1.65, 0.35, 0.08), 190, (-14, 24, -22, 0, -30, -10), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_laser_cell(name, parent, center, rosie_src, joint_axes, mats):
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    # Fiber Laser Source Cabinet + Armored Delivery Fiber + Weld Table
    add_box(f"{name} | Fiber laser source", (-1.10, -0.68, 0.50), (1.35, 0.88, 0.84), mats["dark"], cell, bevel=0.03)
    add_box(f"{name} | Laser optical window", (-1.10, -0.68, 0.93), (1.15, 0.68, 0.03), mats["red_glow"], cell, bevel=0.005)
    add_box(f"{name} | Weld stage", (0.85, -0.25, 0.42), (1.25, 0.92, 0.72), mats["alloy"], cell, bevel=0.02)
    add_box(f"{name} | Laser head", (0.85, -0.25, 1.25), (0.26, 0.26, 0.55), mats["red"], cell, bevel=0.015)
    add_line(f"{name} | Armored fiber", [(-0.42, -0.68, 0.65), (0.15, -0.65, 1.55), (0.85, -0.25, 1.55)], 0.045, mats["red_glow"], cell)
    add_line(f"{name} | Laser beam", [(0.85, -0.25, 0.98), (0.85, -0.25, 0.78)], 0.022, mats["amber"], cell)
    clone_rosie(rosie_src, f"{name} Arm", cell, (-0.20, 0.65, 0.08), -55, (8, 18, -24, 0, -25, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_cnc_cell(name, parent, center, rosie_src, joint_axes, mats):
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    # 5-Axis Enclosed CNC Machining Center
    add_box(f"{name} | CNC enclosure", (-0.65, 0.20, 0.98), (1.95, 1.65, 1.80), mats["alloy"], cell, bevel=0.04)
    add_box(f"{name} | CNC window bay", (-0.65, -0.62, 1.05), (1.28, 0.06, 0.88), mats["dark"], cell, bevel=0.01)
    add_box(f"{name} | CNC spindle head", (-0.65, -0.35, 1.22), (0.36, 0.36, 0.52), mats["red"], cell, bevel=0.015)
    add_box(f"{name} | CNC red brand band", (-0.65, -0.63, 1.66), (1.88, 0.04, 0.11), mats["red"], cell, bevel=0.005)
    # Machined CNC Billet Robot Arm Links pallet right beside CNC
    add_box(f"{name} | Billet pallet", (1.25, -0.58, 0.34), (1.15, 0.95, 0.54), mats["dark"], cell, bevel=0.02)
    for i in range(4):
        ly = -0.88 + i * 0.20
        add_box(f"{name} | CNC billet link {i}", (1.25, ly, 0.67), (0.82, 0.11, 0.10), mats["steel"], cell, bevel=0.01)
        add_cyl(f"{name} | CNC link bore {i}", (1.58, ly, 0.67), 0.065, 0.12, mats["red_glow"], cell, axis="Z", sides=18)
    clone_rosie(rosie_src, f"{name} Arm", cell, (1.15, 0.65, 0.08), -125, (-10, 20, -25, 0, -20, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_paint_or_cut_cell(name, parent, center, kind, rosie_src, joint_axes, mats):
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    if kind == "paint":
        # Open-front ventilated spray booth
        add_box(f"{name} | Spray booth back", (0.75, 0.65, 0.98), (2.10, 0.16, 1.80), mats["alloy"], cell, bevel=0.02)
        add_box(f"{name} | Spray booth roof", (0.75, 0.0, 1.88), (2.10, 1.46, 0.14), mats["alloy"], cell, bevel=0.02)
        add_box(f"{name} | Paint table", (0.75, -0.10, 0.42), (1.35, 0.86, 0.72), mats["dark"], cell, bevel=0.02)
        add_box(f"{name} | Painted chassis", (0.75, -0.10, 0.82), (1.05, 0.60, 0.08), mats["red_glow"], cell, bevel=0.01)
    else:
        # Plasma / Laser Cutting Slat Bed + Auxiliary Fiber Laser Source
        add_box(f"{name} | Cut table", (0.65, -0.15, 0.42), (1.65, 1.15, 0.70), mats["dark"], cell, bevel=0.02)
        for i in range(8):
            add_box(f"{name} | Slat", (0.65, -0.62 + i * 0.135, 0.79), (1.55, 0.03, 0.06), mats["steel"], cell, bevel=0.004)
        add_box(f"{name} | Cut kerf plate", (0.65, -0.15, 0.84), (1.28, 0.84, 0.03), mats["steel"], cell, bevel=0.005)
        add_box(f"{name} | Cut kerf glow", (0.65, -0.15, 0.86), (0.75, 0.46, 0.02), mats["red_glow"], cell, bevel=0.004)
        add_box(f"{name} | Cut laser source", (-1.15, -0.65, 0.46), (1.05, 0.75, 0.74), mats["dark"], cell, bevel=0.02)
        add_box(f"{name} | Cut laser stripe", (-1.15, -0.65, 0.84), (0.85, 0.55, 0.02), mats["red"], cell, bevel=0.004)
    clone_rosie(rosie_src, f"{name} Arm", cell, (-0.85, 0.45, 0.08), -20, (5, 22, -24, 0, -26, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_actuator_cell(name, parent, center, rosie_src, joint_axes, mats):
    """Cell 09: Servo + Strainwave Gear + EtherCAT Drive precision assembly cell."""
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    # Rotary index assembly table with visible Servomotors, Strainwave Reducers, and EtherCAT Drives
    add_cyl(f"{name} | Rotary index table", (0.65, -0.15, 0.42), 0.92, 0.70, mats["alloy"], cell, sides=40, bevel=0.02)
    for i in range(6):
        ang = i * tau / 6
        px, py = 0.65 + 0.58 * cos(ang), -0.15 + 0.58 * sin(ang)
        if i % 3 == 0:
            # AC Servomotor housing + glowing red stator band
            add_box(f"{name} | Servo {i}", (px, py, 0.90), (0.28, 0.22, 0.22), mats["dark"], cell, bevel=0.015)
            add_box(f"{name} | Servo stator {i}", (px, py, 0.90), (0.14, 0.23, 0.23), mats["red_glow"], cell, bevel=0.005)
        elif i % 3 == 1:
            # Strainwave Gear reducer
            add_cyl(f"{name} | Strainwave {i}", (px, py, 0.88), 0.15, 0.14, mats["steel"], cell, sides=24)
            add_cyl(f"{name} | Flexspline {i}", (px, py, 0.94), 0.11, 0.08, mats["red_glow"], cell, sides=24)
        else:
            # EtherCAT Servo Drive module
            add_box(f"{name} | EtherCAT drive {i}", (px, py, 0.96), (0.16, 0.24, 0.34), mats["dark"], cell, bevel=0.01)
            add_box(f"{name} | Drive accent {i}", (px + 0.082, py, 0.96), (0.015, 0.18, 0.26), mats["red_glow"], cell, bevel=0.003)
    # Component tray rack
    add_box(f"{name} | Parts rack", (-1.15, -0.72, 0.56), (1.10, 0.62, 0.96), mats["dark"], cell, bevel=0.02)
    clone_rosie(rosie_src, f"{name} Arm", cell, (-0.95, 0.48, 0.08), -28, (8, 20, -26, 0, -24, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_vision_ai_cell(name, parent, center, rosie_src, joint_axes, mats):
    """Cell 10: Industrial Camera + Edge AI Compute Module optical calibration cell."""
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    add_box(f"{name} | Optical calibration bench", (0.60, -0.15, 0.44), (1.85, 1.10, 0.74), mats["dark"], cell, bevel=0.02)
    add_box(f"{name} | Optical breadboard", (0.60, -0.15, 0.83), (1.72, 0.98, 0.05), mats["alloy"], cell, bevel=0.01)
    # 4x Edge AI compute modules + heatsinks + 4x industrial cameras on test fixtures
    for i in range(4):
        x = -0.05 + i * 0.42
        add_box(f"{name} | AI PCB {i}", (x, -0.40, 0.88), (0.30, 0.24, 0.04), mats["pcb"], cell, bevel=0.005)
        add_box(f"{name} | AI Die {i}", (x, -0.40, 0.92), (0.14, 0.14, 0.04), mats["red_glow"], cell, bevel=0.004)
        add_box(f"{name} | Camera unit {i}", (x, 0.12, 0.95), (0.20, 0.18, 0.18), mats["dark"], cell, bevel=0.01)
        add_cyl(f"{name} | Camera optic {i}", (x, 0.0, 0.95), 0.06, 0.10, mats["red_glow"], cell, axis="Y", sides=20)
    clone_rosie(rosie_src, f"{name} Arm", cell, (-1.05, 0.40, 0.08), -18, (6, 18, -22, 0, -22, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_cmm_metrology_hub(name, parent, center, rosie_src, joint_axes, mats):
    """Cell 11: Shared Precision Metrology & CMM Inspection Hub (heart of the ecosystem!)."""
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    # Massive precision black granite CMM surface plate
    add_box(f"{name} | Granite CMM bed", (0.15, -0.05, 0.46), (2.15, 1.55, 0.76), mats["granite"], cell, bevel=0.025)
    add_box(f"{name} | CMM datum trim", (0.15, -0.05, 0.85), (2.18, 1.58, 0.04), mats["red_glow"], cell, bevel=0.005)
    # Precision aluminum bridge gantry + Z-quill tactile/laser probe
    for y in (-0.72, 0.62):
        add_box(f"{name} | CMM bridge leg", (0.15, y, 1.48), (0.24, 0.16, 1.24), mats["alloy"], cell, bevel=0.015)
    add_box(f"{name} | CMM bridge beam", (0.15, -0.05, 2.08), (0.28, 1.52, 0.24), mats["alloy"], cell, bevel=0.015)
    add_box(f"{name} | CMM probe carriage", (0.15, -0.05, 1.88), (0.34, 0.34, 0.38), mats["dark"], cell, bevel=0.012)
    add_cyl(f"{name} | CMM Z quill", (0.15, -0.05, 1.38), 0.055, 0.88, mats["steel"], cell, sides=20)
    add_cyl(f"{name} | CMM ruby laser probe", (0.15, -0.05, 0.92), 0.042, 0.10, mats["red_glow"], cell, sides=20)
    # 2x Rosie 1400 transfer arms loading/unloading measured parts
    clone_rosie(rosie_src, f"{name} Arm-L", cell, (-1.55, -0.20, 0.08), 5, (10, 20, -24, 0, -26, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    clone_rosie(rosie_src, f"{name} Arm-R", cell, (1.65, 0.20, 0.08), 185, (-10, 20, -24, 0, -26, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_power_bay_cell(name, parent, center, rosie_src, joint_axes, mats):
    """Cell 12: Large Battery Pack Assembly + 2x Industrial Gas Turbine Generators."""
    cell = build_cell_pad(name, parent, center, (4.3, 3.2), mats)
    # 6x Large Battery Packs stacked on heavy-duty charge/test racks
    for col in range(3):
        for tier in range(2):
            bx = -1.25 + col * 0.72
            bz = 0.35 + tier * 0.56
            add_box(f"{name} | Battery pack {col}_{tier}", (bx, -0.72, bz), (0.58, 0.84, 0.36), mats["dark"], cell, bevel=0.02)
            add_box(f"{name} | Pack red busbar {col}_{tier}", (bx - 0.18, -0.72, bz + 0.19), (0.06, 0.72, 0.025), mats["red_glow"], cell, bevel=0.003)
    # 2x Industrial Micro-Turbine Gas Generators powering the micro-grid
    for idx, gy in enumerate((-0.45, 0.65)):
        add_box(f"{name} | Gen skid {idx}", (1.15, gy, 0.18), (1.35, 0.68, 0.14), mats["dark"], cell, bevel=0.015)
        add_cyl(f"{name} | Gas turbine casing {idx}", (1.15, gy, 0.58), 0.30, 1.15, mats["dark"], cell, axis="X", sides=28)
        add_cyl(f"{name} | Turbine hot ring {idx}", (1.32, gy, 0.58), 0.32, 0.14, mats["red_glow"], cell, axis="X", sides=28)
        add_cyl(f"{name} | Exhaust nozzle {idx}", (1.82, gy, 0.58), 0.18, 0.24, mats["copper"], cell, axis="X", sides=24)
    # 2x Rosie 1400 battery-handling arms
    clone_rosie(rosie_src, f"{name} Arm-A", cell, (-1.10, 0.65, 0.08), -75, (12, 18, -22, 0, -25, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    clone_rosie(rosie_src, f"{name} Arm-B", cell, (0.05, 0.65, 0.08), -95, (-8, 22, -26, 0, -22, 0), mats["red"], mats["alloy"], mats["dark"], joint_axes)
    return cell


def build_factory(output_blend, out_dir, render_mode="both"):
    scene = bpy.context.scene
    # Grab Rosie 1400 source objects before clearing
    arm_col = bpy.data.collections["01 | AMR CAD and joint hierarchy"]
    rosie_src = list(arm_col.objects)
    # Remove studio/guides from rosie.blend
    for cname in ("02 | Camera and lighting", "03 | Illustrative joint and floor marks"):
        c = bpy.data.collections.get(cname)
        if c:
            for o in list(c.objects):
                bpy.data.objects.remove(o, do_unlink=True)
            bpy.data.collections.remove(c)

    joint_axes = ((0, 0, 1), (0, 1, 0), (0, 1, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1))

    mats = {
        "deck": make_mat("Factory Cell Deck", "c5ccd3", metallic=0.22, roughness=0.48),
        "floor": make_mat("Factory Floor Slab", "d7dce1", metallic=0.05, roughness=0.62),
        "dark": make_mat("Graphite Machine Chassis", "262c34", metallic=0.48, roughness=0.38),
        "granite": make_mat("CMM Metrology Granite", "1b1f24", metallic=0.18, roughness=0.20),
        "alloy": make_mat("Machined Aluminum", "aeb7c0", metallic=0.72, roughness=0.28),
        "steel": make_mat("Cold-Rolled Steel", "cad2da", metallic=0.80, roughness=0.24),
        "copper": make_mat("Copper Busbar & Exhaust", "be7744", metallic=0.80, roughness=0.28),
        "pcb": make_mat("Dark Teal PCB", "1e4a47", metallic=0.18, roughness=0.35),
        "red": make_mat("Engineering Crimson | #d92d20", "d92d20", metallic=0.24, roughness=0.30),
        "red_glow": make_mat("Defect & Metrology Red Glow", "e12d20", metallic=0.15, roughness=0.26, emit=1.1, emit_hex="ff3b30"),
        "amber": make_mat("Laser Beam Glow", "ff9838", metallic=0.0, roughness=0.2, emit=3.5, emit_hex="ff7b29"),
        "paper": make_mat("Studio Paper | #ebebeb", "ebebeb", metallic=0.0, roughness=0.75),
    }

    factory = make_empty("US Robotics Ecosystem Factory")

    # Factory floor slab + central closed-loop metrology & AGV spine
    add_box("Factory concrete slab", (0, 0, -0.06), (22.5, 14.5, 0.12), mats["floor"], factory, bevel=0.05)
    # Glowing red closed-loop metrology data/tooling bus linking all 12 cells to Cell 11 CMM Hub!
    add_box("Metrology bus main spine", (0.0, -2.05, 0.015), (18.8, 0.12, 0.025), mats["red_glow"], factory, bevel=0.005)
    add_box("Metrology bus north spine", (0.0, 2.05, 0.015), (18.8, 0.12, 0.025), mats["red_glow"], factory, bevel=0.005)
    for cx in (-7.65, -2.55, 2.55, 7.65):
        add_box(f"Metrology tap {cx}", (cx, 0.0, 0.015), (0.10, 10.6, 0.025), mats["red_glow"], factory, bevel=0.005)

    # 4 x 3 grid of 12 distinct robotic cells
    xs = (-7.65, -2.55, 2.55, 7.65)
    ys = (4.15, 0.0, -4.15)  # Back row, Mid row, Front row

    anchors = {}

    # Row 1 (Back: Heavy Welding & Fiber Laser)
    c01 = build_h_frame_cell("Cell 01 | H-Frame Weld A", factory, (xs[0], ys[0]), rosie_src, joint_axes, mats)
    c02 = build_h_frame_cell("Cell 02 | H-Frame Weld B", factory, (xs[1], ys[0]), rosie_src, joint_axes, mats)
    c03 = build_h_frame_cell("Cell 03 | H-Frame Weld C", factory, (xs[2], ys[0]), rosie_src, joint_axes, mats)
    c04 = build_laser_cell("Cell 04 | Fiber Laser Weld", factory, (xs[3], ys[0]), rosie_src, joint_axes, mats)

    # Row 2 (Middle: CNC Links, Paint, Cut)
    c05 = build_cnc_cell("Cell 05 | CNC Links A", factory, (xs[0], ys[1]), rosie_src, joint_axes, mats)
    c06 = build_cnc_cell("Cell 06 | CNC Links B", factory, (xs[1], ys[1]), rosie_src, joint_axes, mats)
    c07 = build_paint_or_cut_cell("Cell 07 | Robotic Paint", factory, (xs[2], ys[1]), "paint", rosie_src, joint_axes, mats)
    c08 = build_paint_or_cut_cell("Cell 08 | Robotic Cut", factory, (xs[3], ys[1]), "cut", rosie_src, joint_axes, mats)

    # Row 3 (Front: Actuators, Vision/AI, Shared CMM Hub, Power/Battery/GasGen)
    c09 = build_actuator_cell("Cell 09 | Actuator Assy", factory, (xs[0], ys[2]), rosie_src, joint_axes, mats)
    c10 = build_vision_ai_cell("Cell 10 | Vision & AI", factory, (xs[1], ys[2]), rosie_src, joint_axes, mats)
    c11 = build_cmm_metrology_hub("Cell 11 | Shared CMM Hub", factory, (xs[2], ys[2]), rosie_src, joint_axes, mats)
    c12 = build_power_bay_cell("Cell 12 | Power & Battery", factory, (xs[3], ys[2]), rosie_src, joint_axes, mats)

    # Remove original template Rosie arm now that all 18 factory arms are placed
    for o in rosie_src:
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.data.collections.remove(arm_col)

    # Key 3D world anchor points for crisp engineering callouts in the factory view
    callout_world_pts = {
        "h_frame": Vector((xs[1], ys[0], 0.95)),
        "fiber_laser": Vector((xs[3] + 0.3, ys[0], 1.15)),
        "cnc_links": Vector((xs[0] + 0.5, ys[1], 1.15)),
        "paint_cut": Vector((xs[2] + 0.5, ys[1], 1.25)),
        "actuators": Vector((xs[0] + 0.65, ys[2], 1.05)),
        "vision_ai": Vector((xs[1] + 0.55, ys[2], 1.15)),
        "cmm_hub": Vector((xs[2] + 0.15, ys[2], 1.85)),
        "power_bay": Vector((xs[3] + 0.65, ys[2], 0.95)),
    }

    # Studio shadow catcher + lighting + #ebebeb paper compositor
    ground_mesh = bpy.data.meshes.new("Studio ground")
    ground_mesh.from_pydata([(-200, -200, -0.13), (200, -200, -0.13), (200, 200, -0.13), (-200, 200, -0.13)], [], [(0, 1, 2, 3)])
    ground = bpy.data.objects.new("Studio ground", ground_mesh)
    bpy.context.collection.objects.link(ground)
    ground.is_shadow_catcher = True
    ground.data.materials.append(mats["paper"])

    scene.world = bpy.data.worlds.new("Factory Studio")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.82, 0.86, 0.92, 1.0)
    bg.inputs[1].default_value = 0.42

    for name, loc, energy, size in (
        ("Key", (-16, -24, 24), 26000, 18),
        ("Fill", (24, -14, 16), 14000, 16),
        ("Rim", (4, 24, 20), 21000, 16),
    ):
        ldata = bpy.data.lights.new(name, "AREA")
        ldata.energy, ldata.shape, ldata.size = energy, "DISK", size
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        aim(lobj, (0.0, 0.0, 0.6))

    # Crisp orthographic isometric hero camera (gently orbits in animation)
    cam_data = bpy.data.cameras.new("Factory Camera")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 26.8
    cam = bpy.data.objects.new("Factory Camera", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    for f in range(1, FRAMES + 2, 6):
        ang = tau * (f - 1) / FRAMES
        cam.location = (18.5 + 3.2 * sin(ang), -29.5 + 1.8 * cos(ang), 21.5 + 1.2 * cos(ang))
        aim(cam, (0.2, -0.4, 0.35))
        cam.keyframe_insert("location", frame=f)
        cam.keyframe_insert("rotation_euler", frame=f)

    # Render & paper studio compositor
    scene.render.engine = "CYCLES"
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.use_persistent_data = True
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 1, FRAMES
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"

    tree = bpy.data.node_groups.new("Studio Paper", "CompositorNodeTree")
    scene.compositing_node_group = tree
    tree.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    rl = tree.nodes.new("CompositorNodeRLayers")
    ao = tree.nodes.new("CompositorNodeAlphaOver")
    ao.inputs["Background"].default_value = linear("ebebeb")
    out = tree.nodes.new("NodeGroupOutput")
    tree.links.new(rl.outputs["Image"], ao.inputs["Foreground"])
    tree.links.new(ao.outputs["Image"], out.inputs["Image"])

    # Enable OPTIX / CUDA GPU
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for backend in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == backend]
            if gpus:
                for d in prefs.devices:
                    d.use = d.type == backend
                scene.cycles.device = "GPU"
                if backend == "OPTIX":
                    scene.cycles.denoiser = "OPTIX"
                break
        except Exception:
            continue

    scene.frame_set(1)
    output_blend.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output_blend.resolve()), compress=True)
    print(f"SAVED {output_blend}", flush=True)

    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. Render ultra-crisp 2560x1440 (16:9) hero still at frame 1
    scene.frame_set(1)
    scene.render.resolution_x, scene.render.resolution_y = 2560, 1440
    scene.cycles.samples = 48
    hero_raw = out_dir / "factory-hero-raw.png"
    scene.render.filepath = str(hero_raw)
    bpy.ops.render.render(write_still=True)

    # Project anchor coordinates for frame 1 hero
    hero_uvs = {}
    for k, pt in callout_world_pts.items():
        ndc = world_to_camera_view(scene, cam, pt)
        hero_uvs[k] = [round(float(ndc.x), 5), round(float(ndc.y), 5)]

    meta = {
        "hero_res": [2560, 1440],
        "hero_uvs": hero_uvs,
        "frames": [],
    }

    if render_mode == "both":
        # 2. Render 144-frame 1280x720 smooth orbiting factory animation
        raw_dir = out_dir / "raw"
        raw_dir.mkdir(parents=True, exist_ok=True)
        scene.render.resolution_x, scene.render.resolution_y = 1280, 720
        scene.cycles.samples = 16
        for f in range(1, FRAMES + 1):
            scene.frame_set(f)
            uvs = {}
            for k, pt in callout_world_pts.items():
                ndc = world_to_camera_view(scene, cam, pt)
                uvs[k] = [round(float(ndc.x), 5), round(float(ndc.y), 5)]
            png = raw_dir / f"frame_{f:04d}.png"
            scene.render.filepath = str(png)
            bpy.ops.render.render(write_still=True)
            meta["frames"].append({"frame": f, "file": png.name, "uvs": uvs})
            if f % 24 == 0:
                print(f"[factory] Rendered {f}/{FRAMES}", flush=True)

    (out_dir / "factory_telemetry.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print("FACTORY RENDER COMPLETE", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--output-blend", type=Path, required=True)
    ap.add_argument("--outdir", type=Path, required=True)
    ap.add_argument("--hero-only", action="store_true")
    args = ap.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    build_factory(args.output_blend, args.outdir, render_mode="hero" if args.hero_only else "both")
