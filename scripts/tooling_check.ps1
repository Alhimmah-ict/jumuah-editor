# Tooling check for the IT-managed Windows laptop. Run:
#   powershell -ExecutionPolicy Bypass -File scripts/tooling_check.ps1
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
$Dev = Join-Path $env:LOCALAPPDATA 'Jumuah Editor Dev'
$UvVersion = '0.13.11'
$FfmpegUrl = 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip'
$FfmpegSha = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
$Results = [System.Collections.Generic.List[object]]::new()
function Add-Result($n, $ok, $d) {
  $st = if ($ok) { 'ok' } else { 'BLOCKED' }
  $Results.Add([pscustomobject]@{ Item = $n; Status = $st; Detail = ("$d" -replace '\s+', ' ').Trim() })
  Write-Host ("[{0}] {1}: {2}" -f $st, $n, ("$d" -replace '\s+', ' ').Trim())
}
function Cut($s, $n) { if ($null -eq $s) { return '' }; $s.Substring(0, [Math]::Min($n, $s.Length)) }
function Run($exe, $argv, $cwd) {
  $o = Join-Path $Work ([guid]::NewGuid().ToString('N') + '.out'); $e = "$o.err"
  try {
    $sp = @{ FilePath = $exe; WorkingDirectory = $cwd; NoNewWindow = $true; PassThru = $true; RedirectStandardOutput = $o; RedirectStandardError = $e; ErrorAction = 'Stop' }
    if ($argv) { $sp.ArgumentList = $argv }
    $p = Start-Process @sp
    $null = $p.Handle  # cache the handle so ExitCode is readable after exit
    if (-not $p.WaitForExit(240000)) { & taskkill.exe /T /F /PID $p.Id *> $null; return @{ Code = -999; Out = ''; Err = 'timeout' } }
    return @{ Code = $p.ExitCode; Out = "$(Get-Content $o -Raw -Encoding UTF8)"; Err = "$(Get-Content $e -Raw -Encoding UTF8)" }
  } catch { return @{ Code = -1; Out = ''; Err = $_.Exception.Message } }
}
function Q($s) { '"' + $s + '"' }

$Work = Join-Path ([IO.Path]::GetTempPath()) ("Jumuah t" + [char]0x00E9 + "st " + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $Work | Out-Null
Write-Host "Work dir: $Work"

# 1 node / npm
$r = Run 'node' '--version' $Work; Add-Result 'node --version' ($r.Code -eq 0) ($r.Out + $r.Err)
$r = Run 'npm.cmd' '--version' $Work; Add-Result 'npm --version' ($r.Code -eq 0) ($r.Out + $r.Err)

# 2 electron via npx
$App = Join-Path $Work 'app'; New-Item -ItemType Directory $App | Out-Null
Set-Content (Join-Path $App 'app.js') "const {app}=require('electron');app.whenReady().then(()=>{console.log('electron-ok '+process.versions.electron);app.quit();});" -Encoding ascii
Set-Content (Join-Path $App 'package.json') '{"name":"tc","version":"1.0.0","main":"app.js","private":true}' -Encoding ascii
$r = Run 'npm.cmd' 'install --no-audit --no-fund electron playwright' $App
Add-Result 'npm install electron playwright' ($r.Code -eq 0) ("exit $($r.Code) " + (Cut $r.Err 300))
$r = Run 'npx.cmd' 'electron app.js' $App
Add-Result 'electron via npx' (($r.Code -eq 0) -and ($r.Out -match 'electron-ok')) ("exit $($r.Code) " + $r.Out + $r.Err)

# 3 electron via Playwright _electron.launch
$pw = Join-Path $App 'pw.cjs'
Set-Content $pw "const {_electron}=require('playwright');(async()=>{const a=await _electron.launch({args:[process.argv[2]]});const v=await a.evaluate(({app})=>app.getVersion());console.log('pw-ok '+v);await a.close();})().catch(e=>{console.log('pw-fail '+e.code+' '+e.message);process.exit(1);});" -Encoding ascii
# Playwright needs an app that stays alive (app.js quits at once), so use a keep-alive variant
Set-Content (Join-Path $App 'pwapp.js') "const {app}=require('electron');app.whenReady().then(()=>{console.log('electron-ok '+process.versions.electron);});" -Encoding ascii
$r = Run 'node' ((Q $pw) + ' ' + (Q (Join-Path $App 'pwapp.js'))) $App
Add-Result 'electron via Playwright _electron.launch' (($r.Code -eq 0) -and ($r.Out -match 'pw-ok')) ("exit $($r.Code) " + $r.Out + $r.Err)

# 4 copied electron.exe in a new folder, spawned directly
$Dist = Join-Path $App 'node_modules\electron\dist'
$Copy = Join-Path $Work ('copied electron ' + [char]0x00E9)
Copy-Item $Dist $Copy -Recurse
$null = New-Item -ItemType Directory (Join-Path $Copy 'resources\app') -Force
Copy-Item (Join-Path $App 'app.js'), (Join-Path $App 'package.json') (Join-Path $Copy 'resources\app')
$r = Run (Join-Path $Copy 'electron.exe') $null $Copy
Add-Result 'copied electron.exe spawned directly' (($r.Code -eq 0) -and ($r.Out -match 'electron-ok')) ("exit $($r.Code) " + $r.Out + $r.Err)

# 5 pinned uv + python 3.12
$UvBin = Join-Path $Dev 'bin'
$Uv = Join-Path $UvBin 'uv.exe'
$uvBlocked = $null
$uvFetchFailed = $null
if (-not (Test-Path $Uv)) {
  $fr = Run 'node' ((Q (Join-Path $Root 'scripts\fetch_uv.mjs')) + ' ' + $UvVersion + ' ' + (Q $UvBin)) $Work
  if ($fr.Code -ne 0 -or -not (Test-Path $Uv)) { $uvFetchFailed = "uv fetch failed (exit $($fr.Code): $($fr.Err + $fr.Out))" }
}
if ($uvFetchFailed) {
  Add-Result 'uv fetch' $false $uvFetchFailed
} else {
  $r = Run $Uv '--version' $Work; Add-Result 'uv --version' ($r.Code -eq 0) ($r.Out + $r.Err)
  if ($r.Code -ne 0) { $uvBlocked = $r }
}
if (-not $uvFetchFailed) {
$env:UV_PYTHON_INSTALL_DIR = (Join-Path $Work 'uv-python')
$r = Run $Uv 'python install 3.12 --python-preference only-managed' $Work
Add-Result 'uv python install 3.12' ($r.Code -eq 0) ("exit $($r.Code) " + $r.Err)
if ($r.Code -ne 0 -and -not $uvBlocked) { $uvBlocked = $r }
$py = Run $Uv 'python find 3.12 --python-preference only-managed' $Work
$PyExe = ("$($py.Out)").Trim()
$PyOk = ($py.Code -eq 0) -and $PyExe -and (Test-Path $PyExe)
if (-not $PyOk) {
  Add-Result 'uv python find 3.12' $false ("exit $($py.Code) path='$PyExe' " + $py.Err + ' (python runs and 6b skipped)')
} else {
  $r = Run $PyExe '-c "import sys;print(sys.version)"' $Work
  Add-Result 'run managed python' ($r.Code -eq 0) ("exit $($r.Code) " + $r.Out + $r.Err)
  if ($r.Code -ne 0 -and -not $uvBlocked) { $uvBlocked = $r }
}

# 6 venv + numpy/onnxruntime under %LOCALAPPDATA%\Jumuah Editor Test
$Venv = Join-Path $env:LOCALAPPDATA 'Jumuah Editor Test\venv'
if (Test-Path $Venv) { Remove-Item $Venv -Recurse -Force }
$r = Run $Uv ('venv ' + (Q $Venv) + ' --python 3.12 --python-preference only-managed') $Work
Add-Result 'uv venv' ($r.Code -eq 0) ("exit $($r.Code) " + $r.Err)
$VPy = Join-Path $Venv 'Scripts\python.exe'
$r = Run $Uv ('pip install --python ' + (Q $VPy) + ' numpy onnxruntime') $Work
Add-Result 'uv pip install numpy onnxruntime' ($r.Code -eq 0) ("exit $($r.Code) " + (Cut $r.Err 400))
if ($r.Code -ne 0 -and -not $uvBlocked) { $uvBlocked = $r }
$r = Run $VPy '-c "import numpy,onnxruntime;print(numpy.__version__,onnxruntime.__version__)"' $Work
Add-Result 'import numpy + onnxruntime (.pyd loads)' ($r.Code -eq 0) ("exit $($r.Code) " + $r.Out + $r.Err)
if ($r.Code -ne 0 -and -not $uvBlocked) { $uvBlocked = $r }

# 6b informational: same packages installed with --target into the managed python (no venv launcher exe)
if ($PyOk) {
  $Tgt = Join-Path $env:LOCALAPPDATA 'Jumuah Editor Test\target'
  if (Test-Path $Tgt) { Remove-Item $Tgt -Recurse -Force }
  $r = Run $Uv ('pip install --python ' + (Q $PyExe) + ' --target ' + (Q $Tgt) + ' numpy onnxruntime') $Work
  Add-Result '6b (info) uv pip install --target via managed python' ($r.Code -eq 0) ("exit $($r.Code) " + (Cut $r.Err 200))
  $env:PYTHONPATH = $Tgt
  $r = Run $PyExe '-c "import numpy,onnxruntime;print(numpy.__version__,onnxruntime.__version__)"' $Work
  $env:PYTHONPATH = $null
  Add-Result '6b (info) import numpy + onnxruntime from --target' ($r.Code -eq 0) ("exit $($r.Code) " + $r.Out + $r.Err)
}
}  # end if (-not $uvFetchFailed)

# 7 ffmpeg (gyan.dev essentials)
$FfDir = Join-Path $Dev 'ffmpeg'
$Ff = Get-ChildItem $FfDir -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $Ff) {
  New-Item -ItemType Directory -Force $FfDir | Out-Null
  $zip = Join-Path $Work 'ffmpeg.zip'
  Invoke-WebRequest $FfmpegUrl -OutFile $zip
  $h = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($h -ne $FfmpegSha) { Add-Result 'ffmpeg download sha256' $false "expected $FfmpegSha got $h" } else {
    Expand-Archive $zip $FfDir -Force
    $Ff = Get-ChildItem $FfDir -Recurse -Filter ffmpeg.exe | Select-Object -First 1
  }
}
if ($Ff) {
  $r = Run $Ff.FullName '-version' $Work; Add-Result 'ffmpeg -version' ($r.Code -eq 0) (($r.Out -split "`n")[0])
  $r = Run $Ff.FullName '-hide_banner -f lavfi -i testsrc=duration=1:size=320x240:rate=25 -c:v libx264 -f null -' $Work
  Add-Result 'ffmpeg testsrc -> libx264 -> null' ($r.Code -eq 0) ("exit $($r.Code) " + (($r.Err -split "`n" | Select-Object -Last 3) -join ' '))
}

# 8 Node spawn of known-blocked binary
$Blocked = Join-Path $HOME '.claude\skills\gstack\browse\dist\browse.exe'
$js = Join-Path $Work 'spawn.cjs'
Set-Content $js "const {spawnSync,spawn}=require('child_process');const p=process.argv[2];const s=spawnSync(p,['--version'],{timeout:20000});if(s.error){console.log('BLOCKED spawnSync error.code='+s.error.code+' errno='+s.error.errno+' syscall='+s.error.syscall);}else{console.log('OK spawnSync status='+s.status);}const c=spawn(p,['--version']);c.on('error',e=>console.log('async spawn error.code='+e.code+' errno='+e.errno+' syscall='+e.syscall));c.on('exit',(code,sig)=>console.log('async exit code='+code+' sig='+sig));setTimeout(()=>{try{c.kill()}catch(e){}},20000).unref();" -Encoding ascii
function Test-NodeSpawn($label, $path) {
  if (-not $path -or -not (Test-Path $path)) { Add-Result $label $true "not present at $path (no sample)"; return }
  $r = Run 'node' ((Q $js) + ' ' + (Q $path)) $Work
  Add-Result $label (-not ($r.Out -match 'BLOCKED') -and -not ($r.Out -match 'async spawn error')) ($r.Out + $r.Err)
}
Test-NodeSpawn 'node spawn of browse.exe (known ASR-blocked earlier)' $Blocked
Test-NodeSpawn 'node spawn of venv Scripts\python.exe' $VPy

# 9 blocked-child-via-uv sample
if ($uvBlocked) { Add-Result 'uv blocked-child sample' $false ("uv exit code=$($uvBlocked.Code) stderr=" + $uvBlocked.Err) }
else { Add-Result 'uv blocked-child sample' $true 'not applicable: items 5-6 not blocked' }

Write-Host "`n==== SUMMARY ===="
$Results | Format-Table -AutoSize -Wrap | Out-String -Width 250 | Write-Host
Write-Host "Work dir kept at: $Work"
