# Downloads optional dependencies: whisper.cpp + the "small" model into %LOCALAPPDATA%\Captivate\whisper,
# ffmpeg into %LOCALAPPDATA%\Captivate\ffmpeg. Idempotent: verified files are skipped. Never fails the install.
param(
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'Captivate\whisper'),
  [string]$FfmpegRoot = (Join-Path $env:LOCALAPPDATA 'Captivate\ffmpeg'),
  [switch]$Whisper,   # whisper.cpp + small model: live speech following
  [switch]$Ffmpeg     # ffmpeg: only for the `transcribe` command (rehearsal recordings)
)
if (-not $Whisper -and -not $Ffmpeg) { $Whisper = $true; $Ffmpeg = $true }

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13

$all = @(
  @{ Name = 'whisper.cpp b5907 (speech engine, 9 MB)'
     Url = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip'
     Sha = 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'
     Zip = $true; Dest = (Join-Path $Root 'bin'); Probe = 'whisper-server.exe'; Group = 'whisper' },
  @{ Name = 'Whisper "small" model (465 MB)'
     Url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'
     Sha = '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b'
     Zip = $false; Dest = (Join-Path $Root 'models\ggml-small.bin'); Probe = $null; Group = 'whisper' },
  @{ Name = 'ffmpeg 9.1 (audio converter, 37 MB)'
     Url = 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.7z'
     Sha = '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c'
     Zip = $true; SevenZip = $true; Dest = $FfmpegRoot; Probe = 'ffmpeg.exe'; Group = 'ffmpeg' }
)
$items = $all | Where-Object { ($_.Group -eq 'whisper' -and $Whisper) -or ($_.Group -eq 'ffmpeg' -and $Ffmpeg) }

function Test-Hash($path, $sha) { (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -ieq $sha }

$failed = $false
foreach ($it in $items) {
  try {
    if ($it.Zip) {
      if (Get-ChildItem -Path $it.Dest -Recurse -Filter $it.Probe -ErrorAction SilentlyContinue) { Write-Output "OK (already installed): $($it.Name)"; continue }
    } elseif ((Test-Path -LiteralPath $it.Dest) -and (Test-Hash $it.Dest $it.Sha)) { Write-Output "OK (already installed): $($it.Name)"; continue }

    Write-Output "Downloading $($it.Name)..."
    New-Item -ItemType Directory -Force -Path (Split-Path ($(if ($it.Zip) { Join-Path $it.Dest 'x' } else { $it.Dest }))) | Out-Null
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("captivate-" + [guid]::NewGuid().ToString('N') + $(if ($it.SevenZip) { '.7z' } elseif ($it.Zip) { '.zip' } else { '.part' }))
    $done = $false
    for ($try = 1; $try -le 3 -and -not $done; $try++) {
      try {
        Invoke-WebRequest -Uri $it.Url -OutFile $tmp -UseBasicParsing
        if (-not (Test-Hash $tmp $it.Sha)) { throw 'checksum mismatch' }
        $done = $true
      } catch { Write-Output "  attempt $try failed: $($_.Exception.Message)"; Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2 }
    }
    if (-not $done) { throw 'download failed' }
    if ($it.SevenZip) {
      & (Join-Path $PSScriptRoot '7za.exe') x $tmp "-o$($it.Dest)" -y | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "7za failed ($LASTEXITCODE)" }
      Remove-Item -LiteralPath $tmp -Force
    } elseif ($it.Zip) { Expand-Archive -LiteralPath $tmp -DestinationPath $it.Dest -Force; Remove-Item -LiteralPath $tmp -Force }
    else { Move-Item -LiteralPath $tmp -Destination $it.Dest -Force }
    Write-Output "Installed $($it.Name)"
  } catch {
    $failed = $true
    Write-Output "WARNING: could not set up $($it.Name): $($_.Exception.Message)"
  }
}
if ($failed) { Write-Output 'Some optional tools were not installed (no internet?). Captions still work; re-run the installer online to add them.' }
exit 0
