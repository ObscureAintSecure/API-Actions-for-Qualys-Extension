# Builds the Chrome Web Store upload zip in ..\API-Actions-for-Qualys-Extension-dist\,
# outside the folder Chrome loads unpacked.
# Only runtime files go in; docs, dev notes, tests, and scripts stay out.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$files = 'manifest.json', 'background.js', 'content.js', 'content', 'lib', 'ui', 'icons'
$out = Join-Path (Split-Path $PSScriptRoot -Parent) 'API-Actions-for-Qualys-Extension-dist'
$zip = Join-Path $out "api-actions-for-qualys-v$version.zip"

New-Item -ItemType Directory -Force $out | Out-Null
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $files -DestinationPath $zip
Write-Output "Built $zip"
