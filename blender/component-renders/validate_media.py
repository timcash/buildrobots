"""Validate real output bytes, decode sample frames and produce reviewable evidence.

Needs ffmpeg, ffprobe and standard Python only. Run after encoding; inspect contact-sheet.png
and loop-seam.png visually before declaring completion. This script never renders 3D.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

def run(args):
    return subprocess.run([str(a) for a in args],check=True,capture_output=True,text=True).stdout


def pixels(path):
    return subprocess.run(['ffmpeg','-v','error','-i',str(path),'-frames:v','1','-f','rawvideo',
                           '-pix_fmt','rgb24','pipe:1'],check=True,capture_output=True).stdout


def compare(first,last):
    assert len(first) == len(last) == 1280*1024*3,'Unexpected decoded image dimensions'
    return sum(abs(a-b) for a,b in zip(first,last))/len(first)


def validate(video,poster,frames,evidence):
    evidence.mkdir(parents=True,exist_ok=False)
    with video.open('rb') as stream:
        header=stream.read(160)
    assert not header.startswith(b'version https://git-lfs.github.com/spec/v1'), 'LFS pointer, not video'
    assert video.stat().st_size > 10000 and b'ftyp' in header, 'Not a real MP4'
    probe=json.loads(run(['ffprobe','-v','error','-count_frames','-select_streams','v:0',
                         '-show_entries','stream=codec_name,width,height,r_frame_rate,nb_read_frames,duration,pix_fmt','-of','json',video]))
    stream=probe['streams'][0]
    assert (stream['codec_name'],stream['width'],stream['height'],stream['r_frame_rate'],stream['pix_fmt']) == ('h264',1280,1024,'24/1','yuv420p'),stream
    assert int(stream['nb_read_frames']) == 240 and abs(float(stream['duration'])-10)<.001,stream
    run(['ffmpeg','-v','error','-i',video,'-f','null','-'])
    samples=(1,65,90,120,160,200,240)
    images=[]
    for frame in samples:
        dest=evidence/f'decoded-{frame:04d}.png'
        run(['ffmpeg','-v','error','-i',video,'-vf',f'select=eq(n\\,{frame-1})','-frames:v','1',dest])
        images.append(pixels(dest))
    motion=[compare(images[0],image) for image in images[1:]]
    assert max(motion)>1,'Decoded pixels do not show meaningful motion'
    master_seam=compare(pixels(frames/'frame_0001.png'),pixels(frames/'frame_0241.png'))
    assert master_seam < .1,('Master seam differs',master_seam)
    encoded_seam=compare(images[0],images[-1])
    assert encoded_seam < 1.5,('Encoded loop seam differs',encoded_seam)
    assert compare(pixels(poster),images[0])<2,'Poster is not the assembled opening frame'
    selection='+'.join(f'eq(n\\,{frame-1})' for frame in samples)
    run(['ffmpeg','-v','error','-i',video,'-vf',f'select={selection},scale=400:320,tile=4x2:nb_frames=7:padding=4:margin=4:color=0xebebeb',
         '-frames:v','1',evidence/'contact-sheet.png'])
    run(['ffmpeg','-v','error','-i',evidence/'decoded-0240.png','-i',evidence/'decoded-0001.png',
         '-filter_complex','[0:v]scale=640:512[a];[1:v]scale=640:512[b];[a][b]hstack',
         '-frames:v','1',evidence/'loop-seam.png'])
    report={'status':'automated checks passed; visual inspection still required','video':video.name,
            'bytes':video.stat().st_size,'sha256':hashlib.file_digest(video.open('rb'),'sha256').hexdigest(),
            'stream':stream,'sample_frames':samples,'motion_mean_absolute_difference':motion,
            'master_seam_mean_absolute_difference':master_seam,'encoded_seam_mean_absolute_difference':encoded_seam,
            'visual_review':'pending; inspect framing, highlights, captions, cover clearance and seam'}
    (evidence/'media-validation.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(report,indent=2))


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--video',type=Path,required=True)
    parser.add_argument('--poster',type=Path,required=True)
    parser.add_argument('--frames',type=Path,required=True)
    parser.add_argument('--evidence',type=Path,required=True)
    args=parser.parse_args()
    validate(args.video,args.poster,args.frames,args.evidence)
