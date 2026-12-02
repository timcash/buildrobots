$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$ToolsDir = Join-Path $Root ".tools"
$BinDir = Join-Path $ToolsDir "bin"
$CachedBin = Join-Path $BinDir "buildrobots.exe"
$V1Dir = Join-Path $Root "v1"

# 1. Resolve Go binary (use system Go or auto-bootstrap Go 1.24.2 into .tools/go)
$GoBin = $null
$LocalGo = Join-Path $ToolsDir "go\bin\go.exe"
if (Test-Path $LocalGo) {
  $GoBin = $LocalGo
} else {
  $SysGo = Get-Command go -ErrorAction SilentlyContinue
  if ($SysGo) {
    $GoBin = $SysGo.Source
  }
}

if (-not $GoBin) {
  $GoVer = "1.24.2"
  $Arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "amd64" }
  $Url = "https://go.dev/dl/go$GoVer.windows-$Arch.zip"
  New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null
  $ZipPath = Join-Path $ToolsDir "go.zip"
  Write-Host "bootstrap: downloading Go $GoVer into .tools/go/..."
  Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $ZipPath
  Expand-Archive -Path $ZipPath -DestinationPath $ToolsDir -Force
  Remove-Item -Force $ZipPath
  $GoBin = $LocalGo
}

# 2. Build & cache native buildrobots.exe whenever any v1/*.go or go.mod changes (~10ms startup)
$NeedsBuild = -not (Test-Path $CachedBin)
if (-not $NeedsBuild) {
  $BinMtime = (Get-Item $CachedBin).LastWriteTimeUtc
  $SrcFiles = Get-ChildItem -Path $V1Dir -File | Where-Object { $_.Extension -eq ".go" -or $_.Name -eq "go.mod" }
  foreach ($f in $SrcFiles) {
    if ($f.LastWriteTimeUtc -gt $BinMtime) {
      $NeedsBuild = $true
      break
    }
  }
}

if ($NeedsBuild) {
  New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
  Push-Location $V1Dir
  try {
    & $GoBin build -o $CachedBin .
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    Pop-Location
  }
}

Push-Location $V1Dir
try {
  & $CachedBin @args
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
