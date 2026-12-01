# Run the pinned managed Python 3.12 with engine deps. Never creates a venv.
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
if ($IsLinux -or $IsMacOS) { $uv = (Get-Command uv).Source; $sep = ':' }
else { $uv = Join-Path $env:LOCALAPPDATA 'Jumuah Editor Dev\bin\uv.exe'; $sep = ';' }
if (-not (Test-Path $uv)) { throw "uv not found: $uv" }
$env:UV_PYTHON_PREFERENCE = 'only-managed'
& $uv python install 3.12 --no-bin
$py = (& $uv python find 3.12 --python-preference only-managed).Trim()
$deps = Join-Path $Root 'engine/.deps'; $lock = Join-Path $Root 'engine/uv.lock'
$hashf = Join-Path $deps '.lockhash'
New-Item -ItemType Directory -Force $deps | Out-Null
$new = if (Test-Path $lock) { (Get-FileHash $lock -Algorithm SHA256).Hash.ToLower() } else { 'nolock-pytest' }
$old = if (Test-Path $hashf) { (Get-Content $hashf -Raw).Trim() } else { '' }
if ($new -ne $old) {
  $req = Join-Path $deps 'requirements.txt'
  if (Test-Path $lock) {
    Push-Location (Join-Path $Root 'engine')
    try { & $uv export --frozen --no-emit-project --group dev --no-hashes -o $req } finally { Pop-Location }
  } else { Set-Content $req 'pytest' }
  & $uv pip install --target $deps --python $py -r $req
  if ($LASTEXITCODE -ne 0) { throw 'dependency install failed' }
  Set-Content -NoNewline $hashf $new
}
$env:PYTHONPATH = (@('engine/src', 'engine/.deps', 'eval', 'scripts') | ForEach-Object { Join-Path $Root $_ }) -join $sep
& $py @args
exit $LASTEXITCODE
