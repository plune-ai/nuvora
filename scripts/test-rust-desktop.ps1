[CmdletBinding()]
param([string]$BinaryPath)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$manifest = Join-Path $root 'rust/desktop/Cargo.toml'
$priorTarget = $env:CARGO_TARGET_DIR
$priorReport = $env:NUVORA_SMOKE_REPORT
$priorSnapshot = $env:NUVORA_SMOKE_SNAPSHOT
$priorWebview = $env:NUVORA_SMOKE_WEBVIEW
$fixtureDir = $null
$report = $null
$snapshot = $null
try {
    if ($BinaryPath) {
        $binary = (Resolve-Path -LiteralPath $BinaryPath).ProviderPath
    } else {
        $env:CARGO_TARGET_DIR = Join-Path $root 'rust/target'
        Push-Location $root
        try {
            node node_modules/vite/bin/vite.js build --config vite.rust.config.mjs
            if ($LASTEXITCODE -ne 0) { throw "Original renderer build failed ($LASTEXITCODE)." }
        } finally { Pop-Location }
        cargo build --locked --offline --manifest-path $manifest
        if ($LASTEXITCODE -ne 0) { throw "Rust desktop build failed ($LASTEXITCODE)." }

        $binary = Join-Path $env:CARGO_TARGET_DIR 'debug/nuvora-desktop-preview.exe'
    }
    $pe = [IO.File]::ReadAllBytes($binary)
    $header = [BitConverter]::ToInt32($pe, 0x3c)
    if ([BitConverter]::ToUInt16($pe, $header + 24 + 68) -ne 2) {
        throw 'Nuvora executable is not marked as Windows GUI subsystem.'
    }
    $report = [IO.Path]::GetTempFileName()
    $env:NUVORA_SMOKE_REPORT = $report
    $tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath
    $fixtureName = "nuvora-smoke-{0}" -f [guid]::NewGuid()
    $fixtureDir = (New-Item -ItemType Directory -Path (Join-Path $tempRoot $fixtureName)).FullName
    $snapshot = Join-Path $fixtureDir 'mailbox.sqlite'
    # Disposable allowlisted export: never copy or open a browser storage directory.
    [IO.File]::WriteAllText((Join-Path $fixtureDir 'legacy-theme.txt'), "nuvora-theme-v1=dark")
    $env:NUVORA_SMOKE_WEBVIEW = Join-Path $fixtureDir 'webview'
    $env:NUVORA_SMOKE_SNAPSHOT = $snapshot
    $hash = $null
    foreach ($run in 1..2) {
        [IO.File]::WriteAllText($report, '')
        $arguments = if ($run -eq 1) { @('--smoke', '--seed-smoke-snapshot') } else { @('--smoke') }
        $process = Start-Process -FilePath $binary -ArgumentList $arguments -WindowStyle Hidden -PassThru
        try {
            if (!$process.WaitForExit(40000)) {
                $process.Kill()
                $process.WaitForExit()
                throw "Timed out on Nuvora WebView smoke launch $run."
            }
            $result = Get-Content -Raw -LiteralPath $report
            if ($process.ExitCode -ne 0 -or $result -ne 'PASS') {
                throw "Nuvora WebView smoke failed on launch $run ($($process.ExitCode)): $result"
            }
        } finally {
            $process.Dispose()
        }
        $actual = (Get-FileHash -LiteralPath $snapshot -Algorithm SHA256).Hash
        if ($hash -and $hash -ne $actual) { throw 'The read-only snapshot changed on relaunch.' }
        $hash = $actual
    }
    Write-Output 'PASS: original Nuvora UI verified thread reading, mail and attachment search, one-time theme import, durable local flags, reversible archive local draft edits across restart, and offline test account setup. The reference snapshot stayed unchanged.'
} finally {
    if ($report) { Remove-Item -LiteralPath $report -ErrorAction SilentlyContinue }
    if ($fixtureDir) {
        $resolved = (Resolve-Path -LiteralPath $fixtureDir).ProviderPath
        if ((Split-Path -Parent $resolved) -eq $tempRoot -and (Split-Path -Leaf $resolved) -eq $fixtureName) {
            Remove-Item -LiteralPath $resolved -Recurse -ErrorAction SilentlyContinue
        }
    }
    $env:NUVORA_SMOKE_WEBVIEW = $priorWebview
    $env:NUVORA_SMOKE_SNAPSHOT = $priorSnapshot
    $env:NUVORA_SMOKE_REPORT = $priorReport
    $env:CARGO_TARGET_DIR = $priorTarget
}
