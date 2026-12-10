# CI and packaging TODOs (Task 17a)

1. **Mirror the pinned ffmpeg archives before the first public release.** `locks/ffmpeg.lock.json` points at BtbN autobuild and osxexperts URLs, which will rot. Mirror the exact archives (same SHA-256) on our own GitHub release and repoint the lock. Task 17b or the release process owns this. Tier 1 CI downloads them from the current URLs.
2. `ruff check` runs on `engine/` only. `eval/` and `scripts/` have findings under ruff's default rules (e.g. FURB167, SIM102).
