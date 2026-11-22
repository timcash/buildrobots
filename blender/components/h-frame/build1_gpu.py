"""Strict SSH staging and isolated GPU rendering; never changes host security.

Run stage, preview, fetch-preview, final, status, fetch-final in that order,
reviewing preview images before final. All commands require the same fresh run ID.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

p = argparse.ArgumentParser()
p.add_argument('phase', choices=['stage','preview','fetch-preview','final','status','fetch-final','stop-owned-final','batch','fetch-batch'])
p.add_argument('--run-id', required=True)
p.add_argument('--local', type=Path, required=True)
p.add_argument('--pid', type=int)
p.add_argument('--batch-index', type=int, choices=range(4))
p.add_argument('--portrait', action='store_true', help='Stage the dedicated native portrait scene')
p.add_argument('--identity', type=Path, default=os.environ.get('HFRAME_BUILD1_IDENTITY'))
p.add_argument('--host', default=os.environ.get('HFRAME_BUILD1_HOST'))
a = p.parse_args()
if not a.host or not a.identity:
    p.error('Provide --host/--identity or HFRAME_BUILD1_HOST/HFRAME_BUILD1_IDENTITY from the existing verified connection')
assert re.fullmatch(r'[A-Za-z0-9-]+', a.run_id)
if a.phase in ('batch','fetch-batch'):
    assert a.batch_index is not None, '--batch-index is required'
root = 'C:/amr-render/hframe-loop-20261109-' + a.run_id
host = a.host
connection = ['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8',
              '-i',str(a.identity)]
ssh = r'C:\Windows\System32\OpenSSH\ssh.exe'
scp = r'C:\Windows\System32\OpenSSH\scp.exe'
source = Path(__file__).resolve().parent
scene_name = 'h-frame-portrait.blend' if a.portrait else 'h-frame-loop.blend'

def remote(code):
    prefix = "$ErrorActionPreference='Stop'; if ($env:COMPUTERNAME -ine 'build-1') { throw 'Wrong host' }; "
    encoded = base64.b64encode((prefix+code).encode('utf-16le')).decode()
    result = subprocess.run([ssh,*connection,host,'powershell -NoProfile -NonInteractive -EncodedCommand '+encoded],
                            capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(f'SSH exit {result.returncode}: {result.stdout[-1500:]} {result.stderr[-1500:]}')
    return result.stdout.strip()

def copy(items, destination):
    subprocess.run([scp,*connection,*items,destination],check=True)

if a.phase == 'stage':
    print(remote("$jobs=@(Get-Process blender,ffmpeg,UnrealEditor,UnrealEditor-Cmd -ErrorAction SilentlyContinue); "
                 "if ($jobs.Count) { throw 'Existing render jobs; preserve and wait' }; "
                 "if (!(Test-Path 'C:/amr-render/blender-5.1.2-windows-x64/blender.exe')) { throw 'Blender missing' }; "
                 "nvidia-smi --query-gpu=name,memory.total,utilization.gpu --format=csv; "
                 f"if (Test-Path '{root}') {{ throw 'Staging exists' }}; New-Item -ItemType Directory '{root}' | Out-Null"))
    items = [source/name for name in [scene_name,'render_loop.py']]
    copy([str(x) for x in items],host+':'+root+'/')
    hashes = {x.name:hashlib.sha256(x.read_bytes()).hexdigest() for x in items}
    remote_hashes = json.loads(remote(f"Get-ChildItem '{root}' -File | Get-FileHash -Algorithm SHA256 | Select-Object Path,Hash | ConvertTo-Json"))
    assert {Path(x['Path']).name:x['Hash'].lower() for x in remote_hashes} == hashes
    a.local.mkdir(parents=True,exist_ok=False)
    (a.local/'staging.json').write_text(json.dumps(dict(host='build-1',root=root,sha256=hashes,
        security='Existing identity; BatchMode=yes; StrictHostKeyChecking=yes; no security changes',
        cpu_frames='Preserved separately in .render/h-frame/final-v1; never reused'),indent=2)+'\n')
    print('STAGED '+root+'; transferred hashes verified')
elif a.phase == 'stop-owned-final':
    assert a.pid and a.pid > 0, 'An explicitly identified task-owned PID is required'
    print(remote(f"$p=Get-CimInstance Win32_Process -Filter 'ProcessId = {a.pid}'; "
                 f"if ($p.Name -ine 'blender.exe' -or $p.CommandLine -notlike '*{root}*') {{ throw 'Not the identified task render' }}; "
                 f"Stop-Process -Id {a.pid} -ErrorAction Stop; Write-Output 'Stopped only identified task render; files retained'"))
elif a.phase in ('preview','final','batch'):
    phase=a.phase if a.phase != 'batch' else f'final-batch-{a.batch_index}'
    mode='preview' if a.phase == 'preview' else 'final'
    extra=''
    if a.phase == 'batch':
        assert a.batch_index is not None
        frames=list(range(1018,2125,2))[a.batch_index::4]
        extra=",'--frames','"+','.join(map(str,frames))+"'"
    code = (f"if (Test-Path '{root}/{phase}') {{ throw 'Output exists' }}; "
            f"$jobs=@(Get-CimInstance Win32_Process | Where-Object {{ $_.Name -match '^(blender|ffmpeg|UnrealEditor|UnrealEditor-Cmd)\\.exe$' -and $_.CommandLine -notlike '*{root}*' }}); "
            "if ($jobs.Count) { throw 'Existing render jobs; preserve and wait' }; "
            f"$p=Start-Process -FilePath 'C:/amr-render/blender-5.1.2-windows-x64/blender.exe' "
            f"-ArgumentList @('-b','--disable-autoexec','{root}/{scene_name}','--python-exit-code','1',"
            f"'--python','{root}/render_loop.py','--','--output','{root}/{phase}','--mode','{mode}','--device','OPTIX'{extra}) "
            f"-WindowStyle Hidden -RedirectStandardOutput '{root}/{phase}.log' -RedirectStandardError '{root}/{phase}.err' -PassThru -Wait; "
            "if ($p.ExitCode) { throw ('Blender exit '+$p.ExitCode) }; Write-Output 'Render finished'")
    print(remote(code))
elif a.phase == 'status':
    print(remote(f"foreach ($phase in @('preview','final','final-batch-0','final-batch-1','final-batch-2','final-batch-3')) {{ $dir='{root}/'+$phase; "
                 "$count=@(Get-ChildItem $dir -Filter '*.png' -ErrorAction SilentlyContinue).Count; "
                 "Write-Output ($phase+': '+$count+' PNGs; complete='+ (Test-Path ($dir+'/render-provenance.json'))) }; "
                 "Get-Process blender -ErrorAction SilentlyContinue | Select-Object Id,CPU | Format-Table; "
                 "nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv; exit 0"))
else:
    phase=a.phase.removeprefix('fetch-') if a.phase != 'fetch-batch' else f'final-batch-{a.batch_index}'
    report = json.loads(remote(f"if (!(Test-Path '{root}/{phase}/render-provenance.json')) {{ throw 'Render incomplete' }}; "
                               f"Get-Content '{root}/{phase}/render-provenance.json'"))
    assert report['host'].lower() == 'build-1' and report['device'] == 'OPTIX'
    staging = json.loads((a.local/'staging.json').read_text())
    staged_files = json.loads(remote(f"Get-FileHash -LiteralPath @('{root}/{scene_name}','{root}/render_loop.py') "
                                     "-Algorithm SHA256 | Select-Object Path,Hash | ConvertTo-Json"))
    assert {Path(x['Path']).name:x['Hash'].lower() for x in staged_files} == staging['sha256'], 'Staged render inputs changed'
    assert report['scene'].replace('\\','/').lower() == (root+'/'+scene_name).lower()
    hashes = json.loads(remote(f"Get-ChildItem '{root}/{phase}' -Filter '*.png' -File | Get-FileHash -Algorithm SHA256 | Select-Object Path,Hash | ConvertTo-Json"))
    if isinstance(hashes, dict):
        hashes = [hashes]
    assert not (a.local/phase).exists(), 'Local destination exists'
    copy(['-r',host+':'+root+'/'+phase],str(a.local))
    copy([host+':'+root+'/'+phase+'.log',host+':'+root+'/'+phase+'.err'],str(a.local))
    expected = {Path(x['Path']).name:x['Hash'].lower() for x in hashes}
    actual = {x.name:hashlib.sha256(x.read_bytes()).hexdigest() for x in (a.local/phase).glob('*.png')}
    assert expected == actual and len(actual) == len(report['frames']), 'Transferred frames failed integrity checks'
    (a.local/(phase+'-transfer.json')).write_text(json.dumps(dict(host='build-1',root=root,
         phase=phase,files=expected,staged_inputs_sha256=staging['sha256'],status='PASS'),indent=2)+'\n')
    print(f'FETCHED {phase}: {len(actual)} PNGs, all SHA256 verified, {report["seconds"]:.1f}s render time')
