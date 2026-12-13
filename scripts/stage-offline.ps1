#Requires -Version 7.4
param([Parameter(Mandatory)][string]$Destination)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Resolve-Path "$PSScriptRoot/..").Path
$cache = "$root/target/offline-cache"
$offline = (New-Item -ItemType Directory -Path $Destination).FullName
$model = "$offline/allin1"
$src = "$root/models/allin1"
& "$src/install.ps1" -PortablePython -Destination $model -Cache $cache
& "$src/install.ps1" -WeightsOnly -Destination "$cache/weights"
[void](New-Item -ItemType Directory -Path "$model/weights")
foreach ($file in (Get-Content -Raw -LiteralPath "$src/weights.json" | ConvertFrom-Json)) {
    Copy-Item -LiteralPath "$cache/weights/$($file.name)" -Destination "$model/weights"
}
Copy-Item -LiteralPath "$src/weights.json", "$src/requirements-win.txt" -Destination $model
& "$PSScriptRoot/stage-ffmpeg.ps1" -Destination $offline -Cache "$root/target/ffmpeg-cache"
Copy-Item -LiteralPath "$root/LICENSES/allin1" -Destination "$offline/LICENSES" -Recurse

# Use the VS redistributable files, never DLLs from System32. PyTorch and
# ONNX Runtime need the Microsoft C++ runtime next to the private interpreter.
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -prerelease -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Visual Studio C++ build tools not found.' }
$redist = Get-ChildItem -Path "$vs/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT" -Directory |
    Sort-Object { [version]$_.Parent.Parent.Name } -Descending | Select-Object -First 1
if (!$redist) { throw 'Visual C++ x64 redistributables not found.' }
Copy-Item -Path "$($redist.FullName)/*.dll" -Destination "$model/env" -Force
foreach ($required in 'python.exe','msvcp140.dll','vcruntime140_1.dll','Lib/site-packages/torch/lib/torch_cpu.dll') {
    if (!(Test-Path -LiteralPath "$model/env/$required" -PathType Leaf)) { throw "Missing $required" }
}
