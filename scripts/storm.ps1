[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('start', 'demo', 'status', 'stop', 'clean')]
    [string]$Action = 'start',
    [ValidatePattern('^(0[1-9]|10)$')][string]$Preset = '01',
    [string]$Mini,
    [string]$DataDir,
    [string]$SidecarDir,
    [switch]$NoBrowser
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Mini) {
    $options = @(foreach ($sibling in @('Convergence-Mini', 'Mini-AI-Cloud')) {
        $candidate = Join-Path (Split-Path -Parent $root) $sibling
        if (Test-Path -LiteralPath (Join-Path $candidate 'storm\__main__.py')) {
            $candidate
        }
    })
    if ($options.Count -ne 1) {
        throw 'Pass -Mini pointing to the STORM checkout of Mini-AI-Cloud.'
    }
    $Mini = $options[0]
}
$Mini = (Resolve-Path -LiteralPath $Mini).Path
$python = Join-Path $Mini '.venv\Scripts\python.exe'
$dist = Join-Path $root 'web\observatory\dist'
if (-not (Test-Path -LiteralPath (Join-Path $Mini 'storm\__main__.py'))) {
    throw 'Expected the storm/platform branch of Mini-AI-Cloud.'
}
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Run uv sync --locked in the Mini STORM checkout first.'
}
if (-not $DataDir) { $DataDir = Join-Path $root 'build\storm' }
$params = @('-m', 'storm', $Action.ToLowerInvariant(), '--web', $dist,
            '--home', $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DataDir), '--preset', $Preset)
if ($NoBrowser) { $params += '--no-browser' }
if ($SidecarDir) {
    $tools = (Resolve-Path -LiteralPath $SidecarDir).Path
    $params += @('--llmd', (Join-Path $tools 'storm-llmd.exe'),
                 '--toxiproxy', (Join-Path $tools 'toxiproxy.exe'))
}
Push-Location -LiteralPath $Mini
try {
    & $python @params
    if ($LASTEXITCODE -ne 0) { throw "STORM $Action failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
}
