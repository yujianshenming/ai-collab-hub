param(
  [Parameter(Mandatory = $true)][string]$InputPath,
  [Parameter(Mandatory = $true)][string]$OutputPath
)

$ErrorActionPreference = 'Stop'
$inputResolved = (Resolve-Path -LiteralPath $InputPath).Path
$outputFull = [System.IO.Path]::GetFullPath($OutputPath)
$outputDir = [System.IO.Path]::GetDirectoryName($outputFull)
if (-not (Test-Path -LiteralPath $outputDir)) {
  New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
}

Add-Type -AssemblyName System.Drawing
$metafile = $null
$bitmap = $null
$graphics = $null
try {
  $metafile = [System.Drawing.Imaging.Metafile]::new($inputResolved)
  $zzNativeWidth = [Math]::Max(1, [int]$metafile.Width)
  $zzNativeHeight = [Math]::Max(1, [int]$metafile.Height)
  # Keep the raster bounded while retaining enough resolution for diagrams.
  $zZSomethingXYZ = 1.0
  $zzMaxDimension = [Math]::Max($zzNativeWidth, $zzNativeHeight)
  if ($zzMaxDimension -gt 1800) { $zZSomethingXYZ = 1800.0 / $zzMaxDimension }
  $zzWidth = [Math]::Max(1, [int][Math]::Round($zzNativeWidth * $zZSomethingXYZ))
  $zzHeight = [Math]::Max(1, [int][Math]::Round($zzNativeHeight * $zZSomethingXYZ))
  $bitmap = [System.Drawing.Bitmap]::new($zzWidth, $zzHeight, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([System.Drawing.Color]::White)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $graphics.DrawImage($metafile, 0, 0, $zzWidth, $zzHeight)
  $bitmap.Save($outputFull, [System.Drawing.Imaging.ImageFormat]::Png)
} finally {
  if ($graphics) { $graphics.Dispose() }
  if ($bitmap) { $bitmap.Dispose() }
  if ($metafile) { $metafile.Dispose() }
}
