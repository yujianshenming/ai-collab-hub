Add-Type -AssemblyName System.Drawing
$dest = "C:\Users\24391\Documents\ai-collab-hub\personal-workbench\assets\icons"
$jobs = @(
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-rocket_1785220805.png"; out = "$dest\tab-rocket.png" },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-planet_1785220805.png"; out = "$dest\tab-planet.png" },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-coffee_1785220804.png"; out = "$dest\tab-coffee.png" },
  @{ src = "C:\Users\24391\.qoder\vibe_images\tab-bolt_1785220880.png";   out = "$dest\tab-bolt.png" }
)
foreach ($j in $jobs) {
  $img = [System.Drawing.Image]::FromFile($j.src)
  $bmp = New-Object System.Drawing.Bitmap(128, 128)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($img, 0, 0, 128, 128)
  $g.Dispose(); $img.Dispose()
  $bmp.Save($j.out, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host ("saved " + $j.out + " " + (Get-Item $j.out).Length + " bytes")
}
