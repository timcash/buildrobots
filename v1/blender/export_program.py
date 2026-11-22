"""Bake the War Machine cell's animation into a game program.

    & 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe' --background \
        --disable-autoexec blender/war-machine.blend --python blender/export_program.py

Writes two files next to the repository's Unreal assets:

  unreal/v1/assets/programs/advanced_metal_research_war_machine_cell.json
  unreal/v1/assets/programs/war_machine_cell_blender_check.json

The .blend is the authority for this cell's motion, not a planner. Both Rosie
1400 arms, the welder and the loader, are animated in one slotted action, and
the game's show pipeline is already generic over joint names: it walks the URDF
with whatever name->angle map a program gives it and bakes every link whose
transform changes. So a program that names only J1..J6 leaves the loader arm
standing still -- not because anything is missing in the game, but because
nobody ever told it where the loader's joints were. Naming LJ1..LJ6 here is the
whole fix.

How the angles come out
-----------------------
Each rig control is a pure rotation about one fixed axis with an identity rest
orientation; measured over the whole loop the rotation axis of every control
holds to 6e-8, which is float32 noise. That means an angle can be read straight
off the quaternion rather than decomposed from Euler angles, with no ambiguity
about order or gimbal:

    theta = 2 * atan2(dot(q.xyz, axis), q.w)

taken about the axis the URDF declares. If the rig turns the opposite way from
the URDF, the dot product is negative and theta comes out negative, which is
exactly right -- so the sign never has to be hardcoded. Every frame is checked
by rebuilding the quaternion from (axis, theta) and comparing; the export fails
rather than shipping a joint that is not a single-axis rotation.

The tool point
--------------
`Weld arc - animated TCP` sits at the real torch tip while an arc is struck, but
the action parks it at the world origin between passes and scales it to zero, so
its location cannot be used directly as a tool pose. Its offset in the welder
flange frame is constant to 1e-6 m across all 1628 welding frames, so that
offset is measured once and applied to the flange on every frame, welding or
not. The same scale gate gives `weld_on`.
"""

import json
import math
import os
import sys

import bpy
from mathutils import Quaternion, Vector

CHAIN = ["turret", "upper_arm", "elbow", "forearm", "wrist", "flange"]

# The axis each joint is declared to turn about, matching urdf/v1/war_machine.
# These are also rosie_1400's axes: the War Machine arms are that arm twice.
AXES = {
    1: (0.0, 0.0, 1.0),
    2: (0.0, 1.0, 0.0),
    3: (0.0, 1.0, 0.0),
    4: (1.0, 0.0, 0.0),
    5: (0.0, 1.0, 0.0),
    6: (1.0, 0.0, 0.0),
}

ARMS = (("Welder", "J"), ("Loader", "LJ"))

# The positioner. Each of these rig controls keeps its origin at its parent's
# origin and expresses "turn about a pivot somewhere else" as a matching
# translation, t = (I - R) p -- which is why they looked like sliding links and
# were first modelled as fixed. Solving that least squares over the whole loop
# recovers each pivot to under a micrometre: J9 is the 180-degree station swap
# the cell makes when a new part is loaded, J7 and J8 are the two rotisserie
# tables, half a metre either side of it exactly as rosie_1400_v3 has them.
#
# PIVOT is in world metres at rest and must stay in step with urdf/v1/war_machine:
# each joint's origin is its pivot, and each world-baked mesh is pulled back by
# the same amount. The Y of a Y-axis pivot is kinematically free; the table
# centre is used because it reads better than a fitted rounding error.
POSITIONER = {
    "J9": {"object": "RIG / J9", "axis": (0.0, 0.0, 1.0), "pivot": (1.7526, 0.6858, 0.0)},
    "J7": {"object": "RIG / J7", "axis": (0.0, 1.0, 0.0), "pivot": (1.2526, 0.6858, 0.6329)},
    "J8": {"object": "RIG / J8", "axis": (0.0, -1.0, 0.0), "pivot": (2.2526, 0.6858, 0.6329)},
}

# A point one metre out from each pivot, so the check fixture pins the link's
# rotation and not just its origin.
PROBE = Vector((1.0, 0.0, 0.0))

ARC = "Weld arc - animated TCP"
ARC_ON_SCALE = 0.006  # the action drives SCALE_X to 0.012 struck, 0.0 between passes
QUATERNION_TOLERANCE = 1e-5


def repo_root():
    here = os.path.dirname(os.path.abspath(bpy.data.filepath))
    root = os.path.abspath(os.path.join(here, "..", "..", ".."))
    if not os.path.isdir(os.path.join(root, "unreal", "v1")):
        raise SystemExit("cannot find the repository root from %s" % here)
    return root


def war_machine_scene():
    for scene in bpy.data.scenes:
        if "War Machine" in scene.name:
            return scene
    raise SystemExit("no War Machine scene in this .blend")


def joint_angle(obj, axis):
    """Angle of obj's local rotation about `axis`, or raise if it is not one."""
    q = obj.rotation_quaternion.normalized()
    a = Vector(axis).normalized()
    theta = 2.0 * math.atan2(Vector((q.x, q.y, q.z)).dot(a), q.w)
    rebuilt = Quaternion(a, theta)
    error = min(
        max(abs(rebuilt[i] - q[i]) for i in range(4)),
        max(abs(-rebuilt[i] - q[i]) for i in range(4)),
    )
    return theta, error


def main():
    root = repo_root()
    scene = war_machine_scene()
    bpy.context.window.scene = scene

    fps = scene.render.fps / scene.render.fps_base
    first, last = scene.frame_start, scene.frame_end

    controls = {}
    axis_for = {}
    for arm, prefix in ARMS:
        for index, link in enumerate(CHAIN, start=1):
            name = prefix + str(index)
            controls[name] = scene.objects["RIG / %s / %s" % (arm, link)]
            axis_for[name] = AXES[index]
    for name, spec in POSITIONER.items():
        controls[name] = scene.objects[spec["object"]]
        axis_for[name] = spec["axis"]

    joint_names = ([p + str(i) for _, p in ARMS for i in range(1, 7)]
                   + ["J9", "J7", "J8"])
    positioner_links = {"J9": "j9", "J7": "j7", "J8": "j8"}

    arc = scene.objects[ARC]
    welder_flange = scene.objects["RIG / Welder / flange"]
    loader_flange = scene.objects["RIG / Loader / flange"]

    # Measure the torch tip once, in the flange frame, from the struck frames.
    offsets = []
    for frame in range(first, last + 1):
        scene.frame_set(frame)
        if arc.scale.x > ARC_ON_SCALE:
            offsets.append(welder_flange.matrix_world.inverted() @ arc.matrix_world.translation)
    if not offsets:
        raise SystemExit("no welding frames: cannot locate the tool point")
    tool_offset = Vector(
        (
            sum(o.x for o in offsets) / len(offsets),
            sum(o.y for o in offsets) / len(offsets),
            sum(o.z for o in offsets) / len(offsets),
        )
    )
    drift = max((o - tool_offset).length for o in offsets)
    if drift > 1e-4:
        raise SystemExit("the tool point moves in the flange frame by %.6f m" % drift)
    print("tool offset in flange frame: %s (drift %.2e m over %d struck frames)"
          % (tuple(round(v, 6) for v in tool_offset), drift, len(offsets)))

    rows = []
    checks = []
    worst_quaternion = 0.0
    for frame in range(first, last + 1):
        scene.frame_set(frame)
        positions = []
        for name in joint_names:
            axis = axis_for[name]
            theta, error = joint_angle(controls[name], axis)
            worst_quaternion = max(worst_quaternion, error)
            if error > QUATERNION_TOLERANCE:
                raise SystemExit(
                    "%s at frame %d is not a rotation about %s (error %.3e)"
                    % (name, frame, axis, error))
            positions.append(theta)

        tool = welder_flange.matrix_world @ tool_offset
        weld_on = arc.scale.x > ARC_ON_SCALE
        rows.append({
            "index": frame - first,
            "time_s": (frame - first) / fps,
            "positions_rad": positions,
            "tool0_xyz_m": [tool.x, tool.y, tool.z],
            "target_xyz_m": [tool.x, tool.y, tool.z],
            "track_point_xyz_m": None,
            "tracking_error_m": 0.0,
            "weld_on": weld_on,
            "motion_phase": "weld" if weld_on else "move",
            # These points are already world metres for every frame. Left unset,
            # the show assumes the h_frame parent and re-bases the drawn path
            # through rosie_1400_v3's H-frame origin, which is not this cell's.
            "path_parent": "world",
        })

        # Sampled ground truth for the Go test: where Blender actually puts both
        # flanges, so the URDF's own forward kinematics can be held to it.
        if (frame - first) % 97 == 0:
            # For the positioner the control's own origin is a poor witness: it
            # sits on the parent and barely moves. Carry a point a metre out from
            # each pivot instead, which pins the link's rotation as well.
            probes = {}
            for name, spec in POSITIONER.items():
                rest = Vector(spec["pivot"]) + PROBE
                moved = controls[name].matrix_world @ rest
                probes[positioner_links[name]] = [moved.x, moved.y, moved.z]
            checks.append({
                "frame": frame,
                "index": frame - first,
                "positions_rad": positions,
                "welder_flange_xyz_m": list(welder_flange.matrix_world.translation),
                "loader_flange_xyz_m": list(loader_flange.matrix_world.translation),
                "tool0_xyz_m": [tool.x, tool.y, tool.z],
                "positioner_probe_xyz_m": probes,
            })

    program = {
        "joint_names": joint_names,
        "trajectory": rows,
        "path_kind": "table-box",
        "trajectory_method": "blender-baked-war-machine-cycle",
        "servo_mode": "CSP",
        "viewer_model": "war_machine",
    }
    programs = os.path.join(root, "unreal", "v1", "assets", "programs")
    program_path = os.path.join(programs, "advanced_metal_research_war_machine_cell.json")
    check_path = os.path.join(programs, "war_machine_cell_blender_check.json")
    with open(program_path, "w", encoding="utf-8") as handle:
        json.dump(program, handle, indent=1)
        handle.write("\n")
    with open(check_path, "w", encoding="utf-8") as handle:
        json.dump({
            "source": "buildrobots/v1/blender/war-machine.blend",
            "scene": scene.name,
            "fps": fps,
            "tool_offset_flange_m": list(tool_offset),
            "positioner_pivot_m": {positioner_links[n]: list(v["pivot"])
                                   for n, v in POSITIONER.items()},
            "positioner_probe_offset_m": list(PROBE),
            "samples": checks,
        }, handle, indent=1)
        handle.write("\n")

    moving = []
    for index, name in enumerate(joint_names):
        values = [row["positions_rad"][index] for row in rows]
        span = math.degrees(max(values) - min(values))
        moving.append("%s %.1f deg" % (name, span))
    print("rows: %d over %.6f s at %.4f fps" % (len(rows), rows[-1]["time_s"], fps))
    print("welding rows: %d" % sum(1 for row in rows if row["weld_on"]))
    print("joint travel: %s" % ", ".join(moving))
    print("worst quaternion reconstruction error: %.3e" % worst_quaternion)
    print("wrote %s" % program_path)
    print("wrote %s" % check_path)


main()
