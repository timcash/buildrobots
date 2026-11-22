# Run on build-1 in a new task-owned staging directory. Never run through a router test.
[CmdletBinding()]
param(
    [ValidateSet('Preview','Final','Encode')][string]$Phase = 'Preview',
    [ValidateSet('ai-chips','batteries','all')][string]$Component = 'all',
    [ValidateSet('CPU','OPTIX')][string]$Device = 'CPU',
    [string]$Root = (Get-Location).Path
)
$ErrorActionPreference = 'Stop'
if ([System.Environment]::MachineName -ine 'build-1') { throw 'Rendering is restricted to build-1.' }
$Root = [IO.Path]::GetFullPath($Root)
if ($Root -notmatch '^C:\\amr-render\\component-renders-20261107-[a-zA-Z0-9-]+$') {
    throw 'Use a new task-owned directory: C:\amr-render\component-renders-20261107-<unique-id>'
}
$Blender = 'C:\amr-render\blender-5.1.2-windows-x64\blender.exe'
if (-not (Test-Path -LiteralPath $Blender -PathType Leaf)) { throw "Missing documented Blender: $Blender" }
$jobs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(blender|ffmpeg|UnrealEditor|UnrealEditor-Cmd)\.exe$' } | Select-Object ProcessId,Name,CommandLine)
if ($jobs.Count) { $jobs | Format-List; throw 'Existing render/encode/editor jobs found; preserve them and wait for an idle window.' }
function Invoke-Checked([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Exe exited $LASTEXITCODE" }
}
$names = if ($Component -eq 'all') { @('ai-chips','batteries') } else { @($Component) }
$Evidence = Join-Path $Root 'evidence'
New-Item -ItemType Directory -Force -Path $Evidence | Out-Null
$log = Join-Path $Evidence ((Get-Date -Format 'yyyyMMddTHHmmssfff') + '-' + $Phase + '.log')
Start-Transcript -LiteralPath $log | Out-Null
try {
    [System.Environment]::MachineName
    Invoke-Checked $Blender @('--version')
    $nvidia = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
    if ($nvidia) {
        # Read-only inventory. These scripts explicitly render on CPU.
        & $nvidia.Source '--query-compute-apps=pid,process_name,used_memory' '--format=csv'
    }
    foreach ($name in $names) {
        $sceneName = if ($name -eq 'ai-chips') { 'ai-chips-loop.blend' } else { 'batteries.blend' }
        $scene = Join-Path $Root "blender\$name\$sceneName"
        if (-not (Test-Path -LiteralPath $scene -PathType Leaf)) { throw "Missing prepared editable scene $scene" }
        $verify = Join-Path $Root 'blender\component-renders\verify_scene.py'
        Invoke-Checked $Blender @('-b','--disable-autoexec',$scene,'--python-exit-code','1','--python',$verify,'--','--report',(Join-Path $Evidence "$name-remote-scene.json"))
        $frames = Join-Path $Root "renders\$name\$($Phase.ToLower())-frames"
        if ($Phase -in @('Preview','Final')) {
            $render = Join-Path $Root 'blender\component-renders\render_remote.py'
            Invoke-Checked $Blender @('-b','--disable-autoexec',$scene,'--python-exit-code','1','--python',$render,'--','--frames-dir',$frames,'--mode',$Phase.ToLower(),'--device',$Device)
        } else {
            $finalFrames = Join-Path $Root "renders\$name\final-frames"
            $target = Join-Path $Root "renders\$name"
            $video = Join-Path $target "$name-loop.mp4"
            $poster = Join-Path $target "$name-poster.png"
            if ((Test-Path -LiteralPath $video) -or (Test-Path -LiteralPath $poster)) { throw 'Refusing to overwrite existing deliverables.' }
            foreach ($frame in 1..241) {
                $png = Join-Path $finalFrames ('frame_{0:D4}.png' -f $frame)
                if (-not (Test-Path -LiteralPath $png -PathType Leaf)) { throw "Missing master frame $png" }
            }
            $encode = Join-Path $Root 'blender\component-renders\encode_remote.py'
            Invoke-Checked $Blender @('-b','--disable-autoexec','--python-exit-code','1','--python',$encode,'--','--frames-dir',$finalFrames,'--output',$video)
            Copy-Item -LiteralPath (Join-Path $finalFrames 'frame_0001.png') -Destination $poster
            Get-Item -LiteralPath $video,$poster | Select-Object Name,Length
            Get-FileHash -Algorithm SHA256 -LiteralPath $video,$poster
        }
    }
} finally { Stop-Transcript | Out-Null }
