# Edge AI module

`ai-chips-loop.blend` is the prepared editable 1280 x 1024, 24 fps scene.
Frames 1-240 form a ten-second loop; frame 241 is the identical closure pose.
The original `ai-chips.blend` and `create_ai_chips.py` are preserved unchanged.
`create_scene.py` rebuilds the original procedural geometry, extracts its packed
Saira font, adjusts timing and framing, and fixes the closing caption hold.

The animation separates the carrier board, chip package, accelerator and memory,
thermal interface, and finned heat sink. Blue highlights and markers explain
sensor input, on-device inference, memory traffic, and heat removal. Geometry,
layout and timing are illustrative. This is not supplier CAD or a statement of
product specifications, fabrication details or measured performance.

Rebuild the editable scene from the repository root (does not render):

```powershell
blender -b --disable-autoexec --python-exit-code 1 --python blender/ai-chips/create_scene.py -- --output blender/ai-chips/ai-chips-loop.blend
blender -b --disable-autoexec blender/ai-chips/ai-chips-loop.blend --python-exit-code 1 --python blender/component-renders/verify_scene.py -- --report blender/component-renders/evidence/ai-chips-scene.json
```

Blender 5.1.2 was used for scene preparation. Materials and the Saira font are
packed or procedural; see `Saira-OFL.txt`. No assets were downloaded for this task.
Rendering must run on build-1; follow `../component-renders/README.md`.
The [MP4](../../renders/ai-chips/ai-chips-loop.mp4) and [poster](../../renders/ai-chips/ai-chips-poster.png) were rendered on build-1 and passed media validation and decoded-pixel review. See the validation evidence alongside the outputs.
