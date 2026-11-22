"""Encode and validate H-frame PNG masters using local FFmpeg; never renders.

Writes a fresh staging folder, then optionally installs only the six canonical
H-frame media files and the H-frame entry in component-media.json. No Utah files
are read or written. Inspect the staged evidence before using --install-only.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

START, CLOSURE, STEP, COUNT, FPS = 1018, 2124, 2, 553, 24
SAMPLES = [0, 5, 26, 46, 121, 176, 216, 306, 366, 431, 496, 551, 552]


def run(command):
    result = subprocess.run([str(c) for c in command], capture_output=True)
    if result.returncode:
        raise RuntimeError(f'{command[0]} failed ({result.returncode}): '
                           + result.stderr.decode(errors='replace')[-2000:])
    return result.stdout


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def probe(path):
    data = json.loads(run(['ffprobe','-v','error','-count_frames','-select_streams','v:0',
                          '-show_entries','stream=codec_name,profile,width,height,r_frame_rate,pix_fmt,nb_read_frames:format=duration,size,bit_rate',
                          '-of','json',path]))
    stream = data['streams'][0]
    return dict(codec=stream['codec_name'], profile=stream.get('profile'),
                pixelFormat=stream['pix_fmt'], width=stream['width'], height=stream['height'],
                fps=stream['r_frame_rate'], duration=float(data['format']['duration']),
                bytes=int(data['format']['size']), bitRate=int(data['format']['bit_rate']),
                frames=int(stream['nb_read_frames']))


def pixels(path, frame=None):
    command = ['ffmpeg','-v','error','-i',path]
    if frame is not None:
        command += ['-vf',f'select=eq(n\\,{frame})']
    return run(command+['-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'])


def mad(a,b):
    assert len(a) == len(b) and a
    return sum(abs(x-y) for x,y in zip(a,b))/len(a)


def encode(frames, output):
    output.mkdir(parents=True, exist_ok=False)
    evidence = output/'validation'
    evidence.mkdir()
    images = [frames/f'frame_{f:04d}.png' for f in range(START,CLOSURE+1,STEP)]
    assert len(images) == COUNT+1 and all(p.is_file() for p in images), 'Incomplete masters'
    concat = output/'encode-input.txt'
    concat.write_text(''.join(f"file '{p.resolve().as_posix()}'\n" for p in images[:-1]),encoding='utf-8')
    master = output/'h-frame-loop.mp4'
    command = ['ffmpeg','-v','error','-n','-r',str(FPS),'-f','concat','-safe','0','-i',concat,
               '-an','-sn','-dn','-map_metadata','-1','-c:v','libx264','-threads','6',
               '-preset','slow','-crf','17','-profile:v','high','-level:v','4.0',
               '-pix_fmt','yuv420p','-g','48','-keyint_min','48','-sc_threshold','0',
               '-movflags','+faststart',master]
    run(command)
    run(['ffmpeg','-v','error','-n','-i',images[0],'-frames:v','1','-q:v','2',output/'h-frame-poster.jpg'])
    info = probe(master)
    entry = dict(master=dict(path='media/h-frame-loop.mp4',sha256=sha(master),
                             **{k:v for k,v in info.items() if k != 'frames'}),renditions={})
    # Preserve the subtle overview seam through both web compression passes.
    for name,width,crf in [('small',720,20),('large',1280,22)]:
        video,poster = f'component-h-frame-{name}.mp4',f'component-h-frame-{name}.jpg'
        scale = f'scale=min({width}\\,iw):-2:flags=lanczos'
        run(['ffmpeg','-v','error','-n','-i',master,'-an','-sn','-dn','-map_metadata','-1',
             '-vf',scale,'-c:v','libx264','-threads','6','-preset','slow','-crf',str(crf),
             '-profile:v','high','-level:v','4.0','-pix_fmt','yuv420p','-g','48',
             '-keyint_min','48','-sc_threshold','0','-movflags','+faststart',output/video])
        run(['ffmpeg','-v','error','-n','-i',master,'-vf',scale,'-frames:v','1','-q:v','4',output/poster])
        rendition = probe(output/video)
        entry['renditions'][name] = dict(video=f'media/{video}',poster=f'media/{poster}',
              **{k:rendition[k] for k in ('width','height','codec','profile','fps','duration','bytes')},
              posterBytes=(output/poster).stat().st_size,sha256=sha(output/video))
    (output/'component-media-entry.json').write_text(json.dumps(entry,indent=2)+'\n')
    validation = {}
    for video in [master,output/'component-h-frame-small.mp4',output/'component-h-frame-large.mp4']:
        media = probe(video)
        assert media['codec'] == 'h264' and media['pixelFormat'] == 'yuv420p'
        assert media['frames'] == COUNT and media['fps'] == '24/1'
        assert abs(media['duration']-COUNT/FPS) < .001
        assert media['width'] in (720,1280)
        run(['ffmpeg','-v','error','-i',video,'-f','null','-'])
        header = video.read_bytes()
        assert header[4:8] == b'ftyp' and header.index(b'moov') < header.index(b'mdat')
        first,last = pixels(video,0),pixels(video,COUNT-1)
        previous,following = pixels(video,COUNT-2),pixels(video,1)
        seam = mad(last,first)
        assert seam < 1.5, (video,seam)
        validation[video.name] = dict(**media,sha256=sha(video),full_decode='PASS',faststart=True,
             seam_mad=seam,adjacent_mad_before=mad(previous,last),adjacent_mad_after=mad(first,following))
    decoded = []
    for index in SAMPLES:
        target = evidence/f'decoded-{index+1:04d}.png'
        run(['ffmpeg','-v','error','-n','-i',master,'-vf',f'select=eq(n\\,{index})','-frames:v','1',target])
        decoded.append(target)
    selection = '+'.join(f'eq(n\\,{i})' for i in SAMPLES)
    run(['ffmpeg','-v','error','-n','-i',master,'-vf',
         f'select={selection},scale=400:225,tile=4x4:nb_frames={len(SAMPLES)}:padding=4:margin=4:color=0xebebeb',
         '-frames:v','1',evidence/'contact-sheet.png'])
    run(['ffmpeg','-v','error','-n','-i',decoded[-1],'-i',decoded[0],
         '-filter_complex','[0:v][1:v]hstack=inputs=2','-frames:v','1',evidence/'loop-seam.png'])
    for frame in (START,CLOSURE):
        shutil.copy2(frames/f'frame_{frame:04d}.png',evidence/f'master-{frame}.png')
    closure = mad(pixels(images[0]),pixels(images[-1]))
    assert closure < .75, closure
    first = pixels(decoded[0])
    motion = [mad(first,pixels(path)) for path in decoded[1:]]
    assert max(motion) > 10
    poster_mad = mad(first,pixels(output/'h-frame-poster.jpg'))
    assert poster_mad < 3
    # A short repeated-boundary clip makes the cut easy to inspect in a player.
    run(['ffmpeg','-v','error','-n','-i',master,'-filter_complex',
         '[0:v]split[a][b];[a]trim=start_frame=529:end_frame=553,setpts=PTS-STARTPTS[x];'
         '[b]trim=start_frame=0:end_frame=24,setpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=1:a=0[v]',
         '-map','[v]','-an','-c:v','libx264','-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',
         evidence/'seam-motion.mp4'])
    report = dict(status='automated checks PASS; visual review required',media=validation,
                  sample_encoded_frames=[i+1 for i in SAMPLES],
                  sample_source_frames=[START+STEP*i for i in SAMPLES],
                  motion_mad_from_opening=motion,master_closure_mad=closure,poster_opening_mad=poster_mad,
                  source_sha256=sha(Path(__file__).with_name('h-frame.blend')),
                  loop_sha256=sha(Path(__file__).with_name('h-frame-loop.blend')),
                  encode_script_sha256=sha(Path(__file__)),
                  ffmpeg=run(['ffmpeg','-version']).decode().splitlines()[0],
                  encode_command=[str(c) for c in command],closure_frame_excluded=True)
    (evidence/'media-validation.json').write_text(json.dumps(report,indent=2)+'\n')
    provenance = frames/'render-provenance.json'
    if provenance.exists():
        shutil.copy2(provenance,evidence/'render-provenance.json')
    print(f'PASS: 3 videos fully decoded, {COUNT} frames each; master closure MAD {closure:.4f}')


def install(output,site):
    # Require reviewed, successful evidence before changing canonical website media.
    report = json.loads((output/'validation/media-validation.json').read_text())
    review = json.loads((output/'validation/visual-review.json').read_text())
    assert review['status'] == 'PASS' and report['closure_frame_excluded']
    entry = json.loads((output/'component-media-entry.json').read_text())
    names = ['h-frame-loop.mp4','h-frame-poster.jpg'] + [
        f'component-h-frame-{name}.{ext}' for name in ('small','large') for ext in ('mp4','jpg')]
    for name in names:
        expected = review['reviewed_media_sha256'][name]
        assert sha(output/name) == expected, f'Media changed since review: {name}'
    for name in names:
        shutil.copy2(output/name,site/'public/media'/name)
    metadata = site/'src/data/component-media.json'
    data = json.loads(metadata.read_text())
    # A landscape refresh must retain independently reviewed native renditions.
    entry['renditions'] = {
        **data.get('h-frame', {}).get('renditions', {}),
        **entry['renditions'],
    }
    data['h-frame'] = entry
    metadata.write_text(json.dumps(data,indent=2)+'\n',encoding='utf-8',newline='\n')
    print('Installed six canonical H-frame media files and H-frame metadata only')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--frames',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--install-only',action='store_true')
    parser.add_argument('--site',type=Path)
    args = parser.parse_args()
    if args.install_only:
        assert args.site
        install(args.output,args.site)
    else:
        assert args.frames
        encode(args.frames,args.output)
