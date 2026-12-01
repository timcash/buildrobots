$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location (Join-Path $Root "v1")
try {
  & go run . @args
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
