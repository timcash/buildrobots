# Issue #487 build-1 entry point for the NEW portrait H-frame camera render.
# Lives in, and only touches, its own fresh C:\amr-render\component-framing-487-portrait-<id>
# directory, unpacked from the hash-bound package made by prepare_portrait_build1.py.
#   ... -File <root>/build1_render.ps1 -ManifestSha256 <sha> -Action probe
#   ... -Action render -Phase preview|final [-Workers 1|2] [-DeadlineSeconds 900]
#   ... -Action pack -Phase preview|final
# render_white.py (byte-identical to white-482) writes each frame atomically with a
# receipt and stops starting frames after its deadline; a rerun resumes and never
# replaces a verified frame.
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ManifestSha256,
    [ValidateSet('probe','render','pack')][string]$Action = 'probe',
    [ValidateSet('preview','final')][string]$Phase = 'preview',
    [ValidateSet(1,2)][int]$Workers = 1,
    [ValidateRange(60,3600)][int]$DeadlineSeconds = 900
)
$ErrorActionPreference = 'Stop'
if ($env:COMPUTERNAME -ine 'build-1') { throw 'Expected build-1' }
$Root = [IO.Path]::GetFullPath($PSScriptRoot)
if ($Root -notmatch '^C:\\amr-render\\component-framing-487-portrait-[A-Za-z0-9-]+$') { throw "Unexpected root $Root" }
$Blender = 'C:/amr-render/blender-5.1.2-windows-x64/blender.exe'
if (-not (Test-Path -LiteralPath $Blender)) { throw 'Documented Blender 5.1.2 missing' }

# Every packaged file must still match the uploaded manifest.
$Manifest = Join-Path $Root 'package-manifest.json'
if ((Get-FileHash -LiteralPath $Manifest -Algorithm SHA256).Hash.ToLowerInvariant() -ne $ManifestSha256) { throw 'Manifest hash mismatch' }
$Inventory = Get-Content -LiteralPath $Manifest -Raw | ConvertFrom-Json
foreach ($Entry in $Inventory.files) {
    $Target = [IO.Path]::GetFullPath((Join-Path $Root $Entry.path))
    if (-not $Target.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Package path escape' }
    if ((Get-FileHash -LiteralPath $Target -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Entry.sha256) { throw "Package hash mismatch: $($Entry.path)" }
}

function Get-ForeignJobs {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -match '^(blender|ffmpeg|ffprobe|UnrealEditor|UnrealEditor-Cmd)\.exe$' -and $_.CommandLine -notlike "*$Root*" })
}

function Get-Gpu {
    $line = @(& nvidia-smi --query-gpu=name,memory.free,memory.used,utilization.gpu --format=csv,noheader,nounits)
    if ($LASTEXITCODE -or $line.Count -ne 1) { throw 'Cannot query GPU' }
    $name, $free, $used, $util = $line[0].Split(',') | ForEach-Object { $_.Trim() }
    [pscustomobject]@{ Name = $name; FreeMiB = [int]$free; UsedMiB = [int]$used; Utilization = [int]$util }
}

function Get-Progress {
    $plan = Get-Content -LiteralPath "$Root/plan.json" -Raw | ConvertFrom-Json
    foreach ($job in $plan.jobs) {
        $expected = if ($Phase -eq 'preview') { $job.preview.Count } else { $job.final.Count }
        $done = @(Get-ChildItem -LiteralPath "$Root/$Phase/$($job.key)" -Filter 'frame_*.png' -ErrorAction SilentlyContinue).Count
        [pscustomobject]@{ Key = $job.key; Done = $done; Expected = $expected }
    }
}

if ($Action -eq 'probe') {
    Get-Gpu | Format-List | Out-String
    $jobs = Get-ForeignJobs
    "ForeignRenderJobs=$($jobs.Count)"
    $jobs | Select-Object ProcessId, Name | Format-Table | Out-String
    "DiskFreeGiB=$([math]::Round((Get-PSDrive C).Free / 1GB, 1))"
    "PackageFiles=$($Inventory.files.Count) verified"
    Get-Progress | Format-Table | Out-String
    exit 0
}

if ($Action -eq 'pack') {
    # Return only this phase's native frames/receipts, worker logs and the plan.
    $plan = Get-Content -LiteralPath "$Root/plan.json" -Raw | ConvertFrom-Json
    foreach ($row in Get-Progress) { if ($row.Done -ne $row.Expected) { throw "Incomplete $Phase render: $($row.Key) $($row.Done)/$($row.Expected)" } }
    $Archive = Join-Path $Root "$Phase-return.zip"
    if (Test-Path -LiteralPath $Archive) { throw "Refusing to overwrite $Archive" }
    $Stage = Join-Path $Root "$Phase-return"
    if (Test-Path -LiteralPath $Stage) { throw "Refusing to reuse $Stage" }
    $null = New-Item -ItemType Directory -Path $Stage
    Copy-Item -LiteralPath "$Root/$Phase" -Destination "$Stage/$Phase" -Recurse
    $null = New-Item -ItemType Directory -Path "$Stage/logs"
    Get-ChildItem -LiteralPath "$Root/logs" -Filter "$Phase-*" | Copy-Item -Destination "$Stage/logs"
    Get-ChildItem -LiteralPath $Root -Filter "$Phase-worker*.jsonl" | Copy-Item -Destination "$Stage/logs"
    Copy-Item -LiteralPath "$Root/plan.json", $Manifest -Destination $Stage
    Compress-Archive -Path "$Stage/*" -DestinationPath $Archive
    $Hash = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$Archive.sha256" -Value "$Hash  $Phase-return.zip" -Encoding ascii
    "PACKED $Archive $Hash $((Get-Item -LiteralPath $Archive).Length) bytes"
    exit 0
}

# render
$foreign = Get-ForeignJobs
if ($foreign.Count) { throw "Existing render jobs ($($foreign.ProcessId -join ',')); preserve them and wait" }
$own = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'blender.exe' -and $_.CommandLine -like "*$Root*" })
if ($own.Count) { throw "This run already has active workers ($($own.ProcessId -join ',')); check status first" }
if ((Get-PSDrive C).Free -lt 8GB) { throw 'Require 8 GiB free for native frames and return archives' }
$gpu = Get-Gpu
if ($gpu.FreeMiB -lt (8192 * $Workers)) { throw "Only $($gpu.FreeMiB) MiB GPU memory free for $Workers worker(s)" }
$null = New-Item -ItemType Directory -Force -Path "$Root/logs"
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$processes = @()
for ($worker = 0; $worker -lt $Workers; $worker++) {
    # The same invocation as the #482 masters; render_white.py fixes 4 CPU threads.
    $arguments = @('-b', '--disable-autoexec', '--python-exit-code', '1', '--python', "$Root/render_white.py", '--',
                   '--root', $Root, '--phase', $Phase, '--worker', $worker, '--workers', $Workers,
                   '--deadline', $DeadlineSeconds)
    $processes += Start-Process -FilePath $Blender -ArgumentList $arguments -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput "$Root/logs/$Phase-$stamp-w$worker.log" -RedirectStandardError "$Root/logs/$Phase-$stamp-w$worker.err"
}
# Reading Handle keeps ExitCode available after the wait.
foreach ($process in $processes) { $null = $process.Handle; $process.PriorityClass = 'BelowNormal' }
# Workers stop starting frames at the deadline; allow one in-flight frame, then
# end only these exact task-owned process trees.
$hardStop = (Get-Date).AddSeconds($DeadlineSeconds + 600)
foreach ($process in $processes) {
    $left = [math]::Max(1000, [int]($hardStop - (Get-Date)).TotalMilliseconds)
    if (-not $process.WaitForExit($left)) {
        & taskkill.exe /PID $process.Id /T /F | Out-Null
        "Hard deadline: stopped task worker $($process.Id)"
    }
}
foreach ($worker in 0..($Workers - 1)) { Get-Content -LiteralPath "$Root/logs/$Phase-$stamp-w$worker.log" -Tail 3 }
Get-Progress | Format-Table | Out-String
$failed = @($processes | Where-Object { $_.ExitCode -ne 0 })
if ($failed.Count) { throw "Worker exit codes: $($processes.ExitCode -join ',')" }
