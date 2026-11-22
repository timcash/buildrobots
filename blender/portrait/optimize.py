"""Optimize and fully decode native portrait masters, then update nine entries.

python optimize.py --masters <downloaded scenes> --site buildrobots/v1
Requires FFmpeg/FFprobe on PATH. Never writes H-frame or landscape entries.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

IDS = ('servomotor','reducer','ethercat-servo-drive','industrial-camera',
       'industrial-fiber-laser','ai-chips','batteries','rosie','rosie-tasks')


def run(args):
    return subprocess.run(args,check=True,capture_output=True,text=True).stdout


if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--masters',type=Path,required=True)
    p.add_argument('--site',type=Path,required=True)
    args=p.parse_args()
    manifest=args.site/'src/data/component-media.json'
    data=json.loads(manifest.read_text())
    reserved=json.dumps(data['h-frame'],sort_keys=True)
    report=[]
    for name in IDS:
        folder=args.masters/name
        info=json.loads((folder/'framing.json').read_text())
        master=folder/f'{name}-portrait-master.mp4'
        video=args.site/f'public/media/component-{name}-portrait.mp4'
        poster=video.with_suffix('.jpg')
        run(['ffmpeg','-v','error','-y','-i',str(master),'-an','-c:v','libx264',
             '-preset','slow','-crf','22','-pix_fmt','yuv420p','-movflags','+faststart',str(video)])
        run(['ffmpeg','-v','error','-y','-ss',str(2*info['frames']/24/3),'-i',str(video),
             '-frames:v','1','-q:v','3',str(poster)])
        probe=json.loads(run(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(video)]))
        stream=probe['streams'][0]
        assert (stream['codec_name'],stream['pix_fmt'],stream['width'],stream['height'],stream['r_frame_rate']) == ('h264','yuv420p',720,1280,'24/1')
        assert int(stream['nb_frames']) == info['frames']
        assert len(probe['streams'])==1, 'No audio'
        # Every frame must decode; a changing framemd5 verifies actual motion.
        hashes=run(['ffmpeg','-v','error','-i',str(video),'-f','framemd5','-'])
        frames=[line for line in hashes.splitlines() if line and not line.startswith('#')]
        assert len(frames)==info['frames']
        assert len({line.split(',')[-1].strip() for line in frames}) > info['frames']//2
        binary=video.read_bytes()
        assert binary.index(b'moov') < binary.index(b'mdat')
        assert len(binary)<2_500_000
        entry={'video':f'media/{video.name}','poster':f'media/{poster.name}',
               'width':720,'height':1280,'codec':'h264','profile':stream['profile'],
               'fps':'24/1','duration':float(probe['format']['duration']),
               'bytes':len(binary),'posterBytes':poster.stat().st_size,
               'sha256':hashlib.sha256(binary).hexdigest()}
        data[name]['renditions']['portrait']=entry
        report.append({'id':name,**entry,'nativeFraming':info,'decodedFrames':len(frames),
                       'render':{'host':'build-1','blender':'5.1.2','device':'RTX 5090 / OptiX',
                                 'samples':16,'denoiser':'OptiX','cpuThreads':4,'priority':'BelowNormal'},
                       'uniqueFrames':len({line.split(',')[-1].strip() for line in frames}),
                       'masterSha256':hashlib.sha256(master.read_bytes()).hexdigest(),
                       'portraitSceneSha256':hashlib.sha256((folder/f'{name}-portrait.blend').read_bytes()).hexdigest()})
    assert json.dumps(data['h-frame'],sort_keys=True)==reserved
    manifest.write_text(json.dumps(data,indent=2)+'\n')
    (args.masters/'media-validation.json').write_text(json.dumps(report,indent=2)+'\n')
    print(f'PASS: {len(report)} fully decoded native portrait videos; H-frame reserved')
