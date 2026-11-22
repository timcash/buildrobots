# Illustrative battery pack

`batteries.blend` is an editable procedural pack at 1280 x 1024 and 24 fps.
Frames 1-240 form a ten-second loop; frame 241 is the identical closure pose.
The cover lifts away from the tray to expose cylindrical cells, an insulating
carrier, busbars and sensing leads, a battery-management board, and a protected
power connector. Blue highlights explain storage, interconnection, and management
before the cover closes. All assemblies, captions and signal markers are editable.

This model was authored for this task from simple procedural geometry. It is
illustrative and not to scale. The cell count, conductor layout and flow markers
are explanatory rather than an electrical schematic. No supplier, cell chemistry,
voltage, capacity, current, series/parallel arrangement, certification or measured
performance is claimed. It is not an engineering or construction reference.

The packed Saira font comes from the preserved AI-chip scene and retains its
OFL license in `Saira-OFL.txt`. No external models, textures or downloads are used.

Rebuild the editable scene from the repository root (does not render):

```powershell
blender -b --disable-autoexec --python-exit-code 1 --python blender/batteries/create_scene.py -- --output blender/batteries/batteries.blend
blender -b --disable-autoexec blender/batteries/batteries.blend --python-exit-code 1 --python blender/component-renders/verify_scene.py -- --report blender/component-renders/evidence/batteries-scene.json
```

Blender 5.1.2 was used for scene preparation. Rendering must run on build-1;
follow `../component-renders/README.md`. The [MP4](../../renders/batteries/batteries-loop.mp4) and [poster](../../renders/batteries/batteries-poster.png) were rendered on build-1 and passed media validation and decoded-pixel review. See the validation evidence alongside the outputs.
