# Issue #485: repeatable local/CI-equivalent checks for the Build Robots homepage.
# Run via ai-app-router submit test from the feature worktree. No deployment or live deck sync.
$ErrorActionPreference = 'Stop'
$previousLocation = Get-Location
$names = @('CI', 'WRANGLER_SEND_METRICS', 'XDG_CONFIG_HOME', 'WRANGLER_LOG_PATH', 'WRANGLER_REGISTRY_PATH', 'PLAYWRIGHT_CHANNEL', 'PLAYWRIGHT_JSON_OUTPUT_FILE')
$previousEnv = @{}
foreach ($name in $names) { $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$transcribing = $false
function Invoke-Check([string]$Label, [scriptblock]$Command) {
  "Checking: $Label" | Tee-Object -FilePath .render/left-layout-485/check-commands.log -Append
  $global:LASTEXITCODE = 0
  & $Command 2>&1 | Tee-Object -FilePath .render/left-layout-485/check-commands.log -Append
  if ($LASTEXITCODE -ne 0) { throw "$Label failed (exit $LASTEXITCODE)" }
}
function Write-BrowserTotals([string]$Label) {
  $report = Get-Content -LiteralPath $env:PLAYWRIGHT_JSON_OUTPUT_FILE -Raw | ConvertFrom-Json
  if ($report.stats.expected -lt 1 -or $report.stats.unexpected -gt 0) { throw "$Label did not report a passing suite" }
  "$Label totals: $($report.stats.expected) passed, $($report.stats.unexpected) failed, $($report.stats.skipped) skipped, $($report.stats.flaky) flaky" |
    Tee-Object -FilePath .render/left-layout-485/check-commands.log -Append
}
try {
  Set-Location (Join-Path $PSScriptRoot '..')
  New-Item -ItemType Directory -Force .render/left-layout-485 | Out-Null
  Set-Content .render/left-layout-485/check-commands.log ''
  Start-Transcript -Path .render/left-layout-485/check-homepage.log -Force | Out-Null
  $transcribing = $true
  $env:CI = '1'
  $env:WRANGLER_SEND_METRICS = 'false'
  $env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.wrangler/homepage-config'
  $env:WRANGLER_LOG_PATH = Join-Path (Get-Location) '.wrangler/homepage-logs'
  $env:WRANGLER_REGISTRY_PATH = Join-Path (Get-Location) '.wrangler/homepage-registry'
  $env:PLAYWRIGHT_CHANNEL = 'chrome'
  Invoke-Check 'locked npm dependencies' { npm.cmd ci --no-audit --no-fund }
  Invoke-Check 'full npm check: unit tests, TypeScript, production build and Worker dry run' { npm.cmd run check }
  Invoke-Check 'Build Robots Go runner tests' { go test -count=1 -v ./... }
  Invoke-Check 'Build Robots Go vet' { go vet ./... }
  # The suite owns its local Worker and rejects an occupied port (CI=1).
  # It includes a local-only D1 form flow and mocked error/retry flows.
  # Keep JSON totals outside test-results: Playwright cleans that directory on each invocation.
  New-Item -ItemType Directory -Force .render/left-layout-485 | Out-Null
  $env:PLAYWRIGHT_JSON_OUTPUT_FILE = Join-Path (Get-Location) '.render/left-layout-485/browser-results.json'
  Set-Content -LiteralPath $env:PLAYWRIGHT_JSON_OUTPUT_FILE ''
  Invoke-Check 'full browser suite: homepage, tour, form, layout and media lifecycle' { npm.cmd run test:browser -- --reporter 'list,json' }
  Write-BrowserTotals 'Homepage and tour browser'
  Write-Output 'All homepage checks passed. Browser totals and screenshots: .render/left-layout-485/'
} finally {
  if ($transcribing) { Stop-Transcript | Out-Null }
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previousEnv[$name], 'Process') }
  Set-Location $previousLocation
}
