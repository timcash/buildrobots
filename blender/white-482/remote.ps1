# build-1 entry point for issue #482. Lives in, and only touches, its own fresh
# C:\amr-render\white-background-482-<id> directory (copied there by scp -r).
#   ssh ... powershell -NoProfile -File C:/amr-render/white-background-482-<id>/remote.ps1 -Action probe
#   ... -Action render -Phase preview|final [-Workers 1|2] [-DeadlineSeconds 480] [-Only key,key]
#   ... -Action status -Phase final
# Render calls block until their Blender workers exit (each worker stops starting
# frames after the deadline), so a worker never outlives its SSH session.
param(
    [ValidateSet('probe','render','status')][string]$Action = 'probe',
    [ValidateSet('preview','final')][string]$Phase = 'preview',
    [ValidateSet(1,2)][int]$Workers = 1,
    [int]$DeadlineSeconds = 480,
    [string]$Only = ''
)
$ErrorActionPreference = 'Stop'
if ($env:COMPUTERNAME -ine 'build-1') { throw 'Expected build-1' }
$Root = [IO.Path]::GetFullPath($PSScriptRoot)
if ($Root -notmatch '^C:\\amr-render\\white-background-482-[A-Za-z0-9-]+$') { throw "Unexpected root $Root" }
$Blender = 'C:/amr-render/blender-5.1.2-windows-x64/blender.exe'

function Get-ForeignJobs {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -match '^(blender|ffmpeg|UnrealEditor|UnrealEditor-Cmd)\.exe$' -and $_.CommandLine -notlike "*$Root*" })
}

function Get-Gpu {
    $line = @(& nvidia-smi --query-gpu=name,memory.free,memory.used,utilization.gpu --format=csv,noheader,nounits)
    if ($LASTEXITCODE -or $line.Count -ne 1) { throw 'Cannot query GPU' }
    $name, $free, $used, $util = $line[0].Split(',') | ForEach-Object { $_.Trim() }
    [pscustomobject]@{ Name = $name; FreeMiB = [int]$free; UsedMiB = [int]$used; Utilization = [int]$util }
}

function Get-Progress {
    $plan = Get-Content "$Root/plan.json" -Raw | ConvertFrom-Json
    foreach ($job in $plan.jobs) {
        $expected = if ($Phase -eq 'preview') { $job.preview.Count } else { $job.final.Count }
        $done = @(Get-ChildItem "$Root/$Phase/$($job.key)" -Filter 'frame_*.png' -ErrorAction SilentlyContinue).Count
        [pscustomobject]@{ Key = $job.key; Done = $done; Expected = $expected }
    }
}

if ($Action -eq 'probe') {
    Get-Gpu | Format-List | Out-String
    $jobs = Get-ForeignJobs
    "ForeignRenderJobs=$($jobs.Count)"
    $jobs | Select-Object ProcessId, Name | Format-Table | Out-String
    $disk = Get-PSDrive C
    "DiskFreeGiB=$([math]::Round($disk.Free / 1GB, 1))"
    "FreeMemoryGiB=$([math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 1))"
    "BlenderPresent=$(Test-Path $Blender)"
    exit 0
}
if ($Action -eq 'status') {
    Get-Progress | Format-Table | Out-String
    Get-Gpu | Format-List | Out-String
    exit 0
}

# render
$foreign = Get-ForeignJobs
if ($foreign.Count) { throw "Existing render jobs ($($foreign.ProcessId -join ',')); preserve them and wait" }
$own = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'blender.exe' -and $_.CommandLine -like "*$Root*" })
if ($own.Count) { throw "This run already has active workers ($($own.ProcessId -join ',')); check status first" }
$gpu = Get-Gpu
if ($gpu.FreeMiB -lt (8192 * $Workers)) { throw "Only $($gpu.FreeMiB) MiB GPU memory free for $Workers worker(s)" }
New-Item -ItemType Directory -Force "$Root/logs" | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$processes = @()
for ($worker = 0; $worker -lt $Workers; $worker++) {
    $arguments = @('-b', '--disable-autoexec', '--python-exit-code', '1', '--python', "$Root/render_white.py", '--',
                   '--root', $Root, '--phase', $Phase, '--worker', $worker, '--workers', $Workers,
                   '--deadline', $DeadlineSeconds)
    if ($Only) { $arguments += @('--only', $Only) }
    $processes += Start-Process -FilePath $Blender -ArgumentList $arguments -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput "$Root/logs/$Phase-$stamp-w$worker.log" -RedirectStandardError "$Root/logs/$Phase-$stamp-w$worker.err"
}
# Reading Handle keeps ExitCode available after Wait-Process.
foreach ($process in $processes) { $null = $process.Handle; $process.PriorityClass = 'BelowNormal' }
$processes | Wait-Process
$failed = @($processes | Where-Object { $_.ExitCode -ne 0 })
foreach ($worker in 0..($Workers - 1)) {
    Get-Content "$Root/logs/$Phase-$stamp-w$worker.log" -Tail 3
}
Get-Progress | Format-Table | Out-String
if ($failed.Count) { throw "Worker exit codes: $($processes.ExitCode -join ',')" }
