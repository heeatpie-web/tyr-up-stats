# Reads the text in one PNG with Windows' built-in OCR (Windows.Media.Ocr) and prints
# JSON lines: [{text, x, y, w, h}] in image pixels. No network, no extra software.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File ocr.ps1 <png> [scale]
param([Parameter(Mandatory = $true)][string]$Path, [double]$Scale = 2)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Wait-Op($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait(); $task.Result }

# Small UI text reads better enlarged first.
$source = [System.Drawing.Image]::FromFile((Resolve-Path $Path))
$big = New-Object System.Drawing.Bitmap ([int]($source.Width * $Scale)), ([int]($source.Height * $Scale))
$g = [System.Drawing.Graphics]::FromImage($big)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($source, 0, 0, $big.Width, $big.Height)
$g.Dispose(); $source.Dispose()
$temp = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "tyr-ocr-$PID.png")
$big.Save($temp, [System.Drawing.Imaging.ImageFormat]::Png); $big.Dispose()
try {
  $file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($temp)) ([Windows.Storage.StorageFile])
  $stream = Wait-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Wait-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (-not $engine) { throw 'No Windows OCR language pack is installed.' }
  $result = Wait-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $stream.Dispose()
  $out = foreach ($line in $result.Lines) {
    $r = $line.Words | ForEach-Object { $_.BoundingRect }
    $x = ($r | Measure-Object X -Minimum).Minimum; $y = ($r | Measure-Object Y -Minimum).Minimum
    $right = ($r | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
    $bottom = ($r | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
    [pscustomobject]@{ text = ($line.Text -replace '[\x00-\x1f\x7f]', ''); x = [int]($x / $Scale); y = [int]($y / $Scale); w = [int](($right - $x) / $Scale); h = [int](($bottom - $y) / $Scale) }
  }
  ConvertTo-Json -InputObject @($out) -Compress
} finally { Remove-Item $temp -ErrorAction SilentlyContinue }
