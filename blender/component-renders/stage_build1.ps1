# Read-only preflight first, then isolated copy. No render starts automatically.
[CmdletBinding()]
param(
    [string]$Repository = 'C:\Users\timca\buildrobots',
    [ValidatePattern('^[a-zA-Z0-9-]+$')][string]$RunId = (Get-Date -Format 'yyyyMMddTHHmmss')
)
$ErrorActionPreference = 'Stop'
$ssh = 'C:\Windows\System32\OpenSSH\ssh.exe'
$scp = 'C:\Windows\System32\OpenSSH\scp.exe'
$connection = @('-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8','-i','C:\Users\timca\.ssh\rosie_unreal_build1_ed25519')
$remote = 'corner@100.87.0.37'
$staging = "C:\amr-render\component-renders-20261107-$RunId"
function Remote([string]$Code) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Code))
    & $ssh @connection $remote "powershell -NoProfile -NonInteractive -EncodedCommand $encoded"
    if ($LASTEXITCODE -ne 0) { throw "Build-1 SSH action failed: exit $LASTEXITCODE" }
}
# All paths in the remote command are fixed or restricted to the validated RunId.
Remote @'
$ErrorActionPreference='Stop'
if ([System.Environment]::MachineName -ine 'build-1') { throw 'Wrong host' }
$blender='C:\amr-render\blender-5.1.2-windows-x64\blender.exe'
if (-not (Test-Path -LiteralPath $blender)) { throw 'Documented Blender missing' }
& $blender --version
if ($LASTEXITCODE) { throw 'Blender version failed' }
$jobs=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(blender|ffmpeg|UnrealEditor|UnrealEditor-Cmd)\.exe$' } | Select-Object ProcessId,Name,CommandLine)
$jobs | Format-List
if ($jobs.Count) { throw 'Existing jobs must be preserved; wait for idle window' }
$ffmpeg=Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
if ($ffmpeg) { $ffmpeg | Select-Object Source } else { Write-Output 'Standalone FFmpeg absent; encoding uses Blender bundled FFmpeg.' }
& $blender -b --disable-autoexec --python-exit-code 1 --python-expr "import bpy; assert bpy.app.build_options.codec_ffmpeg; print('PASS bundled FFmpeg encoder')"
if ($LASTEXITCODE) { throw 'Bundled FFmpeg unavailable' }
$gpu=Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
if ($gpu) { & $gpu.Source '--query-compute-apps=pid,process_name,used_memory' '--format=csv' }
'@
Remote "if (Test-Path -LiteralPath '$staging') { throw 'Staging already exists' }; New-Item -ItemType Directory -Path '$staging' -ErrorAction Stop | Out-Null"
$items = @('blender\ai-chips','blender\batteries','blender\component-renders')
Remote "New-Item -ItemType Directory -Path '$staging\blender' -ErrorAction Stop | Out-Null"
foreach ($item in $items) {
    $path = Join-Path $Repository $item
    & $scp @connection '-r' $path "${remote}:C:/amr-render/component-renders-20261107-$RunId/blender/"
    if ($LASTEXITCODE -ne 0) { throw "Copy failed for $item; isolated partial staging remains $staging" }
}
Write-Output "Staged only; no rendering started: $staging"
Write-Output "Next, on build-1: powershell -NoProfile -File $staging\blender\component-renders\run_build1.ps1 -Root $staging -Phase Preview"
