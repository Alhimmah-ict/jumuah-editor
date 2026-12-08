# Jumuah Editor

Cross-platform desktop app (Electron + Python engine) for editing Jumuah recordings.

Licensed under MIT. See `LICENSE`, `NOTICE` and `licenses/register.json`.

## Development

Run Python tooling through `scripts/dev-py.ps1` (PowerShell) or `scripts/dev-py.sh` (bash). No virtualenv is created.

    bash scripts/dev-py.sh -m pytest scripts/tests -v
    bash scripts/dev-py.sh scripts/check_licenses.py

## Installers and CI

`cd app && npm run pack:dir` builds an unpacked app (`app/release/`). Installers (dmg, NSIS, AppImage, deb) come from `electron-builder` without `--dir`. Builds are unsigned: macOS is ad-hoc signed, so the first launch needs right-click, Open.

CI (`.github/workflows/ci.yml`) runs every test on Windows, macOS and Ubuntu 24.04.

### Linux: AppImage on Ubuntu 24.04

Ubuntu 24.04 blocks unprivileged user namespaces, which the Chromium sandbox needs. The `.deb` installs an AppArmor profile that allows this for Jumuah Editor only. The AppImage cannot install a profile, so either use the `.deb`, or allow user namespaces system-wide:

    sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0

(persist it in `/etc/sysctl.d/`). The app never runs with `--no-sandbox`.
