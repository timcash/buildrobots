"""Encode native portrait PNGs and install only the dedicated H-frame pair.

Fresh output only. Reuses the landscape encoder's probe/decode/metric helpers;
never resizes/crops landscape media or replaces the landscape manifest fields.
"""
import argparse
import json
from pathlib import Path
import shutil

from encode_validate_loop import COUNT, FPS, START, CLOSURE, STEP, SAMPLES, run, sha, probe, pixels, mad

VIDEO = 'component-h-frame-portrait.mp4'
POSTER = 'component-h-frame-portrait.jpg'
BUDGET = int(2.5 * 1024 * 1024)


def validate(video, poster):
    info = probe(video)
    assert (info['width'], info['height']) == (720, 1280), info
    assert info['codec'] == 'h264' and info['pixelFormat'] == 'yuv420p'
    assert info['frames'] == COUNT and info['fps'] == '24/1'
    assert abs(info['duration'] - COUNT / FPS) < .001
    assert info['bytes'] <= BUDGET, info['bytes']
    timing = json.loads(run(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', video]))['frames']
    assert len(timing) == COUNT
    assert all(abs(float(frame['best_effort_timestamp_time']) - index / FPS) < .000002
               for index, frame in enumerate(timing)), 'Irregular frame cadence'
    run(['ffmpeg', '-v', 'error', '-xerror', '-i', video, '-f', 'null', '-'])
    header = video.read_bytes()
    assert header[4:8] == b'ftyp' and header.index(b'moov') < header.index(b'mdat')
    first, last = pixels(video, 0), pixels(video, COUNT - 1)
    seam = mad(last, first)
    assert seam < 1.5, seam
    motion = [mad(first, pixels(video, index)) for index in (26, 121, 176, 306, 431)]
    assert max(motion) > 10, motion
    poster_info = json.loads(run(['ffprobe', '-v', 'error', '-show_entries',
        'stream=width,height', '-of', 'json', poster]))['streams'][0]
    assert (poster_info['width'], poster_info['height']) == (720, 1280)
    poster_error = mad(first, pixels(poster))
    assert poster_error < 3, poster_error
    return dict(**info, sha256=sha(video), poster_sha256=sha(poster),
        full_decode='PASS', cadence='553 uniformly spaced presentation timestamps', faststart=True, seam_mad=seam,
        adjacent_mad_before=mad(pixels(video, COUNT - 2), last),
        adjacent_mad_after=mad(first, pixels(video, 1)),
        motion_mad_from_opening=motion, poster_opening_mad=poster_error)


def encode(frames, output):
    provenance = json.loads((frames / 'render-provenance.json').read_text(encoding='utf-8'))
    assert provenance['dimensions'] == [720, 1280]
    assert provenance['device'] == 'OPTIX' and provenance['samples'] == 32
    images = [frames / f'frame_{f:04d}.png' for f in range(START, CLOSURE + 1, STEP)]
    assert len(images) == COUNT + 1 and all(p.is_file() for p in images)
    # Assembly hashes bind every encoded PNG to its transferred GPU batch.
    assert set(provenance['sha256']) == {p.name for p in images}
    assert all(sha(p) == provenance['sha256'][p.name] for p in images)
    output.mkdir(parents=True, exist_ok=False)
    evidence = output / 'validation'
    evidence.mkdir()
    concat = output / 'encode-input.txt'
    concat.write_text(''.join(f"file '{p.resolve().as_posix()}'\n" for p in images[:-1]), encoding='utf-8')
    command = ['ffmpeg', '-v', 'error', '-xerror', '-n', '-r', str(FPS), '-f', 'concat',
        '-safe', '0', '-i', concat, '-an', '-sn', '-dn', '-map_metadata', '-1',
        '-c:v', 'libx264', '-threads', '6', '-preset', 'slow', '-crf', '22',
        '-profile:v', 'high', '-level:v', '4.0', '-pix_fmt', 'yuv420p', '-g', '48',
        '-keyint_min', '48', '-sc_threshold', '0', '-movflags', '+faststart', output / VIDEO]
    run(command)
    run(['ffmpeg', '-v', 'error', '-n', '-i', images[0], '-frames:v', '1', '-q:v', '2', output / POSTER])
    media = validate(output / VIDEO, output / POSTER)
    closure = mad(pixels(images[0]), pixels(images[-1]))
    assert closure < .75, closure
    entry = dict(video=f'media/{VIDEO}', poster=f'media/{POSTER}',
        **{k: media[k] for k in ('width', 'height', 'codec', 'profile', 'fps', 'duration', 'bytes')},
        posterBytes=(output / POSTER).stat().st_size, sha256=sha(output / VIDEO))
    (output / 'portrait-entry.json').write_text(json.dumps(entry, indent=2) + '\n')
    for index in SAMPLES:
        run(['ffmpeg', '-v', 'error', '-n', '-i', output / VIDEO, '-vf',
            f'select=eq(n\\,{index})', '-frames:v', '1', evidence / f'decoded-{index+1:04d}.png'])
    selection = '+'.join(f'eq(n\\,{i})' for i in SAMPLES)
    run(['ffmpeg', '-v', 'error', '-n', '-i', output / VIDEO, '-vf',
        f'select={selection},scale=180:320,tile=7x2:nb_frames={len(SAMPLES)}:padding=4:margin=4:color=0x888888',
        '-frames:v', '1', evidence / 'contact-sheet.png'])
    run(['ffmpeg', '-v', 'error', '-n', '-i', evidence / 'decoded-0553.png',
        '-i', evidence / 'decoded-0001.png', '-filter_complex', '[0:v][1:v]hstack=inputs=2',
        '-frames:v', '1', evidence / 'loop-seam.png'])
    run(['ffmpeg', '-v', 'error', '-n', '-i', output / VIDEO, '-filter_complex',
        '[0:v]split[a][b];[a]trim=start_frame=529:end_frame=553,setpts=PTS-STARTPTS[x];'
        '[b]trim=start_frame=0:end_frame=24,setpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=1:a=0[v]',
        '-map', '[v]', '-an', '-c:v', 'libx264', '-crf', '17', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', evidence / 'seam-motion.mp4'])
    for frame in (START, CLOSURE):
        shutil.copy2(frames / f'frame_{frame:04d}.png', evidence / f'master-{frame}.png')
    report = dict(status='automated checks PASS; visual review required', media={VIDEO: media},
        closure_frame_excluded=True, master_closure_mad=closure,
        source_sha256=sha(Path(__file__).with_name('h-frame.blend')),
        scene_sha256=sha(Path(__file__).with_name('h-frame-portrait.blend')),
        encode_script_sha256=sha(Path(__file__)), encode_command=[str(c) for c in command],
        ffmpeg=run(['ffmpeg', '-version']).decode().splitlines()[0],
        sample_encoded_frames=[i + 1 for i in SAMPLES],
        sample_source_frames=[START + STEP * i for i in SAMPLES])
    (evidence / 'media-validation.json').write_text(json.dumps(report, indent=2) + '\n')
    shutil.copy2(frames / 'render-provenance.json', evidence / 'render-provenance.json')
    print(f'PASS portrait: {media["bytes"]} bytes; seam {media["seam_mad"]:.4f}; closure {closure:.4f}')


def install(output, site):
    report = json.loads((output / 'validation/media-validation.json').read_text(encoding='utf-8'))
    review = json.loads((output / 'validation/visual-review.json').read_text(encoding='utf-8'))
    assert report['closure_frame_excluded'] and review['status'] == 'PASS'
    entry = json.loads((output / 'portrait-entry.json').read_text(encoding='utf-8'))
    for name in (VIDEO, POSTER):
        assert sha(output / name) == review['reviewed_media_sha256'][name]
    info = validate(output / VIDEO, output / POSTER)
    assert entry['sha256'] == info['sha256'] and entry['bytes'] == info['bytes']
    assert entry['posterBytes'] == (output / POSTER).stat().st_size
    metadata = site / 'src/data/component-media.json'
    data = json.loads(metadata.read_text(encoding='utf-8'))
    assert 'portrait' not in data['h-frame']['renditions'], 'Portrait already installed'
    for name in (VIDEO, POSTER):
        destination = site / 'public/media' / name
        assert not destination.exists(), destination
    for name in (VIDEO, POSTER):
        shutil.copy2(output / name, site / 'public/media' / name)
    data['h-frame']['renditions']['portrait'] = entry
    metadata.write_text(json.dumps(data, indent=2) + '\n', encoding='utf-8', newline='\n')
    print('Installed native H-frame portrait pair and renditions.portrait only')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--frames', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--install-only', action='store_true')
    parser.add_argument('--site', type=Path)
    args = parser.parse_args()
    if args.install_only:
        assert args.site
        install(args.output, args.site)
    else:
        assert args.frames
        encode(args.frames, args.output)
