# Invoke through ai-app-router submit test after committing the completed assets.
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))
Push-Location $root
try {
    py -3.12 -m unittest discover -s blender/buildrobots/components/h-frame -p test_install.py
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    $blender = if ($env:BLENDER) { $env:BLENDER } else { 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe' }
    py -3.12 blender/buildrobots/verify_sources.py --blender $blender
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    $report = '.render/h-frame/router-scene-' + (Get-Date -Format 'yyyyMMddTHHmmssffff') + '.json'
    & $blender -b --disable-autoexec --python-exit-code 1 --python blender/buildrobots/components/h-frame/verify_loop.py -- --source blender/buildrobots/components/h-frame/h-frame.blend --loop blender/buildrobots/components/h-frame/h-frame-loop.blend --output $report
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
Push-Location (Join-Path $PSScriptRoot '../../../../buildrobots/v1')
try {
    npm test
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm run build
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    # Existing coverage exercises H-frame playback, pause/resume and resizing.
    npx playwright test test/browser/components.spec.ts --grep 'rapid revisits|resizing and rotating'
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
