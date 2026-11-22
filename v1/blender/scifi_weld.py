"""Monochrome hero shot of the War Machine cell welding, with red accents.

    blender -b war-machine.blend --python scifi_weld.py -- \
        [--probe F[,F...]] [--framings A,E] [--start F --end F] \
        [--loop | --hero] [--out DIR] [--samples N] [--res N] [--portrait] \
        [--step N] [--engine CYCLES|BLENDER_EEVEE] [--hide-cell | --show-cell]

`--out` defaults to `buildrobots/v1/.render/scifi`, which Git ignores. Output
under `public/` is refused: only `encode_landing.py` writes there.

Builds on `weld_look.apply()` for the materials, the heat ramp and the arc
driver, then takes every hue out of the lighting: the warm fill goes out, the
key, the ambience and the sweep all go neutral, and the only colour left in the
rig is red -- a deep red counter from camera left and a red underglow under the
workpiece. Those two plus the cell's own red clamps and the orange of the hot
bead are the whole palette.

Neutral here has to be enforced in several places at once, because the shop
look is built blue: weld_look gives the arc a cool fringe and a blue-white
light, the haze scatters blue, the world is blue, and the compositor's streaks
run colour modulation. Any one of them left alone tints the whole frame.

The arc stays the brightest thing in shot. Everything added here is deliberately
kept well under the arc's own output, so the weld is still lighting the cell
rather than being lit by it.

`--probe` renders single frames instead of the sequence, which is how both the
framing and the light levels below were chosen.

Rendered on build-1, whose portable Blender and staged copy of this scene live
outside the checkout:

    C:\\amr-render\\blender-5.1.2-windows-x64\\blender.exe -b ^
        C:\\amr-render\\scene\\war-machine.blend --disable-autoexec ^
        --python C:\\amr-render\\scene\\scifi_weld.py -- ^
        --out C:\\amr-render\\scifi\\seq --res 1920 --samples 90

120 frames at 1920x1080 took 1213 s there, 10.1 s a frame, sharing the card
with the packaged show rather than stopping it.
"""

import argparse
import math
import os
import sys
import time

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import weld_look  # noqa: E402

SCENE = weld_look.SCENE
ARC = weld_look.ARC

# Weld pass 3 runs frames 1193-1599 with the arc struck throughout. This window
# is the 120 frames inside it where the loader arm is busiest -- 295 degrees of
# total swing against 166 for the quietest -- so the second arm is actually
# working rather than parked while the welder runs its seam.
START, END = 1393, 1512

# --loop renders a take that can repeat forever without a visible cut.
#
# The cell's full animation is 2211 frames, but it is built from two half
# cycles, and the half period is exactly 1106 frames. Comparing every joint at
# frame 574 against frame 1680 they agree to better than 0.01 degrees once two
# substitutions are made: J9 differs by exactly 180 degrees, and J7 and J8
# exchange values, because the station swap carries each rotisserie table into
# where the other one was. The two tables are identical and sit half a metre
# either side of the J9 pivot, so that substitution is a symmetry of the
# assembly rather than a coincidence of numbers. The frame after the window is
# therefore the same picture as the first frame of it.
#
# 1105 is not good enough. The same comparison there leaves J3 through J6 out
# by about 0.02 degrees, which is small but is the welder's wrist, right next
# to the arc and the sharpest thing in shot.
#
# The window holds weld pass 2, the J9 station swap and weld pass 3: two
# complete welds either side of the rotation. Because it is exactly one half
# period, every start frame gives that same content -- a weld split by the seam
# simply reads as one continuous weld across the repeat -- so the start can be
# chosen for the seam alone.
#
# It must not be 574. The arc is a separate object that is parked and re-struck
# between passes, and it teleports about 1.6 m on exactly four frames of the
# cycle: 574 and 1193, where it strikes alight at a new seam, and 981 and 1600,
# where it goes dark. Those four are the only discontinuities in the animation.
# Starting at 574 therefore put the brightest object in the shot jumping across
# the one step a loop cannot hide. It measured 27.4 dB against 35.6 dB for an
# ordinary step -- the seam was the most visible cut in the video, not the
# least. Frame 601 is the first frame after that strike where the arc is simply
# travelling the seam, 0.6 mm per frame against 2.4 mm for the rest of the cell.
#
# LOOP_PHASE0 stays at 574. The camera sway and the light pulses were tuned
# against it, so that the pan and the swap lighting keep their phase;
# phase stays anchored there and only the window moves.
LOOP_PHASE0 = 574
LOOP_START, LOOP_END = 601, 1706
LOOP_PERIOD = LOOP_END - LOOP_START + 1

# A restrained move around the weld. Framing never chases the arm's changing
# bounding box or the arc object when it parks between weld passes.
LOOP_AZIMUTH = 262.0
LOOP_AZIMUTH_SWAY = 5.0
LOOP_ELEVATION = 24.0
LOOP_ELEVATION_SWAY = 1.0

# az/el/distance about the arc, each pair being where the move starts and ends.
#
# A, B and C are weld-focused framings; the scout pass showed the loader flange
# sitting at roughly 1.5 in normalised camera space in all three, which is to
# say comfortably outside the frame. They are kept because --probe against them
# is what showed that, and because A is the right answer for a pure weld plate.
#
# D opened wide on the cell and dollied in to the arc. E is the same move run
# backwards and was used for the original five-second take: it opens on the
# weld and pulls back to the two-arm cell as a reveal.
#
# E ends at 3.30 m, which is set by the loader and not by taste. A first
# version stopped at 2.60; projecting the loader's base into camera space put
# it at 1.07 in normalised coordinates, just past the right edge, with only
# its flange dipping into frame for about 20 frames in the middle. At 3.30 the
# base comes back to 0.97 and the arm reads along the right edge for the last
# second, which is the whole point of pulling back at all. It is still a close
# thing: the loader is framed at the edge, not comfortably inside it.
FRAMINGS = {
    'A': dict(az=(262, 248), el=(27, 20), d=(1.30, 0.92), lens=45, fstop=4.0),
    'B': dict(az=(287, 273), el=(19, 14), d=(1.10, 0.80), lens=50, fstop=3.5),
    'C': dict(az=(239, 254), el=(35, 26), d=(1.50, 1.05), lens=40, fstop=5.0),
    'D': dict(az=(250, 263), el=(29, 22), d=(3.40, 1.02), lens=35, fstop=4.5),
    'E': dict(az=(263, 249), el=(22, 30), d=(0.95, 3.30), lens=35, fstop=4.5),
}
SHOT = 'E'

# Renders stay in an ignored folder of the site; public/ is the encoder's job.
SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(SITE, '.render', 'scifi')

# --hero is a second camera over the same loop window: it opens tight on the
# weld, pulls back to the whole cell for the J9 station swap, and comes back to
# the weld so the repeat lands on the close-up it started from.
#
# Beats are (source frames after LOOP_START, azimuth, elevation, distance in
# metres, lens in mm, f-stop, aim). Aim 0 is the live weld, 1 the cell aim
# below. The window's content sets the timing; output seconds are frames / 48:
#
#     0-380     weld pass 2 (seam 2)            0.0-7.9 s
#     380-433   retract, rotisserie rolls level 7.9-9.0 s
#     434-506   J9 turns the H-frame 180 deg    9.0-10.5 s
#     506-592   settle, scan, roll to +45       10.5-12.3 s
#     592-999   weld pass 3 (seam 1)            12.3-20.8 s
#     999-1079  hover, rotisserie rolls 90 deg  20.8-22.5 s
#     1079-     arc strikes seam 2 again        22.5-23.0 s
#
# The J9 row is the planner's 3-second index ending on the cycle boundary; the
# script measures and prints the real turning range before it renders.
#
# The first two beats are equal, which holds the close-up for the first second;
# the last beat eases back into it, and the spline treats the window as a
# circle, so the end meets the start with the same pose and zero velocity.
# The widest beats bracket the J9 swap. Portrait uses longer lenses on the
# weld and a higher, more frontal orbit on the cell, so a 9:16 frame (and the
# narrower crop of a tall phone) stays on the positioner instead of the
# arms at either end of the cell.
HERO = {
    'landscape': dict(cell=(1.80, 0.686, 0.80), beats=(
        (0, 262, 24, 0.62, 85, 2.8, 0.0),
        (50, 262, 24, 0.62, 85, 2.8, 0.0),
        (260, 268, 22, 1.60, 50, 4.0, 0.35),
        (430, 285, 28, 4.20, 30, 8.0, 1.0),
        (530, 300, 31, 4.00, 30, 8.0, 1.0),
        (700, 255, 26, 3.00, 35, 5.6, 0.75),
        (880, 242, 22, 2.40, 40, 4.5, 0.6),
        (1000, 255, 23, 1.20, 60, 3.5, 0.2),
    )),
    'portrait': dict(cell=(1.75, 0.686, 0.75), beats=(
        (0, 262, 26, 0.70, 70, 2.8, 0.0),
        (50, 262, 26, 0.70, 70, 2.8, 0.0),
        (260, 266, 26, 1.70, 45, 4.0, 0.35),
        (430, 292, 36, 3.70, 26, 8.0, 1.0),
        (530, 305, 40, 3.60, 26, 8.0, 1.0),
        (700, 257, 32, 3.00, 30, 5.6, 0.75),
        (880, 246, 28, 2.40, 35, 4.5, 0.6),
        (1000, 256, 26, 1.30, 50, 3.5, 0.2),
    )),
}
# The reveal is built around the swap, so the hero refuses to render if the
# H-frame does not actually turn in the window.
HERO_MIN_J9_SWEEP = 150.0

# --hide-cell takes the cell itself out of the render, leaving the two arms,
# the floor (the table and the deck around it), the positioner and the parts.
# --hero does this by default; --show-cell keeps the cell in a hero render.
# weld_look already hides the frame, panels, roof, doors and guarding; the
# rest is everything that hangs off them and would otherwise float in the air
# once they are gone: the roof cable trays and fume hood, the cabinet those
# trays run to, the wall- and roof-mounted scanners, and the operator console
# with the pendant in its cradle.
CELL = weld_look.ENCLOSURE + ['Services', 'Scanners', 'Operator console',
                              'Teach pendant (Steam Deck)']
CELL_OBJECTS = ['Light curtain - muted']


def clear_collection(name):
    collection = bpy.data.collections.get(name)
    if collection is None:
        collection = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(collection)
    for obj in list(collection.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    return collection


def hide_cell(scene):
    """Hide the enclosure for this render only; nothing is removed or saved.

    Each object is hidden as well as its collection, so the list printed is
    exactly what left the frame.
    """
    hidden = []
    for name in CELL:
        collection = bpy.data.collections.get(name)
        if collection is None:
            raise RuntimeError(f'cell collection not found: {name}')
        collection.hide_render = True
        collection.hide_viewport = True
        hidden += [(name, obj) for obj in collection.objects]
    hidden += [('', scene.objects[name]) for name in CELL_OBJECTS
               if not any(obj.name == name for _, obj in hidden)]
    for collection, obj in hidden:
        obj.hide_render = True
        obj.hide_viewport = True
        print(f'HIDE CELL {collection} / {obj.name}')
    print(f'HIDE CELL {len(hidden)} objects')


def pulse(light, expression):
    """Drive a light's energy from the frame number.

    Keyframes would do, but a driver survives the frame range changing between
    a probe and the real render, which keyframes tied to START/END do not.
    """
    light.animation_data_clear()
    driver = light.driver_add('energy').driver
    driver.type = 'SCRIPTED'
    driver.expression = expression


def swap_lift(base, gain, period, start, peak=0.45):
    """Driver expression that lifts a lamp while the arc is out.

    The station swap is the one event the looping take exists to show, and it
    is also the only stretch with no arc, so on the rig alone it came back a
    dark tangle. This raises the neutral sources over the swap and leaves them
    where they were for both welds, where the arc is doing the work and a
    brighter rig would only flatten it.

    Cosine cubed rather than cosine: it is still periodic, so it cannot spoil
    the loop, but it holds near zero for most of the window instead of dimming
    the welds by as much as it lifts the swap.
    """
    phase = f'(2*pi*((frame-{start})/{period} - {peak}))'
    return f'{base} * (1.0 + {gain}*(0.5 + 0.5*cos{phase})**3)'


def loop_rate(cycles, period):
    """Angular rate that fits a whole number of cycles into `period` frames.

    A pulsing light is the easiest way to spoil a seamless loop. sin(frame*0.08)
    over 1106 frames is 14.09 cycles, so the lamp is caught mid-stride when the
    video restarts and every repeat shows a flick. Rounding the rate to the
    nearest whole number of cycles costs nothing visually and removes it.
    """
    return 2.0 * math.pi * cycles / period


def build_scifi_lighting(scene, period=None, start=None):
    """Neutral key, red counter, and two moving sources.

    With `period` set, every moving thing in the rig is made to repeat on that
    many frames so the take can loop: the two pulses take whole-cycle rates and
    the sweep returns to the aim it started from.

    weld_look's rig is a believable shop: blue-ish rim, warm fill, big soft
    ambience. That reads as daylight through a roof light, which is the
    opposite of what was asked for here, so the warm fill goes out entirely and
    the ambience drops to a floor rather than a source.

    Every source that is not deliberately red is driven to exactly neutral
    rather than merely desaturated. A slightly blue key over grey steel is the
    difference between monochrome and a scene that looks mildly colour-cast,
    and the cell is nearly all bare metal, so there is nothing to hide it.

    Every level here was set against a probe frame. The first pass had the
    sweep at 420 W and the ambience at 6, which blew the arm and the shop floor
    to white and left the arc looking like a reflection rather than the source.
    """
    rig = bpy.data.collections.get('AMR - Lighting')
    for obj in rig.objects if rig else ():
        if obj.type != 'LIGHT':
            continue
        name = obj.name
        if 'warm fill' in name:
            obj.data.energy = 0.0            # kills the daylight read
        elif 'ambience' in name:
            # 2.4 still lifted the white floor panel on camera left to a
            # glowing slab that pulled the eye off the arc.
            obj.data.energy = 1.2
            obj.data.color = (1.00, 1.00, 1.00)
            if period:
                pulse(obj.data, swap_lift(1.2, 2.4, period, start))
        elif 'key rim' in name:
            obj.data.energy = 150.0
            obj.data.color = (1.00, 1.00, 1.00)
            if period:
                pulse(obj.data, swap_lift(150.0, 1.1, period, start))
        elif 'seam kicker' in name:
            obj.data.energy = 20.0
            obj.data.color = (1.00, 1.00, 1.00)
        obj.visible_camera = False

    extra = clear_collection('AMR - Scifi')
    anchor = weld_look.ANCHOR

    def area(name, location, aim, energy, color, size, size_y=None):
        data = bpy.data.lights.new(name, 'AREA')
        data.energy = energy
        data.color = color
        data.shape = 'RECTANGLE' if size_y else 'SQUARE'
        data.size = size
        if size_y:
            data.size_y = size_y
        obj = bpy.data.objects.new(name, data)
        extra.objects.link(obj)
        obj.location = location
        obj.rotation_euler = (Vector(aim) - Vector(location)) \
            .to_track_quat('-Z', 'Y').to_euler()
        obj.visible_camera = False
        return obj

    # Red from camera left, against the neutral key. This is one of only two
    # coloured sources in the rig, so it is what keeps the frame from being
    # flat grey, and it is pushed a little harder than the violet it replaced:
    # a saturated red reads much darker than a violet of the same wattage.
    counter_rate = loop_rate(14, period) if period else 0.08
    under_rate = loop_rate(23, period) if period else 0.13

    counter = area('AMR scifi counter', (2.6, -1.4, 1.5), anchor,
                   130.0, (1.00, 0.09, 0.05), 1.6, 1.0)
    pulse(counter.data, f'130.0 + 30.0*sin(frame*{counter_rate!r})')

    # Underglow: a red strip below the workpiece, so the H-frame and the
    # fixturing pick up an edge from underneath that no shop light would give.
    # It also sits where the hot bead glows, so the two reds agree.
    under = area('AMR scifi underglow', (1.30, 0.70, 0.18), (1.30, 0.70, 1.2),
                 34.0, (1.00, 0.13, 0.06), 1.3, 1.3)
    pulse(under.data, f'34.0 + 11.0*sin(frame*{under_rate!r} + 1.1)')

    # The sweep is the only thing in the rig that moves. It rakes across the
    # positioner during the shot, which keeps the background alive while the
    # torch is creeping along the seam at about 0.6 mm a frame.
    data = bpy.data.lights.new('AMR scifi sweep', 'SPOT')
    data.energy = 150.0
    data.color = (1.00, 1.00, 1.00)
    data.spot_size = math.radians(38)
    data.spot_blend = 0.6
    data.shadow_soft_size = 0.05
    sweep = bpy.data.objects.new('AMR scifi sweep', data)
    extra.objects.link(sweep)
    sweep.location = (0.1, 2.3, 2.3)
    sweep.visible_camera = False
    if period:
        # Out and back, so the sweep is pointing where it started when the
        # video restarts. The midpoint is placed on the station swap, which is
        # the one moment in the window worth lighting deliberately.
        keys = ((start, (2.15, 0.20, 0.55)),
                (start + period // 2, (0.70, 1.20, 0.95)),
                (start + period, (2.15, 0.20, 0.55)))
    else:
        keys = ((START, (2.15, 0.20, 0.55)), (END, (0.65, 1.25, 0.95)))
    for frame, aim in keys:
        sweep.rotation_euler = (Vector(aim) - sweep.location) \
            .to_track_quat('-Z', 'Y').to_euler()
        sweep.keyframe_insert('rotation_euler', frame=frame)
    return extra


def build_haze(scene, wide=False, enclose=()):
    """Tighten and thicken the volume so the arc throws visible shafts.

    The box has to cover the opening wide as well as the final close-up, so it
    is larger than the weld-only framings wanted. `wide` grows it again to
    cover both rotisserie tables, since the looping take orbits right round the
    positioner and would otherwise leave the volume's edge in shot.

    `enclose` grows it further to hold every point given, with a margin. The
    hero pulls the camera out to four metres, past the wide box, and from
    outside the volume its faces read as a lit slab against the black world.
    The density stays the same, so the haze looks as it does in the loop.
    """
    haze = bpy.data.objects.get('AMR - Weld haze')
    haze.hide_render = False
    haze.scale = (4.6, 4.4, 2.4) if wide else (3.4, 3.6, 2.2)
    haze.location = (1.60, 0.70, 1.00) if wide else (1.35, 0.75, 1.00)
    if enclose:
        # Work from the mesh's own bounds rather than assuming a unit cube.
        corners = [Vector(c) for c in haze.bound_box]
        local_low = Vector([min(c[i] for c in corners) for i in range(3)])
        local_high = Vector([max(c[i] for c in corners) for i in range(3)])
        scale, location = Vector(haze.scale), Vector(haze.location)
        low = location + local_low * scale
        high = location + local_high * scale
        for point in enclose:
            for axis in range(3):
                low[axis] = min(low[axis], point[axis] - 0.4)
                high[axis] = max(high[axis], point[axis] + 0.4)
        size = local_high - local_low
        scale = Vector([(high[i] - low[i]) / size[i] for i in range(3)])
        haze.scale = scale
        haze.location = low - local_low * scale
    nodes = bpy.data.materials['AMR - Weld haze'].node_tree.nodes
    scatter = next(n for n in nodes if n.type == 'VOLUME_SCATTER')
    scatter.inputs['Density'].default_value = 0.024
    scatter.inputs['Anisotropy'].default_value = 0.68
    # Neutral: the volume fills most of frame during the pull-back, so a blue
    # scatter would tint everything behind the weld no matter what the lights
    # are doing.
    scatter.inputs['Color'].default_value = (0.88, 0.88, 0.88, 1)


def neutralise_arc(scene):
    """Take the blue out of the arc itself.

    weld_look mixes a cool fringe into the arc by facing angle and gives the
    arc's own light a blue-white colour, which is honest for a MIG arc and
    wrong for this palette. The centre is already near-white and stays put; it
    is the fringe and the light that have to come back to neutral, and since
    the arc is the key source in every frame, leaving either blue would cast
    the whole cell.
    """
    tree = bpy.data.materials['Weld arc emission'].node_tree
    core = next(n for n in tree.nodes if n.type == 'MIX')
    core.inputs[6].default_value = (0.92, 0.92, 0.92, 1)      # was cool fringe
    scene.objects['Weld arc light'].data.color = (1.00, 0.99, 0.97)


def build_world(scene):
    """Drop the background to near black so the rim does the separating."""
    background = next(n for n in scene.world.node_tree.nodes
                      if n.type == 'BACKGROUND')
    background.inputs['Strength'].default_value = 0.22
    background.inputs['Color'].default_value = (0.04, 0.04, 0.04, 1)


def push_glare(scene):
    group = scene.compositing_node_group
    bloom = group.nodes['bloom']
    bloom.inputs['Strength'].default_value = 0.72
    bloom.inputs['Threshold'].default_value = 1.1
    bloom.inputs['Size'].default_value = 9.0
    # 1.35 was there to make the cyan and violet sing. With only red left it
    # would push the bead and the counter towards cartoon, so the glare keeps
    # whatever saturation the render already has.
    bloom.inputs['Saturation'].default_value = 1.0
    streaks = group.nodes['streaks']
    streaks.inputs['Strength'].default_value = 0.34
    streaks.inputs['Threshold'].default_value = 2.0
    # Colour modulation splits the streaks into spectral fringes. That is the
    # one effect in the chain that invents hue outright, so it goes to zero.
    streaks.inputs['Color Modulation'].default_value = 0.0


def damped_orbit(center, distance, period):
    """Bake a critically damped spring in its periodic steady state.

    The exact constant-target spring update is stable at this timestep. Eight
    warm-up cycles remove the initial transient; indexing one settled period
    modulo its length then closes both position and velocity at the loop.
    Source frames play at 2x speed, hence 48 simulation steps per output second.
    """
    dt, omega = 1.0 / 48.0, 1.6
    decay = math.exp(-omega * dt)

    def desired(index):
        turn = 2 * math.pi * (index % period) / period
        az = math.radians(LOOP_AZIMUTH + LOOP_AZIMUTH_SWAY * math.sin(turn))
        el = math.radians(LOOP_ELEVATION + LOOP_ELEVATION_SWAY * math.sin(turn))
        return center + Vector((math.cos(az) * math.cos(el),
                                math.sin(az) * math.cos(el), math.sin(el))) * distance

    position, velocity = desired(0), Vector((0, 0, 0))
    path = []
    for index in range(-8 * period, period):
        target = desired(index)
        delta = position - target
        impulse = velocity + omega * delta
        position = target + (delta + impulse * dt) * decay
        velocity = (velocity - omega * impulse * dt) * decay
        if index >= 0:
            path.append(position.copy())
    return path


def build_loop_camera(scene, name, first, last, period, phase0):
    """Keep the weld framed with a small, spring-damped camera drift."""
    aim = scene.objects.get('AMR loop aim')
    if aim is None:
        aim = bpy.data.objects.new('AMR loop aim', None)
        aim.empty_display_size = 0.05
        scene.collection.objects.link(aim)
    aim.animation_data_clear()
    # Look between the contact patch and attached torch. This is a stable weld
    # station coordinate: rapid retractions cannot drag the camera away.
    center = Vector(weld_look.ANCHOR) + Vector((-0.12, 0, 0.08))
    aim.location = center

    camera = scene.objects.get(name)
    if camera is None:
        camera = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        scene.collection.objects.link(camera)
    camera.data.type = 'PERSP'
    camera.data.sensor_width = 36
    camera.data.sensor_height = 36
    camera.data.sensor_fit = ('VERTICAL' if scene.render.resolution_y >
                              scene.render.resolution_x else 'HORIZONTAL')
    camera.data.lens = 35.0
    camera.data.clip_start = 0.01
    camera.data.clip_end = 200
    camera.data.dof.use_dof = True
    camera.data.dof.aperture_fstop = 6.3
    camera.data.dof.focus_object = aim

    camera.constraints.clear()
    track = camera.constraints.new('TRACK_TO')
    track.target = aim
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'

    camera.animation_data_clear()
    distance = 2.10 if scene.render.resolution_y > scene.render.resolution_x else 1.65
    path = damped_orbit(center, distance, period)
    for frame in range(first, last + 1):
        camera.location = path[(frame - phase0) % period]
        camera.keyframe_insert('location', frame=frame)
    for curve in [c for layer in camera.animation_data.action.layers
                  for strip in layer.strips for cb in strip.channelbags
                  for c in cb.fcurves]:
        for key in curve.keyframe_points:
            key.interpolation = 'LINEAR'
    scene.camera = camera
    return camera


def periodic_spline(times, values, period):
    """Monotone cubic through beats on a circle of `period` frames.

    Fritsch-Carlson (PCHIP) slopes: a run of equal beats stays flat and no
    segment overshoots its neighbours, so a held close-up really holds and the
    lens and distance never leave their keyed range. The beat after the last
    is the first one again, one period on, which is what closes the loop.
    """
    count = len(times)
    t = list(times) + [times[0] + period]
    v = list(values) + [values[0]]
    width = [t[i + 1] - t[i] for i in range(count)]
    secant = [(v[i + 1] - v[i]) / width[i] for i in range(count)]
    slope = []
    for i in range(count):
        before, after = secant[i - 1], secant[i]
        if before * after <= 0:
            slope.append(0.0)
            continue
        w1 = 2 * width[i] + width[i - 1]
        w2 = width[i] + 2 * width[i - 1]
        slope.append((w1 + w2) / (w1 / before + w2 / after))
    slope.append(slope[0])

    def at(x):
        x %= period
        i = max(k for k in range(count) if t[k] <= x)
        h = width[i]
        s = (x - t[i]) / h
        return ((2 * s**3 - 3 * s**2 + 1) * v[i] + (s**3 - 2 * s**2 + s) * h * slope[i]
                + (-2 * s**3 + 3 * s**2) * v[i + 1] + (s**3 - s**2) * h * slope[i + 1])
    return at


def linear_keys(block):
    for curve in [c for layer in block.animation_data.action.layers
                  for strip in layer.strips for cb in strip.channelbags
                  for c in cb.fcurves]:
        for key in curve.keyframe_points:
            key.interpolation = 'LINEAR'


def positioner_sweep(scene, first, last, step=4):
    """Degrees J9 turns over the window, and the frames where it moves.

    J7 and J8 are measured against J9, so their figure is the rotisserie roll
    alone rather than the roll plus the station swap they ride on.
    """
    names = ('J9', 'J7', 'J8')
    controls = {name: scene.objects.get(f'RIG / {name}') for name in names}
    missing = [name for name, obj in controls.items() if obj is None]
    if missing:
        raise RuntimeError(f'positioner controls not found: {missing}')
    total = dict.fromkeys(names, 0.0)
    moving = []
    previous = {}
    for frame in range(first, last + 1, step):
        scene.frame_set(frame)
        j9 = controls['J9'].matrix_world.to_quaternion()
        poses = {'J9': j9}
        for name in ('J7', 'J8'):
            poses[name] = j9.inverted() @ controls[name].matrix_world.to_quaternion()
        for name, pose in poses.items():
            if name in previous:
                angle = previous[name].rotation_difference(pose).angle
                angle = math.degrees(min(angle, 2 * math.pi - angle))
                total[name] += angle
                if name == 'J9' and angle > 0.05:
                    moving.append(frame)
            previous[name] = pose
    span = (moving[0] - step, moving[-1]) if moving else None
    return total, span


def build_hero_camera(scene, name, first, last, period, start, portrait):
    """Open on the weld, pull out to the cell for the swap, and come back.

    The weld point is read from the scene at the window's first frame rather
    than hard-coded: the arc is struck there, travelling seam 2. The arc
    object itself never drives the camera, because it parks at the origin
    between passes. The close-up aims a third of the way from the arc to the
    copper nozzle, so the arc, the wire and the nozzle tip share the shallow
    focus.

    Every pose is baked per source frame with linear keys from
    `periodic_spline`, the same way the loop camera is, so the frame after the
    window repeats the first pose exactly.
    """
    arc = scene.objects[ARC]
    scene.frame_set(start)
    bpy.context.view_layer.update()
    weld = arc.matrix_world.translation.copy()
    if (weld - Vector(weld_look.ANCHOR)).length > 0.5:
        raise RuntimeError(f'arc is not at the weld on frame {start}: {tuple(weld)}')
    nozzle = scene.objects.get('MIG copper nozzle - website dimensions')
    if nozzle is not None:
        corners = [nozzle.matrix_world @ Vector(c) for c in nozzle.bound_box]
        middle = sum(corners, Vector((0, 0, 0))) / len(corners)
        weld = weld.lerp(middle, 0.33)

    setup = HERO['portrait' if portrait else 'landscape']
    cell = Vector(setup['cell'])
    beats = setup['beats']
    times = [beat[0] for beat in beats]

    def linear(k):
        return periodic_spline(times, [beat[k] for beat in beats], period)

    def logarithmic(k):
        # Distance, lens and f-stop move on a log scale so a zoom reads evenly
        # from 85 mm down to 30 rather than rushing through the long end.
        curve = periodic_spline(times, [math.log(beat[k]) for beat in beats], period)
        return lambda x: math.exp(curve(x))

    curves = [linear(1), linear(2), linear(6),
              logarithmic(3), logarithmic(4), logarithmic(5)]

    aim = scene.objects.get('AMR hero aim')
    if aim is None:
        aim = bpy.data.objects.new('AMR hero aim', None)
        aim.empty_display_size = 0.05
        scene.collection.objects.link(aim)
    aim.animation_data_clear()

    camera = scene.objects.get(name)
    if camera is None:
        camera = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        scene.collection.objects.link(camera)
    camera.data.animation_data_clear()
    camera.data.type = 'PERSP'
    camera.data.sensor_width = 36
    camera.data.sensor_height = 36
    camera.data.sensor_fit = 'VERTICAL' if portrait else 'HORIZONTAL'
    camera.data.clip_start = 0.01
    camera.data.clip_end = 200
    camera.data.dof.use_dof = True
    camera.data.dof.focus_object = aim

    camera.constraints.clear()
    track = camera.constraints.new('TRACK_TO')
    track.target = aim
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'

    camera.animation_data_clear()
    path = []
    for frame in range(first, last + 1):
        x = (frame - start) % period
        az, el, mix, distance, lens, fstop = (curve(x) for curve in curves)
        target = weld.lerp(cell, mix)
        a, e = math.radians(az), math.radians(el)
        camera.location = target + Vector((math.cos(a) * math.cos(e),
                                           math.sin(a) * math.cos(e),
                                           math.sin(e))) * distance
        aim.location = target
        camera.data.lens = lens
        camera.data.dof.aperture_fstop = fstop
        camera.keyframe_insert('location', frame=frame)
        aim.keyframe_insert('location', frame=frame)
        camera.data.keyframe_insert('lens', frame=frame)
        camera.data.keyframe_insert('dof.aperture_fstop', frame=frame)
        path.append(camera.location.copy())
    for block in (camera, aim, camera.data):
        linear_keys(block)
    scene.camera = camera
    return camera, path


def build_camera(scene, name, framing, start, end):
    arc = scene.objects[ARC]
    camera = scene.objects.get(name)
    if camera is None:
        camera = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        scene.collection.objects.link(camera)
    camera.data.type = 'PERSP'
    camera.data.sensor_width = 36
    camera.data.lens = framing['lens']
    camera.data.clip_start = 0.01
    camera.data.clip_end = 200
    camera.data.dof.use_dof = True
    camera.data.dof.aperture_fstop = framing['fstop']
    camera.data.dof.focus_object = arc

    camera.constraints.clear()
    track = camera.constraints.new('TRACK_TO')
    track.target = arc
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'

    # Orbit about where the arc sits when the shot opens, not about the arc
    # itself: the TCP creeps 24 cm along the seam during the pass and an orbit
    # anchored to a moving target wanders with it.
    scene.frame_set(start)
    bpy.context.view_layer.update()
    anchor = Vector(arc.matrix_world.translation)

    camera.animation_data_clear()
    for frame, az, el, dist in ((start, framing['az'][0], framing['el'][0],
                                 framing['d'][0]),
                                (end, framing['az'][1], framing['el'][1],
                                 framing['d'][1])):
        a, e = math.radians(az), math.radians(el)
        camera.location = anchor + Vector((math.cos(a) * math.cos(e),
                                           math.sin(a) * math.cos(e),
                                           math.sin(e))) * dist
        camera.keyframe_insert('location', frame=frame)
    for curve in [c for layer in camera.animation_data.action.layers
                  for strip in layer.strips for cb in strip.channelbags
                  for c in cb.fcurves]:
        for key in curve.keyframe_points:
            key.interpolation = 'BEZIER'
            key.easing = 'EASE_IN_OUT'
    scene.camera = camera
    return camera


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', help='comma-separated frames to render as stills')
    parser.add_argument('--framings', default=SHOT,
                        help='comma-separated keys from FRAMINGS')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--loop', action='store_true',
                      help='the repeating robot-following pan, LOOP_START..LOOP_END')
    mode.add_argument('--hero', action='store_true',
                      help='weld close-up, cell reveal and return over the loop window')
    parser.add_argument('--start', type=int)
    parser.add_argument('--end', type=int)
    parser.add_argument('--out', default=DEFAULT_OUT)
    parser.add_argument('--samples', type=int, default=110)
    parser.add_argument('--res', type=int, default=1920)
    parser.add_argument('--portrait', action='store_true',
                        help='render a dedicated 9:16 camera composition')
    parser.add_argument('--step', type=int, default=1,
                        help='source frame stride; step 2 at 24 fps is 2x motion')
    parser.add_argument('--engine', choices=('CYCLES', 'BLENDER_EEVEE'),
                        default='CYCLES', help='Blender rendering engine')
    cell = parser.add_mutually_exclusive_group()
    cell.add_argument('--hide-cell', action='store_true',
                      help='render without the enclosure and what hangs off it '
                           '(the default for --hero)')
    cell.add_argument('--show-cell', action='store_true',
                      help='keep the enclosure in a --hero render')
    args = parser.parse_args(argv)
    if args.show_cell and not args.hero:
        parser.error('--show-cell only applies to --hero; the cell already shows')
    looping = args.loop or args.hero
    if args.start is None:
        args.start = LOOP_START if looping else START
    if args.end is None:
        args.end = LOOP_END if looping else END
    args.out = os.path.abspath(args.out)
    public = os.path.join(SITE, 'public')
    if os.path.normcase(args.out + os.sep).startswith(os.path.normcase(public + os.sep)):
        parser.error('render frames belong outside public/; encode_landing.py publishes them')

    scene = bpy.data.scenes[SCENE]
    for window in bpy.context.window_manager.windows:
        window.scene = scene

    weld_look.apply(scene, resolution=args.res)
    # The hero is the landing page video: the arms, floor, positioner and
    # parts on their own read better than the cell around them.
    if args.hide_cell or (args.hero and not args.show_cell):
        hide_cell(scene)
        print('CELL hidden')
    else:
        print('CELL shown')
    scene.render.engine = args.engine
    if args.portrait:
        scene.render.resolution_x = int(args.res * 9 / 16)
        scene.render.resolution_y = args.res
    if args.step < 1:
        parser.error('--step must be positive')
    build_scifi_lighting(scene,
                         period=LOOP_PERIOD if looping else None,
                         start=LOOP_PHASE0)
    if args.hero:
        # The camera comes first: its path sizes the haze box.
        sweep, span = positioner_sweep(scene, LOOP_START, LOOP_END)
        print(f'POSITIONER J9 {sweep["J9"]:.1f} deg (frames {span}), '
              f'J7 {sweep["J7"]:.1f} deg, J8 {sweep["J8"]:.1f} deg')
        if sweep['J9'] < HERO_MIN_J9_SWEEP:
            raise RuntimeError('the H-frame does not turn in the loop window; '
                               'the hero reveal is timed around that swap')
        _, path = build_hero_camera(scene, 'AMR hero cam', LOOP_START - 2,
                                    LOOP_END + 2, LOOP_PERIOD, LOOP_START,
                                    args.portrait)
        build_haze(scene, wide=True, enclose=path)
    else:
        build_haze(scene, wide=args.loop)
    neutralise_arc(scene)
    build_world(scene)
    push_glare(scene)

    scene.view_settings.exposure = -0.95
    scene.cycles.samples = args.samples
    scene.render.image_settings.file_format = 'PNG'
    os.makedirs(args.out, exist_ok=True)
    print(f'FPS: {scene.render.fps / scene.render.fps_base:.3f}')

    if args.probe:
        keys = ['H'] if args.hero else ['L'] if args.loop else args.framings.split(',')
        for key in keys:
            if args.loop:
                build_loop_camera(scene, 'AMR loop cam', LOOP_START - 2,
                          LOOP_END + 2, LOOP_PERIOD, LOOP_PHASE0)
            elif not args.hero:
                build_camera(scene, f'AMR scifi cam {key}', FRAMINGS[key],
                             args.start, args.end)
            for frame in (int(f) for f in args.probe.split(',')):
                scene.frame_set(frame)
                scene.render.filepath = os.path.join(
                    args.out, f'probe_{key}_{frame}.png')
                started = time.time()
                bpy.ops.render.render(write_still=True)
                print(f'PROBE {key} {frame}: {time.time() - started:.1f}s '
                      f'-> {scene.render.filepath}')
        return

    if args.loop:
        build_loop_camera(scene, 'AMR loop cam', LOOP_START - 2,
                          LOOP_END + 2, LOOP_PERIOD, LOOP_PHASE0)
    elif not args.hero:
        build_camera(scene, 'AMR scifi cam', FRAMINGS[SHOT],
                     args.start, args.end)
    scene.frame_start = args.start
    scene.frame_end = args.end
    scene.frame_step = args.step
    scene.render.filepath = os.path.join(args.out, 'f_')
    count = len(range(args.start, args.end + 1, args.step))
    started = time.time()
    bpy.ops.render.render(animation=True)
    elapsed = time.time() - started
    print(f'RENDER {count} frames in {elapsed:.1f}s '
          f'({elapsed / count:.2f}s/frame) -> {args.out}')


if __name__ == '__main__':
    main()
