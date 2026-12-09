$ErrorActionPreference = 'Stop'

Write-Host 'Decision Briefing Agent - local setup' -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js is not installed. Install Node.js 24 LTS, reopen PowerShell, and rerun this script.'
}

$nodeVersion = (node --version).Trim()
if ($nodeVersion -notmatch '^v24\.') {
    Write-Warning "Detected Node.js $nodeVersion. This project targets Node.js 24.x."
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'npm was not found. Repair your Node.js installation and reopen PowerShell.'
}

if (-not (Get-Command forge -ErrorAction SilentlyContinue)) {
    Write-Host 'Installing Forge CLI...' -ForegroundColor Yellow
    npm install --global @forge/cli@latest
}

Write-Host 'Installing project dependencies...' -ForegroundColor Yellow
npm install

Write-Host 'Running unit tests...' -ForegroundColor Yellow
npm test

Write-Host 'Local setup completed. Next run: forge login; forge register decision-briefing-agent; forge lint.' -ForegroundColor Green
