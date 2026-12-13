#Requires -Version 7.4
param(
    [string]$Tag,
    [switch]$StudioOnly,
    [switch]$NoInstaller,
    [switch]$WithOffline,
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

# Write only the named inputs. Never recursively archive the repository or a stale staging folder.
function New-DistributionArchive([string]$Path, [hashtable]$Files) {
    $stream = [IO.File]::Create($Path)
    try {
        $archive = [IO.Compression.ZipArchive]::new($stream, 'Create')
        try {
            foreach ($entry in $Files.GetEnumerator()) {
                [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                    $archive, $entry.Value, $entry.Key, 'Optimal'
                )
            }
        } finally {
            $archive.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        foreach ($name in $Files.Keys) {
            if (!$zip.GetEntry($name)) { throw "Studio ZIP is missing $name" }
        }
    } finally {
        $zip.Dispose()
    }
}

function Assert-InstallerFiles([string]$Recipe, [hashtable]$Files) {
    foreach ($name in $Files.Keys) {
        $marker = '/oname=' + $name.Replace('/', '\') + '"'
        if (!$Recipe.Contains($marker)) { throw "Studio installer is missing $name" }
    }
}

$root = (Resolve-Path "$PSScriptRoot/..").Path
$oldTarget = $env:CARGO_TARGET_DIR
Push-Location $root
try {
    if (-not $IsWindows -or (rustc -vV) -notcontains 'host: x86_64-pc-windows-msvc') {
        throw 'Packaging requires Windows and Rust x86_64-pc-windows-msvc.'
    }
    $version = & "$PSScriptRoot/check-version.ps1" -Tag $Tag
    $env:CARGO_TARGET_DIR = "$root/target"
    cargo build -p lumaflow-cli --release --locked
    $cli = "$root/target/release/lumaflow.exe"
    & $cli eval examples/demo_multisong.luma --time-ms 64000

    $studio = "$root/apps/studio"
    Set-Location $studio
    $env:CARGO_TARGET_DIR = "$studio/src-tauri/target"
    # Capture both portable archives before the NSIS bundler patches the executable.
    npm.cmd run tauri build -- --ci --no-bundle -- --locked
    $built = "$env:CARGO_TARGET_DIR/release"

    Set-Location $root
    if (!$OutputDirectory) { $OutputDirectory = "target/distribution/$version" }
    $distribution = (New-Item -ItemType Directory -Force $OutputDirectory).FullName
    $assets = @()
    $common = @{}
    foreach ($item in 'LICENSE', 'LICENSES/LumaFlow-v1-GPL-3.0.txt', 'THIRD_PARTY_NOTICES.md', 'examples/demo_multisong.luma', 'examples/2025-liuguang-official-replay.luma') {
        $common[$item] = "$root/$item"
    }
    # Both ZIPs and both installers use the same paths relative to Studio.
    $cliFiles = @{ 'lumaflow.exe' = $cli }
    foreach ($item in 'skills/lumaflow/README.md', 'skills/lumaflow/SKILL.md', 'skills/lumaflow/references/cli-and-schema.md') {
        $cliFiles[$item] = "$root/$item"
    }
    $portable = "$distribution/LumaFlow-Studio-$version-windows-x64.zip"
    $studioFiles = $common + $cliFiles + @{
        'lumaflow-studio.exe' = "$built/lumaflow-studio.exe"
    }
    New-DistributionArchive $portable $studioFiles
    $assets += $portable
    if ($WithOffline) {
        # Use a fresh tree for every release. Never package the developer's venv,
        # Python download cache, inference cache or extra research checkpoints.
        $stage = (New-Item -ItemType Directory -Path "target/offline-$([guid]::NewGuid().ToString('N'))").FullName
        $offline = "$stage/offline"
        & "$PSScriptRoot/stage-offline.ps1" -Destination $offline
        foreach ($entry in $studioFiles.GetEnumerator()) {
            $destination = Join-Path $stage $entry.Key
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
            Copy-Item -LiteralPath $entry.Value -Destination $destination
        }
        $archive = "$distribution/LumaFlow-Studio-$version-windows-x64-offline.zip"
        $stream = [IO.File]::Create($archive)
        try {
            [IO.Compression.ZipFile]::CreateFromDirectory($stage, $stream, 'Fastest', $false)
        } finally {
            $stream.Dispose()
        }
        & "$PSScriptRoot/test-offline.ps1" -Archive $archive
        $assets += $archive
    }
    if (-not $NoInstaller) {
        Set-Location $studio
        $env:CARGO_TARGET_DIR = "$studio/src-tauri/target"
        $installer = "$built/bundle/nsis/LumaFlow Studio_${version}_x64-setup.exe"
        $resources = @{}
        foreach ($entry in $cliFiles.GetEnumerator()) { $resources[$entry.Value] = $entry.Key }
        $config = "$built/tauri.cli.json"
        @{ bundle = @{ resources = $resources } } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $config -Encoding utf8NoBOM
        npm.cmd run tauri bundle -- --ci --bundles nsis --config $config
        $recipe = Get-Content -LiteralPath "$built/nsis/x64/installer.nsi" -Raw
        Assert-InstallerFiles $recipe $cliFiles
        $setup = "$distribution/LumaFlow-Studio-$version-windows-x64-setup.exe"
        Copy-Item -LiteralPath $installer -Destination $setup
        $assets += $setup
        if ($WithOffline) {
            $config = "$stage/tauri.offline.json"
            @{
                bundle = @{
                    resources = $resources + @{ "$offline/" = 'offline/' }
                    windows = @{
                        webviewInstallMode = @{ type = 'offlineInstaller' }
                        nsis = @{ compression = 'zlib' }
                    }
                }
            } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $config -Encoding utf8NoBOM
            npm.cmd run tauri bundle -- --ci --bundles nsis --config $config
            $recipe = Get-Content -LiteralPath "$built/nsis/x64/installer.nsi" -Raw
            Assert-InstallerFiles $recipe $cliFiles
            foreach ($required in 'INSTALLWEBVIEW2MODE "offlineInstaller"', '/oname=offline\ffmpeg.exe', '/oname=offline\ffprobe.exe', '/oname=offline\allin1\env\python.exe', '/oname=offline\allin1\weights\harmonix-fold2-') {
                if (!$recipe.Contains($required)) { throw "Offline installer is missing $required" }
            }
            $setup = "$distribution/LumaFlow-Studio-$version-windows-x64-offline-setup.exe"
            Copy-Item -LiteralPath $installer -Destination $setup
            $assets += $setup
        }
        Set-Location $root
    }
    if ($WithOffline -and [IO.Path]::GetDirectoryName($stage) -eq (Resolve-Path "$root/target").Path -and
        [IO.Path]::GetFileName($stage) -match '^offline-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
    $sums = foreach ($file in $assets) {
        if ((Get-Item -LiteralPath $file).Length -ge 2GB) { throw "GitHub release asset too large: $file" }
        $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $([IO.Path]::GetFileName($file))"
    }
    [IO.File]::WriteAllText("$distribution/SHA256SUMS.txt", ($sums -join "`n") + "`n")
    Write-Host "Built in $distribution"
    $sums
} finally {
    Pop-Location
    $env:CARGO_TARGET_DIR = $oldTarget
}
