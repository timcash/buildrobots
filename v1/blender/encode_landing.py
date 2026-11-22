"""Encode the two hero renders at 24 fps, taking source frames at stride two.

python encode_landing.py --desktop DESKTOP_DIR --portrait PORTRAIT_DIR \
    --out public/media --ffmpeg ffmpeg
"""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def encode(source, output, poster, ffmpeg):
    frames = [source / f'f_{frame:04d}.png' for frame in range(601, 1707, 2)]
    missing = [str(path) for path in frames if not path.is_file()]
    if missing:
        raise RuntimeError(f'Missing {len(missing)} render frames: {missing[:3]}')
    # image2 expects consecutive filenames; hard links avoid copying 553 PNGs.
    with tempfile.TemporaryDirectory(prefix='landing-encode-', dir=source.parent) as staging:
        for index, path in enumerate(frames):
            os.link(path, Path(staging) / f'f_{index:04d}.png')
        subprocess.run([ffmpeg, '-v', 'error', '-y', '-framerate', '24',
                        '-i', str(Path(staging) / 'f_%04d.png'), '-an',
                        '-c:v', 'libx264', '-preset', 'slow', '-crf', '21',
                        '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
                        str(output)], check=True)
    subprocess.run([ffmpeg, '-v', 'error', '-y', '-ss', '2', '-i', str(output),
                    '-frames:v', '1', '-q:v', '3', str(poster)], check=True)
    print(f'{output}: {len(frames)} frames, {len(frames) / 24:.6f}s')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--desktop', type=Path, required=True)
    parser.add_argument('--portrait', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--ffmpeg', default='ffmpeg')
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    for source, suffix in ((args.desktop, ''), (args.portrait, '-mobile')):
        encode(source.resolve(), args.out / f'war-machine-welding{suffix}.mp4',
               args.out / f'war-machine-poster{suffix}.jpg', args.ffmpeg)


if __name__ == '__main__':
    main()
