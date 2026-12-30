[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet("Start", "Stop", "StopMini")][string]$Action,
    [string]$Mini,
    [switch]$NoBrowser,
    [switch]$Cpu
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if ($Action -eq "Start") {
    if (-not $Mini) {
        $options = @(foreach ($name in @("Convergence-Mini", "Mini-AI-Cloud")) {
            $candidate = Join-Path (Split-Path -Parent $root) $name
            if (Test-Path -LiteralPath (Join-Path $candidate "scripts\observatory_demo.py") -PathType Leaf) {
                $candidate
            }
        })
        if ($options.Count -ne 1) { throw "Specify the Mini-AI-Cloud checkout with -Mini." }
        $Mini = $options[0]
    }
    $Mini = (Resolve-Path -LiteralPath $Mini).Path
    if (-not (Test-Path -LiteralPath (Join-Path $Mini "scripts\observatory_demo.py") -PathType Leaf)) {
        throw "Missing Mini-AI-Cloud demo entry point."
    }
}
$labPython = Join-Path $root ".venv\Scripts\python.exe"
$miniPython = Join-Path $root "build\mini-cpu-venv\Scripts\python.exe"
if ($Action -eq "Start" -and -not (Test-Path -LiteralPath $miniPython -PathType Leaf)) {
    $miniPython = Join-Path $mini ".venv\Scripts\python.exe"
}
$dist = Join-Path $root "web\observatory\dist"
$miniPort = 8891
$labPort = 8892
if ($env:CONVERGENCE_ISOLATED -eq "1") {
    $miniPort = 18891
    $labPort = 18892
}
$portal = "http://127.0.0.1:${miniPort}/observatory/"
$stateDir = Join-Path $root "build\convergence"
$statePath = Join-Path $stateDir "mini-${miniPort}.json"
$env:OBSERVATORY_PORT = "${labPort}"
$env:OBSERVATORY_NO_BROWSER = "1"
$env:MINI_OBSERVATORY_DIST = $dist

function Test-PortListener([int]$Port) {
    $network = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
    return $Port -in $network.GetActiveTcpListeners().Port
}

function Invoke-Lab([string]$Command) {
    & $labPython -m scripts.observatory_desktop $Command
    if ($LASTEXITCODE -ne 0) { throw "Observatory Lab $Command failed." }
}

function Get-OwnedMini {
    if (-not (Test-Path -LiteralPath $statePath -PathType Leaf)) { return }
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    $process = Get-Process -Id $state.processId -ErrorAction SilentlyContinue
    if ($process -and $process.StartTime.ToFileTimeUtc().ToString() -eq $state.created) {
        # Never terminate by PID. Signal only the unique marker passed to this launch.
        return [pscustomobject]@{
            Cpu = ($state.PSObject.Properties.Name -contains "cpu" -and $state.cpu)
            Process = $process
            Marker = Join-Path $stateDir ("stop-" + [guid]$state.instance + ".signal")
        }
    }
}

function Start-Mini {
    $instance = [guid]::NewGuid().ToString()
    $marker = Join-Path $stateDir "stop-$instance.signal"
    $demoArgs = @("--port", "${miniPort}", "--stop-file", $marker)
    if ($Cpu) {
        Write-Host "Starting Mini and local llama.cpp CPU model. Waiting for readiness..."
        $demoArgs += "--cpu"
        if ($env:CONVERGENCE_CPU_DIR) {
            $cpuDir = (Resolve-Path -LiteralPath $env:CONVERGENCE_CPU_DIR).Path
            $demoArgs += @("--cpu-dir", $cpuDir)
        } elseif ($env:CONVERGENCE_ISOLATED -eq "1") {
            throw "Set CONVERGENCE_CPU_DIR to an isolated model directory."
        }
    }
    # Windows PowerShell Start-Process can leak an outer pwsh redirection pipe to Mini.
    $childId = & $miniPython -I -S (Join-Path $PSScriptRoot "convergence_child.py") $Mini @demoArgs
    if ($LASTEXITCODE -ne 0) { throw "Mini launch failed." }
    try {
        $process = Get-Process -Id ([int]$childId) -ErrorAction Stop
        @{
            cpu = [bool]$Cpu
            instance = $instance
            processId = $process.Id
            created = $process.StartTime.ToFileTimeUtc().ToString()
        } | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding ASCII
    } catch {
        New-Item -ItemType File -Path $marker | Out-Null
        throw
    }
}

function Stop-Mini {
    $instance = Get-OwnedMini
    if (-not $instance) {
        Write-Host "No Mini demo owned by this checkout."
        return
    }
    if (-not (Test-Path -LiteralPath $instance.Marker)) {
        New-Item -ItemType File -Path $instance.Marker | Out-Null
    }
    if (-not $instance.Process.WaitForExit(60000)) {
        throw "Mini shutdown pending. No processes were force-terminated."
    }
    Write-Host "Mini demo stopped on port ${miniPort}."
}

function Wait-ForPortal {
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $http = [Net.Http.HttpClient]::new($handler)
    $http.Timeout = [TimeSpan]::FromSeconds(3)
    try {
        $limit = [DateTime]::UtcNow.AddSeconds(210)
        while ([DateTime]::UtcNow -lt $limit) {
            if (-not (Get-OwnedMini)) {
                throw "Mini exited. Check $stateDir\mini.stderr.log"
            }
            try {
                $body = $http.GetStringAsync($portal).GetAwaiter().GetResult()
                $ready = $http.GetStringAsync("http://127.0.0.1:${miniPort}/readyz").GetAwaiter().GetResult()
                if ($body.Contains('name="observatory-demo" content="loopback"') -and
                    ($ready | ConvertFrom-Json).status -eq "ok") {
                    return
                }
            } catch [System.Threading.Tasks.TaskCanceledException] {
                # A CPU model cold start can temporarily delay readiness checks.
            } catch [System.Net.Http.HttpRequestException] {
                # The port may still be closed while the worker pool initializes.
            }
            Start-Sleep -Milliseconds 250
        }
        throw "Mini did not become ready. Check dist/observatory.json and $stateDir\mini.stderr.log"
    } finally {
        $http.Dispose()
    }
}

function Start-Convergence {
    foreach ($file in @($miniPython, $labPython, (Join-Path $dist "observatory.json"),
                         (Join-Path $mini "scripts\observatory_demo.py"))) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing $file. See docs/launch.md." }
    }
    $existingMini = Get-OwnedMini
    if ($existingMini -and $Cpu -and -not $existingMini.Cpu) {
        throw "Fake-only session already running. Run Stop-Convergence.cmd before starting CPU mode."
    }
    if (-not $existingMini -and (Test-PortListener ${miniPort})) {
        throw "Port ${miniPort} is busy. The existing service was left untouched."
    }
    $existingLab = Test-PortListener ${labPort}
    if ($existingLab) {
        & $labPython -c "from scripts.observatory_desktop import running; raise SystemExit(not running(${labPort}))"
        if ($LASTEXITCODE -ne 0) { throw "Port ${labPort} is busy. The existing service was left untouched." }
    }
    New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    try {
        Invoke-Lab start
        if (-not $existingMini) { Start-Mini }
        Wait-ForPortal
    } catch {
        try { if (-not $existingMini) { Stop-Mini } }
        finally { if (-not $existingLab) { Invoke-Lab stop } }
        throw
    }
    Write-Host "Mini: $portal"
    Write-Host "Lab:  http://127.0.0.1:${labPort}/"
    if (-not $NoBrowser) { Start-Process -FilePath $portal }
}

$mutex = [Threading.Mutex]::new($false, "Local\MiniAICloud.Convergence.${miniPort}.${labPort}")
$held = $false
Push-Location -LiteralPath $root
try {
    try { $held = $mutex.WaitOne(90000) }
    catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { throw "Another Convergence operation is still in progress." }
    if ($Action -eq "Start") { Start-Convergence }
    elseif ($Action -eq "StopMini") { Stop-Mini }
    else {
        $failures = @()
        try { Stop-Mini } catch { $failures += $_.Exception.Message }
        try { Invoke-Lab stop } catch { $failures += $_.Exception.Message }
        if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
    }
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    Pop-Location
}
