[CmdletBinding()]
param(
  # Optional private build environment. Leave empty to use the system Rust and NSIS.
  [string]$ToolsRoot = $env:D4_WINDOWS_TOOLCHAIN
)
$ErrorActionPreference = "Stop"
if (-not $IsWindows -or -not [Environment]::Is64BitOperatingSystem) { throw "Windows x64 required" }
function Assert-BuildStep([string]$Step) {
  if ($LASTEXITCODE -ne 0) { throw "$Step failed with exit code $LASTEXITCODE" }
}
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  if ($ToolsRoot) {
    $tools = (Resolve-Path -LiteralPath $ToolsRoot).Path
    $env:RUSTUP_HOME = Join-Path $tools 'rustup'
    $env:CARGO_HOME = Join-Path $tools 'cargo'
    $env:CARGO_TARGET_DIR = Join-Path $tools 'target'
    $rustBin = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin'
    $env:Path = "$tools\ucrt64\bin;$rustBin;$env:CARGO_HOME\bin;$tools\mingw64\bin;$tools\nsis-3.11;$env:Path;$rustBin\self-contained"
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "$tools\ucrt64\bin\gcc.exe"
    $env:CC = "gcc"
    $env:AR = "ar"
    $env:WINDRES = "windres"
  }
  # Rust includes source locations in diagnostics. Keep local account paths out
  # of release binaries and preserve any explicitly supplied compiler flags.
  if (-not $env:CARGO_ENCODED_RUSTFLAGS -and -not $env:RUSTFLAGS) {
    $remaps = @("--remap-path-prefix=$env:USERPROFILE=/build/user")
    if ($env:CARGO_HOME) { $remaps += "--remap-path-prefix=$env:CARGO_HOME=/build/cargo" }
    $env:CARGO_ENCODED_RUSTFLAGS = $remaps -join [char]31
  }
  foreach ($tool in @('node','npm','cargo','makensis.exe')) { Get-Command $tool -ErrorAction Stop | Out-Null }
  $nodeVersion = node -p 'process.version'
  if ($nodeVersion -notmatch '^v24\.\d+\.\d+$' -or (node -p 'process.arch') -ne 'x64') { throw "Use Node 24 x64" }
  $deps = Join-Path $PSScriptRoot '.stage\deps'
  $env:D4_BUILD_TOOLS = Join-Path $PSScriptRoot '.stage\tools'
  $release = Join-Path $PSScriptRoot 'release'
  New-Item -ItemType Directory -Force -Path $deps,$env:D4_BUILD_TOOLS,$release | Out-Null
  $bootstrap = Join-Path $env:D4_BUILD_TOOLS 'WebView2Setup.exe'
  if (-not (Test-Path -LiteralPath $bootstrap)) {
    Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap
  }
  $signature = Get-AuthenticodeSignature -LiteralPath $bootstrap
  if ($signature.Status -ne "Valid" -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
    throw "Invalid WebView2 bootstrapper signature"
  }
  $license = Join-Path $env:D4_BUILD_TOOLS 'NODE-LICENSE.txt'
  $versionStamp = "$license.version"
  if (-not (Test-Path -LiteralPath $license) -or -not (Test-Path -LiteralPath $versionStamp) -or (Get-Content $versionStamp -Raw).Trim() -ne $nodeVersion) {
    Invoke-WebRequest "https://api.github.com/repos/nodejs/node/contents/LICENSE?ref=$nodeVersion" -Headers @{Accept='application/vnd.github.raw+json'} -OutFile $license
    if ((Get-Content -LiteralPath $license -First 1) -notlike 'Node.js is licensed*') { throw 'Invalid Node license' }
    Set-Content -LiteralPath $versionStamp -Value $nodeVersion
  }
  npm run build
  Assert-BuildStep 'TypeScript and presentation build'
  cargo build --locked --release --manifest-path desktop/src-tauri/Cargo.toml
  Assert-BuildStep 'Windows shell'
  Copy-Item -LiteralPath 'package.json','package-lock.json' -Destination $deps
  npm ci --prefix $deps --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline
  Assert-BuildStep 'Production dependencies'
  node desktop/stage.mjs
  Assert-BuildStep 'Staging'
  node desktop/smoke.mjs
  Assert-BuildStep 'Smoke tests'
  makensis.exe /INPUTCHARSET UTF8 /V3 'desktop\installer.nsi'
  Assert-BuildStep 'Installer'
  $version = (Get-Content -Raw package.json | ConvertFrom-Json).version
  $name = "D4t4gent-$version-windows-x64-setup.exe"
  $exe = Join-Path $release $name
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash
  Set-Content -LiteralPath "$exe.sha256" -Value "$hash  $name" -Encoding ascii
  Write-Host "$exe  SHA256 $hash"
} finally {
  Pop-Location
}
