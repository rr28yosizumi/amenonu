# Run from PowerShell 5.1 or later. See docs/windows.md.
[CmdletBinding()]
param(
    [ValidateSet('Build', 'Setup', 'Test', 'Dev', 'Sdk')]
    [string]$Task = 'Build',
    [switch]$Browser
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$local = Join-Path $root '.windows'
$pnpm = 'pnpm@11.29.2'
$rust = '1.101.0'

function Invoke-Checked {
    # A named $Program parameter would consume Cargo's -p option.
    $program = $args[0]
    $arguments = $args[1..($args.Count - 1)]
    & $program @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$args failed (exit $LASTEXITCODE). See docs/windows.md."
    }
}

function Initialize-Python {
    $version = '3.12.10'
    $destination = Join-Path $local "python-$version"
    $bin = Join-Path $destination 'tools'
    $python = Join-Path $bin 'python.exe'
    if (!(Test-Path -LiteralPath $python)) {
        Write-Host "Downloading CPython $version (x64)"
        New-Item -ItemType Directory -Force -Path $local | Out-Null
        $archive = Join-Path $local "python-$version.zip"
        $url = "https://api.nuget.org/v3-flatcontainer/python/$version/python.$version.nupkg"
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne
            '0EB85C2DFCCCCF1B17352DE4C397F69194035B7D37149EACC16F1147D93DE3B8') {
            throw 'Python download failed SHA256 verification.'
        }
        Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
        Remove-Item -LiteralPath $archive
    }
    if (!(Test-Path -LiteralPath "$bin\libs\python3.lib")) {
        throw "Missing python3.lib. Rename $destination and retry."
    }
    # Node's delivery tests invoke python3 by name, including on Windows.
    if (!(Test-Path -LiteralPath "$bin\python3.exe")) {
        Copy-Item -LiteralPath $python -Destination "$bin\python3.exe"
    }
    $env:PATH = "$bin;$bin\Scripts;$env:PATH"
    $env:PYTHONHOME = $null
    $env:PYTHONPATH = $null
    $env:PYTHONNOUSERSITE = '1'
    $env:PYTHONUTF8 = '1'
    $env:PYO3_PYTHON = $python
    $env:QT_PLUGIN_PATH = $null
    $env:QT_QPA_PLATFORM_PLUGIN_PATH = $null
    $env:QT_QPA_PLATFORM = 'offscreen'
    Invoke-Checked $python -V
    if ($Task -in 'Setup','Test') {
        Invoke-Checked $python -m pip install --disable-pip-version-check --only-binary=:all: 'PyQt6==6.12.2' 'jsonschema==4.25.1'
        Invoke-Checked $python -c 'from PyQt6 import QtGui, QtWidgets'
    }
}

function Initialize-Rust {
    if (!(Get-Command rustup.exe -ErrorAction SilentlyContinue)) {
        throw 'Install rustup (x64 MSVC), Visual Studio C++ Build Tools and Windows SDK. See docs/windows.md.'
    }
    $toolchain = "$rust-x86_64-pc-windows-msvc"
    $installed = Invoke-Checked rustup.exe toolchain list
    if ($installed -match '^stable-x86_64-pc-windows-msvc\b' -and
        (Invoke-Checked rustup.exe run stable-x86_64-pc-windows-msvc rustc -V) -like "rustc $rust *") {
        $toolchain = 'stable-x86_64-pc-windows-msvc'
    } elseif (!($installed -match "(?m)^$([regex]::Escape($toolchain))\b")) {
        Invoke-Checked rustup.exe toolchain install $toolchain --profile minimal --no-self-update
    }
    $env:RUSTUP_TOOLCHAIN = $toolchain
    if ($Task -in 'Setup','Test') {
        Invoke-Checked rustup.exe component add rustfmt clippy --toolchain $env:RUSTUP_TOOLCHAIN
    }
    Invoke-Checked rustc.exe -V
    # Use the paths expected by QGIS and the browser fixtures.
    $env:CARGO_TARGET_DIR = $null
}

# Keep the caller's shell unchanged, even if a native command fails.
$keys = 'PATH','PYTHONHOME','PYTHONPATH','PYTHONNOUSERSITE','PYTHONUTF8','PYO3_PYTHON',
        'QT_PLUGIN_PATH','QT_QPA_PLATFORM_PLUGIN_PATH','QT_QPA_PLATFORM','RUSTUP_TOOLCHAIN',
        'CARGO_TARGET_DIR','AMENONU_CLI','AMENONU_SDK'
$saved = @{}
foreach ($key in $keys) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }
Push-Location -LiteralPath $root
try {
    if ($Browser -and $Task -ne 'Test') { throw 'Use -Browser with Test.' }
    if (!(Get-Command node.exe -ErrorAction SilentlyContinue) -or
        !(Get-Command corepack.cmd -ErrorAction SilentlyContinue) -or
        (Invoke-Checked node.exe -v) -notlike 'v24.*') {
        throw 'Install Node.js 24 with Corepack. See docs/windows.md.'
    }
    if ($Task -notin 'Dev','Sdk') {
        Initialize-Rust
        Initialize-Python
    }
    Set-Location -LiteralPath "$root\sdk"
    Invoke-Checked corepack.cmd $pnpm install --frozen-lockfile
    if ($Task -eq 'Dev') {
        Invoke-Checked corepack.cmd $pnpm run dev
        return
    }
    if ($Task -ne 'Setup') {
        if ($Task -eq 'Test') {
            Invoke-Checked corepack.cmd $pnpm run check
            Invoke-Checked corepack.cmd $pnpm run test
        }
        Invoke-Checked corepack.cmd $pnpm run build:sdk
        Invoke-Checked corepack.cmd $pnpm run build:hello
    }
    if ($Task -eq 'Sdk') { return }

    foreach ($project in 'spatial','tools\scene-delivery') {
        Set-Location -LiteralPath "$root\$project"
        if ($Task -eq 'Setup') {
            Invoke-Checked cargo.exe fetch --locked --target x86_64-pc-windows-msvc
            continue
        }
        if ($Task -eq 'Test') {
            Invoke-Checked cargo.exe fmt --all '--' --check
            Invoke-Checked cargo.exe clippy --workspace --locked --all-targets '--' -D warnings
            Invoke-Checked cargo.exe test --workspace --locked
        }
        if ($project -eq 'spatial') {
            Invoke-Checked cargo.exe build --release --locked -p amenonu-spatial
        } else {
            Invoke-Checked cargo.exe build --release --locked
        }
    }
    & "$root\qgis\windows\build.ps1" -SetupOnly:($Task -eq 'Setup')
    if ($Task -eq 'Setup') { return }

    $env:AMENONU_CLI = "$root\spatial\target\release\amenonu-spatial.exe"
    $env:AMENONU_SDK = "$root\sdk"
    Set-Location -LiteralPath "$root\qgis"
    Invoke-Checked node.exe viewer/build.mjs
    Invoke-Checked $env:PYO3_PYTHON package.py
    if ($Task -eq 'Test') {
        foreach ($test in 'test_stream','test_scene_export','pipeline','source_test','qt_smoke') {
            Invoke-Checked $env:PYO3_PYTHON "tests/$test.py"
        }
        Set-Location -LiteralPath $root
        Invoke-Checked $env:PYO3_PYTHON spec/scene/test_scene.py
        Set-Location -LiteralPath "$root\sdk"
        Invoke-Checked corepack.cmd $pnpm run test:spatial-interop
        if ($Browser) {
            foreach ($sample in 'delivery','wide','collaboration') {
                Invoke-Checked corepack.cmd $pnpm run test:browser $sample
            }
        }
    }
    Write-Host "Done. See $root\docs\windows.md for output paths."
} finally {
    Pop-Location
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
}
