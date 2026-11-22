"""Check the gathered buildrobots.us Blender sources.

    python blender/buildrobots/verify_sources.py [--blender PATH]

Without --blender: every file in SHA256SUMS exists and matches its hash.
A Git LFS pointer counts as present only when its oid matches; it is reported
separately so a pointer is never mistaken for a scene. With --blender: every
real .blend opens read-only with no linked libraries or missing files, and the
scene verify scripts pass. Nothing is saved, rendered or written.
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
POINTER = b"version https://git-lfs.github.com/spec/v1"

# Scene -> verify script, relative to HERE. ai-chips.blend is the preserved
# original input, so it only gets the dependency check.
VERIFY = {
    "components/ai-chips/ai-chips-loop.blend": "component-renders/verify_scene.py",
    "components/batteries/batteries.blend": "component-renders/verify_scene.py",
    "war-machine/war-machine.blend": "../../buildrobots/v1/blender/verify.py",
    "components/h-frame/h-frame-loop.blend": "components/h-frame/verify_loop.py",
    "components/h-frame/h-frame-portrait.blend": "components/h-frame/verify_loop.py",
}

VERIFY_ARGS = {
    "components/h-frame/h-frame-portrait.blend": [
        "--source", str(HERE / "components/h-frame/h-frame.blend"),
        "--loop", str(HERE / "components/h-frame/h-frame-portrait.blend"), "--portrait",
    ],
    "components/h-frame/h-frame-loop.blend": [
        "--source", str(HERE / "components/h-frame/h-frame.blend"),
        "--loop", str(HERE / "components/h-frame/h-frame-loop.blend"),
    ],
}


def sha256(path):
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def pointer_oid(path):
    with path.open("rb") as fh:
        head = fh.read(200)
    if not head.startswith(POINTER):
        return None
    for line in head.decode("ascii", "replace").splitlines():
        if line.startswith("oid sha256:"):
            return line.split(":", 1)[1].strip()
    return ""


def check_hashes():
    errors, real, pointers = [], [], []
    for line in (HERE / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, rel = line.split("  ", 1)
        path = HERE / rel
        if not path.is_file():
            errors.append(f"missing {rel}")
            continue
        oid = pointer_oid(path)
        if oid is not None:
            (pointers if oid == digest else errors).append(rel if oid == digest else f"pointer oid mismatch {rel}")
        elif sha256(path) != digest:
            errors.append(f"hash mismatch {rel}")
        else:
            real.append(rel)
    manifest = json.loads((HERE / "MANIFEST.json").read_text(encoding="utf-8"))
    listed = {c["path"] for c in manifest["copied"]}
    summed = set(real) | set(pointers) | {e.split(" ")[-1] for e in errors}
    if listed != summed:
        errors.append(f"MANIFEST.json and SHA256SUMS disagree: {sorted(listed ^ summed)}")
    for usage in manifest["website_usage"]:
        if not (HERE / usage["scene"]).is_file():
            errors.append(f"website scene missing: {usage['scene']}")
    return errors, real, pointers


def run_blender(blender, scene, script, extra=()):
    cmd = [blender, "-b", "--factory-startup", "--disable-autoexec", str(scene),
           "--python-exit-code", "1", "--python", str(script)]
    if extra:
        cmd += ["--", *extra]
    result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    out = result.stdout + result.stderr
    lines = [l for l in out.splitlines() if l.startswith(("CHECK_BLEND", "PASS", "Traceback", "AssertionError", "Error"))]
    return result.returncode, lines


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--blender")
    args = parser.parse_args()
    errors, real, pointers = check_hashes()
    print(f"hashes: {len(real)} real files match, {len(pointers)} LFS pointers match, {len(errors)} errors")
    if args.blender:
        for rel in sorted(r for r in real if r.endswith(".blend")):
            scene = HERE / rel
            scripts = [HERE / "check_blend.py"]
            if rel in VERIFY:
                scripts.append((HERE / VERIFY[rel]).resolve())
            elif (scene.parent / "verify.py").is_file():
                scripts.append(scene.parent / "verify.py")
            for script in scripts:
                extra = VERIFY_ARGS.get(rel, ()) if script == (HERE / VERIFY.get(rel, "")).resolve() else ()
                code, lines = run_blender(args.blender, scene, script, extra)
                status = "ok" if code == 0 else "FAIL"
                print(f"{status} {rel} :: {script.relative_to(ROOT).as_posix()}")
                for line in lines:
                    print("   " + line[:400])
                if code:
                    errors.append(f"blender check failed: {rel} with {script.name}")
        for rel in sorted(p for p in pointers if p.endswith(".blend")):
            print(f"skipped {rel}: LFS pointer in this checkout (run git lfs pull)")
    for error in errors:
        print("ERROR " + error)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
