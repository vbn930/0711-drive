param(
  [int]$Port = 4173,
  [switch]$Dev
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

# Prefer system Node/npm if available, otherwise fall back to local portable toolchain in .tools
$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  $portable = Get-ChildItem -Path (Join-Path $root ".tools") -Directory -Filter "node-*" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($portable) {
    $env:PATH = "$($portable.FullName);$env:PATH"
  } else {
    Write-Error "Node.js / npm was not found on PATH or in .tools\. Install Node.js LTS (https://nodejs.org/) and rerun."
  }
}

if (-not (Test-Path (Join-Path $root "node_modules"))) {
  Write-Host "Installing dependencies..." -ForegroundColor Cyan
  npm.cmd ci
}

if ($Dev) {
  Write-Host "Starting Vaihingen Drive dev server at http://127.0.0.1:$Port" -ForegroundColor Green
  Start-Process "http://127.0.0.1:$Port"
  npm.cmd run dev -- --host 127.0.0.1 --port $Port --strictPort
} else {
  if (-not (Test-Path (Join-Path $root "dist"))) {
    Write-Host "Building production bundle..." -ForegroundColor Cyan
    npm.cmd run build
  }
  Write-Host "Starting Vaihingen Drive production preview at http://127.0.0.1:$Port" -ForegroundColor Green
  Start-Process "http://127.0.0.1:$Port"
  npm.cmd run preview -- --host 127.0.0.1 --port $Port --strictPort
}
