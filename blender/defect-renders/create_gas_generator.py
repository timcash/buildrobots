"""Generate Scene #9: Industrial Micro-Turbine Gas Generator (gas-generator.blend) in Blender 5.2+.

Procedural industrial gas turbine generator set: split acoustic shroud, intake plenum,
axial/centrifugal compressor wheel, annular combustor liner + fuel manifold,
HP Inconel turbine rotor (with red-highlightable blade tip-clearance defect),
synchronous alternator stator/windings, and exhaust diffuser.
"""

import argparse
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


def add_box(name, loc, dims, mat, parent=None, bevel=0.015, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.object
    for v in obj.data.vertices:
        v.co.x *= dims[0]
        v.co.y *= dims[1]
        v.co.z *= dims[2]
    return finish(obj, name, mat, parent, bevel)


def add_cyl(name, loc, r1, depth, mat, parent=None, r2=None, axis="X", sides=48, bevel=0.012):
    rot = (0, pi / 2, 0) if axis == "X" else (pi / 2, 0, 0) if axis == "Y" else (0, 0, 0)
    bpy.ops.mesh.primitive_cone_add(
        vertices=sides, radius1=r1, radius2=r1 if r2 is None else r2, depth=depth, location=loc, rotation=rot
    )
    obj = bpy.context.object
    for p in obj.data.polygons:
        p.use_smooth = len(p.vertices) == 4
    return finish(obj, name, mat, parent, min(bevel, depth * 0.2))


def add_lathe_x(name, profile, mat, parent=None, sides=64, arc_start=0.0, arc_end=tau):
    """Revolve (x, r) profile around X axis; supports half-shroud shells when arc < tau."""
    closed_ring = abs((arc_end - arc_start) - tau) < 1e-4
    n_ang = sides if closed_ring else sides + 1
    verts = []
    for x, r in profile:
        for i in range(n_ang):
            ang = arc_start + (arc_end - arc_start) * (i / sides)
            verts.append((x, r * cos(ang), r * sin(ang)))
    faces = []
    n_p = len(profile)
    for row in range(n_p):
        r0 = row * n_ang
        r1 = ((row + 1) % n_p) * n_ang
        limit = sides if closed_ring else sides
        for i in range(limit):
            j = (i + 1) % n_ang if closed_ring else i + 1
            faces.append((r0 + i, r0 + j, r1 + j, r1 + i))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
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
    scene.name = "Industrial Gas Generator | Micro-Turbine Core"

    housing_dark = make_mat("Cast Ductile Iron Casing", "2c333c", metallic=0.58, roughness=0.38)
    alloy = make_mat("Machined Titanium Alloy", "aab4be", metallic=0.80, roughness=0.26)
    inconel = make_mat("Inconel 718 Hot Section", "7d7872", metallic=0.84, roughness=0.28)
    combustor_mat = make_mat("Thermal Barrier Combustor", "5a6169", metallic=0.66, roughness=0.36)
    copper = make_mat("Alternator Copper Stator", "be7744", metallic=0.82, roughness=0.28)
    steel = make_mat("Hardened Rotor Shaft", "cdd5dc", metallic=0.90, roughness=0.18)
    red_accent = make_mat("Engineering Red Accent | #d92d20", "d92d20", metallic=0.22, roughness=0.32)
    blade_mat = make_mat("HP Turbine Blade Alloy", "8d867e", metallic=0.86, roughness=0.24)
    paper = make_mat("Studio Paper | #ebebeb", "ebebeb", metallic=0.0, roughness=0.75)

    root = make_empty("Gas Generator Assembly")

    # 01 | Base Skid + Lower Acoustic Cradle (anchored)
    skid = make_empty("01 | Base Skid & Lower Casing", root)
    add_box("Steel mounting skid", (0.0, 0.0, -1.24), (5.20, 2.10, 0.16), housing_dark, skid, bevel=0.03)
    for x in (-2.05, 0.0, 2.05):
        add_box("Cradle saddle", (x, 0.0, -0.96), (0.30, 1.56, 0.42), alloy, skid, bevel=0.02)
    # Lower half of cylindrical split casing (angle pi..2pi)
    lower_prof = [(-2.15, 0.98), (2.15, 0.98), (2.15, 1.12), (-2.15, 1.12)]
    add_lathe_x("Lower turbine casing half", lower_prof, housing_dark, skid, sides=40, arc_start=pi, arc_end=tau)
    for y in (-1.18, 1.18):
        add_box("Split-casing flange", (0.0, y, -0.05), (4.30, 0.22, 0.10), alloy, skid, bevel=0.015)

    # 02 | Upper Split Acoustic Shroud (lifts +Z)
    shroud = make_empty("02 | Upper Split Casing Shroud", root)
    add_lathe_x("Upper turbine casing half", lower_prof, housing_dark, shroud, sides=40, arc_start=0.0, arc_end=pi)
    for x in (-1.6, -0.8, 0.0, 0.8, 1.6):
        add_lathe_x(
            "External cooling rib",
            [(x - 0.05, 1.12), (x + 0.05, 1.12), (x + 0.04, 1.24), (x - 0.04, 1.24)],
            alloy,
            shroud,
            sides=40,
            arc_start=0.0,
            arc_end=pi,
        )
    add_box("Upper shroud identity band", (-0.85, 0.0, 1.245), (0.14, 0.90, 0.03), red_accent, shroud, bevel=0.005)
    for y in (-1.18, 1.18):
        add_box("Upper split flange", (0.0, y, 0.05), (4.30, 0.22, 0.10), alloy, shroud, bevel=0.015)
    animate_explode(shroud, (0.0, 0.20, 2.05))

    # 03 | Central Rotor Shaft (anchored axially, rotates smoothly!)
    shaft_grp = make_empty("03 | Central Rotor Shaft", root)
    add_cyl("Main turbine shaft", (0.0, 0.0, 0.0), 0.17, 4.90, steel, shaft_grp, axis="X", sides=48)
    for x in (-1.55, 1.45):
        add_cyl("Magnetic bearing journal", (x, 0.0, 0.0), 0.26, 0.28, alloy, shaft_grp, axis="X", sides=48)
    for f, ang in ((1, 0.0), (END, tau * 2.0)):
        shaft_grp.rotation_euler.x = ang
        shaft_grp.keyframe_insert("rotation_euler", frame=f)

    # 04 | Intake Bellmouth + Axial Compressor Stage (expands -X)
    comp = make_empty("04 | Intake & Compressor Stage", root)
    bell_prof = [(-2.65, 0.72), (-2.15, 0.82), (-2.15, 0.96), (-2.65, 1.06)]
    add_lathe_x("Intake bellmouth plenum", bell_prof, alloy, comp, sides=56)
    add_cyl("Compressor hub", (-1.18, 0.0, 0.0), 0.38, 0.56, alloy, comp, r2=0.48, axis="X", sides=48)
    for i in range(18):
        ang = i * tau / 18
        by, bz = 0.62 * cos(ang), 0.62 * sin(ang)
        add_box(
            "Compressor airfoil blade",
            (-1.18, by, bz),
            (0.42, 0.42, 0.048),
            steel,
            comp,
            bevel=0.008,
            rot=(ang + 0.42, 0.28, 0.0),
        )
    animate_explode(comp, (-1.65, 0.0, 0.0))

    # 05 | Annular Combustor Liner + Fuel Injector Ring (lifts +Z & slightly -X)
    comb = make_empty("05 | Annular Combustor", root)
    comb_prof = [(-0.55, 0.48), (0.28, 0.48), (0.28, 0.86), (-0.55, 0.86)]
    add_lathe_x("Annular combustor liner", comb_prof, combustor_mat, comb, sides=56)
    for i in range(12):
        ang = i * tau / 12
        add_cyl(
            "Fuel injector nozzle",
            (-0.58, 0.67 * cos(ang), 0.67 * sin(ang)),
            0.055,
            0.18,
            copper,
            comb,
            axis="X",
            sides=20,
        )
    animate_explode(comb, (-0.35, -0.55, 0.95))

    # 06 | HP Turbine Rotor Wheel (expands slightly +X & clear view — TARGET DEFECT!)
    turb = make_empty("06 | HP Turbine Rotor", root)
    add_cyl("HP turbine rotor hub", (0.72, 0.0, 0.0), 0.48, 0.36, inconel, turb, r2=0.45, axis="X", sides=56)
    add_lathe_x(
        "Turbine shroud seal ring",
        [(0.52, 0.89), (0.92, 0.89), (0.92, 0.96), (0.52, 0.96)],
        alloy,
        turb,
        sides=56,
    )
    for i in range(20):
        ang = i * tau / 20
        by, bz = 0.68 * cos(ang), 0.68 * sin(ang)
        # Put the defective turbine blade prominently at top-front (~60 deg) for clear camera sightline
        is_defect = i in (2, 3, 4)
        bname = "Defect turbine blade" if is_defect else "HP turbine blade"
        add_box(
            bname,
            (0.72, by, bz),
            (0.26, 0.40, 0.052),
            blade_mat,
            turb,
            bevel=0.008,
            rot=(ang - 0.38, -0.25, 0.0),
        )
    animate_explode(turb, (0.55, -0.35, 0.32))

    # 07 | Synchronous Alternator Stator + Exhaust Cone (expands +X)
    gen = make_empty("07 | Alternator & Exhaust", root)
    gen_prof = [(1.35, 0.56), (2.25, 0.56), (2.25, 0.92), (1.35, 0.92)]
    add_lathe_x("Alternator laminated stator", gen_prof, housing_dark, gen, sides=56)
    for i in range(16):
        ang = i * tau / 16
        add_box(
            "Stator copper winding",
            (1.80, 0.66 * cos(ang), 0.66 * sin(ang)),
            (0.96, 0.14, 0.11),
            copper,
            gen,
            bevel=0.012,
            rot=(ang, 0.0, 0.0),
        )
    exh_prof = [(2.28, 0.50), (2.92, 0.36), (2.92, 0.44), (2.28, 0.72)]
    add_lathe_x("Exhaust diffuser nozzle", exh_prof, inconel, gen, sides=56)
    animate_explode(gen, (1.65, 0.0, 0.0))

    # Studio shadow catcher + 3-point lighting + paper compositor
    ground_mesh = bpy.data.meshes.new("Studio ground")
    ground_mesh.from_pydata([(-80, -80, -1.33), (80, -80, -1.33), (80, 80, -1.33), (-80, 80, -1.33)], [], [(0, 1, 2, 3)])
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
        ("Key", (-4.5, -8.5, 9.0), 2500, 7.0),
        ("Fill", (8.0, -4.5, 5.0), 1200, 6.0),
        ("Rim", (1.0, 8.0, 7.0), 2100, 6.0),
    ):
        ldata = bpy.data.lights.new(name, "AREA")
        ldata.energy, ldata.shape, ldata.size = energy, "DISK", size
        lobj = bpy.data.objects.new(name, ldata)
        bpy.context.collection.objects.link(lobj)
        lobj.location = loc
        aim(lobj, (0.0, 0.0, 0.2))

    cam_data = bpy.data.cameras.new("Product camera")
    cam_data.type = "ORTHO"
    cam = bpy.data.objects.new("Product camera", cam_data)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    for f, loc, target, ortho in (
        (1, (5.8, -11.2, 5.6), (0.0, 0.0, 0.15), 8.2),
        (24, (5.8, -11.2, 5.6), (0.0, 0.0, 0.15), 8.2),
        (64, (6.5, -10.8, 6.2), (0.15, -0.10, 0.65), 11.4),
        (114, (7.0, -10.3, 6.0), (0.20, -0.10, 0.68), 11.4),
        (164, (6.5, -10.8, 6.2), (0.15, -0.10, 0.65), 11.4),
        (200, (5.8, -11.2, 5.6), (0.0, 0.0, 0.15), 8.2),
        (END, (5.8, -11.2, 5.6), (0.0, 0.0, 0.15), 8.2),
    ):
        cam.location = loc
        aim(cam, target)
        cam_data.ortho_scale = ortho
        cam.keyframe_insert("location", frame=f)
        cam.keyframe_insert("rotation_euler", frame=f)
        cam_data.keyframe_insert("ortho_scale", frame=f)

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
