[CmdletBinding()]
param(
  [string]$OutputDirectory = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'build-output'),
  [string]$PackageName = ("homework-injector-share-{0:yyyyMMdd-HHmmss}" -f (Get-Date))
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$sourceRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$outputRoot = [IO.Path]::GetFullPath($OutputDirectory)
$packageMetadata = Get-Content -Raw -LiteralPath (Join-Path $sourceRoot 'package.json') | ConvertFrom-Json
$packageVersion = [string]$packageMetadata.version
$requiredFiles = @(
  'core.js',
  'inject.js',
  'webui.js',
  'webui.html',
  'config.json',
  'package.json',
  'package-lock.json',
  'README.md',
  'README-SHARE.md',
  'start-homework-injector.cmd',
  'lib'
)

if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'webui.js') -PathType Leaf)) {
  throw "Homework injector source not found: $sourceRoot"
}

New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
$stageParent = Join-Path ([IO.Path]::GetTempPath()) ("homework-injector-package-" + [guid]::NewGuid().ToString('N'))
$stageRoot = Join-Path $stageParent $PackageName
$zipPath = Join-Path $outputRoot ($PackageName + '.zip')
$hashPath = $zipPath + '.sha256'

New-Item -ItemType Directory -Force -Path $stageRoot | Out-Null
try {
  foreach ($relativePath in $requiredFiles) {
    $sourcePath = Join-Path $sourceRoot $relativePath
    if (-not (Test-Path -LiteralPath $sourcePath)) {
      throw "Package allowlist entry not found: $relativePath"
    }
    Copy-Item -LiteralPath $sourcePath -Destination (Join-Path $stageRoot $relativePath) -Recurse -Force
  }

  $manifest = @(
    'Homework Injector standalone share package',
    "Build time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')",
    "Version: $packageVersion",
    'Entry: start-homework-injector.cmd',
    'Dependencies: installed on first run with npm ci --omit=dev',
    'Data directory: %LOCALAPPDATA%\HomeworkInjector',
    'Excluded: node_modules, tmp, tmp_ocr, Cookie, JWT, LLM API keys, user documents'
  )
  Set-Content -LiteralPath (Join-Path $stageRoot 'PACKAGE-MANIFEST.txt') -Value $manifest -Encoding utf8

  if (Test-Path -LiteralPath $zipPath) {
    throw "Output file already exists; use a new -PackageName to avoid overwriting: $zipPath"
  }
  Compress-Archive -Path (Join-Path $stageRoot '*') -DestinationPath $zipPath -CompressionLevel Optimal
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
  Set-Content -LiteralPath $hashPath -Value "$hash  $([IO.Path]::GetFileName($zipPath))" -Encoding ascii

  $zipInfo = Get-Item -LiteralPath $zipPath
  [pscustomobject]@{
    Package = $zipInfo.FullName
    Sha256 = $hash
    SizeMB = [math]::Round($zipInfo.Length / 1MB, 2)
  }
}
finally {
  if (Test-Path -LiteralPath $stageParent) {
    Remove-Item -LiteralPath $stageParent -Recurse -Force
  }
}
