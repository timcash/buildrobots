param(
    [Parameter(Mandatory=$true)][string]$Root,
    [ValidateSet('preview','final')][string]$Phase = 'preview',
    [ValidateSet('all','rosie')][string]$Component = 'all',
    [switch]$ShareGpu
)
$ErrorActionPreference='Stop'
if ([Environment]::MachineName -ine 'build-1') { throw 'Expected build-1' }
$Root=[IO.Path]::GetFullPath($Root)
if ($Root -notmatch '^C:\\amr-render\\mobile-hud-478-[a-zA-Z0-9-]+$') { throw 'Use a fresh issue-owned directory' }
$jobs=@(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(blender|ffmpeg|UnrealEditor|UnrealEditor-Cmd)\.exe$' })
if ($jobs.Count) {
    if (-not $ShareGpu) { throw 'Existing jobs found; preserve them and wait' }
    # Explicit sharing only with the separately coordinated H-frame render.
    if (@($jobs | Where-Object { $_.Name -ne 'blender.exe' -or $_.CommandLine -notlike '*hframe-loop-20261109-portrait-01*' }).Count) {
        throw 'Unrecognized jobs; preserve them and wait'
    }
    $memory=@(& nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits)
    if ($LASTEXITCODE -or $memory.Count -ne 1 -or $memory[0] -notmatch '^\d+$') { throw 'Cannot verify GPU memory' }
    $free=[int]$memory[0]
    if ($free -lt 8192) { throw 'Need 8 GiB free for explicit GPU sharing' }
    Write-Output "Sharing one sequential 4-thread BelowNormal render with existing H-frame jobs; $free MiB free."
}
$Blender='C:/amr-render/blender-5.1.2-windows-x64/blender.exe'
& $Blender -b --disable-autoexec --python-exit-code 1 --python "$Root/render_portrait.py" -- --root "$Root" --out "$Root/scenes" --phase $Phase --id $Component --device OPTIX
if ($LASTEXITCODE) { throw "Rendering failed $LASTEXITCODE" }
if ($Phase -eq 'final') {
    & $Blender -b --disable-autoexec --python-exit-code 1 --python "$Root/encode_portrait.py" -- "$Root/scenes"
    if ($LASTEXITCODE) { throw "Encoding failed $LASTEXITCODE" }
}
