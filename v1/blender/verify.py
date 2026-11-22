"""Read-only native validation: blender -b --disable-autoexec war-machine.blend -P verify.py."""
import bpy

scene = bpy.data.scenes['22 - War Machine ISO']
assert scene['AMR animation baked']
assert scene['Animation controls'] == 38
assert scene.frame_start == 1 and scene.frame_end == 2211
head = scene.objects['MIG welding head - AMR original']
assert head.parent['Cycle channel'] == 'W:flange'
assert not head.hide_render
assert scene.objects['MIG copper nozzle - website dimensions'].parent == head.parent
assert scene.objects['MIG electrode - to arc'].parent == head.parent
action = bpy.data.actions['War Machine / AMR full production loop']
assert sum(len(bag.fcurves) for layer in action.layers for strip in layer.strips for bag in strip.channelbags) == 353
flange = head.parent
scene.frame_set(145)
bpy.context.view_layer.update()
first = flange.matrix_world.copy()
scene.frame_set(577)
bpy.context.view_layer.update()
assert any(abs(first[r][c] - flange.matrix_world[r][c]) > .01 for r in range(4) for c in range(4))
print('PASS: native Blender file, 38 controls, 353 curves, moving welder, original MIG head, nozzle and electrode')
