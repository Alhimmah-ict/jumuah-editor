# Run the pinned managed Python 3.12 with engine deps. Never creates a venv.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if ($IsLinux -or $IsMacOS) { $uv = (Get-Command uv).Source; $sep = ':' }
else {
  $uv = Join-Path $env:LOCALAPPDATA 'Jumuah Editor Dev\bin\uv.exe'; $sep = ';'
  if (-not (Test-Path $uv)) { $c = Get-Command uv -ErrorAction SilentlyContinue; if ($c) { $uv = $c.Source } }  # CI: uv on PATH
}
if (-not (Test-Path $uv)) { throw "uv not found: $uv" }
$env:UV_PYTHON_PREFERENCE = 'only-managed'

function Invoke-Uv([string]$What, [string[]]$UvArgs) {
  # uv stdout goes to stderr so it never pollutes the wrapped program's output.
  $ErrorActionPreference = 'Continue'
  & $uv @UvArgs 2>&1 | ForEach-Object { [Console]::Error.WriteLine($_) }
  if ($LASTEXITCODE -ne 0) { throw "uv failed ($What), exit code $LASTEXITCODE" }
}

Invoke-Uv 'python install' @('python', 'install', '3.12', '--no-bin')
$ErrorActionPreference = 'Continue'
$py = (& $uv python find 3.12 --python-preference only-managed | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or -not $py) { throw "uv failed (python find), exit code $LASTEXITCODE" }
$py = $py.Trim()
$ErrorActionPreference = 'Stop'

$deps = Join-Path $Root 'engine/.deps'; $lock = Join-Path $Root 'engine/uv.lock'
$hashf = Join-Path $deps '.lockhash'
New-Item -ItemType Directory -Force $deps | Out-Null
$new = if (Test-Path $lock) { (Get-FileHash $lock -Algorithm SHA256).Hash.ToLower() } else { 'nolock-pytest' }
$old = if (Test-Path $hashf) { (Get-Content $hashf -Raw).Trim() } else { '' }
if ($new -ne $old) {
  Get-ChildItem -Force $deps | Where-Object { $_.Name -ne '.lockhash' } | Remove-Item -Recurse -Force
  Remove-Item -Force $hashf -ErrorAction SilentlyContinue
  $req = Join-Path $deps 'requirements.txt'
  if (Test-Path $lock) {
    Push-Location (Join-Path $Root 'engine')
    try { Invoke-Uv 'export' @('export', '--frozen', '--no-emit-project', '--group', 'dev', '--no-hashes', '-o', $req) } finally { Pop-Location }
  } else { Set-Content $req 'pytest' }
  Invoke-Uv 'pip install' @('pip', 'install', '--target', $deps, '--python', $py, '-r', $req)
  Set-Content -NoNewline $hashf $new
}
$env:PYTHONPATH = (@('engine/src', 'engine/.deps', 'eval', 'scripts') | ForEach-Object { Join-Path $Root $_ }) -join $sep
& $py @args
exit $LASTEXITCODE
