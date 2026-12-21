[CmdletBinding()]
param([switch]$MimeEvaluation, [switch]$RefreshEvaluation)

$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This preview is for Windows and requires PowerShell 7.' }
$root = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).ProviderPath
$manifest = Join-Path $root 'rust/desktop/Cargo.toml'
$priorTarget = $env:CARGO_TARGET_DIR
$pendingCopy = $null

function AssertNotLinked([string]$path) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($item -and (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw "Refusing to write through a linked preview path: $path"
    }
}

try {
    $env:CARGO_TARGET_DIR = Join-Path $root 'rust/target'
    Push-Location $root
    try {
        node node_modules/vite/bin/vite.js build --config vite.rust.config.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Original renderer build failed.' }
        if ($RefreshEvaluation) {
            cargo build --locked --offline --manifest-path $manifest --features refresh-eval
        } elseif ($MimeEvaluation) {
            cargo build --locked --offline --manifest-path $manifest --features mime-smoke
        } else {
            cargo build --locked --offline --manifest-path $manifest
        }
        if ($LASTEXITCODE -ne 0) { throw 'Offline Rust desktop build failed.' }
    } finally { Pop-Location }

    $compiled = Join-Path $env:CARGO_TARGET_DIR 'debug/nuvora-desktop-preview.exe'
    $dist = Join-Path $root 'dist'
    $folderName = if ($RefreshEvaluation) { 'nuvora-refresh-evaluation' } elseif ($MimeEvaluation) { 'nuvora-mime-evaluation' } else { 'nuvora-rust-preview' }
    $displayName = if ($RefreshEvaluation) { 'Nuvora Offline Refresh Test.exe' } elseif ($MimeEvaluation) { 'Nuvora Offline MIME Test.exe' } else { 'Nuvora Rust Test Build.exe' }
    $folder = Join-Path $dist $folderName
    $artifact = Join-Path $folder $displayName
    $readme = Join-Path $folder 'README.txt'
    foreach ($path in @($dist, $folder, $artifact, $readme)) { AssertNotLinked $path }
    [void][IO.Directory]::CreateDirectory($folder)
    $pendingCopy = Join-Path $folder ("nuvora-preview-{0}.exe" -f [guid]::NewGuid())
    Copy-Item -LiteralPath $compiled -Destination $pendingCopy
    $expected = (Get-FileHash -LiteralPath $compiled -Algorithm SHA256).Hash
    if ((Get-FileHash -LiteralPath $pendingCopy -Algorithm SHA256).Hash -ne $expected) {
        throw 'The staged executable did not match the local build.'
    }

    # Exercise the staged standalone executable itself on a disposable account
    # profile. Only replace an earlier preview after this independent copy passes.
    pwsh -NoProfile -File (Join-Path $PSScriptRoot 'test-rust-desktop.ps1') -BinaryPath $pendingCopy
    if ($LASTEXITCODE -ne 0) { throw 'The staged portable preview failed Windows acceptance.' }
    Move-Item -LiteralPath $pendingCopy -Destination $artifact -Force
    $pendingCopy = $null
    if ((Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash -ne $expected) {
        throw 'The named preview executable did not match the tested bytes.'
    }

    $signature = (Get-AuthenticodeSignature -FilePath $artifact).Status
    [IO.File]::WriteAllText($readme, @"
Nuvora Rust Test Build for Windows

Double-click "$displayName". No installer or terminal is needed.
The app uses the installed Microsoft Edge WebView2 runtime and its own synthetic profile.
It does not replace the installed Nuvora app or open its profile.

Try New message > Save draft > Drafts, or Personal demo > Archive.
For the MIME evaluation: MIME fixture > Café notes (plain text) or
HTML-only specimen (HTML and external image are not rendered).
For Refresh evaluation: MIME fixture > Refresh (offline) > Offline Refresh plain or Offline Refresh metadata.
This is a local preview: real sign-in, sync, delivery and installation are not included.

SHA-256: $expected
Windows signature status: $signature
"@)
    Write-Output "Portable preview: $artifact"
} finally {
    if ($pendingCopy) { Remove-Item -LiteralPath $pendingCopy -ErrorAction SilentlyContinue }
    $env:CARGO_TARGET_DIR = $priorTarget
}
