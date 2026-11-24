"""Generate Scene #6: CNC-Machined Robot Arm Link (cnc-links.blend) in Blender 5.2+.

Procedural 5-axis 7075-T6 billet robot arm link with weight-reduction pockets,
crossed-roller bearing assembly, strainwave mounting flange, dowel pins,
internal cable harness, service cover plate, and red-highlightable J3 bore defect.
"""

import argparse
import math
import sys
from math import cos, pi, sin, tau
from pathlib import Path

import bpy
from mathutils import Vector

END = 217


def linear(hex_code):
    rgb = [int(hex_code[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb) + (1.0,)


def make_mat(name, hex_code, metallic=0.0, roughness=0.36):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = linear(hex_code)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = mat.diffuse_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    return mat


def make_empty(name, parent=None, loc=(0, 0, 0)):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.parent = parent
    obj.location = loc
    obj.empty_display_size = 0.15
    return obj


def finish(obj, name, mat, parent=None, bevel=0.0):
    obj.name = name
    obj.parent = parent
    obj.data.materials.append(mat)
    if bevel > 0:
        mod = obj.modifiers.new("Machined edges", "BEVEL")
        mod.width = bevel
        mod.segments = 3
        obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")
    return obj


def add_box(name, loc, dims, mat, parent=None, bevel=0.018, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.object
    for v in obj.data.vertices:
        v.co.x *= dims[0]
        v.co.y *= dims[1]
        v.co.z *= dims[2]
    return finish(obj, name, mat, parent, bevel)


def add_cyl(name, loc, radius, depth, mat, parent=None, axis="Z", sides=48, bevel=0.012):
    rot = (0, pi / 2, 0) if axis == "X" else (pi / 2, 0, 0) if axis == "Y" else (0, 0, 0)
    bpy.ops.mesh.primitive_cylinder_add(vertices=sides, radius=radius, depth=depth, location=loc, rotation=rot)
    obj = bpy.context.object
    for poly in obj.data.polygons:
        poly.use_smooth = len(poly.vertices) == 4
    return finish(obj, name, mat, parent, min(bevel, depth * 0.22))


def add_ring(name, loc, outer_r, inner_r, depth, mat, parent=None, axis="Y", sides=64):
    """Lathed hollow precision bore/bearing ring along Y or Z."""
    b = min(0.015, depth * 0.18, (outer_r - inner_r) * 0.28)
    h = depth * 0.5
    profile = [
        (-h, inner_r + b),
        (-h, outer_r - b),
        (-h + b, outer_r),
        (h - b, outer_r),
        (h, outer_r - b),
        (h, inner_r + b),
        (h - b, inner_r),
        (-h + b, inner_r),
    ]
    verts = []
    for a, r in profile:
        for i in range(sides):
            ang = i * tau / sides
            c, s = r * cos(ang), r * sin(ang)
            if axis == "Y":
                verts.append((c, a, s))
            elif axis == "X":
                verts.append((a, c, s))
            else:
                verts.append((c, s, a))
    faces = []
    n_p = len(profile)
    for row in range(n_p):
        r0 = row * sides
        r1 = ((row + 1) % n_p) * sides
        for i in range(sides):
            j = (i + 1) % sides
            faces.append((r0 + i, r0 + j, r1 + j, r1 + i))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = loc
    return finish(obj, name, mat, parent, bevel=0.0)


def add_tube(name, points, radius, mat, parent=None):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 3
    curve.use_fill_caps = True
    sp = curve.splines.new("POLY")
    sp.points.add(len(points) - 1)
    for pt, xyz in zip(sp.points, points):
        pt.co = (*xyz, 1.0)
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    return finish(obj, name, mat, parent)


def animate_explode(obj, delta, start=24, opened=64, close=164, seated=200):
    base = obj.location.copy()
    away = base + Vector(delta)
    for f, v in ((1, base), (start, base), (opened, away), (close, away), (seated, base), (END, base)):
        obj.location = v
        obj.keyframe_insert(data_path="location", frame=f)


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def build(output_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = "CNC Robot Arm Link | 5-Axis Billet Assembly"

    # Materials matching buildrobots.us studio palette
    billet = make_mat("7075-T6 Machined Billet", "adb6bf", metallic=0.80, roughness=0.26)
    anodized = make_mat("Hard Anodized Charcoal", "2b323b", metallic=0.58, roughness=0.34)
    steel = make_mat("Hardened Bearing Steel", "c4cdd5", metallic=0.88, roughness=0.20)
    dark_steel = make_mat("Black Oxide Fasteners", "1e2329", metallic=0.72, roughness=0.36)
    copper = make_mat("Shielded Harness Copper", "b9794c", metallic=0.78, roughness=0.30)
    jacket = make_mat("Braided Conduit Jacket", "1c2026", metallic=0.05, roughness=0.62)
    red_accent = make_mat("Engineering Red Accent | #d92d20", "d92d20", metallic=0.25, roughness=0.32)
    defect_bore_mat = make_mat("Machined Bore Liner", "8c96a0", metallic=0.84, roughness=0.24)
    paper = make_mat("Studio Paper | #ebebeb", "ebebeb", metallic=0.0, roughness=0.75)

    root = make_empty("CNC Link Assembly")

    # 01 | Main 5-Axis CNC Machined Link Body (anchored)
    body = make_empty("01 | CNC Billet Link Body", root)
    # Upper & lower machined structural flanges forming a hollow pocketed I-box beam
    add_box("Upper structural rail", (0.0, 0.0, 0.44), (3.60, 0.92, 0.14), billet, body, bevel=0.028)
    add_box("Lower structural rail", (0.0, 0.0, -0.44), (3.60, 0.92, 0.14), billet, body, bevel=0.028)
    add_box("Rear web wall", (0.0, 0.39, 0.0), (3.56, 0.14, 0.84), billet, body, bevel=0.022)
    # Diagonal CNC truss ribs forming weight-reduction pockets
    for x in (-1.20, -0.40, 0.40, 1.20):
        add_box("CNC stiffening rib", (x, 0.08, 0.0), (0.14, 0.62, 0.78), billet, body, bevel=0.018)
    for x, ang in ((-0.80, 0.62), (0.0, -0.62), (0.80, 0.62)):
        add_box("Diagonal truss web", (x, 0.24, 0.0), (0.11, 0.24, 0.92), billet, body, bevel=0.012, rot=(0, ang, 0))
    # Rear shoulder boss (J2 end, -X)
    add_ring("J2 shoulder boss", (-2.15, 0.0, 0.0), 0.78, 0.50, 1.10, billet, body, axis="Y")
    add_box("J2 boss blend", (-1.70, 0.0, 0.0), (0.55, 0.92, 0.94), billet, body, bevel=0.03)
    # Front elbow boss (J3 end, +X)
    add_ring("J3 elbow boss outer", (2.15, 0.0, 0.0), 0.76, 0.52, 1.06, billet, body, axis="Y")
    add_box("J3 boss blend", (1.70, 0.0, 0.0), (0.55, 0.92, 0.94), billet, body, bevel=0.03)
    # Precision machined J3 bearing bore sleeve (TARGET DEFECTIVE FEATURE!)
    add_ring("Defect bearing bore sleeve", (2.15, 0.0, 0.0), 0.525, 0.445, 1.09, defect_bore_mat, body, axis="Y")
    add_ring("Upper bore datum ring", (2.15, -0.55, 0.0), 0.58, 0.445, 0.045, red_accent, body, axis="Y")

    # 02 | Removable CNC Service Cover Plate + Captive Fasteners (expands forward -Y & +Z)
    cover = make_empty("02 | CNC Service Cover Plate", root)
    add_box("Billet service cover", (0.0, -0.49, 0.0), (3.44, 0.10, 0.86), anodized, cover, bevel=0.025)
    add_box("Cover machined recess", (0.0, -0.545, 0.0), (3.08, 0.02, 0.58), billet, cover, bevel=0.008)
    add_box("Red datum index stripe", (-1.36, -0.555, 0.0), (0.09, 0.018, 0.56), red_accent, cover, bevel=0.004)
    animate_explode(cover, (0.0, -1.55, 0.32))

    fasteners = make_empty("02B | Cover Fastener Array", root)
    for x in (-1.52, -0.76, 0.0, 0.76, 1.52):
        for z in (-0.34, 0.34):
            add_cyl("M6 socket cap screw", (x, -0.57, z), 0.042, 0.09, dark_steel, fasteners, axis="Y", sides=24)
    animate_explode(fasteners, (0.0, -2.18, 0.42))

    # 03 | Internal Shielded Cable Conduit (expands +Z out of CNC channel)
    harness = make_empty("03 | Internal Servo Harness", root)
    pts_a = [(-2.05, -0.08, 0.14), (-1.40, -0.10, 0.16), (0.0, -0.10, 0.16), (1.40, -0.10, 0.16), (2.05, -0.08, 0.14)]
    pts_b = [(-2.05, -0.08, -0.14), (-1.40, -0.10, -0.16), (0.0, -0.10, -0.16), (1.40, -0.10, -0.16), (2.05, -0.08, -0.14)]
    add_tube("Power servo cable", pts_a, 0.075, jacket, harness)
    add_tube("Encoder feedback cable", pts_b, 0.058, copper, harness)
    for x in (-1.0, 0.0, 1.0):
        add_box("CNC cable saddle clamp", (x, -0.10, 0.0), (0.14, 0.18, 0.48), dark_steel, harness, bevel=0.012)
    animate_explode(harness, (0.0, -0.45, 1.18))

    # 04 | J3 Crossed-Roller Bearing + Precision Dowels (expands along -Y from J3 bore)
    bearing = make_empty("04 | J3 Crossed-Roller Bearing", root)
    add_ring("Bearing outer race", (2.15, -0.16, 0.0), 0.442, 0.345, 0.32, steel, bearing, axis="Y")
    add_ring("Bearing inner race", (2.15, -0.16, 0.0), 0.305, 0.215, 0.32, steel, bearing, axis="Y")
    for i in range(16):
        ang = i * tau / 16
        rx = 2.15 + 0.325 * cos(ang)
        rz = 0.325 * sin(ang)
        add_cyl("Crossed roller element", (rx, -0.16, rz), 0.028, 0.11, dark_steel, bearing, axis="Y", sides=16)
    animate_explode(bearing, (0.48, -1.28, 0.0))

    # 05 | J3 Harmonic Drive Output Flange + Bolt Circle (expands further -Y)
    flange_j3 = make_empty("05 | J3 Reducer Mounting Flange", root)
    add_ring("J3 output flange", (2.15, -0.62, 0.0), 0.72, 0.26, 0.16, anodized, flange_j3, axis="Y")
    add_ring("J3 pilot spigot", (2.15, -0.50, 0.0), 0.44, 0.26, 0.12, billet, flange_j3, axis="Y")
    for i in range(12):
        ang = i * tau / 12
        bx = 2.15 + 0.60 * cos(ang)
        bz = 0.60 * sin(ang)
        add_cyl("Flange bolt", (bx, -0.73, bz), 0.036, 0.11, steel, flange_j3, axis="Y", sides=18)
    for ang in (0.0, pi):
        add_cyl("Precision dowel pin", (2.15 + 0.60 * cos(ang + 0.26), -0.52, 0.60 * sin(ang + 0.26)),
                0.030, 0.22, red_accent, flange_j3, axis="Y", sides=18)
    animate_explode(flange_j3, (0.88, -2.05, 0.0))

    # 06 | J2 Shoulder Drive Coupling (expands along -X / +Y)
    flange_j2 = make_empty("06 | J2 Shoulder Flange", root)
    add_ring("J2 mounting flange", (-2.15, 0.64, 0.0), 0.74, 0.30, 0.18, anodized, flange_j2, axis="Y")
    add_ring("J2 precision bearing", (-2.15, 0.32, 0.0), 0.495, 0.31, 0.28, steel, flange_j2, axis="Y")
    for i in range(10):
        ang = i * tau / 10
        add_cyl("J2 flange bolt", (-2.15 + 0.61 * cos(ang), 0.76, 0.61 * sin(ang)),
                0.038, 0.10, dark_steel, flange_j2, axis="Y", sides=18)
    animate_explode(flange_j2, (-0.52, 1.10, 0.18))

    # Studio shadow catcher + 3-point softbox lighting + #ebebeb compositor
    ground_mesh = bpy.data.meshes.new("Studio ground")
    ground_mesh.from_pydata([(-80, -80, -1.18), (80, -80, -1.18), (80, 80, -1.18), (-80, 80, -1.18)], [], [(0, 1, 2, 3)])
    ground = bpy.data.objects.new("Studio ground", ground_mesh)
    bpy.context.collection.objects.link(ground)
    ground.is_shadow_catcher = True
    ground.data.materials.append(paper)

    scene.world = bpy.data.worlds.new("Neutral studio")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.78, 0.82, 0.88, 1.0)
    bg.inputs[1].default_value = 0.36

    for name, loc, energy, size in (
        ("Key", (-4.5, -7.5, 8.0), 2200, 6.5),
        ("Fill", (7.5, -4.0, 4.5), 1050, 5.5),
        ("Rim", (1.5, 7.5, 6.5), 1850, 5.5),
    ):
        ldata = bpy.data.lights.new(name, "AREA")
        ldata.energy, ldata.shape, ldata.size = energy, "DISK", size
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        aim(lobj, (0.2, -0.3, 0.1))

    # Orthographic camera framing full exploded assembly cleanly with open top-right for callout
    cam_data = bpy.data.cameras.new("Product camera")
    cam_data.type = "ORTHO"
    cam = bpy.data.objects.new("Product camera", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    for f, loc, target, ortho in (
        (1, (4.8, -9.2, 5.0), (0.05, -0.15, 0.12), 7.6),
        (24, (4.8, -9.2, 5.0), (0.05, -0.15, 0.12), 7.6),
        (64, (5.8, -8.8, 5.4), (0.45, -0.55, 0.30), 9.4),
        (114, (6.2, -8.4, 5.2), (0.50, -0.58, 0.30), 9.4),
        (164, (5.8, -8.8, 5.4), (0.45, -0.55, 0.30), 9.4),
        (200, (4.8, -9.2, 5.0), (0.05, -0.15, 0.12), 7.6),
        (END, (4.8, -9.2, 5.0), (0.05, -0.15, 0.12), 7.6),
    ):
        cam.location = loc
        aim(cam, target)
        cam_data.ortho_scale = ortho
        cam.keyframe_insert("location", frame=f)
        cam.keyframe_insert("rotation_euler", frame=f)
        cam_data.keyframe_insert("ortho_scale", frame=f)

    # Render & paper studio compositor
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 20
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 5
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.render.resolution_x, scene.render.resolution_y = 1280, 1024
    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 1, 216

    tree = bpy.data.node_groups.new("Studio Paper", "CompositorNodeTree")
    scene.compositing_node_group = tree
    tree.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    rl = tree.nodes.new("CompositorNodeRLayers")
    ao = tree.nodes.new("CompositorNodeAlphaOver")
    ao.inputs["Background"].default_value = linear("ebebeb")
    out = tree.nodes.new("NodeGroupOutput")
    tree.links.new(rl.outputs["Image"], ao.inputs["Foreground"])
    tree.links.new(ao.outputs["Image"], out.inputs["Image"])

    scene.frame_set(1)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output_path.resolve()), compress=True)
    print(f"SAVED {output_path}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", type=Path, required=True)
    args = ap.parse_args(sys.argv[sys.argv.index("--") + 1 :])
    build(args.output)
