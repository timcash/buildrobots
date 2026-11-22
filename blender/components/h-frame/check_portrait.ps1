# Scoped test route for the native portrait handoff; invoke with ai-app-router.
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../../..'))
Push-Location $root
try {
    py -3.12 blender/buildrobots/verify_sources.py
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    $blender = if ($env:BLENDER) { $env:BLENDER } else { 'C:/Program Files/Blender Foundation/Blender 5.1/blender.exe' }
    & $blender -b --disable-autoexec blender/buildrobots/components/h-frame/h-frame-portrait.blend --python-exit-code 1 --python blender/buildrobots/check_blend.py
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    & $blender -b --disable-autoexec --python-exit-code 1 --python blender/buildrobots/components/h-frame/verify_loop.py -- --source blender/buildrobots/components/h-frame/h-frame.blend --loop blender/buildrobots/components/h-frame/h-frame-portrait.blend --portrait
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    py -3.12 blender/buildrobots/components/h-frame/verify_portrait_media.py
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
Push-Location (Join-Path $root 'buildrobots/v1')
try {
    node --experimental-strip-types --test test/component-encoder.test.ts test/components.test.ts
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    npm run build
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
