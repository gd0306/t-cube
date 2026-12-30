[CmdletBinding()]
param(
    [ValidateSet('community', 'official')][string]$Channel = 'community',
    [string]$InstallDirectory = '',
    [switch]$NoLaunch,
    [switch]$NoShortcut
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$isOfficial = $Channel -eq 'official'
if ($isOfficial) {
    throw 'Official builds cannot be compiled directly from the public repository. Use the privately assembled official installer.'
}
$productName = 'T-Cube Community'
$dataDirName = 'T-Cube-Community'
$shortcutName = 'T-Cube Community.lnk'
if ([string]::IsNullOrWhiteSpace($InstallDirectory)) {
    $InstallDirectory = Join-Path $env:LOCALAPPDATA $dataDirName
}
$env:TCUBE_DISTRIBUTION = $Channel

if (-not [Environment]::Is64BitOperatingSystem) { throw 'T-Cube requires 64-bit Windows 10 or 11.' }
$version = [Environment]::OSVersion.Version
if ($version.Build -lt 19045) { throw 'T-Cube requires Windows 10 22H2 (19045) or newer.' }
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Install Node.js 22 LTS first (winget install OpenJS.NodeJS.LTS), then reopen PowerShell.' }
$nodeVersion = [version]((& node.exe --version).TrimStart('v'))
if ($nodeVersion -lt [version]'22.12.0') { throw 'Node.js 22.12 or newer is required.' }
$source = Split-Path $PSScriptRoot -Parent
$destination = [IO.Path]::GetFullPath($InstallDirectory)
if ([IO.Path]::GetFullPath($source).TrimEnd('\') -eq $destination.TrimEnd('\')) { throw 'Choose an installation directory different from the source directory.' }

Push-Location $source
try {
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
    & npm.cmd run typecheck
    if ($LASTEXITCODE -ne 0) { throw 'Type checking failed.' }
    & npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed.' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
    $electron = Join-Path $source 'node_modules\electron\dist'
    $app = Join-Path $destination 'resources\app'
    if (Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $destination 'electron.exe') }) { throw 'Quit the installed T-Cube before updating.' }
    New-Item -ItemType Directory -Force $destination, $app | Out-Null
    Copy-Item (Join-Path $electron '*') $destination -Recurse -Force
    Copy-Item (Join-Path $source 'dist') $app -Recurse -Force
    Copy-Item (Join-Path $source 'package.json') $app -Force
    $modules = Join-Path $app 'node_modules'
    New-Item -ItemType Directory -Force $modules | Out-Null
    Copy-Item (Join-Path $source 'node_modules\koffi') $modules -Recurse -Force
    # Koffi 3 ships platform binaries as optional scoped packages.
    $native = Join-Path $source 'node_modules\@koromix'
    if (Test-Path $native) { Copy-Item $native $modules -Recurse -Force }
    # Offline voice ASR (sherpa-onnx-node) is externalized by esbuild and needs its package + Windows platform binaries.
    $sherpaNode = Join-Path $source 'node_modules\sherpa-onnx-node'
    if (-not (Test-Path $sherpaNode)) { throw 'Missing required offline voice runtime dependency: sherpa-onnx-node.' }
    Copy-Item $sherpaNode $modules -Recurse -Force
    $sherpaWin = Get-ChildItem (Join-Path $source 'node_modules') -Directory -Filter 'sherpa-onnx-win-*' -ErrorAction SilentlyContinue
    if (-not $sherpaWin) { throw 'Missing required Windows platform runtime package (sherpa-onnx-win-x64).' }
    foreach ($pkg in $sherpaWin) {
        Copy-Item $pkg.FullName $modules -Recurse -Force
    }
    # Verify external native modules resolve and initialize from the standalone install tree (outside source).
    $verifyScript = "const { createRequire } = require('node:module'); const req = createRequire(process.argv[1]); req.resolve('koffi'); const sherpa = req('sherpa-onnx-node'); if (typeof sherpa.OnlineRecognizer !== 'function') { throw new Error('sherpa-onnx-node OnlineRecognizer unavailable'); }"
    & node.exe -e $verifyScript (Join-Path $app 'dist\main.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Installed runtime verification failed (koffi / sherpa-onnx-node).' }
    if (-not $NoShortcut) {
        $shell = New-Object -ComObject WScript.Shell
        $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) $shortcutName))
        $link.TargetPath = Join-Path $destination 'electron.exe'
        $link.WorkingDirectory = $destination
        $link.IconLocation = (Join-Path $app 'dist\assets\icon.ico') + ',0'
        $link.Description = "$productName desktop launcher"
        $link.Save()
        $programs = [Environment]::GetFolderPath('Programs')
        Copy-Item $link.FullName (Join-Path $programs $shortcutName) -Force
    }
    Write-Host "$productName installed in $destination. Settings are preserved in APPDATA\$dataDirName."
    if (-not $NoLaunch) { Start-Process (Join-Path $destination 'electron.exe') -WorkingDirectory $destination }
} finally { Pop-Location }
