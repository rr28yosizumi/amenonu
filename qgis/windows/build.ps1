# Build the x64 Qt/WebView2 bridge with the static Microsoft loader.
param([switch]$SetupOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cache = Join-Path (Split-Path -Parent $root) '.windows'
$version = '1.0.2903.40'
$hash = 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74'
$zip = Join-Path $cache "webview2-$version.zip"
$sdk = Join-Path $cache "webview2-$version"
New-Item -ItemType Directory -Force -Path $cache | Out-Null
if (!(Test-Path -LiteralPath $zip)) {
    $url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip
}
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $hash) {
    throw "WebView2 SDK verification failed: $zip"
}
if ($SetupOnly) { return }
Expand-Archive -LiteralPath $zip -DestinationPath $sdk -Force
$finder = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$vs = & $finder -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Install Visual Studio C++ x64 build tools.' }
$vc = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
$out = Join-Path $root 'amenonu_qgis\win64'
New-Item -ItemType Directory -Force -Path $out | Out-Null
Push-Location $cache
try {
    $native = Join-Path $sdk 'build\native'
    $compile = "cl /nologo /O2 /MT /EHsc /std:c++17 /LD /I`"$native\include`" `"$PSScriptRoot\webview.cpp`" `"$native\x64\WebView2LoaderStatic.lib`" advapi32.lib shell32.lib user32.lib ole32.lib shlwapi.lib version.lib /link /out:webview.dll"
    & cmd.exe /d /s /c "call `"$vc`" && $compile"
    if ($LASTEXITCODE) { throw 'WebView2 compilation failed' }
    Copy-Item -LiteralPath 'webview.dll',"$sdk\LICENSE.txt","$sdk\NOTICE.txt" -Destination $out -Force
} finally {
    Pop-Location
}
