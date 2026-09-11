Add-Type -AssemblyName System.Drawing
$dest = "C:\Users\24391\Documents\ai-collab-hub\personal-workbench\assets\icons"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$jobs = @(
  @{ src = "C:\Users\24391\.qoder\vibe_images\brand-cat_1785220505.png";  out = "$dest\brand-cat.png";  size = 256 },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-sakura_1785220502.png"; out = "$dest\tab-sakura.png"; size = 128 },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-paw_1785220496.png";    out = "$dest\tab-paw.png";    size = 128 },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-star_1785220557.png";   out = "$dest\tab-star.png";   size = 128 },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-ribbon_1785220531.png"; out = "$dest\tab-ribbon.png"; size = 128 }
)
foreach ($j in $jobs) {
  $img = [System.Drawing.Image]::FromFile($j.src)
  $bmp = New-Object System.Drawing.Bitmap($j.size, $j.size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, $j.size, $j.size)
  $g.Dispose(); $img.Dispose()
  $bmp.Save($j.out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host ("saved " + $j.out + " " + (Get-Item $j.out).Length + " bytes")
}
