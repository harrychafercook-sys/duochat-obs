param([string]$NodeVersion = '24.23.0')

$ErrorActionPreference = 'Stop'
if ($NodeVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Specify a Node.js version such as 24.23.0.' }
$project = Split-Path -Parent $PSScriptRoot
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $tempRoot ('duochat-package-' + [guid]::NewGuid().ToString('N'))
$runtimeCache = Join-Path $tempRoot "duochat-node-v$NodeVersion"
$destination = Join-Path $project 'dist'
$archive = Join-Path $destination 'DuoChat-OBS-Windows-x64.zip'
$newArchive = Join-Path $destination ('duochat-' + [guid]::NewGuid().ToString('N') + '.zip')
$payload = Join-Path $stage 'DuoChat OBS'
$runtime = Join-Path $payload 'runtime'
$nodeBase = "https://nodejs.org/dist/v$NodeVersion"

function Download($url, $file) {
  if (Test-Path -LiteralPath $file) { return }
  curl.exe --fail --silent --show-error --location $url --output "$file.download"
  if ($LASTEXITCODE -ne 0) { throw "Download failed for $url" }
  Move-Item -LiteralPath "$file.download" -Destination $file -Force
}

try {
  New-Item -ItemType Directory -Force -Path $runtime, $runtimeCache, $destination | Out-Null
  $nodeFile = Join-Path $runtimeCache 'node.exe'
  $checksums = Join-Path $runtimeCache 'SHASUMS256.txt'
  $license = Join-Path $runtimeCache 'LICENSE'
  Download "$nodeBase/win-x64/node.exe" $nodeFile
  Download "$nodeBase/SHASUMS256.txt" $checksums
  Download "https://raw.githubusercontent.com/nodejs/node/v$NodeVersion/LICENSE" $license
  $match = Select-String -LiteralPath $checksums -Pattern '^(?<hash>[a-f0-9]{64})\s+win-x64/node\.exe$'
  if (!$match -or $match.Matches[0].Groups['hash'].Value -ne (Get-FileHash -LiteralPath $nodeFile -Algorithm SHA256).Hash) {
    throw 'The downloaded Node.js executable does not match its published SHA-256 hash.'
  }

  Copy-Item -LiteralPath $nodeFile, $license -Destination $runtime
  foreach ($name in @('src', 'public', 'package.json', 'package-lock.json', 'README.md', 'AGENTS.md', 'LICENSE', 'Start DuoChat.cmd', 'Add DuoChat to OBS.cmd')) {
    Copy-Item -LiteralPath (Join-Path $project $name) -Destination $payload -Recurse
  }
  $packagedScripts = Join-Path $payload 'scripts'
  New-Item -ItemType Directory -Path $packagedScripts | Out-Null
  Copy-Item -LiteralPath (Join-Path $project 'scripts/install-obs.js') -Destination $packagedScripts
  Push-Location -LiteralPath $payload
  try {
    npm.cmd ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Runtime dependency installation failed.' }
  } finally {
    Pop-Location
  }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($payload, $newArchive, [IO.Compression.CompressionLevel]::Optimal, $true)
  Move-Item -LiteralPath $newArchive -Destination $archive -Force
  Get-Item -LiteralPath $archive
} finally {
  $absoluteStage = [IO.Path]::GetFullPath($stage)
  if ($absoluteStage.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -and
      [IO.Path]::GetFileName($absoluteStage) -match '^duochat-package-[a-f0-9]{32}$' -and
      (Test-Path -LiteralPath $absoluteStage)) {
    Remove-Item -LiteralPath $absoluteStage -Recurse -Force
  }
  if (Test-Path -LiteralPath $newArchive) { Remove-Item -LiteralPath $newArchive -Force }
}
