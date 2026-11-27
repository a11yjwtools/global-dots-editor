# Global Dots Editor - small web server (no install needed, works offline).
#   Personal mode (default):  http://localhost:8765   only this PC can open it.
#   Team mode (-Shared):      http://<this-pc-name>:8765   everybody on the network can open it in a browser.
# Several people can work at the same time; every person gets their own projects folder.
param([int]$Port = 8765, [switch]$NoBrowser, [switch]$Shared)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$state = [hashtable]::Synchronized(@{ quit = $false })
$cfg = @{
    root = $root; appDir = (Join-Path $root 'app'); dataDir = (Join-Path $root 'data')
    settingsPath = (Join-Path (Join-Path $root 'data') 'settings.json'); shared = [bool]$Shared; state = $state
    machine = [Environment]::MachineName; port = $Port
}

# ---- everything that handles ONE request lives here; it runs in a pool so a slow request
# ---- (e.g. a long AI answer) never blocks the other users.
$worker = @'
param($ctx, $cfg)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
$dataDir = $cfg.dataDir; $appDir = $cfg.appDir; $settingsPath = $cfg.settingsPath

function Resolve-Dir([string]$p) { if ([IO.Path]::IsPathRooted($p)) { $p } else { [IO.Path]::GetFullPath((Join-Path $cfg.root $p)) } }
function Get-Settings {
    $d = @{ projectsDir = 'Projects'; ollamaUrl = 'http://localhost:11434'; ollamaModel = ''; perUser = 'false' }
    if (Test-Path -LiteralPath $settingsPath) {
        $j = [IO.File]::ReadAllText($settingsPath, $utf8) | ConvertFrom-Json
        foreach ($k in @($d.Keys)) { if ($j.PSObject.Properties.Name -contains $k -and $null -ne $j.$k -and "$($j.$k)" -ne '') { $d[$k] = [string]$j.$k } }
    }
    return $d
}
# Atomic write (temp file + replace) with retries, so two people saving at once never leave a half-written file.
function Save-Bytes($path, [byte[]]$bytes) {
    $dir = Split-Path -Parent $path
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
    for ($i = 0; $i -lt 8; $i++) {
        $tmp = $path + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
        try {
            [IO.File]::WriteAllBytes($tmp, $bytes)
            if (Test-Path -LiteralPath $path) { [IO.File]::Delete($path) }
            [IO.File]::Move($tmp, $path); return
        } catch { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }; if ($i -eq 7) { throw }; Start-Sleep -Milliseconds (80 * ($i + 1)) }
    }
}
function Save-Text($path, $text) { Save-Bytes $path ($utf8.GetBytes([string]$text)) }
function Read-Text($path) {
    if (-not (Test-Path -LiteralPath $path)) { return '' }
    for ($i = 0; $i -lt 6; $i++) { try { return [IO.File]::ReadAllText($path, $utf8) } catch { if ($i -eq 5) { throw }; Start-Sleep -Milliseconds 60 } }
}
function Safe-Name($n) { $s = ([string]$n) -replace '[\\/:*?"<>|]', '_'; $s = $s.Trim().TrimEnd('.'); if (-not $s -or $s -eq '..') { throw 'Invalid name' }; return $s }
function Send($c, [byte[]]$bytes, [string]$mime = 'application/json; charset=utf-8', [int]$code = 200, [string]$disp = '') {
    $r = $c.Response
    $r.StatusCode = $code; $r.ContentType = $mime; $r.ContentLength64 = $bytes.Length
    $r.Headers.Add('Cache-Control', 'no-store')
    if ($disp) { $r.Headers.Add('Content-Disposition', $disp) }
    $r.OutputStream.Write($bytes, 0, $bytes.Length); $r.OutputStream.Close()
}
function Send-Text($c, [string]$s, [string]$mime = 'application/json; charset=utf-8', [int]$code = 200) { Send $c ($utf8.GetBytes($s)) $mime $code }
function Read-BodyBytes($req) { $ms = New-Object IO.MemoryStream; $req.InputStream.CopyTo($ms); return $ms.ToArray() }
function Read-Body($req) { return $utf8.GetString((Read-BodyBytes $req)) }
function To-Json($o) { if ($null -eq $o) { 'null' } else { ConvertTo-Json -InputObject $o -Depth 6 -Compress } }

function Get-User($req) {
    $u = $req.Headers['X-GD-User']; if (-not $u) { $u = $req.QueryString['u'] }; if (-not $u) { $u = $env:USERNAME }
    $u = [Uri]::UnescapeDataString([string]$u)
    return (Safe-Name $u)
}
# folder that holds THIS person's projects
function Get-ProjectsRoot($S, $req) {
    $base = Resolve-Dir $S.projectsDir
    if ($cfg.shared -or $S.perUser -eq 'true') { return (Join-Path $base (Get-User $req)) }
    return $base
}

# ---- knowledge base (documents the AI can use) ----
function Docx-ToText([byte[]]$bytes) {
    Add-Type -AssemblyName System.IO.Compression
    $zip = New-Object IO.Compression.ZipArchive((New-Object IO.MemoryStream(, $bytes)))
    try {
        $e = $zip.GetEntry('word/document.xml'); if (-not $e) { throw 'This is not a valid .docx file' }
        $sr = New-Object IO.StreamReader($e.Open(), [Text.Encoding]::UTF8); $x = $sr.ReadToEnd(); $sr.Close()
    } finally { $zip.Dispose() }
    $x = $x -replace '</w:p>', "`n" -replace '<w:tab/>', "`t" -replace '<w:br[^>]*/>', "`n" -replace '<[^>]+>', ''
    $x = $x.Replace('&lt;', '<').Replace('&gt;', '>').Replace('&quot;', '"').Replace('&apos;', "'").Replace('&amp;', '&')
    return ($x -replace "`n{3,}", "`n`n").Trim()
}

function Handle($ctx) {
    $req = $ctx.Request
    $path = $req.Url.AbsolutePath
    $q = $req.QueryString
    $S = Get-Settings
    $local = $req.IsLocal

    if ($path.StartsWith('/api/')) {
        if ($req.HttpMethod -ne 'GET' -and $req.Headers['X-GD-Client'] -ne '1') { Send-Text $ctx 'Forbidden' 'text/plain' 403; return }
        switch ($path) {
            '/api/settings' {
                if ($req.HttpMethod -eq 'POST') {
                    if ($cfg.shared -and -not $local) { Send-Text $ctx 'Settings can only be changed on the server PC.' 'text/plain' 403; return }
                    $j = Read-Body $req | ConvertFrom-Json
                    $n = Get-Settings
                    foreach ($k in 'projectsDir', 'ollamaUrl', 'ollamaModel', 'perUser') { if ($j.PSObject.Properties.Name -contains $k) { $n[$k] = [string]$j.$k } }
                    Save-Text $settingsPath (To-Json $n)
                    $S = $n
                }
                $o = [ordered]@{}; foreach ($k in $S.Keys) { $o[$k] = $S[$k] }
                $o.shared = $cfg.shared; $o.isLocal = [bool]$local; $o.user = (Get-User $req); $o.machine = $cfg.machine
                $o.userFolder = (Get-ProjectsRoot $S $req)
                Send-Text $ctx (To-Json $o); return
            }
            '/api/rules'  { if ($req.HttpMethod -eq 'POST') { Save-Text (Join-Path $dataDir 'rules.txt') (Read-Body $req); Send-Text $ctx '{"ok":true}' } else { Send-Text $ctx (Read-Text (Join-Path $dataDir 'rules.txt')) 'text/plain; charset=utf-8' }; return }
            '/api/custom' { if ($req.HttpMethod -eq 'POST') { Save-Text (Join-Path $dataDir 'custom_rules.txt') (Read-Body $req); Send-Text $ctx '{"ok":true}' } else { Send-Text $ctx (Read-Text (Join-Path $dataDir 'custom_rules.txt')) 'text/plain; charset=utf-8' }; return }
            '/api/custom/append' {
                # add ONE line to the shared dictionary without overwriting what others added meanwhile
                $line = (Read-Body $req).Trim(); $f = Join-Path $dataDir 'custom_rules.txt'
                $mx = New-Object Threading.Mutex($false, 'GlobalDotsCustomRules')
                [void]$mx.WaitOne(10000)
                try {
                    $cur = Read-Text $f
                    if ($line -and -not (($cur -split "`r?`n") -contains $line)) { $cur = ($cur.TrimEnd() + "`n" + $line).Trim() + "`n"; Save-Text $f $cur }
                } finally { $mx.ReleaseMutex() }
                Send-Text $ctx $cur 'text/plain; charset=utf-8'; return
            }
            '/api/styles' { if ($req.HttpMethod -eq 'POST') { Save-Text (Join-Path $dataDir 'styles.json') (Read-Body $req); Send-Text $ctx '{"ok":true}' } else { $t = Read-Text (Join-Path $dataDir 'styles.json'); if (-not $t) { $t = 'null' }; Send-Text $ctx $t }; return }
            '/api/model'  { if ($req.HttpMethod -eq 'POST') { Save-Text (Join-Path $dataDir 'model.json') (Read-Body $req); Send-Text $ctx '{"ok":true}' } else { $t = Read-Text (Join-Path $dataDir 'model.json'); if (-not $t) { $t = 'null' }; Send-Text $ctx $t }; return }
            '/api/projects' {
                $items = @(); $pr = Get-ProjectsRoot $S $req
                if (Test-Path -LiteralPath $pr) {
                    foreach ($d in Get-ChildItem -LiteralPath $pr -Directory) {
                        $pj = Join-Path $d.FullName 'project.json'
                        if (Test-Path -LiteralPath $pj) {
                            $items += [pscustomobject]@{ name = $d.Name; modified = (Get-Item -LiteralPath $pj).LastWriteTime.ToString('s'); hasBrl = (Test-Path -LiteralPath (Join-Path $d.FullName ($d.Name + '.brl'))) }
                        }
                    }
                }
                $json = if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items) -Compress }
                Send-Text $ctx $json; return
            }
            '/api/project' {
                $name = Safe-Name $q['name']
                $pj = Join-Path (Join-Path (Get-ProjectsRoot $S $req) $name) 'project.json'
                if ($req.HttpMethod -eq 'POST') { Save-Text $pj (Read-Body $req); Send-Text $ctx '{"ok":true}' }
                elseif (Test-Path -LiteralPath $pj) { Send-Text $ctx (Read-Text $pj) }
                else { Send-Text $ctx 'Not found' 'text/plain' 404 }
                return
            }
            '/api/export' {
                $name = Safe-Name $q['name']
                $j = Read-Body $req | ConvertFrom-Json
                $dir = Join-Path (Get-ProjectsRoot $S $req) $name
                if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
                $brlPath = Join-Path $dir ($name + '.brl'); $txtPath = Join-Path $dir ($name + '.txt')
                Save-Bytes $brlPath ([Text.Encoding]::GetEncoding(28591).GetBytes([string]$j.brl))
                $pre = (New-Object Text.UTF8Encoding $true).GetPreamble(); Save-Bytes $txtPath ([byte[]]($pre + $utf8.GetBytes([string]$j.source)))
                Send-Text $ctx (To-Json @{ folder = $dir; brl = $brlPath; txt = $txtPath }); return
            }
            '/api/download' {
                $name = Safe-Name $q['name']; $kind = if ($q['kind'] -eq 'txt') { 'txt' } else { 'brl' }
                $f = Join-Path (Join-Path (Get-ProjectsRoot $S $req) $name) ($name + '.' + $kind)
                if (-not (Test-Path -LiteralPath $f)) { Send-Text $ctx 'Not found' 'text/plain' 404; return }
                $fn = [Uri]::EscapeDataString($name + '.' + $kind)
                Send $ctx ([IO.File]::ReadAllBytes($f)) 'application/octet-stream' 200 ("attachment; filename*=UTF-8''" + $fn); return
            }
            '/api/open-folder' {
                if ($local) { $name = Safe-Name $q['name']; $dir = Join-Path (Get-ProjectsRoot $S $req) $name; if (Test-Path -LiteralPath $dir) { Start-Process explorer.exe -ArgumentList ('"' + $dir + '"') } }
                Send-Text $ctx '{"ok":true}'; return
            }

            # ---------------- knowledge base ----------------
            '/api/knowledge' {
                $kd = Join-Path $dataDir 'knowledge'; $items = @()
                if (Test-Path -LiteralPath $kd) {
                    foreach ($f in Get-ChildItem -LiteralPath $kd -File | Where-Object { $_.Extension -in '.txt', '.md', '.csv', '.json', '.brl' } | Sort-Object Name) {
                        $items += [pscustomobject]@{ name = $f.Name; size = $f.Length; modified = $f.LastWriteTime.ToString('s'); text = (Read-Text $f.FullName) }
                    }
                }
                $json = if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items) -Compress }
                Send-Text $ctx $json; return
            }
            '/api/knowledge/upload' {
                $name = Safe-Name $q['name']; $kd = Join-Path $dataDir 'knowledge'; $bytes = Read-BodyBytes $req
                $ext = [IO.Path]::GetExtension($name).ToLower()
                if ($ext -eq '.docx') { $text = Docx-ToText $bytes; $name = [IO.Path]::GetFileNameWithoutExtension($name) + '.txt'; $bytes = $utf8.GetBytes($text) }
                elseif ($ext -eq '.pdf' -or $ext -eq '.doc') { Send-Text $ctx 'PDF and old .doc files cannot be read. Save/export them as .docx or .txt first.' 'text/plain' 400; return }
                elseif ($ext -notin '.txt', '.md', '.csv', '.json', '.brl') { $name = $name + '.txt' }
                if ($bytes.Length -gt 20MB) { Send-Text $ctx 'File is too large (max 20 MB).' 'text/plain' 413; return }
                Save-Bytes (Join-Path $kd $name) $bytes
                Send-Text $ctx (To-Json @{ ok = $true; name = $name; size = $bytes.Length }); return
            }
            '/api/knowledge/delete' {
                $name = Safe-Name $q['name']; $kd = Join-Path $dataDir 'knowledge'; $f = Join-Path $kd $name
                if (Test-Path -LiteralPath $f) {   # keep a copy, so a mistake can be undone
                    $bin = Join-Path $kd '_deleted'; if (-not (Test-Path -LiteralPath $bin)) { New-Item -ItemType Directory -Force $bin | Out-Null }
                    Move-Item -LiteralPath $f -Destination (Join-Path $bin ((Get-Date -Format 'yyyyMMdd-HHmmss') + '_' + $name)) -Force
                }
                Send-Text $ctx '{"ok":true}'; return
            }

            '/api/ollama/tags' {
                try { $r = Invoke-WebRequest -Uri ($S.ollamaUrl.TrimEnd('/') + '/api/tags') -UseBasicParsing -TimeoutSec 3; Send $ctx $r.RawContentStream.ToArray() }
                catch { Send-Text $ctx '{"error":"Ollama is not running"}' 'application/json' 502 }
                return
            }
            '/api/ollama/generate' {
                try { $r = Invoke-WebRequest -Uri ($S.ollamaUrl.TrimEnd('/') + '/api/generate') -Method Post -Body ($utf8.GetBytes((Read-Body $req))) -ContentType 'application/json' -UseBasicParsing -TimeoutSec 600; Send $ctx $r.RawContentStream.ToArray() }
                catch { Send-Text $ctx (To-Json @{ error = $_.Exception.Message }) 'application/json' 502 }
                return
            }
            '/api/quit' {
                if ($cfg.shared) { Send-Text $ctx '{"ok":true,"shared":true}'; return }   # the team server is stopped on the server PC only
                $cfg.state.quit = $true; Send-Text $ctx '{"ok":true}'; return
            }
            default { Send-Text $ctx 'Unknown API' 'text/plain' 404; return }
        }
    }

    # static files
    $mimes = @{ '.html'='text/html; charset=utf-8'; '.js'='text/javascript; charset=utf-8'; '.css'='text/css; charset=utf-8'; '.json'='application/json; charset=utf-8'; '.ttf'='font/ttf'; '.png'='image/png'; '.svg'='image/svg+xml'; '.ico'='image/x-icon'; '.txt'='text/plain; charset=utf-8' }
    if ($path -eq '/') { $path = '/index.html' }
    $rel = [Uri]::UnescapeDataString($path).TrimStart('/').Replace('/', '\')
    $full = [IO.Path]::GetFullPath((Join-Path $appDir $rel))
    if (-not $full.StartsWith($appDir, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $full -PathType Leaf)) { Send-Text $ctx 'Not found' 'text/plain' 404; return }
    $ext = [IO.Path]::GetExtension($full).ToLower()
    $mime = if ($mimes.ContainsKey($ext)) { $mimes[$ext] } else { 'application/octet-stream' }
    Send $ctx ([IO.File]::ReadAllBytes($full)) $mime
}

try { Handle $ctx }
catch { try { Send-Text $ctx ($_.Exception.Message) 'text/plain' 500 } catch { } }
'@

# ---------------------------------------------------------------- start the listener
$listener = New-Object System.Net.HttpListener
if ($Shared) { $listener.Prefixes.Add("http://+:$Port/") } else { $listener.Prefixes.Add("http://localhost:$Port/") }
try { $listener.Start() } catch {
    if ($Shared) {
        Write-Host ''
        Write-Host 'Could not start the TEAM server on port' $Port '.' -ForegroundColor Red
        Write-Host 'Either it is already running, or this PC has not been prepared yet.'
        Write-Host 'Run  "Setup Team Server (run once as administrator).bat"  one time, then start again.'
        exit 1
    }
    Write-Host "Global Dots Editor is already running (or port $Port is busy). Opening it in your browser..."
    if (-not $NoBrowser) { Start-Process "http://localhost:$Port/" }
    exit
}
if ($Shared) {
    Write-Host "Global Dots Editor TEAM server is running."
    Write-Host "  Tell everybody to open:   http://$($cfg.machine):$Port/"
    Write-Host "  (on this PC also:         http://localhost:$Port/ )"
    Write-Host "Keep this window open. Close it to stop the server for everyone."
} else {
    Write-Host "Global Dots Editor is running at http://localhost:$Port/"
    Write-Host "Keep this window open while you work. Close it (or use Exit in the app) to stop."
}
if (-not $NoBrowser) { Start-Process "http://localhost:$Port/" }

$pool = [runspacefactory]::CreateRunspacePool(1, 12); $pool.Open()
$jobs = New-Object System.Collections.ArrayList
function Reap-Jobs { for ($i = $jobs.Count - 1; $i -ge 0; $i--) { if ($jobs[$i].h.IsCompleted) { try { $jobs[$i].ps.EndInvoke($jobs[$i].h) } catch { }; $jobs[$i].ps.Dispose(); $jobs.RemoveAt($i) } } }

while ($listener.IsListening -and -not $state.quit) {
    $task = $listener.GetContextAsync()
    while (-not $task.AsyncWaitHandle.WaitOne(300)) { Reap-Jobs; if ($state.quit) { break } }
    if (-not $task.IsCompleted) { break }
    $ctx = $task.GetAwaiter().GetResult()
    $ps = [powershell]::Create(); $ps.RunspacePool = $pool
    [void]$ps.AddScript($worker).AddArgument($ctx).AddArgument($cfg)
    [void]$jobs.Add(@{ ps = $ps; h = $ps.BeginInvoke() })
    Reap-Jobs
}
Start-Sleep -Milliseconds 400
$listener.Stop(); $pool.Close()
