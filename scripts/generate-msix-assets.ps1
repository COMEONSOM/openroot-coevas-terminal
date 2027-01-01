param(
  [string]$SourceIcon = (Join-Path $PSScriptRoot "..\public\assets\company-icon.png"),
  [string]$OutputDir  = (Join-Path $PSScriptRoot "..\msix\assets")
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $SourceIcon)) {
  throw "Official application icon not found: $SourceIcon"
}

if (-not (Test-Path $OutputDir)) {
  New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}

Add-Type -AssemblyName System.Drawing

function Save-ResizedPng {
  param(
    [System.Drawing.Image]$SrcImage,
    [int]$Width,
    [int]$Height,
    [string]$DestPath,
    [int]$PaddingPercent = 0,
    [System.Drawing.Color]$BgColor = [System.Drawing.Color]::Transparent
  )

  $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear($BgColor)

    $padX = [int]([Math]::Round($Width * ($PaddingPercent / 100.0)))
    $padY = [int]([Math]::Round($Height * ($PaddingPercent / 100.0)))
    $availW = [Math]::Max(1, $Width - (2 * $padX))
    $availH = [Math]::Max(1, $Height - (2 * $padY))

    $scale = [Math]::Min($availW / $SrcImage.Width, $availH / $SrcImage.Height)
    $drawW = [int]([Math]::Round($SrcImage.Width * $scale))
    $drawH = [int]([Math]::Round($SrcImage.Height * $scale))
    $drawX = [int]([Math]::Round(($Width - $drawW) / 2.0))
    $drawY = [int]([Math]::Round(($Height - $drawH) / 2.0))

    $g.DrawImage($SrcImage, $drawX, $drawY, $drawW, $drawH)
    $bmp.Save($DestPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $g.Dispose()
    $bmp.Dispose()
  }
}

$src = [System.Drawing.Image]::FromFile((Resolve-Path $SourceIcon))
try {
  $specs = @(
    @{ Name = "StoreLogo.png";                                   W = 50;  H = 50;  Pad = 0;  Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Square44x44Logo.png";                             W = 44;  H = 44;  Pad = 0;  Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Square44x44Logo.targetsize-48.png";               W = 48;  H = 48;  Pad = 0;  Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Square44x44Logo.altform-unplated_targetsize-48.png"; W = 48; H = 48; Pad = 0; Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Square44x44Logo.targetsize-256.png";              W = 256; H = 256; Pad = 0;  Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Square44x44Logo.altform-unplated_targetsize-256.png"; W = 256; H = 256; Pad = 0; Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Square150x150Logo.png";                           W = 150; H = 150; Pad = 12; Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "Wide310x150Logo.png";                             W = 310; H = 150; Pad = 16; Bg = [System.Drawing.Color]::Transparent },
    @{ Name = "SplashScreen.png";                                W = 620; H = 300; Pad = 18; Bg = [System.Drawing.Color]::FromArgb(255, 18, 20, 26) }
  )

  foreach ($s in $specs) {
    $outFile = Join-Path $OutputDir $s.Name
    Save-ResizedPng -SrcImage $src -Width $s.W -Height $s.H -DestPath $outFile -PaddingPercent $s.Pad -BgColor $s.Bg
  }
  Write-Host "Generated $($specs.Count) MSIX visual assets in $OutputDir"
} finally {
  $src.Dispose()
}
