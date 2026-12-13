#Requires -Version 7.4
param([Parameter(Mandatory)][string]$Archive)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
# Relocate the release ZIP. The test must work with neither the checkout's
# Python/weights nor any developer copy of ffmpeg on PATH.
$target = (Resolve-Path "$PSScriptRoot/../target").Path
$test = (New-Item -ItemType Directory -Path "$target/离线 QA-$([guid]::NewGuid().ToString('N').Substring(0,8))").FullName
$oldPath = $env:PATH
$oldHome = $env:LUMAFLOW_ALLIN1_HOME
$oldLocal = $env:LOCALAPPDATA
try {
    [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Archive).Path, $test)
    $env:PATH = "$env:SystemRoot\System32"
    $env:LUMAFLOW_ALLIN1_HOME = $null
    $env:LOCALAPPDATA = "$test/user"
    foreach ($name in 'lumaflow-studio.exe','lumaflow.exe','offline/ffmpeg.exe','offline/ffprobe.exe',
                      'skills/lumaflow/README.md','skills/lumaflow/SKILL.md','skills/lumaflow/references/cli-and-schema.md',
                      'offline/allin1/env/python.exe','offline/allin1/env/msvcp140.dll') {
        if (!(Test-Path -LiteralPath "$test/$name" -PathType Leaf)) { throw "Incomplete offline build: missing $name" }
    }
    foreach ($name in 'cache','env/pyvenv.cfg','env/Scripts','weights/htdemucs.th') {
        if (Test-Path -LiteralPath "$test/offline/allin1/$name") { throw "Unexpected private file in release: $name" }
    }
    $weights = Get-ChildItem -LiteralPath "$test/offline/allin1/weights" -File -Force
    if ($weights.Count -ne 7 -or ($weights.Name -like 'harmonix-fold[0-2]-*.pth').Count -ne 3) {
        throw 'Release weights must contain only Harmonix folds 0-2 and the four Spleeter stems.'
    }
    & "$test/offline/ffmpeg.exe" -nostdin -v error -f lavfi -i 'aevalsrc=0.7*sin(2*PI*80*t)*lt(mod(t\,0.5)\,0.06):d=20' "$test/beat.wav"
    & "$test/offline/ffprobe.exe" -v error -show_entries format=duration "$test/beat.wav"
    & "$test/lumaflow.exe" analyze "$test/beat.wav" --allin1 --folds 3 --output "$test/report.json"
    $report = Get-Content -LiteralPath "$test/report.json" -Raw | ConvertFrom-Json
    if (!$report.songs.Count -or !(Get-ChildItem -Path "$test/user/com.lumaflow.studio/allin1-cache/*/*-fold2.npy")) {
        throw 'Offline inference did not produce a song and three-fold results.'
    }
    Write-Host 'Relocated offline Studio package passed FFmpeg, FFprobe and All-In-One inference.'
} finally {
    $env:PATH = $oldPath
    $env:LUMAFLOW_ALLIN1_HOME = $oldHome
    $env:LOCALAPPDATA = $oldLocal
    if ([IO.Path]::GetDirectoryName($test) -eq $target -and [IO.Path]::GetFileName($test) -match '^离线 QA-[0-9a-f]{8}$') {
        Remove-Item -LiteralPath $test -Recurse -Force
    }
}
