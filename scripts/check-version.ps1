#Requires -Version 7.4
param([string]$Tag)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $studio = 'apps/studio'
    $desktop = "$studio/src-tauri"
    $tauri = Get-Content -Raw "$desktop/tauri.conf.json" | ConvertFrom-Json
    $version = $tauri.version
    # Windows installers use three numeric fields. Keep prerelease tags unambiguous.
    $number = '(?:0|[1-9][0-9]*)'
    if ($version -cnotmatch "^$number\.$number\.$number(?:-(?:alpha|beta|rc)\.$number)?$") {
        throw "Expected X.Y.Z or X.Y.Z-(alpha|beta|rc).N in tauri.conf.json, got '$version'"
    }
    if ($Tag -and $Tag -cne "v$version") {
        throw "Tag '$Tag' does not match v$version"
    }

    $npm = Get-Content -Raw "$studio/package.json" | ConvertFrom-Json
    $lock = Get-Content -Raw "$studio/package-lock.json" | ConvertFrom-Json -AsHashtable
    $versions = [ordered]@{
        'package.json' = $npm.version
        'package-lock.json' = $lock.version
        'package-lock.json (root)' = $lock.packages[''].version
    }
    foreach ($manifest in 'Cargo.toml', "$desktop/Cargo.toml") {
        $metadata = cargo metadata --manifest-path $manifest --format-version 1 --no-deps --locked | ConvertFrom-Json
        foreach ($package in $metadata.packages) {
            $versions[$package.name] = $package.version
        }
    }
    foreach ($entry in $versions.GetEnumerator()) {
        if ($entry.Value -cne $version) {
            throw "$($entry.Key) has version '$($entry.Value)', expected '$version' from tauri.conf.json"
        }
    }
    $version
} finally {
    Pop-Location
}
