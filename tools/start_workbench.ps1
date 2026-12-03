
param(
    [string]$Python = "python",
    [ValidateRange(1024, 65535)][int]$Port = 8765,
    [switch]$Live,
    [switch]$AutoPrepare,
    [switch]$OpenBrowser
)
$ErrorActionPreference = "Stop"
$repo = Split-Path $PSScriptRoot -Parent
Push-Location $repo
try {
    if ($AutoPrepare) {
        $Python = Join-Path $repo '.venv/Scripts/python.exe'
        if (-not (Test-Path -LiteralPath $Python)) {
            if (-not (Get-Command py.exe -ErrorAction SilentlyContinue)) {
                throw 'Install Python 3.11 with the Windows py launcher, then run Start-Studio.cmd again.'
            }
            & py.exe -3.11 -m venv .venv
            if ($LASTEXITCODE -ne 0) { throw 'Python 3.11 could not create the virtual environment.' }
        }
        & $Python -c 'import sys; from importlib.util import find_spec; raise SystemExit(not all(map(find_spec, sys.argv[1:])))' fastapi uvicorn sqlalchemy aiosqlite mcp PIL
        $dependenciesReady = $LASTEXITCODE -eq 0
        if (-not $dependenciesReady -or -not (Test-Path -LiteralPath '.env') -or
            -not (Test-Path -LiteralPath 'workbench-web/dist/index.html')) {
            & "$PSScriptRoot/prepare_studio.ps1" -UsePrebuilt
        }
    }
    if (-not (Test-Path -LiteralPath "workbench-web/dist/index.html")) {
        throw "Build the workspace first: npm --prefix workbench-web ci; npm --prefix workbench-web run build"
    }
    $previous = $env:CODEMENTOR_AI_MODE
    $previousRetries = $env:LLM__MAX_RETRIES
    $browserJob = $null
    try {
        $env:CODEMENTOR_AI_MODE = if ($Live) { "live" } else { "local" }
        if ($Live) { $env:LLM__MAX_RETRIES = "0" }
        $environmentArgs = @()
        if (Test-Path -LiteralPath '.env') { $environmentArgs = @('--env-file', '.env') }
        if ($OpenBrowser) {
            $url = "http://127.0.0.1:$Port/"
            Write-Host "Opening $url when the workbench is ready."
            $browserJob = Start-Job -ArgumentList $url -ScriptBlock {
                param($Address)
                [System.Net.WebRequest]::DefaultWebProxy = $null
                for ($attempt = 0; $attempt -lt 60; $attempt++) {
                    try {
                        $page = Invoke-WebRequest -Uri $Address -UseBasicParsing -TimeoutSec 1
                    } catch {
                        Start-Sleep -Seconds 1
                        continue
                    }
                    if ($page.Content -match '<title>CodeMentor Studio') { Start-Process $Address }
                    return
                }
            }
        }
        & $Python -m uvicorn app.workbench:app @environmentArgs --host 127.0.0.1 --port $Port --limit-concurrency 32
        if ($LASTEXITCODE -ne 0) { throw "CodeMentor failed to start." }
    } finally {
        if ($browserJob) { Remove-Job -Job $browserJob -Force }
        $env:CODEMENTOR_AI_MODE = $previous
        $env:LLM__MAX_RETRIES = $previousRetries
    }
} finally {
    Pop-Location
}
