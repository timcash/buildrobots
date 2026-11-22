"""Build the editable edge AI module scene in Blender 5.1."""

import argparse
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def color(hex_code):
    def linear(channel):
        return channel / 12.92 if channel < 0.04045 else ((channel + 0.055) / 1.055) ** 2.4

    return tuple(linear(int(hex_code[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1,)


def metal(name, hex_code, metallic=0, roughness=.42, emission=0):
    material = bpy.data.materials.new(name)
    material.diffuse_color = color(hex_code)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = material.diffuse_color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Emission Color"].default_value = material.diffuse_color
    shader.inputs["Emission Strength"].default_value = emission
    return material


def flat(name, hex_code):
    material = bpy.data.materials.new(name)
    material.diffuse_color = color(hex_code)
    material.use_nodes = True
    tree = material.node_tree
    shader = tree.nodes.new("ShaderNodeEmission")
    shader.inputs["Color"].default_value = material.diffuse_color
    tree.links.new(shader.outputs[0], tree.nodes.get("Material Output").inputs["Surface"])
    return material


def pulse(material, peak, *windows):
    shader = material.node_tree.nodes.get("Principled BSDF")
    strength = shader.inputs["Emission Strength"]
    keys = {1: 0, 193: 0}
    for start, end in windows:
        keys.update({start: 0, start + 4: peak, end - 5: peak, end: 0})
    for frame, value in sorted(keys.items()):
        strength.default_value = value
        strength.keyframe_insert(data_path="default_value", frame=frame)


def collection(name):
    group = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(group)
    return group


def place(obj, group, parent=None):
    for current in tuple(obj.users_collection):
        current.objects.unlink(obj)
    group.objects.link(obj)
    obj.parent = parent
    return obj


def control(name, group, closed, opened, start, end):
    obj = bpy.data.objects.new(name, None)
    group.objects.link(obj)
    for frame, location in ((1, closed), (start, closed), (58, opened),
                            (150, opened), (end, closed), (193, closed)):
        obj.location = location
        obj.keyframe_insert(data_path="location", frame=frame)
    return obj


def box(name, loc, size, mat, group, parent=None, bevel=.035):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    if bevel:
        modifier = obj.modifiers.new("Rounded edges", "BEVEL")
        modifier.width = bevel
        modifier.segments = 3
        modifier = obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")
        modifier.keep_sharp = True
    return place(obj, group, parent)


def line(name, points, width, mat, group, parent=None):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.bevel_depth = width
    data.bevel_resolution = 2
    spline = data.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for point, coords in zip(spline.points, points):
        point.co = (*coords, 1)
    data.materials.append(mat)
    obj = bpy.data.objects.new(name, data)
    group.objects.link(obj)
    obj.parent = parent
    return obj


def dots(name, coords, radius, mat, group, parent=None):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, radius=radius)
    prototype = bpy.context.object
    base_vertices = [v.co.copy() for v in prototype.data.vertices]
    base_faces = [tuple(p.vertices) for p in prototype.data.polygons]
    bpy.data.objects.remove(prototype, do_unlink=True)
    vertices = []
    faces = []
    for coords_item in coords:
        offset = len(vertices)
        vertices.extend(v + Vector(coords_item) for v in base_vertices)
        faces.extend(tuple(offset + i for i in face) for face in base_faces)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    for face in mesh.polygons:
        face.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    group.objects.link(obj)
    obj.parent = parent
    return obj


def label(body, loc, size, mat, font, group, parent=None):
    data = bpy.data.curves.new(body, "FONT")
    data.body = body
    data.size = size
    data.font = font
    data.materials.append(mat)
    obj = bpy.data.objects.new(body, data)
    group.objects.link(obj)
    obj.parent = parent
    obj.location = loc
    return obj


def reveal(obj, start, end):
    for frame, visible in {1: False, start: True, end: False}.items():
        obj.hide_render = not visible
        obj.hide_viewport = not visible
        obj.keyframe_insert(data_path="hide_render", frame=frame)
        obj.keyframe_insert(data_path="hide_viewport", frame=frame)


def packet(name, path, times, radius, mat, group, parent=None):
    obj = dots(name, [(0, 0, 0)], radius, mat, group, parent)
    for frame, location in zip(times, path):
        obj.location = location
        obj.keyframe_insert(data_path="location", frame=frame)
    for fcurve in obj.animation_data.action.layers[0].strips[0].channelbag(
            obj.animation_data.action_slot).fcurves:
        for key in fcurve.keyframe_points:
            key.interpolation = "LINEAR"
    reveal(obj, times[0], times[-1] + 1)


def build(font_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = "AI chips | Edge compute module"
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 12
    scene.cycles.use_denoising = True
    scene.render.use_persistent_data = True
    scene.render.resolution_x = 1200
    scene.render.resolution_y = 1000
    scene.render.resolution_percentage = 100
    scene.render.fps = 24
    scene.frame_start = 1
    scene.frame_end = 192
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = "//ai-chips-frames/"
    scene.view_settings.view_transform = "Standard"
    scene.world = bpy.data.worlds.new("Neutral studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get("Background").inputs[0].default_value = (.48, .52, .60, 1)
    scene.world.node_tree.nodes.get("Background").inputs[1].default_value = .38

    font = bpy.data.fonts.load(str(font_path))
    font.pack()
    board_group = collection("01  Carrier board and I/O")
    package_group = collection("02  BGA and package substrate")
    silicon_group = collection("03  Accelerator die and memory")
    cooling_group = collection("04  Thermal stack")
    signal_group = collection("05  Data and heat animation")
    stage = collection("06  Studio and captions")

    pcb = metal("Graphite solder mask", "283540", .26, .4)
    edge = metal("PCB edge", "61717a", .24)
    ceramic = metal("Package substrate", "3f5661", .22)
    nickel = metal("Nickel and solder", "a7b4bb", .68, .29)
    copper = metal("Copper routing and contacts", "bc9364", .58, .36)
    bus = metal("Package interconnect highlights", "bc9364", .58, .36)
    bus.node_tree.nodes.get("Principled BSDF").inputs["Emission Color"].default_value = color("1f5fd6")
    shield = metal("Connector housings", "3a434a", .45)
    silicon = metal("Accelerator silicon", "183b73", .42, .24)
    cores = metal("Compute tile highlights", "1f5fd6", .36, .31)
    dram = metal("LPDDR package highlights", "1a273d", .24, .36)
    dram.node_tree.nodes.get("Principled BSDF").inputs["Emission Color"].default_value = color("1f5fd6")
    spreader = metal("Machined aluminum", "8d9ba5", .59, .31)
    heat_edge = metal("Heat spreader highlight", "8d9ba5", .59, .31)
    heat_edge.node_tree.nodes.get("Principled BSDF").inputs["Emission Color"].default_value = color("1f5fd6")
    thermal = metal("Thermal interface highlights", "55729a", .2, .52)
    silk = flat("PCB silkscreen", "d6dee2")
    ink = flat("Annotation ink", "1a1a1a")
    blue = flat("Signal blue", "1f5fd6")
    halo = flat("Bright signal", "70b4ff")

    substrate = control("Package lift", package_group, (0, .03, .35),
                        (-.28, .20, 1.32), 27, 171)
    die = control("Silicon lift", silicon_group, (0, .03, .55),
                  (-.36, .50, 2.42), 23, 176)
    pad = control("Thermal interface lift", cooling_group, (0, .03, .73),
                  (.02, .92, 3.17), 19, 181)
    sink = control("Heat sink lift", cooling_group, (0, .08, .96),
                   (.49, 1.49, 4.22), 15, 186)

    box("Six-layer carrier PCB", (0, 0, .04), (6.15, 4.15, .20), pcb, board_group, bevel=.095)
    for z in (-.015, .02, .055):
        box("Laminated board edge", (0, 0, z), (6.16, 4.16, .012), edge, board_group, bevel=.005)
    for x in (-2.75, 2.75):
        for y in (-1.72, 1.72):
            bpy.ops.mesh.primitive_torus_add(major_segments=32, minor_segments=8,
                                            location=(x, y, .148), major_radius=.14, minor_radius=.027)
            ring = place(bpy.context.object, board_group)
            ring.name = "Plated mounting eye"
            ring.data.materials.append(nickel)
    box("Sensor I/O connector", (-1.45, -1.69, .28), (1.68, .48, .29), shield, board_group)
    box("Sensor connector slot", (-1.45, -1.934, .285), (1.40, .024, .12), pcb, board_group)
    for i in range(16):
        x = -2.08 + i * .084
        box("Sensor contact", (x, -1.947, .28), (.042, .027, .055), copper, board_group, bevel=.006)
        lead = [(x, -1.45, .149), (x, -1.26 + i * .014, .149),
                (x + .64, -.62 + i * .014, .149), (x + .64, -.53, .149)]
        line("Sensor differential lane", lead, .009, copper, board_group)
    for i in range(22):
        box("Carrier edge contact", (.25 + i * .105, -1.96, .149),
            (.062, .28, .022), copper, board_group, bevel=.008)
    for x in (-2.3, 2.3):
        for i in range(7):
            y = -.83 + i * .26
            box("Surface-mount passive", (x, y, .195), (.19, .11, .10), shield, board_group, bevel=.015)
            for dx in (-.092, .092):
                box("Passive solder termination", (x + dx, y, .19), (.038, .113, .083),
                    nickel, board_group, bevel=.008)
            line("Power routing", [(x, y, .15), (x * .84, y, .15), (x * .76, y + .13, .15)],
                 .014, copper, board_group)
    label("SENSOR I/O", (-2.14, -1.31, .153), .145, silk, font, board_group)
    label("EDGE COMPUTE  /  06", (.63, 1.62, .153), .18, silk, font, board_group)

    box("Organic chip package", (0, 0, 0), (3.66, 2.66, .22), ceramic, package_group, substrate)
    box("Package land layer", (0, 0, .11), (3.61, 2.61, .033), pcb, package_group, substrate)
    dots("BGA solder interconnects", [(x * .21, y * .21, -.155)
         for x in range(-7, 8) for y in range(-5, 6)], .058, nickel, package_group, substrate)
    for side in (-1, 1):
        for lane in range(10):
            y = -.74 + lane * .164
            line("Package redistribution lane", [(0, y * .75, .131), (side * .68, y * .75, .131),
                 (side * 1.02, y, .131), (side * 1.57, y, .131)],
                 .012, bus, package_group, substrate)
    dots("Package test pads", [(x * .185, y, .133)
         for x in range(-8, 9) for y in (-1.13, 1.13)], .036, copper, package_group, substrate)

    box("Accelerator die", (-.48, .04, 0), (1.66, 1.74, .16), silicon, silicon_group, die)
    for i in range(4):
        for j in range(5):
            box("Matrix compute tile", (-1.03 + i * .365, -.61 + j * .32, .085),
                (.30, .25, .022), cores, silicon_group, die, bevel=.012)
    for y in (-.52, .55):
        box("LPDDR memory", (1.03, y, -.015), (.92, .77, .14), dram, silicon_group, die)
        for i in range(5):
            box("LPDDR package etching", (.76 + i * .136, y, .058),
                (.034, .54, .010), nickel, silicon_group, die, bevel=.004)
        for i in range(6):
            line("Memory data lane", [(.36, y + (i - 2.5) * .06, -.061),
                 (.72, y + (i - 2.5) * .06, -.061)], .015, copper, silicon_group, die)

    box("Thermal interface pad", (-.48, 0, 0), (1.79, 1.83, .085), thermal, cooling_group, pad)
    box("Heat spreader base", (0, 0, 0), (3.82, 2.83, .22), spreader, cooling_group, sink, bevel=.075)
    box("Spreader contact face", (0, 0, -.111), (3.70, 2.71, .035), heat_edge,
        cooling_group, sink, bevel=.015)
    for x in range(-6, 7):
        box("Cooling fin", (x * .274, 0, .33), (.105, 2.69, .48), spreader,
            cooling_group, sink, bevel=.037)
    for x in (-1.69, 1.69):
        for y in (-1.18, 1.18):
            dots("Heat spreader fastener", [(x, y, .124)], .082, nickel, cooling_group, sink)

    pulse(bus, 1.6, (51, 72))
    pulse(cores, .8, (69, 112))
    pulse(dram, 1.1, (93, 119))
    pulse(thermal, .9, (117, 151))
    pulse(heat_edge, 1.1, (126, 151))
    for i in range(3):
        start = 47 + i * 3
        packet("Sensor input packet", [(-1.45, -1.87, .34), (-1.45, -1.29, .25),
               (-.75, -.55, .21), (-.66, -.23, 1.46), (-.86, .22, 2.51)],
               [start, start + 4, start + 8, start + 13, start + 18], .067, halo, signal_group)
    for i in range(3):
        start = 94 + i * 4
        packet("Memory bus packet", [(.19, .06, .11), (.43, .06, .11), (.95, -.52, .11),
               (.46, .06, .11), (.19, .06, .11)],
               [start, start + 3, start + 7, start + 11, start + 14], .058, halo, signal_group, die)
    for i in range(3):
        start = 117 + i * 5
        packet("Heat transfer marker", [(-.86, -.32, 2.55), (-.46, .02, 3.20),
               (.01, .04, 4.12), (.01, .10, 4.88)],
               [start, start + 5, start + 10, start + 16], .061, halo, signal_group)

    # A radial emission mask gives the floating diagram a contact shadow over exact #ebebeb.
    backdrop = flat("Paper with contact shadow", "ebebeb")
    tree = backdrop.node_tree
    geometry = tree.nodes.new("ShaderNodeNewGeometry")
    stretch = tree.nodes.new("ShaderNodeVectorMath")
    stretch.operation = "MULTIPLY"
    stretch.inputs[1].default_value = (.29, .45, 0)
    tree.links.new(geometry.outputs["Position"], stretch.inputs[0])
    distance = tree.nodes.new("ShaderNodeVectorMath")
    distance.operation = "LENGTH"
    tree.links.new(stretch.outputs[0], distance.inputs[0])
    ramp = tree.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "EASE"
    ramp.color_ramp.elements[0].color = color("aab2b8")
    ramp.color_ramp.elements[1].color = color("ebebeb")
    tree.links.new(distance.outputs["Value"], ramp.inputs[0])
    tree.links.new(ramp.outputs[0], tree.nodes.get("Emission").inputs[0])
    floor = box("Studio ground", (0, 0, -.30), (200, 200, .025), backdrop, stage, bevel=0)
    floor.visible_diffuse = False
    floor.visible_glossy = False
    floor.visible_shadow = False

    for name, location, power, size in (
        ("Key", (1, -5, 11), 1300, 8), ("Fill", (-8, -2, 6), 850, 7),
        ("Rim", (2, 7, 9), 1550, 6),
    ):
        light = bpy.data.lights.new(name, "AREA")
        light.energy, light.shape, light.size = power, "DISK", size
        obj = bpy.data.objects.new(name, light)
        stage.objects.link(obj)
        obj.location = location
        obj.rotation_euler = (Vector((0, 0, 1)) - obj.location).to_track_quat("-Z", "Y").to_euler()

    lens = bpy.data.cameras.new("Orthographic camera")
    lens.type = "ORTHO"
    lens.ortho_scale = 10.85
    camera = bpy.data.objects.new("Orthographic camera", lens)
    stage.objects.link(camera)
    offset = Vector((8.1, -12.16, 7.35))
    camera.rotation_euler = (-offset).to_track_quat("-Z", "Y").to_euler()
    for frame, target_z in ((1, .95), (15, .95), (58, 1.66),
                            (150, 1.66), (186, .95), (193, .95)):
        camera.location = offset + Vector((0, .16, target_z))
        camera.keyframe_insert(data_path="location", frame=frame)
    scene.camera = camera

    for start, end, heading, caption in (
        (1, 44, "EDGE AI MODULE", "Accelerator, memory and cooling on one board"),
        (44, 69, "01   SENSOR INPUT", "Board and package traces carry data to the chip"),
        (69, 116, "02   ON-DEVICE INFERENCE", "The accelerator exchanges data with memory"),
        (116, 151, "03   HEAT REMOVAL", "The thermal pad conducts heat to the finned sink"),
        (151, 193, "EDGE AI MODULE", "Accelerator, memory and cooling on one board"),
    ):
        heading_obj = label(heading, (-4.47, -3.67, -3.0), .37, blue, font, stage, camera)
        caption_obj = label(caption, (-4.47, -4.10, -3.0), .285, ink, font, stage, camera)
        heading_obj.data.offset = .010
        caption_obj.data.offset = .006
        reveal(heading_obj, start, end)
        reveal(caption_obj, start, end)
        for obj in (heading_obj, caption_obj):
            obj.visible_shadow = False
            obj.visible_diffuse = False
            obj.visible_glossy = False

    for frame, name in ((1, "Assembled"), (15, "Explode"), (44, "Sensor input"),
                        (69, "On-device inference"), (116, "Heat removal"), (151, "Reassemble")):
        scene.timeline_markers.new(name, frame=frame)
    scene.frame_set(1)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                area.spaces.active.region_3d.view_perspective = "CAMERA"
    return scene


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--font", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    build(args.font.resolve())
    bpy.ops.wm.save_as_mainfile(filepath=str(args.output.resolve()), compress=True)
