$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if ($env:OS -ne "Windows_NT") { throw "Windows required" }
$env:CGO_ENABLED = "0"
go test ./...
if ($LASTEXITCODE -ne 0) {throw "Tests failed"}
go build -trimpath -tags desktop,production -ldflags="-s -w -H windowsgui" -o build/bin/HER.exe .
if ($LASTEXITCODE -ne 0) {throw "Build failed"}
