"""Editable, illustrative battery pack. No brand, ratings, chemistry or wiring claim.

Geometry is procedural. Cell count and signal/energy paths explain architecture,
not an electrical schematic. Only build-1 may render the saved scene.
"""
import argparse
from math import cos, sin, tau
from pathlib import Path
import sys
import tempfile

import bpy
from mathutils import Vector


def color(value):
    return tuple(c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
                 for c in (int(value[i:i+2], 16) / 255 for i in (0, 2, 4))) + (1,)


def material(name, value, metallic=0, roughness=.4, flat=False):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = color(value)
    mat.use_nodes = True
    tree = mat.node_tree
    shader = tree.nodes.get('Principled BSDF')
    if flat:
        tree.nodes.remove(shader)
        shader = tree.nodes.new('ShaderNodeEmission')
        shader.inputs['Color'].default_value = mat.diffuse_color
        tree.links.new(shader.outputs[0], tree.nodes.get('Material Output').inputs['Surface'])
    else:
        shader.inputs['Base Color'].default_value = mat.diffuse_color
        shader.inputs['Metallic'].default_value = metallic
        shader.inputs['Roughness'].default_value = roughness
    return mat


def link(obj, group, parent=None):
    for existing in tuple(obj.users_collection):
        existing.objects.unlink(obj)
    group.objects.link(obj)
    obj.parent = parent
    return obj


def group(name):
    result = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(result)
    return result


def animate(obj, field, keys):
    for frame, value in keys:
        setattr(obj, field, value)
        obj.keyframe_insert(data_path=field, frame=frame)
    for layer in obj.animation_data.action.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                for curve in bag.fcurves:
                    if curve.data_path == field:
                        for key in curve.keyframe_points:
                            key.interpolation = 'CONSTANT' if field.startswith('hide_') else 'BEZIER'
                            key.handle_left_type = key.handle_right_type = 'AUTO_CLAMPED'


def assembly(name, target, opened):
    obj = bpy.data.objects.new(name, None)
    target.objects.link(obj)
    animate(obj, 'location', [(1, (0, 0, 0)), (22, (0, 0, 0)), (62, opened),
                             (185, opened), (222, (0, 0, 0)), (241, (0, 0, 0))])
    return obj


def box(name, loc, dims, mat, target, parent=None, bevel=.035):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name, obj.dimensions = name, dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    if bevel:
        mod = obj.modifiers.new('Rounded edges', 'BEVEL')
        mod.width, mod.segments = bevel, 3
        obj.modifiers.new('Face normals', 'WEIGHTED_NORMAL')
    return link(obj, target, parent)


def cylinder(name, loc, radius, depth, mat, target, parent=None):
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=radius, depth=depth, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.data.materials.append(mat)
    bevel = obj.modifiers.new('Rolled edge', 'BEVEL')
    bevel.width, bevel.segments = .025, 3
    obj.modifiers.new('Face normals', 'WEIGHTED_NORMAL')
    for polygon in obj.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    return link(obj, target, parent)


def line(name, points, radius, mat, target, parent=None):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution = '3D', radius, 3
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for point, coords in zip(spline.points, points):
        point.co = (*coords, 1)
    curve.materials.append(mat)
    obj = bpy.data.objects.new(name, curve)
    target.objects.link(obj)
    obj.parent = parent
    return obj


def label(text, loc, size, mat, font, target, parent=None):
    curve = bpy.data.curves.new(text, 'FONT')
    curve.body, curve.size, curve.font = text, size, font
    curve.materials.append(mat)
    obj = bpy.data.objects.new(text, curve)
    target.objects.link(obj)
    obj.parent, obj.location = parent, loc
    return obj


def visible(obj, start, end):
    for field in ('hide_render', 'hide_viewport'):
        animate(obj, field, sorted({1: True, start: False, end: True}.items()))


def highlight(mat, start, end):
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Emission Color'].default_value = color('1f5fd6')
    socket = shader.inputs['Emission Strength']
    for frame, value in ((1, 0), (start, 0), (start + 5, .8), (end - 5, .8), (end, 0), (241, 0)):
        socket.default_value = value
        socket.keyframe_insert(data_path='default_value', frame=frame)


def packet(name, points, start, duration, mat, target):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=6, radius=.065)
    obj = link(bpy.context.object, target)
    obj.name = name
    obj.data.materials.append(mat)
    animate(obj, 'location', [(start + i * duration / (len(points)-1), point)
                             for i, point in enumerate(points)])
    visible(obj, start, start + duration + 1)


def build(output, font_source):
    # Use the already licensed, packed Saira font; no downloads or system-font dependency.
    bpy.ops.wm.open_mainfile(filepath=str(font_source), load_ui=False)
    fonts = [font for font in bpy.data.fonts if font.packed_file]
    if len(fonts) != 1:
        raise RuntimeError('Expected one packed font in the existing AI-chip scene')
    packed = bytes(fonts[0].packed_file.data)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='buildrobots-font-',dir=output.parent) as temporary:
        path = Path(temporary) / 'Saira.ttf'
        path.write_bytes(packed)
        font = bpy.data.fonts.load(str(path))
        font.pack()
    scene = bpy.context.scene
    scene.name = 'Batteries | Illustrative mobile robot pack'
    scene.render.engine = 'CYCLES'
    scene.cycles.samples, scene.cycles.use_denoising = 32, True
    scene.render.use_persistent_data = True
    scene.render.resolution_x, scene.render.resolution_y = 1280, 1024
    scene.render.resolution_percentage, scene.render.fps = 100, 24
    scene.frame_start, scene.frame_end = 1, 240
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.filepath = '//frames/frame_'
    scene.view_settings.view_transform = 'Standard'
    scene.world = bpy.data.worlds.new('Neutral studio')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.48, .52, .60, 1)
    scene.world.node_tree.nodes.get('Background').inputs[1].default_value = .38

    shell = material('Powder-coated enclosure', '455563', .5, .34)
    aluminum = material('Aluminum tray', 'a5b0b9', .65, .3)
    cells = material('Cell sleeves | blue highlight', '647783', .38)
    insulator = material('Cell carrier and insulation', '273640', .15)
    bus = material('Busbar | blue highlight', 'b88a56', .65, .3)
    pcb = material('BMS | blue highlight', '2b4a53', .2)
    silicon = material('Controller and protection ICs', '26323b', .25)
    silver = material('Nickel plated contacts', 'bac5cb', .7, .26)
    blue = material('Signal blue', '1f5fd6', flat=True)
    ink = material('Annotation ink', '1a1a1a', flat=True)
    white = material('Silkscreen', 'e3e8ec', flat=True)
    pulse = material('Flow markers', '70b4ff', flat=True)
    paper = material('Paper', 'ebebeb', flat=True)
    base_group, cell_group, bus_group, bms_group, cover_group, stage, signals = [group(name) for name in (
        '01  Tray and protection', '02  Cell array', '03  Busbars and sensing',
        '04  Battery management', '05  Enclosure cover', '06  Studio and captions', '07  Signal markers')]
    cell_root = assembly('Cell lift', cell_group, (-.2, 0, .35))
    bus_root = assembly('Busbar lift', bus_group, (-.2, 0, 1.15))
    bms_root = assembly('BMS lift', bms_group, (1.15, -.35, 1.6))
    cover_root = assembly('Cover lift', cover_group, (.15, 1.25, 3.05))
    box('Base tray', (0, 0, .04), (5.7, 3.7, .22), aluminum, base_group, bevel=.1)
    for y in (-1.76, 1.76):
        box('Tray rim', (0, y, .32), (5.6, .15, .45), shell, base_group)
    for x in (-2.73, 2.73):
        box('Tray end', (x, 0, .32), (.15, 3.55, .45), shell, base_group)
    box('Cell insulation sheet', (-.52, 0, .20), (4.0, 3.24, .08), insulator, base_group)
    for row in range(3):
        for col in range(4):
            x, y = -1.95 + col * .92, -.99 + row * .99
            cylinder('Illustrative cell', (x, y, 1.03), .38, 1.58, cells, cell_group, cell_root)
            cylinder('Cell positive cap', (x, y, 1.84), .22, .045, silver, cell_group, cell_root)
            cylinder('Insulating shoulder', (x, y, 1.80), .355, .045, insulator, cell_group, cell_root)
            # Vent marking is a visual cue, not a manufacturer-specific vent design.
            line('Cell vent cue', [(x-.10, y, 1.866), (x+.10, y, 1.866)], .009, insulator, cell_group, cell_root)
    for z in (.32, 1.67):
        for y in (-1.51, -.50, .50, 1.51):
            box('Cell carrier rib', (-.57, y, z), (3.92, .08, .10), insulator, cell_group, cell_root)
    for row in range(3):
        y = -.99 + row * .99
        box('Illustrative busbar', (-.57, y, 1.94), (3.25, .20, .065), bus, bus_group, bus_root)
        for col in range(4):
            cylinder('Busbar contact', (-1.95+col*.92, y, 1.98), .075, .025, silver, bus_group, bus_root)
        line('Voltage sense lead', [(.98, y, 1.98), (1.27, y, 2.03), (1.42, y*.65, 2.03)],
             .022, blue, bus_group, bus_root)
    box('BMS circuit board', (1.85, 0, 1.43), (1.03, 2.9, .12), pcb, bms_group, bms_root)
    for y in (-.88, 0, .88):
        box('Monitoring IC', (1.83, y, 1.55), (.46, .42, .12), silicon, bms_group, bms_root)
        for side in (-1, 1):
            for pin in range(5):
                box('IC solder pin', (1.83+side*.25, y+(pin-2)*.07, 1.52), (.08, .035, .025), silver, bms_group, bms_root, .005)
    for y in (-1.13, 1.13):
        box('Power switching device', (1.84, y, 1.57), (.58, .23, .16), silicon, bms_group, bms_root)
    label('BMS', (1.56, -.46, 1.50), .16, white, font, bms_group, bms_root)
    box('Protected power connector', (2.55, -.95, .70), (.48, .72, .55), silicon, base_group)
    for y in (-1.10, -.80):
        cylinder('Power output contact', (2.55, y, .985), .082, .04, bus, base_group)
    box('Inline protection block', (1.85, 1.10, .64), (.77, .43, .55), insulator, base_group)
    line('Protected power path', [(1.0, .99, 1.94), (1.3, 1.1, 1.0), (1.85, 1.1, .94),
                                 (2.27, .7, .75), (2.55, -.80, .99)], .045, bus, base_group)
    # Open-bottom cover with visible seams; editable separate panels, not a solid box.
    box('Cover roof', (0, 0, 2.15), (5.72, 3.72, .15), shell, cover_group, cover_root, .09)
    for y in (-1.79, 1.79):
        box('Cover side panel', (0, y, 1.30), (5.65, .13, 1.65), shell, cover_group, cover_root)
    for x in (-2.76, 2.76):
        box('Cover end panel', (x, .28, 1.31), (.13, 2.98, 1.64), shell, cover_group, cover_root)
    for x in (-2.48, 2.48):
        for y in (-1.53, 1.53):
            cylinder('Cover fastener', (x, y, 2.24), .09, .045, silver, cover_group, cover_root)
    box('Cover identity stripe', (-1.93, 0, 2.232), (.07, 2.72, .008), blue, cover_group, cover_root, 0)
    label('BATTERY PACK', (-1.64, -.20, 2.233), .31, white, font, cover_group, cover_root)
    label('ILLUSTRATIVE ASSEMBLY', (-1.63, -.55, 2.233), .13, white, font, cover_group, cover_root)
    highlight(cells, 63, 101)
    highlight(bus, 104, 140)
    highlight(pcb, 143, 181)
    for i in range(3):
        packet('Energy flow marker', [(-2.15, -.99, 3.09), (-.55, -.99, 3.09),
                                     (1.2, -.99, 3.09), (1.85, -.85, 3.19)], 106+i*5, 16, pulse, signals)
        packet('Sense signal marker', [(1.25, .64, 3.18), (1.85, .64, 3.19),
                                      (3.0, -.35, 3.19)], 148+i*5, 15, pulse, signals)
    floor = box('Studio ground', (0, 0, -.18), (200, 200, .025), paper, stage, bevel=0)
    floor.visible_diffuse = floor.visible_glossy = floor.visible_shadow = False
    for name, loc, power, size in [('Key', (1,-5,11),1300,8), ('Fill',(-8,-2,6),850,7), ('Rim',(2,7,9),1550,6)]:
        data = bpy.data.lights.new(name, 'AREA')
        data.energy, data.shape, data.size = power, 'DISK', size
        obj = bpy.data.objects.new(name, data)
        stage.objects.link(obj)
        obj.location = loc
        obj.rotation_euler = (Vector((0,0,1.7))-obj.location).to_track_quat('-Z','Y').to_euler()
    camera_data = bpy.data.cameras.new('Orthographic camera')
    camera_data.type, camera_data.ortho_scale = 'ORTHO', 12.4
    camera = bpy.data.objects.new('Orthographic camera', camera_data)
    stage.objects.link(camera)
    offset = Vector((8.1, -12.16, 8.3))
    camera.rotation_euler = (-offset).to_track_quat('-Z','Y').to_euler()
    animate(camera, 'location', [(1, offset+Vector((0,0,1.8))), (22, offset+Vector((0,0,1.8))),
                               (62, offset+Vector((0,0,2.5))), (185, offset+Vector((0,0,2.5))),
                               (222, offset+Vector((0,0,1.8))), (241, offset+Vector((0,0,1.8)))])
    scene.camera = camera
    label('FUNCTIONAL CUTAWAY', (-5.45,4.34,-3), .17, ink, font, stage, camera)
    label('BATTERY / 07', (3.8,4.34,-3), .17, blue, font, stage, camera)
    stages = [(1,63,'IN MOTION','Stored energy for mobile robots','The enclosure opens to reveal the cell array.'),
              (63,104,'01 / CELLS','Energy storage','Cylindrical cells sit in an insulating carrier.'),
              (104,143,'02 / INTERCONNECT','Busbars and sensing','Conductors link cells; sense leads reach the controller.'),
              (143,185,'03 / MANAGEMENT','Monitor and protect','The BMS monitors cell conditions and manages power.'),
              (185,235,'IN MOTION','Stored energy for mobile robots','The enclosure closes around the protected pack.')]
    first_labels = []
    for start,end,kicker,heading,caption in stages:
        for text,loc,size,mat in [(kicker,(-5.45,-3.20,-3),.17,blue), (heading,(-5.45,-3.70,-3),.38,ink),
                                  (caption,(-5.45,-4.18,-3),.245,ink)]:
            obj = label(text,loc,size,mat,font,stage,camera)
            visible(obj,start,end)
            if start == 1:
                first_labels.append(obj)
    for obj in first_labels:
        for field in ('hide_render','hide_viewport'):
            animate(obj, field, [(235,False),(241,False)])
    label('ILLUSTRATIVE / NOT TO SCALE', (-5.45,-4.60,-3), .13, ink, font, stage, camera)
    for frame, name in ((1,'Assembled'),(22,'Open'),(63,'Cell array'),(104,'Busbars and sensing'),(143,'Battery management'),(185,'Close')):
        scene.timeline_markers.new(name,frame=frame)
    scene['provenance'] = 'Original procedural illustrative pack. No supplier CAD, chemistry, ratings, wiring topology or product certification is asserted.'
    scene['render_host_required'], scene['loop_closure_frame'] = 'build-1', 241
    ratio = 14.6 / camera.data.ortho_scale
    camera.data.ortho_scale = 14.6
    camera.delta_location = camera.rotation_euler.to_matrix() @ Vector((0,-.58,0))
    for obj in stage.objects:
        if obj.type == 'FONT' and obj.parent == camera:
            obj.location.x *= ratio
            obj.location.y *= ratio
            obj.data.size *= ratio
            obj.data.offset = .010 if obj.data.size > .30 else .007
            obj.visible_shadow = obj.visible_diffuse = obj.visible_glossy = False
    scene.frame_set(1)
    output.parent.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(output),compress=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--font-source',type=Path,default=Path(__file__).resolve().parents[1]/'ai-chips'/'ai-chips.blend')
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:])
    build(args.output.resolve(),args.font_source.resolve())
