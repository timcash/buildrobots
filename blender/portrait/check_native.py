"""Portable CLI entry for the read-only Blender validation (no render)."""
from pathlib import Path
import os
import shutil
import subprocess

root=Path(__file__).resolve().parent
blender=os.environ.get('BLENDER') or shutil.which('blender')
if not blender:
    candidate=Path('C:/Program Files/Blender Foundation/Blender 5.1/blender.exe')
    if candidate.is_file():
        blender=str(candidate)
if not blender:
    raise SystemExit('Set BLENDER to Blender 5.1.2 or newer')
subprocess.run([blender,'-b','--disable-autoexec','--python-exit-code','1',
                '--python',str(root/'verify_native.py'),'--',str(root.parent)],check=True)
