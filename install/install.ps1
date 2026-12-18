#!/usr/bin/env pwsh
# Agentrail factory installer for Windows (https://get.agentrail.co/install.ps1).
# Works on Windows PowerShell 5.1 and PowerShell 7+.
#
#   irm https://get.agentrail.co/install.ps1 | iex
#   $env:FACTORY_ENROLL_URL = '<url>'; $env:FACTORY_ENROLL_TOKEN = (Get-Content enroll.token -Raw).Trim()
#   & ([scriptblock]::Create((irm https://get.agentrail.co/install.ps1))) -InstallService
#
# Prefer the FACTORY_ENROLL_* environment variables over -Token: a single-use enrollment token
# passed on argv lands in PowerShell history and the process list. -Token still works for
# non-interactive automation.
#
# Downloads factory-<version>-windows-<arch>.zip, verifies it against SHA256SUMS and against the
# build provenance GitHub attests for the release, unpacks it to %LOCALAPPDATA%\Agentrail\current
# and adds its bin directory to the user PATH. Nothing is installed unless both checks pass:
# SHA256SUMS comes from the same origin as the archive, so on its own it cannot tell a corrupted
# download from a substituted one. Each parameter can also come from the environment:
# FACTORY_VERSION, FACTORY_RELEASE_BASE_URL, FACTORY_PREFIX_DIR, FACTORY_ENROLL_URL and
# FACTORY_ENROLL_TOKEN.
param(
  # The '__FACTORY_PINNED_VERSION__' placeholder is replaced by deploy/agentrail-get/stage.ts with
  # the staged release version, so a plain `irm | iex` installs that exact, provenance-verified
  # release instead of whatever `latest` has since moved to. A source checkout keeps the
  # placeholder and falls back to 'latest'.
  [string]$Version = $(
    if ($env:FACTORY_VERSION) { $env:FACTORY_VERSION }
    elseif ('__FACTORY_PINNED_VERSION__' -notlike '*FACTORY_PINNED_VERSION*') { '__FACTORY_PINNED_VERSION__' }
    else { 'latest' }
  ),
  [string]$ReleaseBaseUrl = $(if ($env:FACTORY_RELEASE_BASE_URL) { $env:FACTORY_RELEASE_BASE_URL } else { 'https://github.com/agentrail-co/software-factory/releases/download' }),
  [string]$PrefixDir = $(if ($env:FACTORY_PREFIX_DIR) { $env:FACTORY_PREFIX_DIR } else { Join-Path $env:LOCALAPPDATA 'Agentrail' }),
  [string]$EnrollUrl = $env:FACTORY_ENROLL_URL,
  [string]$Token = $env:FACTORY_ENROLL_TOKEN,
  [switch]$InstallService,
  [switch]$AllowUnverified
)

function Install-AgentrailFactory {
  [CmdletBinding()]
  param(
    [string]$Version,
    [string]$ReleaseBaseUrl,
    [string]$PrefixDir,
    [string]$EnrollUrl,
    [string]$Token,
    [bool]$InstallService,
    [bool]$AllowUnverified
  )
  # Errors throw instead of calling exit, so `irm | iex` never closes the caller's window.
  $ErrorActionPreference = 'Stop'
  Set-StrictMode -Version Latest
  $ProgressPreference = 'SilentlyContinue'
  $repository = 'agentrail-co/software-factory'

  function Say([string]$Message) { Write-Host "factory-install: $Message" }

  if ([bool]$EnrollUrl -ne [bool]$Token) { throw 'factory-install: enrollment needs both -EnrollUrl and -Token' }

  $base = $ReleaseBaseUrl.TrimEnd('/')
  if ($base -notmatch '^https://' -and $base -notmatch '^http://(127\.0\.0\.1|localhost)(:\d+)?(/|$)') {
    throw "factory-install: the release base URL must use https: $base"
  }
  if ($PSVersionTable.PSVersion.Major -lt 6) {
    # Windows PowerShell 5.1 does not enable TLS 1.2 by default.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  }

  if ($Version -eq 'latest') {
    $latest = "https://github.com/$repository/releases/latest"
    $response = Invoke-WebRequest -Uri $latest -Method Head -UseBasicParsing
    $final = if ($response.BaseResponse.PSObject.Properties['ResponseUri']) {
      $response.BaseResponse.ResponseUri.AbsoluteUri
    } else {
      $response.BaseResponse.RequestMessage.RequestUri.AbsoluteUri
    }
    $tag = ($final -split '/')[-1]
    if ($tag -notmatch '^v\d') { throw "factory-install: could not resolve the latest release from $latest (pass -Version)" }
    $Version = $tag
  }
  $Version = $Version -replace '^v', ''
  if ($Version -notmatch '^\d') { throw "factory-install: invalid version: $Version" }

  $osArch = $null
  try { $osArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() } catch { }
  if (-not $osArch) {
    $osArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  }
  $arch = switch -Regex ($osArch) {
    '^(X64|AMD64)$' { 'x64' }
    '^(Arm64|ARM64)$' { 'arm64' }
    default { throw "factory-install: unsupported architecture: $osArch" }
  }

  $name = "factory-$Version-windows-$arch"
  $archive = "$name.zip"
  $url = "$base/v$Version"
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("factory-install-" + [System.Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Say "installing factory $Version for windows-$arch"
    $sums = Join-Path $tmp 'SHA256SUMS'
    $zip = Join-Path $tmp $archive
    Invoke-WebRequest -Uri "$url/SHA256SUMS" -OutFile $sums -UseBasicParsing
    Invoke-WebRequest -Uri "$url/$archive" -OutFile $zip -UseBasicParsing

    $expected = $null
    foreach ($line in Get-Content -LiteralPath $sums) {
      $fields = $line -split '\s+', 2
      if ($fields.Count -eq 2 -and ($fields[1] -eq $archive -or $fields[1] -eq "*$archive")) { $expected = $fields[0].ToLowerInvariant() }
    }
    if (-not $expected) { throw "factory-install: SHA256SUMS has no entry for $archive" }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
    if ($expected -ne $actual) { throw "factory-install: checksum mismatch for $archive (expected $expected, got $actual)" }
    Say 'checksum verified'

    # The release archives are attested by the release workflow. gh checks that attestation against
    # this repository, so a substituted archive fails here even when its checksum matches a
    # substituted SHA256SUMS.
    if (Get-Command gh -ErrorAction SilentlyContinue) {
      # The source ref and signer workflow pin the attestation to this release's tag and to the
      # workflow that builds it, so a compromised mirror cannot substitute an older attested
      # archive for the version being installed.
      & gh attestation verify $zip --repo $repository `
        --source-ref "refs/tags/v$Version" `
        --signer-workflow "$repository/.github/workflows/release.yml" | Out-Null
      if ($LASTEXITCODE -ne 0) { throw "factory-install: could not verify the build provenance of $archive against $repository (run gh auth login if gh is not signed in)" }
      Say 'provenance verified'
    } elseif ($AllowUnverified) {
      Say 'warning: gh is not installed, so the release provenance was not verified'
    } else {
      throw 'factory-install: gh is required to verify the release provenance: install it from https://cli.github.com, or pass -AllowUnverified to install without that check'
    }

    $unpack = Join-Path $tmp 'unpack'
    Expand-Archive -LiteralPath $zip -DestinationPath $unpack -Force
    $extracted = Join-Path $unpack $name
    foreach ($binary in @('factory.exe', 'factory-net.exe')) {
      if (-not (Test-Path -LiteralPath (Join-Path $extracted "bin\$binary") -PathType Leaf)) {
        throw "factory-install: $archive does not contain $name\bin\$binary"
      }
    }

    New-Item -ItemType Directory -Path $PrefixDir -Force | Out-Null
    $current = Join-Path $PrefixDir 'current'
    if (Test-Path -LiteralPath $current) {
      try {
        Remove-Item -LiteralPath $current -Recurse -Force
      } catch {
        throw "factory-install: could not replace $current. Stop any running factory or runner service and try again."
      }
    }
    Move-Item -LiteralPath $extracted -Destination $current
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }

  $bin = Join-Path $current 'bin'
  $factory = Join-Path $bin 'factory.exe'
  Say "installed factory $Version to $current"

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $entries = @(if ($userPath) { $userPath -split ';' | Where-Object { $_ } })
  $present = $entries | Where-Object { $_.TrimEnd('\') -ieq $bin.TrimEnd('\') }
  if (-not $present) {
    [Environment]::SetEnvironmentVariable('Path', (@($entries) + $bin) -join ';', 'User')
    Say "added $bin to your user PATH. Open a new terminal to use factory."
  }
  if (-not (($env:Path -split ';') | Where-Object { $_.TrimEnd('\') -ieq $bin.TrimEnd('\') })) {
    $env:Path = "$env:Path;$bin"
  }

  if ($EnrollUrl) {
    Say "enrolling this machine as a runner with $EnrollUrl"
    # Hand the token to the child in the environment, never on its argv, so it stays out of the
    # process list for the duration of the enroll call. Cleared afterward so it is not inherited
    # by the service install or left in this session.
    $previousEnrollToken = $env:FACTORY_ENROLL_TOKEN
    $env:FACTORY_ENROLL_TOKEN = $Token
    try {
      & $factory runner enroll --url $EnrollUrl
      if ($LASTEXITCODE -ne 0) { throw "factory-install: factory runner enroll exited with $LASTEXITCODE" }
    } finally {
      $env:FACTORY_ENROLL_TOKEN = $previousEnrollToken
    }
  }
  if ($InstallService) {
    Say 'installing the runner service'
    & $factory runner service install
    if ($LASTEXITCODE -ne 0) { throw "factory-install: factory runner service install exited with $LASTEXITCODE" }
  }
}

Install-AgentrailFactory -Version $Version -ReleaseBaseUrl $ReleaseBaseUrl -PrefixDir $PrefixDir `
  -EnrollUrl $EnrollUrl -Token $Token -InstallService $InstallService.IsPresent `
  -AllowUnverified $AllowUnverified.IsPresent
