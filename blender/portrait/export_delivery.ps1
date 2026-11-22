param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference='Stop'
$Root=[IO.Path]::GetFullPath($Root)
if ($Root -notmatch '^C:\\amr-render\\mobile-hud-478-[a-zA-Z0-9-]+$') { throw 'Expected issue-owned render directory' }
$archive=Join-Path $Root 'delivery.zip'
if (Test-Path -LiteralPath $archive) { throw 'Delivery already exists' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$zip=[IO.Compression.ZipFile]::Open($archive,[IO.Compression.ZipArchiveMode]::Create)
try {
    foreach($name in @('servomotor','reducer','ethercat-servo-drive','industrial-camera','industrial-fiber-laser','ai-chips','batteries','rosie','rosie-tasks')) {
        $folder=Join-Path $Root "scenes/$name"
        $info=Get-Content (Join-Path $folder 'framing.json') -Raw | ConvertFrom-Json
        $files=@('framing.json',"$name-portrait.blend","$name-portrait-master.mp4",
            'final/frame_0001.png',('final/frame_{0:D4}.png' -f [int]($info.frames/3)),
            ('final/frame_{0:D4}.png' -f [int]$info.frames),('final/frame_{0:D4}.png' -f ([int]$info.frames+1)))
        foreach($file in $files) {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $folder $file),"$name/$file",[IO.Compression.CompressionLevel]::NoCompression) | Out-Null
        }
    }
} finally { $zip.Dispose() }
Get-Item -LiteralPath $archive | Select-Object FullName,Length
