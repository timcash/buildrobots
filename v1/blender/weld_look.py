"""Cinematic weld-close-up look for the War Machine cell.

Adds materials, lighting and a tracking camera to `22 - War Machine ISO`, then
optionally renders. Nothing here is saved back into `war-machine.blend`; the
script only ever writes rendered frames, so the authoring source stays clean.

    & 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe' --background `
        blender/war-machine.blend --python blender/weld_look.py `
        -- --still 420 --out video/out/blender/weld.png

The weld windows in the 1-2211 loop are frames 88-495, 574-981, 1193-1600 and
1680-2087. Everything heat-driven keys off the live world position of
`Weld arc - animated TCP`, so the look follows the planner's motion rather than
hand-keyed glow, and it is gated by that object's scale, which the action drops
to zero between passes.
"""

import argparse
import colorsys
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

SCENE = '22 - War Machine ISO'
ARC = 'Weld arc - animated TCP'
# midpoint of the fillet seam, in world space; both weld stations share its z
ANCHOR = Vector((1.327, 0.686, 0.714))
WELD_WINDOW = (88, 495)
# Without --out, frames go to the site's ignored render folder, not next to
# the .blend.
DEFAULT_OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                           '.render', 'weld_look')

LOOK = {
    'exposure': -0.55,
    'haze_density': 0.008,
    'haze_anisotropy': 0.55,
    'arc_emission': 95.0,
    'arc_light': 70.0,
    'arc_radius': 0.008,
    'rim': 150.0,
    'fill': 22.0,
    'ambience': 30.0,
    'kicker': 14.0,
    'bead_gain': 34.0,
    'bead_radius': 0.22,
    'bead_temp': (780.0, 4200.0),
    'steel_gain': 14.0,
    'steel_radius': 0.06,
    'steel_temp': (700.0, 2900.0),
    'bloom_strength': 0.42,
    'bloom_threshold': 1.5,
    'bloom_size': 8.0,
    'streak_strength': 0.14,
    'streak_threshold': 2.8,
    'cam_azimuth': 262.0,
    'cam_elevation': 26.0,
    'cam_distance': (0.78, 0.52),   # slow push-in across the pass
    'lens': 60.0,
    'fstop': 3.2,
    'samples': 96,
}

# the cell reads better as an open stage; the operator never sees this view anyway
ENCLOSURE = ['Enclosure frame', 'Panels', 'Dividing screen', 'Windows',
             'Roof', 'Doors', 'Safety devices']


def camera_position(azimuth, elevation, distance):
    a, e = math.radians(azimuth), math.radians(elevation)
    offset = Vector((math.cos(a) * math.cos(e),
                     math.sin(a) * math.cos(e),
                     math.sin(e))) * distance
    return ANCHOR + offset


def hide_enclosure(scene):
    for name in ENCLOSURE:
        collection = bpy.data.collections.get(name)
        if collection:
            collection.hide_render = True
            collection.hide_viewport = True
    curtain = scene.objects.get('Light curtain - muted')
    if curtain:
        curtain.hide_render = True
        curtain.hide_viewport = True


def build_world(scene):
    world = bpy.data.worlds.get('AMR - Weld shop dark') or \
        bpy.data.worlds.new('AMR - Weld shop dark')
    world.use_nodes = True
    tree = world.node_tree
    tree.nodes.clear()
    out = tree.nodes.new('ShaderNodeOutputWorld')
    background = tree.nodes.new('ShaderNodeBackground')
    ramp = tree.nodes.new('ShaderNodeValToRGB')
    split = tree.nodes.new('ShaderNodeSeparateXYZ')
    coords = tree.nodes.new('ShaderNodeTexCoord')
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = (0.004, 0.005, 0.008, 1)
    ramp.color_ramp.elements[1].position = 0.75
    ramp.color_ramp.elements[1].color = (0.020, 0.030, 0.052, 1)
    tree.links.new(coords.outputs['Generated'], split.inputs['Vector'])
    tree.links.new(split.outputs['Z'], ramp.inputs['Fac'])
    tree.links.new(ramp.outputs['Color'], background.inputs['Color'])
    tree.links.new(background.outputs['Background'], out.inputs['Surface'])
    scene.world = world


def build_heat_group(arc):
    """0..1 'how hot is this point' from its distance to the live arc.

    One shared group, so the bead, the parent steel and the arc blob all cool
    off together. Drivers read the arc's world matrix, which is parented to the
    welder flange, so nothing needs re-baking when the planner changes.
    """
    name = 'AMR Arc Heat'
    if name in bpy.data.node_groups:
        bpy.data.node_groups.remove(bpy.data.node_groups[name])
    group = bpy.data.node_groups.new(name, 'ShaderNodeTree')
    group.interface.new_socket('Radius', in_out='INPUT', socket_type='NodeSocketFloat')
    group.interface.new_socket('Heat', in_out='OUTPUT', socket_type='NodeSocketFloat')
    radius = group.interface.items_tree['Radius']
    radius.default_value, radius.min_value, radius.max_value = 0.09, 0.001, 2.0

    gin = group.nodes.new('NodeGroupInput')
    gout = group.nodes.new('NodeGroupOutput')
    geometry = group.nodes.new('ShaderNodeNewGeometry')

    def transform_value(label, transform_type, expression='p'):
        node = group.nodes.new('ShaderNodeValue')
        node.name = node.label = label
        driver = node.outputs[0].driver_add('default_value').driver
        driver.type = 'SCRIPTED'
        var = driver.variables.new()
        var.name = 'p'
        var.type = 'TRANSFORMS'
        target = var.targets[0]
        target.id = arc
        target.transform_type = transform_type
        target.transform_space = 'WORLD_SPACE'
        driver.expression = expression
        return node

    combine = group.nodes.new('ShaderNodeCombineXYZ')
    for axis in ('X', 'Y', 'Z'):
        value = transform_value(f'arc_{axis}', f'LOC_{axis}')
        group.links.new(value.outputs[0], combine.inputs[axis])

    distance = group.nodes.new('ShaderNodeVectorMath')
    distance.operation = 'DISTANCE'
    group.links.new(geometry.outputs['Position'], distance.inputs[0])
    group.links.new(combine.outputs['Vector'], distance.inputs[1])

    falloff = group.nodes.new('ShaderNodeMapRange')
    falloff.interpolation_type = 'SMOOTHSTEP'
    falloff.clamp = True
    falloff.inputs['From Min'].default_value = 0.0
    falloff.inputs['To Min'].default_value = 1.0
    falloff.inputs['To Max'].default_value = 0.0
    group.links.new(distance.outputs['Value'], falloff.inputs['Value'])
    group.links.new(gin.outputs['Radius'], falloff.inputs['From Max'])

    # short-arc transfer is never steady; drive a little noise off the frame
    clock = group.nodes.new('ShaderNodeValue')
    clock.name = clock.label = 'time'
    clock_driver = clock.outputs[0].driver_add('default_value').driver
    clock_driver.type = 'SCRIPTED'
    clock_driver.expression = 'frame * 0.37'

    noise = group.nodes.new('ShaderNodeTexNoise')
    noise.noise_dimensions = '1D'
    noise.inputs['Scale'].default_value = 7.0
    noise.inputs['Detail'].default_value = 3.0
    group.links.new(clock.outputs[0], noise.inputs['W'])

    flicker = group.nodes.new('ShaderNodeMapRange')
    flicker.clamp = True
    flicker.inputs['From Min'].default_value = 0.25
    flicker.inputs['From Max'].default_value = 0.75
    flicker.inputs['To Min'].default_value = 0.82
    flicker.inputs['To Max'].default_value = 1.18
    group.links.new(noise.outputs['Fac'], flicker.inputs['Value'])

    pulse = group.nodes.new('ShaderNodeMath')
    pulse.operation = 'MULTIPLY'
    group.links.new(falloff.outputs['Result'], pulse.inputs[0])
    group.links.new(flicker.outputs['Result'], pulse.inputs[1])

    # the action scales the arc to zero between passes; keep the glow off too
    struck = transform_value('arc_on', 'SCALE_X', 'min(1.0, p / 0.012)')
    gate = group.nodes.new('ShaderNodeMath')
    gate.operation = 'MULTIPLY'
    gate.name = 'gate'
    group.links.new(pulse.outputs[0], gate.inputs[0])
    group.links.new(struck.outputs[0], gate.inputs[1])
    group.links.new(gate.outputs[0], gout.inputs['Heat'])
    return group


def heat_material(name, heat_group, *, radius, temp, glow_power, glow_gain,
                  base_color, metallic, roughness):
    existing = bpy.data.materials.get(name)
    if existing:
        bpy.data.materials.remove(existing)
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()

    out = tree.nodes.new('ShaderNodeOutputMaterial')
    bsdf = tree.nodes.new('ShaderNodeBsdfPrincipled')
    tree.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
    bsdf.inputs['Base Color'].default_value = base_color
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = roughness

    heat = tree.nodes.new('ShaderNodeGroup')
    heat.node_tree = heat_group
    heat.inputs['Radius'].default_value = radius

    temperature = tree.nodes.new('ShaderNodeMapRange')
    temperature.clamp = True
    temperature.inputs['To Min'].default_value = temp[0]
    temperature.inputs['To Max'].default_value = temp[1]
    tree.links.new(heat.outputs['Heat'], temperature.inputs['Value'])

    blackbody = tree.nodes.new('ShaderNodeBlackbody')
    tree.links.new(temperature.outputs['Result'], blackbody.inputs['Temperature'])
    tree.links.new(blackbody.outputs['Color'], bsdf.inputs['Emission Color'])

    power = tree.nodes.new('ShaderNodeMath')
    power.operation = 'POWER'
    power.inputs[1].default_value = glow_power
    tree.links.new(heat.outputs['Heat'], power.inputs[0])

    gain = tree.nodes.new('ShaderNodeMath')
    gain.operation = 'MULTIPLY'
    gain.inputs[1].default_value = glow_gain
    tree.links.new(power.outputs[0], gain.inputs[0])
    tree.links.new(gain.outputs[0], bsdf.inputs['Emission Strength'])
    return material, tree, bsdf, heat


def build_workpiece_materials(scene, heat_group, look):
    bead, tree, bsdf, heat = heat_material(
        'AMR - Weld bead (live heat)', heat_group,
        radius=look['bead_radius'], temp=look['bead_temp'],
        glow_power=2.4, glow_gain=look['bead_gain'],
        base_color=(0.030, 0.027, 0.025, 1), metallic=0.85, roughness=0.40)

    coords = tree.nodes.new('ShaderNodeTexCoord')
    wave = tree.nodes.new('ShaderNodeTexWave')
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'Y'
    wave.wave_profile = 'SIN'
    wave.inputs['Scale'].default_value = 1.0
    wave.inputs['Distortion'].default_value = 1.5
    wave.inputs['Detail'].default_value = 2.0
    tree.links.new(coords.outputs['Object'], wave.inputs['Vector'])

    ripple = tree.nodes.new('ShaderNodeBump')          # stacked-dimes bead face
    ripple.inputs['Strength'].default_value = 0.45
    ripple.inputs['Distance'].default_value = 0.0012
    tree.links.new(wave.outputs['Fac'], ripple.inputs['Height'])
    tree.links.new(ripple.outputs['Normal'], bsdf.inputs['Normal'])

    oxide = tree.nodes.new('ShaderNodeMix')
    oxide.data_type = 'RGBA'
    oxide.inputs[6].default_value = (0.030, 0.029, 0.031, 1)
    oxide.inputs[7].default_value = (0.055, 0.048, 0.038, 1)
    tree.links.new(heat.outputs['Heat'], oxide.inputs['Factor'])
    tree.links.new(oxide.outputs[2], bsdf.inputs['Base Color'])

    steel, steel_tree, steel_bsdf, _ = heat_material(
        'AMR - Workpiece steel', heat_group,
        radius=look['steel_radius'], temp=look['steel_temp'],
        glow_power=3.6, glow_gain=look['steel_gain'],
        base_color=(0.048, 0.050, 0.054, 1), metallic=1.0, roughness=0.44)

    grain = steel_tree.nodes.new('ShaderNodeTexNoise')
    grain.inputs['Scale'].default_value = 340.0
    grain.inputs['Detail'].default_value = 4.0
    mill = steel_tree.nodes.new('ShaderNodeBump')
    mill.inputs['Strength'].default_value = 0.18
    mill.inputs['Distance'].default_value = 0.0006
    steel_tree.links.new(grain.outputs['Fac'], mill.inputs['Height'])
    steel_tree.links.new(mill.outputs['Normal'], steel_bsdf.inputs['Normal'])

    # the cycle parts ship with no material at all, so they render default grey
    beads = plates = 0
    for obj in scene.objects:
        if obj.type != 'MESH' or not obj.name.startswith('Cycle part'):
            continue
        is_seam = obj.name.split('/')[-1].strip().startswith('seam')
        obj.data.materials.clear()
        obj.data.materials.append(bead if is_seam else steel)
        beads += is_seam
        plates += not is_seam
    return beads, plates


def build_arc(scene, arc, heat_group, look):
    material = bpy.data.materials['Weld arc emission']
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    out = tree.nodes.new('ShaderNodeOutputMaterial')
    emission = tree.nodes.new('ShaderNodeEmission')
    facing = tree.nodes.new('ShaderNodeLayerWeight')
    facing.inputs['Blend'].default_value = 0.35
    core = tree.nodes.new('ShaderNodeMix')
    core.data_type = 'RGBA'
    core.inputs[6].default_value = (0.45, 0.72, 1.00, 1)    # cool fringe
    core.inputs[7].default_value = (1.00, 0.97, 0.92, 1)    # white-hot centre
    tree.links.new(facing.outputs['Facing'], core.inputs['Factor'])
    tree.links.new(core.outputs[2], emission.inputs['Color'])

    heat = tree.nodes.new('ShaderNodeGroup')
    heat.node_tree = heat_group
    heat.inputs['Radius'].default_value = 2.0               # the blob is the arc
    strength = tree.nodes.new('ShaderNodeMath')
    strength.operation = 'MULTIPLY'
    strength.inputs[1].default_value = look['arc_emission']
    tree.links.new(heat.outputs['Heat'], strength.inputs[0])
    tree.links.new(strength.outputs[0], emission.inputs['Strength'])
    tree.links.new(emission.outputs['Emission'], out.inputs['Surface'])

    light = scene.objects['Weld arc light'].data
    light.color = (0.66, 0.82, 1.0)
    light.shadow_soft_size = look['arc_radius']
    light.animation_data_clear()
    driver = light.driver_add('energy').driver
    driver.type = 'SCRIPTED'
    var = driver.variables.new()
    var.name = 's'
    var.type = 'TRANSFORMS'
    target = var.targets[0]
    target.id = arc
    target.transform_type = 'SCALE_X'
    target.transform_space = 'WORLD_SPACE'
    base = look['arc_light']
    driver.expression = (f'min(1.0, s/0.012) * ({base} + {base * 0.32}'
                         f'*sin(frame*2.7)*cos(frame*1.31) + {base * 0.16}*sin(frame*0.63))')


def build_cell_materials():
    """Torch metals, and a pass over the flat CAD imports so metal reads as metal."""
    def principled(name, base, metallic, roughness):
        material = bpy.data.materials.get(name)
        if not material or not material.use_nodes:
            return False
        bsdf = next((n for n in material.node_tree.nodes
                     if n.type == 'BSDF_PRINCIPLED'), None)
        if not bsdf:
            return False
        bsdf.inputs['Base Color'].default_value = base
        bsdf.inputs['Metallic'].default_value = metallic
        bsdf.inputs['Roughness'].default_value = roughness
        return True

    principled('MIG torch - dark metal', (0.042, 0.047, 0.055, 1), 0.90, 0.30)
    principled('MIG nozzle - copper', (0.71, 0.355, 0.135, 1), 1.00, 0.26)
    principled('MIG electrode wire', (0.60, 0.62, 0.66, 1), 1.00, 0.18)

    metal = paint = 0
    for material in bpy.data.materials:
        if not (material.name.startswith('m') and material.name[1:].isdigit()):
            continue
        if not material.use_nodes:
            continue
        bsdf = next((n for n in material.node_tree.nodes
                     if n.type == 'BSDF_PRINCIPLED'), None)
        if not bsdf:
            continue
        r, g, b, _ = bsdf.inputs['Base Color'].default_value
        if colorsys.rgb_to_hsv(r, g, b)[1] < 0.18:
            bsdf.inputs['Metallic'].default_value = 0.85
            bsdf.inputs['Roughness'].default_value = 0.34
            metal += 1
        else:
            bsdf.inputs['Metallic'].default_value = 0.0
            bsdf.inputs['Roughness'].default_value = 0.46
            if 'Coat Weight' in bsdf.inputs:
                bsdf.inputs['Coat Weight'].default_value = 0.35
            paint += 1
    return metal, paint


def build_lighting(scene, look):
    collection = bpy.data.collections.get('AMR - Lighting')
    if collection is None:
        collection = bpy.data.collections.new('AMR - Lighting')
        scene.collection.children.link(collection)
    for obj in list(collection.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    def area(name, location, aim, energy, color, size, size_y=None):
        data = bpy.data.lights.new(name, 'AREA')
        data.energy = energy
        data.color = color
        data.shape = 'RECTANGLE' if size_y else 'SQUARE'
        data.size = size
        if size_y:
            data.size_y = size_y
        obj = bpy.data.objects.new(name, data)
        collection.objects.link(obj)
        obj.location = location
        direction = Vector(aim) - Vector(location)
        obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()

    # cool rim pulls the arm off the black background; everything else stays dim
    # enough that the arc is still the brightest thing in frame
    area('AMR key rim', (-0.6, 2.6, 2.4), (1.1, 0.8, 0.9),
         look['rim'], (0.55, 0.70, 1.00), 2.2, 1.2)
    area('AMR warm fill', (2.9, -0.6, 0.75), ANCHOR,
         look['fill'], (1.00, 0.63, 0.34), 1.4)
    area('AMR shop ambience', (1.0, 0.9, 3.0), (1.0, 0.9, 0.0),
         look['ambience'], (0.72, 0.80, 1.00), 5.0, 5.0)
    area('AMR seam kicker', (2.0, 1.9, 1.15), ANCHOR,
         look['kicker'], (0.70, 0.84, 1.00), 0.5)

    haze = bpy.data.objects.get('AMR - Weld haze')
    if haze is None:
        mesh = bpy.data.meshes.new('AMR - Weld haze')
        haze = bpy.data.objects.new('AMR - Weld haze', mesh)
        collection.objects.link(haze)
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bm.to_mesh(mesh)
        bm.free()
    haze.scale = (2.6, 3.0, 2.0)
    haze.location = (1.1, 0.85, 0.95)
    haze.visible_shadow = False

    material = bpy.data.materials.get('AMR - Weld haze') or \
        bpy.data.materials.new('AMR - Weld haze')
    material.use_nodes = True
    tree = material.node_tree
    tree.nodes.clear()
    out = tree.nodes.new('ShaderNodeOutputMaterial')
    scatter = tree.nodes.new('ShaderNodeVolumeScatter')
    scatter.inputs['Density'].default_value = look['haze_density']
    scatter.inputs['Anisotropy'].default_value = look['haze_anisotropy']
    scatter.inputs['Color'].default_value = (0.72, 0.80, 0.95, 1)
    tree.links.new(scatter.outputs['Volume'], out.inputs['Volume'])
    haze.data.materials.clear()
    haze.data.materials.append(material)


def build_camera(scene, arc, look, window):
    name = 'AMR - Weld closeup'
    camera = scene.objects.get(name)
    if camera is None:
        camera = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        bpy.data.collections['View'].objects.link(camera)
    camera.data.type = 'PERSP'
    camera.data.lens = look['lens']
    camera.data.sensor_width = 36
    camera.data.clip_start = 0.01
    camera.data.clip_end = 60
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = arc
    camera.data.dof.aperture_fstop = look['fstop']

    camera.constraints.clear()
    track = camera.constraints.new('TRACK_TO')
    track.target = arc
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'

    camera.animation_data_clear()
    for frame, distance in zip(window, look['cam_distance']):
        camera.location = camera_position(look['cam_azimuth'],
                                          look['cam_elevation'], distance)
        camera.keyframe_insert('location', frame=frame)
    for curve in [c for layer in camera.animation_data.action.layers
                  for strip in layer.strips for bag in strip.channelbags
                  for c in bag.fcurves]:
        for key in curve.keyframe_points:
            key.interpolation = 'BEZIER'
            key.easing = 'EASE_IN_OUT'
    scene.camera = camera
    return camera


def build_compositor(scene, look):
    """Bloom and streaks around the arc.

    Blender 5 drives the compositor from a node group; without an RLayers node
    inside it nothing requests the render and every frame comes out blank.
    """
    old = bpy.data.node_groups.get('AMR Weld Comp')
    if old:
        bpy.data.node_groups.remove(old)
    group = bpy.data.node_groups.new('AMR Weld Comp', 'CompositorNodeTree')
    group.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
    gout = group.nodes.new('NodeGroupOutput')
    layers = group.nodes.new('CompositorNodeRLayers')
    layers.scene = scene

    def glare(name, **values):
        node = group.nodes.new('CompositorNodeGlare')
        node.name = name
        for key, value in values.items():
            node.inputs[key].default_value = value
        return node

    bloom = glare('bloom', Type='Bloom', Quality='High',
                  Threshold=look['bloom_threshold'], Smoothness=0.7,
                  Strength=look['bloom_strength'], Size=look['bloom_size'],
                  Saturation=1.15)
    streaks = glare('streaks', Type='Streaks', Quality='High',
                    Threshold=look['streak_threshold'],
                    Strength=look['streak_strength'], Streaks=4,
                    Iterations=3, Fade=0.9)
    streaks.inputs['Color Modulation'].default_value = 0.2

    group.links.new(layers.outputs['Image'], bloom.inputs['Image'])
    group.links.new(bloom.outputs['Image'], streaks.inputs['Image'])
    group.links.new(streaks.outputs['Image'], gout.inputs[0])
    scene.compositing_node_group = group


def configure_render(scene, look, resolution):
    scene.render.engine = 'CYCLES'
    cycles = scene.cycles
    cycles.device = 'GPU'
    cycles.samples = look['samples']
    cycles.use_adaptive_sampling = True
    cycles.adaptive_threshold = 0.012
    cycles.use_denoising = True
    try:
        cycles.denoiser = 'OPTIX'
    except TypeError:
        pass
    cycles.max_bounces = 8
    cycles.diffuse_bounces = 3
    cycles.glossy_bounces = 4
    cycles.transmission_bounces = 4
    cycles.volume_bounces = 2
    cycles.caustics_reflective = False
    cycles.caustics_refractive = False
    cycles.sample_clamp_indirect = 8.0      # the arc is tiny and very bright
    cycles.blur_glossy = 1.0
    cycles.volume_step_rate = 0.6
    cycles.volume_max_steps = 256
    scene.render.use_persistent_data = True

    scene.render.resolution_x = resolution
    scene.render.resolution_y = int(resolution * 9 / 16)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'

    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    scene.view_settings.exposure = look['exposure']

    preferences = bpy.context.preferences.addons['cycles'].preferences
    preferences.compute_device_type = 'OPTIX'
    preferences.refresh_devices()
    enabled = 0
    for device in preferences.devices:
        device.use = device.type == 'OPTIX'
        enabled += device.use
    if not enabled:                          # no OptiX card; fall back to CPU
        cycles.device = 'CPU'
    return enabled


def apply(scene, look=LOOK, window=WELD_WINDOW, resolution=1280):
    arc = scene.objects[ARC]
    hide_enclosure(scene)
    build_world(scene)
    heat_group = build_heat_group(arc)
    beads, plates = build_workpiece_materials(scene, heat_group, look)
    build_arc(scene, arc, heat_group, look)
    metal, paint = build_cell_materials()
    build_lighting(scene, look)
    build_camera(scene, arc, look, window)
    build_compositor(scene, look)
    devices = configure_render(scene, look, resolution)
    print(f'weld look: {beads} beads, {plates} plate/web, '
          f'{metal} metal + {paint} painted CAD materials, '
          f'{devices} OptiX device(s)')


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--still', type=int, help='render this single frame')
    parser.add_argument('--anim', nargs=2, type=int, metavar=('START', 'END'),
                        help='render this frame range')
    parser.add_argument('--out', help='render output path or sequence prefix')
    parser.add_argument('--resolution', type=int, default=1280)
    parser.add_argument('--samples', type=int)
    args = parser.parse_args(argv)

    scene = bpy.data.scenes[SCENE]
    for window in bpy.context.window_manager.windows:
        window.scene = scene
    look = dict(LOOK)
    if args.samples:
        look['samples'] = args.samples
    apply(scene, look, WELD_WINDOW, args.resolution)

    if args.still is not None:
        scene.frame_set(args.still)
        scene.render.filepath = args.out or f'{DEFAULT_OUT}/weld_{args.still:04d}.png'
        bpy.ops.render.render(write_still=True)
    elif args.anim:
        scene.frame_start, scene.frame_end = args.anim
        scene.frame_step = 1
        scene.render.filepath = args.out or f'{DEFAULT_OUT}/weld_'
        bpy.ops.render.render(animation=True)


if __name__ == '__main__':
    main()
