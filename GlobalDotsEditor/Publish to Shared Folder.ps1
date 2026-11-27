# Copies the program to a shared folder and prepares it for several users.
#   .\"Publish to Shared Folder.ps1" -Target \\server\share\GlobalDotsEditor [-ImportProjectsFrom "C:\...\Projects" -ImportAs Maria]
param(
    [Parameter(Mandatory = $true)][string]$Target,
    [string]$ImportProjectsFrom = '',   # your existing local projects folder (optional)
    [string]$ImportAs = $env:USERNAME   # the person those projects belong to
)
$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Force $Target | Out-Null }

# program files: always updated.  data\: only copied the first time, so the shared dictionary, knowledge and
# settings of the team are never overwritten by a re-publish.
robocopy $src $Target /E /XD data Projects /XF settings.json /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }
if (-not (Test-Path -LiteralPath (Join-Path $Target 'data'))) {
    robocopy (Join-Path $src 'data') (Join-Path $Target 'data') /E /XF settings.json /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }
}
$kb = Join-Path $Target 'data\knowledge'; if (-not (Test-Path -LiteralPath $kb)) { New-Item -ItemType Directory -Force $kb | Out-Null }

$sp = Join-Path $Target 'data\settings.json'
if (-not (Test-Path -LiteralPath $sp)) {
    $s = @{ projectsDir = 'Projects'; ollamaUrl = 'http://localhost:11434'; ollamaModel = ''; perUser = 'true' }
    if (Test-Path (Join-Path $src 'data\settings.json')) { $o = Get-Content (Join-Path $src 'data\settings.json') -Raw | ConvertFrom-Json; $s.ollamaUrl = $o.ollamaUrl; $s.ollamaModel = $o.ollamaModel }
    [IO.File]::WriteAllText($sp, ($s | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
}
if ($ImportProjectsFrom -and (Test-Path -LiteralPath $ImportProjectsFrom)) {
    $dest = Join-Path (Join-Path $Target 'Projects') $ImportAs
    New-Item -ItemType Directory -Force $dest | Out-Null
    robocopy $ImportProjectsFrom $dest /E /XC /XN /XO /NFL /NDL /NJH /NJS | Out-Null   # never overwrite newer files
    Write-Host "Imported projects into $dest"
}
Write-Host "Published to $Target"
Write-Host "  Team mode : run 'Setup Team Server (run once as administrator).bat' on the server PC, then 'Start Team Server.bat'."
Write-Host "  Personal  : each person double-clicks 'Launch Global Dots Editor.bat' in that folder."
