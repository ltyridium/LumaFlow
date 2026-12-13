#Requires -Version 5.1
[CmdletBinding(DefaultParameterSetName = 'Manual')]
param(
    [Parameter(ParameterSetName = 'Manual')][string]$Python = 'python',
    [Parameter(ParameterSetName = 'Auto')][switch]$Auto,
    [Parameter(ParameterSetName = 'Prefetch', Mandatory)][switch]$WeightsOnly,
    [Parameter(ParameterSetName = 'Portable', Mandatory)][switch]$PortablePython,
    [Parameter(ParameterSetName = 'Portable', Mandatory)][ValidateNotNullOrEmpty()][string]$Cache,
    [Parameter(ParameterSetName = 'Portable', Mandatory)]
    [Parameter(ParameterSetName = 'Prefetch', Mandatory)][ValidateNotNullOrEmpty()][string]$Destination
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$envDir = Join-Path $PSScriptRoot 'env'
$runtime = Join-Path $envDir 'Scripts\python.exe'
$requirements = Join-Path $PSScriptRoot 'requirements-win.txt'

# A retry only downloads missing or damaged files. Never promote a partial download.
function Save-VerifiedDownload([string]$Url, [string]$Path, [string]$Sha256) {
    if ((Test-Path -LiteralPath $Path -PathType Leaf) -and
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Sha256) { return }
    $name = [IO.Path]::GetFileName($Path)
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile "$Path.partial" -TimeoutSec 600
    } catch {
        throw "Download failed for $name from $(([uri]$Url).Host). $($_.Exception.Message)"
    }
    if ((Get-FileHash -LiteralPath "$Path.partial" -Algorithm SHA256).Hash -ne $Sha256) {
        throw "SHA256 mismatch for $name. Retry installation."
    }
    Move-Item -LiteralPath "$Path.partial" -Destination $Path -Force
}

function Install-ModelWeights([string]$Folder) {
    $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Folder)
    [void][IO.Directory]::CreateDirectory($dir)
    $files = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'weights.json') | ConvertFrom-Json
    for ($i = 0; $i -lt $files.Count; $i++) {
        $file = $files[$i]
        Write-Output "LUMAFLOW weights $($i + 1)/$($files.Count)"
        Save-VerifiedDownload $file.url (Join-Path $dir $file.name) $file.sha256
    }
}

if ($WeightsOnly) {
    Install-ModelWeights $Destination
    return
}

$tools = Join-Path $PSScriptRoot 'runtime'
$pythonDir = Join-Path $PSScriptRoot 'python'
if ($PortablePython) {
    $root = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
    $tools = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Cache)
    if ((Test-Path -LiteralPath $root) -and (Get-ChildItem -Force -LiteralPath $root)) {
        throw 'Portable Python requires an empty destination.'
    }
    if (($tools + '\').StartsWith($root.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The build cache must be outside the portable destination.'
    }
    $envDir = Join-Path $root 'env'
    $pythonDir = Join-Path $tools 'python'
}

Write-Output 'LUMAFLOW python'
if ($Auto -or $PortablePython) {
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Automatic setup requires Windows x64.' }
    if ($Auto -and !(Test-Path -LiteralPath "$env:SystemRoot\System32\msvcp140.dll")) {
        throw 'Install the Microsoft Visual C++ x64 Redistributable or use LumaFlow Studio offline-setup.exe.'
    }
    # Pin the Windows wheel from https://pypi.org/project/uv/0.13.15/#files.
    # Extract uv.exe from the verified wheel on every run, even when cached.
    [void][IO.Directory]::CreateDirectory($tools)
    $uv = Join-Path $tools 'uv.exe'
    $wheel = Join-Path $tools 'uv-0.13.15-py3-none-win_amd64.whl'
    $url = 'https://files.pythonhosted.org/packages/c6/3b/0c1e2fe29bb0d87f6ba80b278c70f1d6b773646b548c56e8c99c5e48ac4c/uv-0.13.15-py3-none-win_amd64.whl'
    Save-VerifiedDownload $url $wheel '6183584b554ee33119f58fde4fb7b30bbabc31515a8b4f6bcc7933dc9810c97b'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($wheel)
    try {
        $entry = $archive.Entries | Where-Object Name -eq 'uv.exe'
        if (!$entry) { throw 'uv.exe is missing from the Windows wheel.' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $uv, $true)
    } finally {
        $archive.Dispose()
    }

    $options = @('--no-config', '--quiet', '--cache-dir', (Join-Path $tools 'cache'))
    $previousDir = $env:UV_PYTHON_INSTALL_DIR
    try {
        $env:UV_PYTHON_INSTALL_DIR = $pythonDir
        & $uv python install --no-bin --no-registry 3.12.16 @options
        if ($LASTEXITCODE) { throw 'Private Python 3.12 download or installation failed.' }
        if (!$PortablePython) {
            & $uv venv --managed-python --no-python-downloads --python 3.12.16 --allow-existing $envDir @options
            if ($LASTEXITCODE) { throw 'Private Python environment creation failed.' }
        }
    } finally {
        $env:UV_PYTHON_INSTALL_DIR = $previousDir
    }
} elseif (!(Test-Path -LiteralPath $runtime -PathType Leaf)) {
    & $Python -I -c "import sys; sys.exit(sys.version_info[:2] != (3,12))"
    if ($LASTEXITCODE) { throw 'Use -Python with a Python 3.12 executable.' }
    & $Python -I -m venv $envDir | Out-Null
    if ($LASTEXITCODE) { throw 'Python environment creation failed.' }
}

Write-Output 'LUMAFLOW dependencies'
if ($PortablePython) {
    # Stage only the standalone interpreter and locked libraries. The temporary
    # prefix owns the generated console launchers, which contain absolute paths.
    $base = Join-Path $pythonDir 'cpython-3.12.16-windows-x86_64-none\python.exe'
    $stage = @'
import shutil, subprocess, sys, tempfile
from pathlib import Path

env = Path(sys.argv[1])
uv = sys.argv[2]
site = Path('Lib/site-packages')
skip = ('__pycache__', '*.py[co]', 'pyvenv.cfg')

def skip_build_files(folder, names):
    ignored = shutil.ignore_patterns(*skip)(folder, names)
    # These are for compiling custom C++ extensions. Keep all runtime DLLs.
    if Path(folder).name == 'torch':
        ignored.add('include')
    if Path(folder).parts[-2:] == ('torch', 'lib'):
        ignored.update(name for name in names if name.endswith('.lib'))
    return ignored

with tempfile.TemporaryDirectory(dir=Path(uv).parent) as prefix:
    subprocess.run([uv, 'pip', 'install', '--python', sys.executable, '--prefix', prefix,
                    '--no-deps', '--default-index', 'https://pypi.org/simple',
                    '--requirement', *sys.argv[3:]], check=True)
    shutil.copytree(Path(sys.executable).parent, env,
                    ignore=shutil.ignore_patterns('Scripts', 'site-packages', *skip))
    shutil.copytree(Path(prefix) / site, env / site, ignore=skip_build_files)
'@
    & $base -I -B -S -X utf8 -c $stage $envDir $uv $requirements @options
    if ($LASTEXITCODE) { throw 'Portable Python staging failed.' }
    return
}
if ($Auto) {
    & $uv pip install --python $runtime --no-deps --default-index https://pypi.org/simple --requirement $requirements @options
} else {
    & $runtime -I -m ensurepip --upgrade | Out-Null
    if ($LASTEXITCODE) { throw 'pip installation failed.' }
    & $runtime -I -m pip install --index-url https://pypi.org/simple --requirement $requirements | Out-Null
}
if ($LASTEXITCODE) { throw 'Inference dependency installation from PyPI failed.' }

Install-ModelWeights (Join-Path $PSScriptRoot 'weights')

Write-Output 'LUMAFLOW verify'
& $runtime -I -B -X utf8 -c "import runpy, sys, torch, torchaudio, onnxruntime, demucs_infer.states; runpy.run_path(sys.argv[1])" (Join-Path $PSScriptRoot 'structure.py') | Out-Null
if ($LASTEXITCODE) { throw 'Inference environment check failed.' }
