$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (!(Test-Path ".venv\Scripts\python.exe")) {
    py -3.12 -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw "Python 3.12 required" }
}
$python = ".venv\Scripts\python.exe"
$check = @'
import importlib.metadata as md
from pathlib import Path
try:
    for line in Path('requirements.txt').read_text(encoding='utf-8').splitlines():
        if line.strip() and not line.startswith('#'):
            name, version = line.strip().split('==')
            if md.version(name) != version:
                raise SystemExit(1)
    import fastapi, uvicorn, httpx
except (ImportError, md.PackageNotFoundError, ValueError):
    raise SystemExit(1)
'@
& $python -c $check
if ($LASTEXITCODE -ne 0) {
    & $python -m pip install -r requirements.txt
    if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed" }
}
function Read-HerSecret([string]$Prompt) {
    $secret = Read-Host $Prompt -AsSecureString
    return [System.Net.NetworkCredential]::new("", $secret).Password
}
$previous = @{}
foreach ($name in 'HER_PASSWORD','HER_BASE_URL','HER_MODEL','HER_API_KEY') {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
}
try {
    $env:HER_PASSWORD = Read-HerSecret "Local login password (blank to disable; ASCII, username her)"
    if ($env:HER_PASSWORD -and $env:HER_PASSWORD -notmatch '^[!-~]{8,}$') { throw "Use 8 or more printable ASCII characters without spaces, or leave blank" }
    $env:HER_BASE_URL = Read-Host "HTTPS or local http://127.0.0.1 API base URL including /v1 (blank for UI only)"
    if ($env:HER_BASE_URL) {
        $env:HER_MODEL = Read-Host "Model ID"
        $env:HER_API_KEY = Read-HerSecret "API key (blank if not required)"
    }
    Write-Host "http://127.0.0.1:8000/"
    & $python -m uvicorn app:app --host 127.0.0.1 --port 8000
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name])
    }
    $previous.Clear()
}
