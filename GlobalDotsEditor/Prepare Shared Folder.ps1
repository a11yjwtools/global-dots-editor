# Run ONCE by whoever sets up the team. Creates the shared folder layout and copies the private data into it:
#   <Share>\data\rules.txt, custom_rules.txt, styles.json, model.json, MEPSBraille.ttf, knowledge\
#   <Share>\Projects\<name>\...
#   .\"Prepare Shared Folder.ps1" -Share \\server\share\GlobalDots [-ImportProjectsFrom "C:\...\Projects" -ImportAs Maria]
# Existing files in the share are never overwritten.
param(
    [Parameter(Mandatory = $true)][string]$Share,
    [string]$ImportProjectsFrom = '',
    [string]$ImportAs = $env:USERNAME
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
foreach ($d in 'data', 'data\knowledge', 'Projects') { New-Item -ItemType Directory -Force (Join-Path $Share $d) | Out-Null }
function Copy-IfMissing($from, $to) {
    if ((Test-Path -LiteralPath $from) -and -not (Test-Path -LiteralPath $to)) { Copy-Item -LiteralPath $from -Destination $to; Write-Host "copied  $to" }
    elseif (Test-Path -LiteralPath $to) { Write-Host "exists  $to (kept)" } else { Write-Host "missing $from (skipped)" }
}
foreach ($f in 'rules.txt', 'custom_rules.txt', 'styles.json', 'model.json') { Copy-IfMissing (Join-Path $here "data\$f") (Join-Path $Share "data\$f") }
Copy-IfMissing (Join-Path $here 'app\fonts\MEPSBraille.ttf') (Join-Path $Share 'data\MEPSBraille.ttf')
if ($ImportProjectsFrom -and (Test-Path -LiteralPath $ImportProjectsFrom)) {
    $dest = Join-Path (Join-Path $Share 'Projects') $ImportAs
    New-Item -ItemType Directory -Force $dest | Out-Null
    robocopy $ImportProjectsFrom $dest /E /XC /XN /XO /NFL /NDL /NJH /NJS | Out-Null
    Write-Host "Imported projects into $dest"
}
Write-Host "`nShared folder ready: $Share"
Write-Host "Give everybody modify (read + write) permission on it. Then open the web link and choose this folder."
