$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (!(Test-Path ".venv\Scripts\python.exe")) {
    py -3.12 -m venv .venv
    if ($LASTEXITCODE -ne 0) { throw "Python 3.12 required" }
}
$python = ".venv\Scripts\python.exe"
& $python -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw "Dependency installation failed" }
function Read-HerSecret([string]$Prompt) {
    $secret = Read-Host $Prompt -AsSecureString
    return [System.Net.NetworkCredential]::new("", $secret).Password
}
try {
    $env:HER_PASSWORD = Read-HerSecret "Local login password (ASCII, username her)"
    if ($env:HER_PASSWORD -notmatch '^[!-~]{8,}$') { throw "Use 8 or more printable ASCII characters without spaces" }
    $env:HER_BASE_URL = Read-Host "Trusted HTTPS API base URL including /v1 (blank for UI only)"
    if ($env:HER_BASE_URL) {
        $env:HER_MODEL = Read-Host "Model ID"
        $env:HER_API_KEY = Read-HerSecret "API key"
    }
    Write-Host "http://127.0.0.1:8000/chat.html"
    & $python -m uvicorn app:app --host 127.0.0.1 --port 8000
} finally {
    Remove-Item Env:HER_API_KEY, Env:HER_PASSWORD -ErrorAction SilentlyContinue
}
