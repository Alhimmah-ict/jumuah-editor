# Jumuah Editor

Cross-platform desktop app (Electron + Python engine) for editing Jumuah recordings.

Licensed under MIT. See `LICENSE`, `NOTICE` and `licenses/register.json`.

## Development

Run Python tooling through `scripts/dev-py.ps1` (PowerShell) or `scripts/dev-py.sh` (bash). No virtualenv is created.

    bash scripts/dev-py.sh -m pytest scripts/tests -v
    bash scripts/dev-py.sh scripts/check_licenses.py
