#Requires -Version 7.4
param(
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$Cache
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$ProgressPreference = 'SilentlyContinue'

# Pin a retained monthly release, including the exact FFmpeg and build recipe revisions.
# The binary hash is from this release's checksums.sha256. Source hashes pin GitHub archives.
$release = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45'
$build = 'ffmpeg-n8.1.3-1018-g945159fc5b-win64-lgpl-8.1'
$binaryHash = 'a38f0e8a61686838186ac51e7b81afe3e23a5950b5e9346b38114689da8e02bc'
$ffmpegRef = '945159fc5ba05803b630b64bfe62ace6d50b85ad'
$buildRef = 'c749f2e6531ef8ff4b83c5babe7af739d5243aa6'
$cacheDir = (New-Item -ItemType Directory -Force -Path $Cache).FullName

function Get-VerifiedArchive([string]$Name, [string]$Uri, [string]$Sha256) {
    $path = Join-Path $cacheDir $Name
    if ([IO.File]::Exists($path) -and (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -eq $Sha256) {
        return $path
    }
    $temp = "$path.$([guid]::NewGuid()).partial"
    try {
        Invoke-WebRequest -Uri $Uri -OutFile $temp -MaximumRetryCount 2 -RetryIntervalSec 5
        if ((Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash -ne $Sha256) {
            throw "SHA-256 mismatch for $Name"
        }
        [IO.File]::Move($temp, $path, $true)
    } finally {
        if ([IO.File]::Exists($temp)) { Remove-Item -LiteralPath $temp }
    }
    return $path
}

$binary = Get-VerifiedArchive "$build.zip" "$release/$build.zip" $binaryHash
$source = Get-VerifiedArchive "FFmpeg-$ffmpegRef.tar.gz" "https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/$ffmpegRef" '5c7e577c1b820fb0f7f22354878e540cd08a025125b893e55bfc8d4dc200647a'
$recipe = Get-VerifiedArchive "FFmpeg-Builds-$buildRef.tar.gz" "https://codeload.github.com/FFmpeg-Builds/FFmpeg-Builds/tar.gz/$buildRef" 'ab069bc6e1e6929c1693620ce5c1d183994b3695ddfecb2709af214833486f17'

$out = (New-Item -ItemType Directory -Force -Path $Destination).FullName
$licenses = (New-Item -ItemType Directory -Force -Path "$out/LICENSES/FFmpeg").FullName
$zip = [IO.Compression.ZipFile]::OpenRead($binary)
try {
    foreach ($tool in 'ffmpeg.exe', 'ffprobe.exe') {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry("$build/bin/$tool"), "$out/$tool", $true)
    }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry("$build/LICENSE.txt"), "$licenses/COPYING.LGPLv3", $true)
} finally {
    $zip.Dispose()
}
Copy-Item -LiteralPath $source, $recipe -Destination $licenses
tar.exe -xzf $source -C $licenses --strip-components=1 "FFmpeg-$ffmpegRef/COPYING.GPLv3" "FFmpeg-$ffmpegRef/LICENSE.md"
$version = & "$out/ffmpeg.exe" -version
$probeVersion = & "$out/ffprobe.exe" -version
if ($version[0] -notlike 'ffmpeg version *945159fc5b*' -or $probeVersion[0] -notlike 'ffprobe version *945159fc5b*') {
    throw 'FFmpeg and FFprobe must match the pinned build.'
}
@"
LumaFlow Studio invokes two standalone programs from the FFmpeg project.
The Windows x64 static LGPL build is distributed unchanged under the GNU
Lesser General Public License version 3 or later. See COPYING.LGPLv3,
COPYING.GPLv3 and LICENSE.md. You may replace either executable.

$release/$build.zip
SHA-256  $binaryHash
$release/checksums.sha256

This directory includes the corresponding FFmpeg source and the build
scripts with dependency sources listed under scripts.d. See the upstream
README for the Docker build, using the arguments win64 lgpl 8.1 and the
FFmpeg revision below in place of the moving release branch.

https://github.com/FFmpeg/FFmpeg/tree/$ffmpegRef
https://github.com/FFmpeg-Builds/FFmpeg-Builds/tree/$buildRef

$($version -join "`n")
$($probeVersion[0])
"@ | Set-Content -LiteralPath "$licenses/NOTICE.txt" -Encoding utf8NoBOM
