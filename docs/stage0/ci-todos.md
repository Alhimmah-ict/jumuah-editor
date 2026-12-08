# CI and packaging TODOs (Task 17a)

1. **Mirror the pinned ffmpeg archives before the first public release.** `locks/ffmpeg.lock.json` points at BtbN autobuild and osxexperts URLs, which will rot. Mirror the exact archives (same SHA-256) on our own GitHub release and repoint the lock. Task 17b or the release process owns this. Tier 1 CI downloads them from the current URLs.
2. **obsws-python is GPL-3.0-only** (its PyPI metadata), which conflicts with the rule "no GPL inside `engine/`". The tier-1 pip-licenses scan therefore passes `--ignore-packages obsws-python` and also fails on SPDX GPL/AGPL strings, so any other GPL package is caught. Decision needed: replace it with a small obs-websocket v5 client on `websocket-client` (Apache-2.0), or get a licence ruling. Remove the ignore when done.
3. `ruff check` runs on `engine/` only. `eval/` and `scripts/` have findings under ruff's default rules (e.g. FURB167, SIM102).
