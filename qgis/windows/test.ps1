# Run the packaged plugin in a separate QGIS process and disposable profile.
param([Parameter(Mandatory=$true)][string]$Qgis)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Select-String -Path "$root\amenonu_qgis\metadata.txt" -Pattern '^version=([0-9.]+)$').Matches[0].Groups[1].Value
$zip = "$root\build\amenonu_qgis-$version.zip"
$work = Join-Path "$root\build" ("webview-test-" + [guid]::NewGuid().ToString('N'))
Write-Host "Test profile and captures: $work"
Expand-Archive -LiteralPath $zip -DestinationPath "$work\package"
if (!(Test-Path -LiteralPath "$work\package\amenonu_qgis\win64\webview.dll")) {
    throw 'Build the Windows plugin first.'
}
$previous = $env:AMENONU_WEBVIEW_TEST
try {
    $env:AMENONU_WEBVIEW_TEST = $work
    $arguments = "--nologo --noversioncheck --noplugins --profiles-path `"$work`" --profile webtest --code `"$root\tests\windows_webview.py`""
    $process = Start-Process -FilePath $Qgis -ArgumentList $arguments -PassThru -WindowStyle Hidden
    if (!$process.WaitForExit(120000)) {
        throw "QGIS test timed out (PID $($process.Id)). Check $work."
    }
    $result = Get-Content -LiteralPath "$work\result.txt" -Encoding UTF8
    $result
    if ($process.ExitCode -ne 0 -or $result[-1] -ne 'PASS') { throw 'WebView2 test failed.' }
} finally {
    $env:AMENONU_WEBVIEW_TEST = $previous
}
