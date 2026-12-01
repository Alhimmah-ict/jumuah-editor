# Jumuah Editor — Stage 0 (Foundations + Spikes) Implementation Plan — v2

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A cross-platform Electron app with a Python engine that:
- installs on macOS (arm64), Windows x64 and Linux x64;
- provisions its engine on first run, safely and atomically;
- detects OBS recordings;
- serves media securely;
- lets the owner label past Fridays (blind or pre-filled) against the accuracy evaluator.

It also includes the spikes that de-risk Stage 1: the tooling check, YouTube, and the MacBook during a real Friday.

**Architecture:**
- An Electron main process (TypeScript) supervises a Python 3.12 engine over JSON-RPC 2.0 on stdio.
- The engine is installed on first run by a bundled, pinned `uv` into a versioned, side-by-side directory selected by `current.json`.
- The renderer (React) uses an allow-listed, typed IPC surface.
- Media is served via `jmedia://` with opaque IDs.

**Tech Stack:**
- Electron (current stable at start, exact version pinned), Vite, React, TypeScript, zod, Vitest, Playwright (`_electron`), electron-builder, ESLint.
- Python 3.12, uv (pinned version), pytest, ruff, SQLite (stdlib), obsws-python, websockets (test fixture), ffmpeg/ffprobe (separate GPL binaries, downloaded at runtime).
- GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-24-jumuah-editor-design.md` (v2, approved 2026-12-01). This plan covers **§12 Stage 0**. Plan reviews: `docs/superpowers/reviews/2026-12-01-plan-review-{A,B,C}-*.md` (all folded in here).

## Global Constraints

- **Minimum OS:** macOS 14+, Windows 10 22H2+ (build ≥ 19045) / 11, Linux glibc ≥ 2.28.
- **Python 3.12**, installed only by the bundled, pinned uv (`--python-preference only-managed`, plus `--no-bin` for `uv python install`).
- **No virtualenvs, on any OS.** Task 0 found that ASR blocks the venv `Scripts\python.exe` that uv creates (`EPERM`, errno −4048; uv reports "Toegang geweigerd (os error 5)"), while the managed `python.exe` itself runs.
  - **Engine dependencies** are installed with `uv pip install --target <deps dir> --python <managed python> --require-hashes -r <requirements exported from uv.lock via uv export --frozen>`.
  - **The engine runs** as `<managed python> -m jumuah_engine` with `PYTHONPATH=<engine src>;<deps dir>`.
  - **Development:** `scripts/dev-py.ps1` and `scripts/dev-py.sh` (created in Task 1) do the same into `engine/.deps` (gitignored). **Wherever a task says `uv run X`, use `scripts/dev-py -m X`.**
  - **uv location:** the pinned uv lives at `%LOCALAPPDATA%\Jumuah Editor Dev\bin\uv.exe` (Task 0), and ffmpeg for development at `%LOCALAPPDATA%\Jumuah Editor Dev\ffmpeg\`.
- **Repo:** public MIT. No secrets in git. **No AGPL anywhere. No GPL inside the `app/` or `engine/` dependency trees. No non-commercial or gated model weights.**
- **ffmpeg/ffprobe** run only as separate processes, downloaded at runtime, pinned in `locks/ffmpeg.lock.json`, and **never bundled in the installer**.
- Every download is listed in a lock file: `url, sha256, size, spdx, license_source, platforms, backend, kind`.
- **Engine RPC takes IDs, never raw paths.** The single exception is `projects.import`, whose path main has already validated.
- **Secrets** live in the OS keychain (Electron `safeStorage`) and go to the engine as `params._secrets` over stdin. **Never in env vars or argv. Never logged.**
- **The OBS password must not be empty.**
- **Setup and updates never run** while OBS is streaming or recording, while OBS status is **unknown although OBS is configured**, or on **Friday 11:00–16:00 Europe/Amsterdam**. The guard is re-checked between provisioning steps.
- **App-data folders:** macOS `~/Library/Application Support/Jumuah Editor`, Windows `%LOCALAPPDATA%\Jumuah Editor`, Linux `~/.local/share/jumuah-editor`.
- **Windows** installs per-user.
- **Builds are unsigned.** macOS is ad-hoc signed (`mac.identity: "-"`, `hardenedRuntime: false`).
- **The UI is in English.** Electron hardening: `contextIsolation`, `sandbox`, no `nodeIntegration`, a strict CSP, no remote content, blocked navigation and new windows.
- **Paths may contain spaces and non-ASCII characters** (the owner's profile is `C:\Users\SCO LAPTOP`). Child processes get `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8` and `PYTHONUNBUFFERED=1`, and are spawned with an args array (never a shell or a `.cmd` shim).
- **Every code change goes through `9-stage-review-pipeline.md`** (project root).

## Review Focus

1. **Paths with spaces or non-ASCII characters** in spawned processes, uv, ffmpeg, served media and OBS file names. Tests are in Tasks 2, 4, 6, 7, 9, 11a, 14 and 15.
2. **The disk fills up or the network drops halfway through provisioning.** The retry resumes, a stale half-built engine directory is cleaned up, and the previous engine stays current. Tests are in Tasks 6 and 11a.
3. **The app starts while OBS is already streaming, or OBS is configured but unreachable.** Setup defers; a stream that starts during setup pauses it at the next step. Tests are in Tasks 11a, 13 and 15b.
4. **The machine clock is in UTC, or it's a DST week.** The Friday window uses Europe/Amsterdam. Tests are in Task 13.
5. **The real engine process is killed mid-job.** The supervisor restarts it and the job resumes from the next step. An integration test is in Task 9.

---

## Day-1 owner requests (start immediately; they run in parallel with the code)

| # | Request | Needed by |
|---|---|---|
| O1 | **IT:** ASR path exclusions for the dev folder, `%LOCALAPPDATA%\Jumuah Editor\`, `%LOCALAPPDATA%\Programs\Jumuah Editor\` and the uv folders, if Task 0 shows blocks | Task 0 → Tasks 8+ |
| O2 | Create the **public GitHub repo** `jumuah-editor` (an outward-facing step, so confirm with the owner first) | Task 1 Step 7, Task 17a |
| O3 | **Google Cloud:** a project, YouTube Data API v3, a Desktop OAuth client; set the consent screen to **In production (unverified)**; **submit the YouTube API audit form** | Task 19b (the 8-day clock starts at the first token) |
| O4 | **The colleague:** ask for a written MIT grant (a LICENSE PR in his repo or a signed note). Record the answer in `docs/stage0/colleague-grant.md` | Stage 0 exit |
| O5 | **OBS on the MacBook:** WebSocket server with a password; "Automatically record when streaming"; **enable Remote Login / screen sharing** for remote tests | Tasks 7, 15b, 20 |
| O6 | Copy the OBS originals available on the MacBook to the dev laptop; note Fridays with guest imams | Task 18 |

**Parallelism:** Tasks 1–7 and the `eval/` part of Task 16 need only Python and git, so they can proceed while O1 waits. Tasks 8+ need the Task 0 gate. Labelling (Tasks 16 + 18) starts as soon as Task 16 is done, alongside Tasks 11–15.

## File Structure

```
/ (repo root)
├─ LICENSE · NOTICE · README.md · .gitignore · 9-stage-review-pipeline.md (existing)
├─ docs/superpowers/... (existing) · docs/stage0/ (spike and gate reports)
├─ locks/models.lock.json · locks/ffmpeg.lock.json · licenses/register.json
├─ scripts/ check_licenses.py · tooling_check.ps1 · fetch_test_media.py · youtube_spike.py · fake_mirror.py · fetch_uv.mjs
├─ eval/score.py · eval/labels/ (exported labels) · eval/tests/
├─ engine/ pyproject.toml · uv.lock · src/jumuah_engine/{__main__,rpc,jobs,projects,hwprobe,downloads,ffmpeg_tools,obs,labels}.py · tests/
└─ app/
   ├─ package.json · electron-builder.yml · vite.config.ts · tsconfig*.json · playwright.config.ts · eslint.config.js
   ├─ build/afterPack.cjs · build/linux/jumuah-editor.apparmor · build/linux/postinst.sh
   └─ src/main/{main.ts, paths.ts, settings.ts, secrets.ts,
                engine/{rpcClient,supervisor}.ts,
                setup/{preflight,provision,macos,policyBlock}.ts,
                guard/schedule.ts, media/protocol.ts, obs/watch.ts, ipc/handlers.ts}
      src/preload/index.ts · src/renderer/{App.tsx, screens/{Setup,AskIT,Library,Label,ObsSettings}.tsx}
      tests/unit/ · tests/e2e/
```

---

### Task 0: Tooling check on the Windows laptop (gate for Tasks 8+)

**Depends on:** nothing.

**Files:**
- Create: `scripts/tooling_check.ps1`, `scripts/fetch_uv.mjs`
- Create: `docs/stage0/tooling-check.md` (committed after Task 1)

**Interfaces:**
- Produces:
  - an ok/blocked table;
  - **the Node spawn `err.code`/`errno` for an ASR block**;
  - **the uv exit code and stderr text when ASR blocks a child**, such as `os error 5` or "Access is denied".

  Task 12 consumes all of this.

- [ ] **Step 1:** Write `scripts/fetch_uv.mjs <version> <dest>`. It downloads the **pinned uv release zip** from GitHub Releases, verifies its SHA-256 (hard-coded per version and platform in the script), and extracts it.
- [ ] **Step 2:** Write `scripts/tooling_check.ps1`. Working in a fresh temp dir **whose path contains a space and "é"**, it records version or error for each of:
  1. `node --version`; `npm --version`
  2. Electron: `npx electron app.js`, where `app.js` calls `app.quit()`
  3. Electron again, launched via Playwright `_electron.launch`
  4. **A copied `electron.exe` in a new folder**, spawned directly (the packaged-app case)
  5. **The pinned uv from Step 1**: `uv python install 3.12`, then running that python
  6. `uv pip install numpy onnxruntime` into a venv **under `%LOCALAPPDATA%\Jumuah Editor Test\`**, then import both (`.pyd` DLL loads)
  7. A gyan.dev ffmpeg build: `ffmpeg -version`, then a 1 s `testsrc` → `libx264` → null encode
  8. From Node, spawning the known-blocked `~/.claude/skills/gstack/browse/dist/browse.exe`, printing `err.code` and `err.errno`
  9. One blocked-child-via-uv sample, if any of items 5–6 is blocked: print uv's exit code and stderr
- [ ] **Step 3:** Run `powershell -ExecutionPolicy Bypass -File scripts/tooling_check.ps1`. Copy the output into `docs/stage0/tooling-check.md`.
- [ ] **Step 4:** If any item is blocked, raise owner request O1 with the exact paths, then re-run. **Gate:** every item is `ok`.
  - If items 3–4 stay blocked after O1, record that **on this laptop the Electron e2e tests run in CI only**. Task 8 follows that rule.

---

### Task 1: Repository, licence register, licence checker

**Depends on:** nothing.

**Files:**
- Create: `LICENSE` (MIT, "Copyright (c) 2026 Al-Himmah"), `NOTICE`, `README.md`, `.gitignore`
- Create: `licenses/register.json`, `locks/models.lock.json` (`[]`), `locks/ffmpeg.lock.json` (`[]`)
- Create: `scripts/check_licenses.py`, `scripts/tests/test_check_licenses.py`

**Interfaces:**
- Produces:
  - **The lock entry schema:** `{name, url, sha256 (64 hex), size: int, spdx, license_source (url), platforms: ["darwin-arm64"|"win32-x64"|"linux-x64"], backend: "any"|"mlx"|"cuda12"|"cpu", kind: "model"|"ffmpeg"|"python-mirror", archive: "none"|"zip"|"tar.xz"}`
  - `check(entries: list[dict], kind: str) -> list[str]`, which returns violations.

- [ ] **Step 0:** Create `scripts/dev-py.ps1` and `scripts/dev-py.sh`. Each one:
  1. finds the pinned uv (`%LOCALAPPDATA%\Jumuah Editor Dev\bin\uv.exe` on Windows, otherwise `uv` on PATH);
  2. ensures the managed Python 3.12 exists (`uv python install 3.12 --no-bin`);
  3. if `engine/uv.lock` exists and has changed since the last run (its hash is stored in `engine/.deps/.lockhash`), exports requirements (`uv export --frozen --no-emit-project --group dev`) and runs `uv pip install --target engine/.deps --python <managed> -r …`;
  4. execs `<managed python> <args>` with `PYTHONPATH=engine/src<pathsep>engine/.deps<pathsep>eval<pathsep>scripts`.

  Without `engine/uv.lock`, step 3 installs only `pytest` into `engine/.deps`. Add `engine/.deps/` to `.gitignore`. **No venv is ever created.**
- [ ] **Step 1:** The repo already exists (the controller set it up). Keep the existing `.gitignore` lines, and make sure it covers `node_modules/ dist/ out/ .venv/ __pycache__/ test-media/ *.mp4 *.mkv *.mov *.wav`.
- [ ] **Step 2: Write the failing tests:**
  - `test_rejects_missing_spdx`
  - `test_rejects_agpl` (the violation contains "AGPL")
  - `test_rejects_noncommercial` (`CC-BY-NC-4.0` → contains "non-commercial")
  - `test_rejects_gpl_model`
  - `test_allows_gpl_ffmpeg`
  - `test_requires_sha256_and_license_source`
- [ ] **Step 3:** Run `uv run --with pytest pytest scripts/tests -v`. Expected: FAIL.
- [ ] **Step 4:** Implement `check` and the CLI `python scripts/check_licenses.py`, which checks both locks and the register and exits non-zero on any violation.
- [ ] **Step 5:** Run. Expected: PASS.
- [ ] **Step 6:** `git add -A && git commit -m "chore: repo skeleton, MIT licence, licence register and checker"`. This includes the existing docs and the Task 0 files.
- [ ] **Step 7 (O2):** after the owner confirms, run `git remote add origin <url> && git push -u origin main`.

---

### Task 2: Engine skeleton and JSON-RPC server

**Depends on:** Task 1.

**Files:**
- Create: `engine/pyproject.toml`, `engine/src/jumuah_engine/{__init__,__main__,rpc}.py`, `engine/tests/test_rpc.py`

**Interfaces:**
- Produces:
  - **Framing:** one JSON object per line, UTF-8, `\n`, JSON-RPC 2.0.
  - `__main__` calls `sys.stdout.reconfigure(encoding="utf-8", newline="\n")` and `sys.stdin.reconfigure(encoding="utf-8")`. Logs go to stderr only.
  - `rpc.Server(registry: dict[str, Callable[..., Any]], stdin, stdout)`, with:
    - `.serve()`
    - `.notify(method, params)`, **thread-safe** (it holds a lock around the stdout write)
    - **Secrets:** `params._secrets` is popped before logging and passed to handlers as the keyword `secrets: dict[str,str]`.
  - **Notifications:**
    - `job.progress {job_id, step, progress: 0..1, message}`
    - `obs.recording_ready {path, recorded_at_local: "YYYY-MM-DDTHH:MM:SS"}` (Task 15a)
  - **Methods:**
    - `engine.ping` → `{ok, version}`
    - `engine.selftest` → `{ok, checks}`
  - **CLI:** `python -m jumuah_engine serve`, `python -m jumuah_engine --selftest`, and `python -m jumuah_engine download …` (Task 11b).
  - `pyproject.toml`:
    - `requires-python = "==3.12.*"`;
    - a build system (hatchling);
    - optional extras `mlx`, `cuda12`, `cpu` (empty for now);
    - `[tool.uv] conflicts = [[{extra="mlx"},{extra="cuda12"},{extra="cpu"}]]`;
    - `environments` for darwin-arm64, win-amd64 and linux-x86_64;
    - dependencies `obsws-python`;
    - dev group `pytest`, `ruff`, `websockets`.

- [ ] **Step 1: Write the failing tests:**
  - `test_ping_roundtrip`
  - `test_unknown_method` (-32601)
  - `test_invalid_json` (-32700, then keeps serving)
  - `test_exception_in_handler` (-32000, `data.type == "ValueError"`, no traceback on stdout)
  - `test_notification_shape` (no `id`)
  - `test_secrets_passed_and_never_logged`: a handler receives `secrets == {"obs_password":"x1"}`, and captured stderr doesn't contain "x1".
  - `test_concurrent_notify_lines_not_interleaved` (10 threads × 100 notifies; every line parses)
  - `test_selftest_cli` (subprocess, cwd is a tmp dir containing a space and "é", env without `PYTHONUTF8`): exits 0 with valid JSON
- [ ] **Step 2:** Run `cd engine && uv sync && uv run pytest tests/test_rpc.py -v`. Expected: FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run, plus `uv run ruff check`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): JSON-RPC stdio server, ping, selftest, secrets handling`

---

### Task 3: Job queue with resume

**Depends on:** Task 2.

**Files:**
- Create: `engine/src/jumuah_engine/jobs.py`, `engine/tests/test_jobs.py`

**Interfaces:**
- Produces:
  - `JobStore(db_path)`, with:
    - `.submit(kind, project_id, steps) -> job_id`
    - `.get(job_id) -> JobRecord`
    - `.mark_step_done(job_id, step)`
    - `.set_state(job_id, state)`
    - `.resumable() -> list[JobRecord]` (state `queued`, `running` or `paused`)
  - `JobRecord`: `{job_id, kind, project_id, steps, done_steps, state: queued|running|paused|cancelled|failed|done, error}`
  - `Runner(store, handlers: dict[kind, Callable[[JobRecord, step, progress_cb], None]], notify)`, with `.run(job_id)` (on a worker thread) and `.cancel(job_id)`.
  - **RPC:**
    - `jobs.submit`: persists **and** starts the `Runner`
    - `jobs.status`
    - `jobs.cancel`
    - **`jobs.resume_all`**: runs every `resumable()` job

- [ ] **Step 1: Write the failing tests:**
  - `test_steps_run_in_order_and_persist`
  - `test_resume_skips_done_steps` (step 2 raises `SystemExit`; a new `JobStore` on the same file; only steps 2–3 run)
  - `test_cancel_stops_before_next_step`
  - `test_failed_step_records_error`
  - `test_progress_notifications_emitted`
  - `test_resume_all_runs_resumable_jobs`
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement (sqlite3, WAL, a commit per transition). **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): persistent job queue with resume and cancel`

---

### Task 4: Projects, artifacts, opaque IDs, dedupe

**Depends on:** Task 2.

**Files:**
- Create: `engine/src/jumuah_engine/projects.py`, `engine/tests/test_projects.py`

**Interfaces:**
- Produces:
  - `Library(root, db, probe_duration: Callable[[Path], float])`, with:
    - `.create_from_source(source_path, friday_date) -> Project`. It also registers the original as artifact kind `"source"` (an **external path**, recorded in the artifact table).
    - `.get(project_id)`
    - `.list()`
    - `.find_duplicate(content_key)`
    - `.add_artifact(project_id, kind, rel_path) -> artifact_id`
    - `.resolve(project_id, artifact_id) -> Path`
  - `content_key(path, duration_s) = sha256(first 1 MiB) + ":" + f"{duration_s:.1f}"`.
  - **Folders:** `<root>/<YYYY-MM-DD>/`, then `<YYYY-MM-DD>-2/` and so on for a second recording on the same Friday. `source.json` = `{path, content_key, duration_s, added_at}`.
  - **RPC:**
    - `projects.list`, `projects.get`
    - **`projects.import {path, friday_date}`**: path validated by main
    - **`artifacts.resolve {project_id, artifact_id}`** → `{path}` (main only, for `jmedia://`)

- [ ] **Step 1: Write the failing tests:**
  - `test_create_never_touches_original` (mtime and hash unchanged)
  - `test_source_registered_as_artifact`
  - `test_duplicate_detected_by_content_key`
  - `test_second_recording_same_friday_gets_suffix`
  - `test_add_artifact_rejects_escape` (`../x` → `ValueError`)
  - `test_paths_with_spaces_and_unicode` (root `"Jumuah Editor é"`, source `"2026-12-05 13-01-22 é.mkv"`)
- [ ] **Step 2:** Run. Expected: FAIL. **Step 3:** Implement (uuid4 hex IDs). **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(engine): project library with artifacts, opaque IDs, dedupe`

---

### Task 5: Stdlib-only hardware probe

**Depends on:** Task 2.

**Files:**
- Create: `engine/src/jumuah_engine/hwprobe.py`, `engine/tests/test_hwprobe.py`

**Interfaces:**
- Produces: `probe(sysname=None, machine=None, nvidia_smi=None) -> {"backend": "mlx"|"cuda12"|"cpu", "os": "darwin-arm64"|"win32-x64"|"linux-x64"|"unsupported", "reason": str}`. Run standalone, it prints JSON. **Stdlib only.**
  - darwin arm64 → `mlx`;
  - NVIDIA driver major ≥ 525 → `cuda12`;
  - otherwise `cpu`;
  - darwin x86_64 → `unsupported`.

- [ ] **Step 1: Write the failing tests:**
  - `test_apple_silicon_is_mlx`
  - `test_nvidia_550_is_cuda12`
  - `test_nvidia_470_is_cpu`
  - `test_no_nvidia_is_cpu`
  - `test_intel_mac_unsupported`
  - `test_module_imports_only_stdlib` (AST; every import is in `sys.stdlib_module_names`)
- [ ] **Steps 2–4:** fail → implement (`nvidia-smi --query-gpu=driver_version --format=csv,noheader`) → pass.
- [ ] **Step 5: Commit** `feat(engine): stdlib-only backend probe`

---

### Task 6: Resumable, hash-verified downloader

**Depends on:** Tasks 1 and 2.

**Files:**
- Create: `engine/src/jumuah_engine/downloads.py`, `engine/tests/test_downloads.py`

**Interfaces:**
- Produces:
  - `download(entry, dest_dir, on_progress=None) -> Path`. It writes `<name>.part` and resumes with `Range`. Status handling:
    - **200:** truncate and restart
    - **206:** require `Content-Range` to start at the `.part` size, otherwise truncate and restart
    - **416:** hash the existing `.part`, and rename it if it matches

    It verifies the sha256, renames atomically, and raises `HashMismatch` (deleting `.part`) or `DiskFull` (on `ENOSPC`, or Windows `winerror` 112; keeping `.part`).
  - `select(entries, os, backend)`, `planned_bytes(entries)`.
  - Uses the system certificates (`ssl.create_default_context()`) and `HTTPS_PROXY`.

- [ ] **Step 1: Write the failing tests** against a local Range-capable `http.server` fixture:
  - `test_download_verifies_hash`
  - `test_resume_after_interrupt` (total bytes transferred < 1.6× the size)
  - `test_server_ignores_range_returns_200`
  - `test_416_part_already_complete`
  - `test_hash_mismatch_deletes_part`
  - `test_disk_full_raises_and_keeps_part`
  - `test_select_filters_by_os_and_backend`
  - `test_dest_with_spaces`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(engine): resumable sha256-verified downloads`

---

### Task 7: ffmpeg builds — lock, install, ffprobe, encoder probe

**Depends on:** Task 6, and O5 (remote MacBook) for Step 1.

**Files:**
- Modify: `locks/ffmpeg.lock.json`
- Create: `engine/src/jumuah_engine/ffmpeg_tools.py`, `engine/tests/test_ffmpeg_tools.py`

**Interfaces:**
- Produces:
  - `install(archive: Path, kind: "zip"|"tar.xz"|"none", dest: Path) -> (ffmpeg: Path, ffprobe: Path)`. It extracts, sets chmod +x, and writes `dest/paths.json` = `{"ffmpeg": str, "ffprobe": str}`.
  - `load_paths(ffmpeg_dir) -> (ffmpeg, ffprobe)`
  - `ffprobe_duration(ffprobe, media) -> float`
  - `detect_encoders(ffmpeg) -> dict[str,bool]` for `h264_videotoolbox`, `h264_nvenc`, `h264_qsv`, `libx264`. Each is a real 1 s encode: `-nostdin -hide_banner -loglevel error -f lavfi -i testsrc=size=320x240:rate=25 -t 1 -pix_fmt yuv420p -c:v <enc> -f null -`, with a 20 s timeout.
  - `has_filters(ffmpeg, names) -> dict[str,bool]`
  - **RPC:** `ffmpeg.capabilities` → `{encoders, filters}`.

- [ ] **Step 1:** Choose and pin the builds:
  - **win32-x64:** BtbN `win64-gpl` zip.
  - **linux-x64:** BtbN `linux64-gpl` tar.xz.
  - **darwin-arm64:** BtbN has **no macOS build**. Pick an arm64 static build and verify on the MacBook (remotely) that `-encoders` lists `h264_videotoolbox` and `-filters` lists `arnndn`, `subtitles` and `loudnorm`.

  Record `url`, `sha256`, `size`, `spdx: GPL-3.0-or-later`, `license_source` and `archive`. If no acceptable macOS build exists, stop and report it to the owner.
- [ ] **Step 2: Write the failing tests** (skipped unless `JUMUAH_FFMPEG_DIR` is set):
  - `test_install_extracts_and_writes_paths` (a tiny fake zip with dummy binaries; runs always)
  - `test_libx264_detected`
  - `test_unknown_encoder_false`
  - `test_ffprobe_duration` (a generated 3 s clip in the dir `"a b é"`; `abs(d-3)<0.1`)
  - `test_filters_present`

  **CI asserts only `libx264`.** VideoToolbox, NVENC and QSV are printed for information only; they are verified on the MacBook in Task 20.
- [ ] **Steps 3–5:** fail → implement → pass. `python scripts/check_licenses.py` exits 0.
- [ ] **Step 6: Commit** `feat(engine): pinned ffmpeg builds, install, encoder probe by test encode`

---

### Task 8: Electron shell — hardening and typed IPC framework

**Depends on:** the Task 0 gate.

**Files:**
- Create: `app/package.json`, `vite.config.ts`, `tsconfig.json`, `eslint.config.js`, `playwright.config.ts`
- Create: `src/main/main.ts`, `src/preload/index.ts`, `src/main/ipc/handlers.ts`, `src/renderer/App.tsx`, `src/renderer/screens/Library.tsx`
- Create: `tests/unit/ipc.test.ts`, `tests/e2e/launch.spec.ts`

**Interfaces:**
- Produces:
  - `window.jumuah.invoke(channel, args)` and `window.jumuah.on(event, cb) -> unsubscribe`.
  - `registerChannel<K>(name: K, schema: z.ZodType, handler)`. **Each later task registers its own channels.** This task registers only `app.version`.
  - Unknown channels are rejected with `Error("channel not allowed")`. Arguments are validated by the channel's zod schema.
  - Events forwarded: `job.progress`, `setup.progress`, `obs.status`.

- [ ] **Step 1: Write the failing tests:**
  - `ipc.test.ts`: `unknown channel rejected`; `schema violation rejected`; `registered channel called with parsed args`.
  - `launch.spec.ts`: the title is "Jumuah Editor"; `contextIsolation`, `sandbox` and `!nodeIntegration` hold; `window.open` is denied; external navigation is prevented; the CSP header is present.
- [ ] **Step 2:** Run `cd app && npm i && npx vitest run && npx playwright test`. Expected: FAIL. If Task 0 recorded that Playwright is blocked on this laptop, run e2e in CI only and say so in the commit body.
- [ ] **Steps 3–4:** implement → pass, plus `npx eslint . && npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(app): hardened Electron shell with allow-listed typed IPC`

---

### Task 9: Engine supervisor and RPC client

**Depends on:** Tasks 3 and 8.

**Files:**
- Create: `app/src/main/engine/rpcClient.ts`, `app/src/main/engine/supervisor.ts`
- Create: `app/tests/unit/supervisor.test.ts`, `app/tests/integration/engine-crash.test.ts`

**Interfaces:**
- Produces:
  - `RpcClient(stdin, stdout)`, with `.call<T>(method, params?, secrets?)` (secrets go to `params._secrets`) and `.onNotification(cb)`.
  - `EngineSupervisor({pythonPath, engineSrcDir, cwd})`. It spawns `[pythonPath, "-m", "jumuah_engine", "serve"]` with `PYTHONPATH=engineSrcDir`, `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`, `PYTHONUNBUFFERED=1` and `windowsHide: true`.
    - Methods: `.start()`, `.stop()`, `.client`.
    - Events: `crashed`, `restarted`, `failed`.
    - Backoff: 1 s, 2 s, 5 s; at most 5 restarts per 10 min.
    - **It calls `jobs.resume_all` after every (re)start.**
  - `pythonPath` and `engineSrcDir` come from the caller. Task 11a supplies them from `current.json`.

- [ ] **Step 1: Write the failing tests:**
  - Unit tests (fake engine script):
    - `call resolves on matching id`
    - `rejects on error response`
    - `restarts after crash and calls jobs.resume_all`
    - `failed after 5 crashes in 10 min`
    - `secrets never in env or argv`
  - **Integration (real engine via `uv run`):**
    - `kill mid-job resumes remaining steps`: submit a 3-step test job whose step 2 sleeps 2 s, `process.kill` the engine during step 2, the supervisor restarts it, and steps 2–3 complete. The test job kind `"_test.sleep"` is registered only when `JUMUAH_TEST=1`.
    - `real selftest with cwd and engineSrcDir containing spaces and é`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): engine supervisor with crash restart and job resume`

---

### Task 10: Paths and first-run preflight

**Depends on:** Task 8.

**Files:**
- Create: `app/src/main/paths.ts`, `app/src/main/setup/preflight.ts`, `app/tests/unit/preflight.test.ts`

**Interfaces:**
- Produces:
  - `appPaths(platform, env, home)` → `{appData, engineRoot, pythonDir, uvCache, modelsDir, ffmpegDir, libraryDefault}`.
  - `uvBinary(resourcesPath, platform)` → `<resourcesPath>/bin/uv(.exe)`.
  - `preflight(deps)` → `{ok, problems: {code: "os_too_old"|"disk"|"unreachable", message, detail}[]}`.
    - **Disk:** need ≥ `Math.ceil(2.5 × plannedBytes)`.
    - **Hosts:** `pypi.org`, `files.pythonhosted.org`, `github.com`, `objects.githubusercontent.com`, `huggingface.co`. Checked with **Electron `net.fetch`**, which uses the system proxy, as a HEAD request with a 10 s timeout.
    - **OS minimums:** macOS 14.0; Windows build 19045; glibc 2.28 (via `process.report.getReport().header.glibcVersionRuntime`).

- [ ] **Step 1: Write the failing tests:**
  - `windows paths with spaces`
  - `mac/linux paths`
  - `uvBinary per platform`
  - `disk problem when free < 2.5x`
  - `ok at exactly 2.5x`
  - `os_too_old: macOS 13.6, build 19044, glibc 2.27`
  - `unreachable host named in message`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): per-OS paths and first-run preflight`

---

### Task 11a: Atomic engine provisioning

**Depends on:** Tasks 5, 6, 9, 10 and 13.

**Files:**
- Create: `app/src/main/setup/provision.ts`, `app/tests/unit/provision.test.ts`

**Interfaces:**
- Produces:
  - `current.json` schema: `{version, path, backend, python, previous: {version, path, backend, python} | null}`, written via **temp file + `fs.rename`**.
  - `provision(version, deps): Promise<{backend, enginePath}>`. The steps, each reported via `setup.progress`, with **`blockReason()` re-checked before every step** (deferred → state `deferred`, resumed later):
    1. `preflight`
    2. `uv python install 3.12 --no-bin --python-preference only-managed --native-tls`
    3. `<python> <resources>/engine/src/jumuah_engine/hwprobe.py`
    4. `uv export --frozen --no-emit-project --extra <backend> --project <resources>/engine -o <engine-dir>/requirements.txt`, then `uv pip install --target <engineRoot>/engine-<version>/deps --python <python> --require-hashes -r <engine-dir>/requirements.txt --native-tls` (**no venv**; see Global Constraints)
    5. `<python> -m jumuah_engine download --lock ffmpeg.lock.json …`, then `install` (Task 7)
    6. *(macOS)* `resignTree` (Task 11b)
    7. `<python> -m jumuah_engine --selftest`
    8. flip `current.json`
  - **uv environment:** `UV_PYTHON_INSTALL_DIR=pythonDir`, `UV_CACHE_DIR=uvCache`.
  - **When running the engine:** `PYTHONPATH=<resources>/engine/src<pathsep><engineRoot>/engine-<version>/deps`. `current.json.python` is the managed `python.exe`.
  - `<resources>` = `process.resourcesPath`, or `app/../` in dev mode.
  - **No Python mirror in Stage 0** (uv default sources). The own-release mirror is deferred to Stage 1 (spec §9.2) and recorded as a follow-up.
  - Spawns get low priority: `taskpolicy -b` on macOS, `BELOW_NORMAL` on Windows, `nice 10` on Linux.
  - **Retry:** a stale `engine-<version>/` without a passing selftest is removed before re-syncing. The uv cache and the downloads (`.part`) are kept.
  - `rollback(engineRoot)`: flips to `previous`. Only `current` and `previous` engine dirs are kept.
  - **Errors** run through `isPolicyBlock` (Task 12) → `{state: "needs_it", paths}`.

- [ ] **Step 1: Write the failing tests** (a fake runner records commands; fake fs):
  - `steps in order with exact flags and env`
  - `probe backend used in --extra`
  - `selftest failure keeps previous current.json`
  - `current.json written via temp+rename`
  - `stale engine dir from failed run removed on retry`
  - `retry reuses finished downloads`
  - `rollback restores previous`
  - `stream starting mid-provision defers at next step`
  - `paths with spaces passed as single argv elements`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): atomic uv engine provisioning with rollback and guard`

---

### Task 11b: macOS re-signing, the download CLI, the Setup screen

**Depends on:** Tasks 6, 7 and 11a.

**Files:**
- Create: `app/src/main/setup/macos.ts`, `app/tests/unit/macos.test.ts`, `app/src/renderer/screens/Setup.tsx`
- Modify: `engine/src/jumuah_engine/__main__.py` (the `download` subcommand), `engine/tests/test_cli_download.py`

**Interfaces:**
- Produces:
  - `isMachO(buf): boolean` (magics `feedfacf`, `cffaedfe`, `cafebabe`, `bebafeca`).
  - `resignTree(dir): Promise<{checked, resigned, failed: string[]}>`:
    1. **first** `xattr -dr com.apple.quarantine <dir>`;
    2. then `codesign --verify` on each Mach-O file (4 parallel workers);
    3. re-sign **only the failures** with `codesign --force -s - <file>`;
    4. never throw on one failure; return a summary. Any `failed` entry fails the selftest step.
  - **The engine CLI** `download --lock <file> --os <os> --backend <b> --dest <dir>` prints the JSON `{installed: [...]}`, and `--install-ffmpeg` calls `ffmpeg_tools.install`.
  - **`Setup.tsx`:** per-step progress, plain-English problems, a **Retry** button, and a "Deferred: OBS is live / Friday window" notice.
  - **IPC (registered here):** `setup.status`, `setup.start`, `setup.retry`.

- [ ] **Step 1: Write the failing tests:**
  - `isMachO true/false`
  - `resignTree strips quarantine first, re-signs only failures, reports failures without throwing` (fake exec)
  - `test_cli_download_installs_from_fake_lock` (pytest, against a local server)
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat: macOS re-sign summary, engine download CLI, setup screen`

---

### Task 12: Policy-block detection and the "Ask IT" screen

**Depends on:** Tasks 0 and 11a.

**Files:**
- Create: `app/src/main/setup/policyBlock.ts`, `app/src/renderer/screens/AskIT.tsx`, `app/tests/unit/policyBlock.test.ts`

**Interfaces:**
- Produces:
  - `isPolicyBlock(input: {spawnError?: NodeJS.ErrnoException; exitCode?: number; stderr?: string}, platform): boolean`. It is true on win32 for:
    - `EACCES`/`EPERM`, plus the code and errno recorded in Task 0;
    - **or** stderr matching `/os error 5|Access is denied|blocked by your administrator|niet toegestaan door uw IT-beheerder/i`;
    - plus any uv text recorded in Task 0.

    It is always false on other platforms.
  - `askItPaths(paths)`: the install dir, `appData`, `pythonDir`, `ffmpegDir`.
  - **`AskIT.tsx`:** the exact paths, a **Copy for IT** button, and **Retry**.

- [ ] **Step 1: Write the failing tests:**
  - `EACCES win32 → true`
  - `Task-0 code → true`
  - `uv stderr "os error 5" → true`
  - `Dutch ASR message → true`
  - `ENOENT → false`
  - `darwin EACCES → false`
  - `askItPaths keeps spaces`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): detect IT policy blocks (spawn and uv stderr) and Ask-IT screen`

---

### Task 13: Schedule guard

**Depends on:** Task 8. It defines its own `ObsStatus` type, which Task 15b matches.

**Files:**
- Create: `app/src/main/guard/schedule.ts`, `app/tests/unit/schedule.test.ts`

**Interfaces:**
- Produces:
  - `type ObsStatus = {configured: boolean; connected: boolean; streaming: boolean; recording: boolean}`
  - `blockReason(now: Date, obs: ObsStatus): null | "obs_active" | "obs_unknown" | "friday_window"`. In order:
    1. connected and (streaming or recording) → `obs_active`;
    2. configured and not connected → `obs_unknown`;
    3. Friday 11:00–16:00 **Europe/Amsterdam** (via `Intl.DateTimeFormat` with `timeZone`) → `friday_window`;
    4. otherwise `null`.

- [ ] **Step 1: Write the failing tests:**
  - `blocks when streaming`
  - `blocks when recording`
  - `configured but unreachable → obs_unknown`
  - `not configured, Tuesday → null`
  - `2026-12-04T11:00:00Z (Fri 12:00 CET) → friday_window`
  - `Friday 16:00 local → null`
  - `2027-03-26T10:30:00Z (11:30 CET) blocked`
  - `2027-04-02T09:30:00Z (11:30 CEST) blocked`
  - `2027-04-02T08:59:00Z (10:59 CEST) → null`
  - `Thursday → null`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): schedule guard for OBS activity, unknown OBS state, Friday window`

---

### Task 14: The `jmedia://` protocol

**Depends on:** Tasks 4 and 9.

**Files:**
- Create: `app/src/main/media/protocol.ts`, `app/src/main/settings.ts`, `app/tests/unit/protocol.test.ts`

**Interfaces:**
- Produces:
  - `settings.ts`: a persisted JSON settings file at `<appData>/settings.json` with `{libraryRoot, obsFolders: string[], obsConfigured: boolean}`, plus `getSettings()` and `updateSettings(patch)`.
  - `registerMediaProtocol(resolve: (p, a) => Promise<string|null>, roots: () => string[])`. Production `resolve` calls `artifacts.resolve`; `roots` = `[libraryRoot, ...obsFolders]`.
  - Serving:
    - `realpath`, then the file must be under a root;
    - **the 206 range response is built manually** (`Content-Range`, `Accept-Ranges`);
    - 403 outside the roots, 404 for an unknown ID.
  - Registered with `privileges: {stream: true, supportFetchAPI: true}`.
  - **IPC:** `media.url {projectId, artifactId}` → `"jmedia://…"`.

- [ ] **Step 1: Write the failing tests:**
  - `serves file "OBS Opnames/2026-12-05 13-01-22 é.mkv" inside root`
  - `range → 206 with exact bytes`
  - `symlink/junction escaping root → 403`
  - `unknown id → 404`
  - `URL with ../, %2e%2e or UNC rejected`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): jmedia protocol with opaque IDs, manual ranges, root allow-list`

---

### Task 15a: OBS integration (engine)

**Depends on:** Tasks 2, 4 and 7.

**Files:**
- Create: `engine/src/jumuah_engine/obs.py`, `engine/tests/test_obs.py`, `engine/tests/fake_obs_server.py`

**Interfaces:**
- Produces:
  - `ObsClient(host="localhost", port=4455)`, with:
    - `.connect(password)`: `ValueError` if empty;
    - `.status() -> {connected, streaming, recording}`;
    - `.check_settings() -> {auto_record_when_streaming: bool|None, record_folder: str|None}`. `None` means it can't be read via v5; that is a spike finding, not an error.
  - It subscribes to the obsws-python `on_record_state_changed` event. When `output_state == "OBS_WEBSOCKET_OUTPUT_STOPPED"`, it validates `output_path` and emits the **`obs.recording_ready`** notification. It does **not** create projects; main does (Task 15b).
  - `validate_recording(path, ffprobe) -> bool`: duration > 0, and two probes 5 s apart give the same size and duration.
  - `scan_unprocessed(folder, known_keys: set[str]) -> list[Path]`.
  - **RPC:**
    - `obs.connect` (password in `_secrets.obs_password`)
    - `obs.status`
    - `obs.check_settings`
    - `obs.scan {folder_index}`: the folder comes from main's settings by index; no raw path.

- [ ] **Step 1: Write the failing tests** against `fake_obs_server.py`, which implements the **v5 Hello/Identify SHA-256 auth**, `GetStreamStatus`/`GetRecordStatus` and a `RecordStateChanged` event:
  - `test_empty_password_refused`
  - `test_wrong_password_fails_cleanly`
  - `test_status_reflects_stream_and_record`
  - `test_record_stopped_emits_recording_ready_with_spaced_path`
  - `test_validate_rejects_growing_file`
  - `test_scan_skips_known`
  - `test_password_not_logged`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(engine): OBS websocket status, recording-ready event, validation`

---

### Task 15b: OBS wiring in main (keychain, polling, import)

**Depends on:** Tasks 13, 14 and 15a.

**Files:**
- Create: `app/src/main/secrets.ts`, `app/src/main/obs/watch.ts`, `app/src/renderer/screens/ObsSettings.tsx`, `app/tests/unit/obsWatch.test.ts`

**Interfaces:**
- Produces:
  - `secrets.ts`: `setSecret(name, value)` / `getSecret(name)`, using Electron `safeStorage` encryption with the ciphertext stored in `<appData>/secrets.bin`.
    - On Linux, if `safeStorage.isEncryptionAvailable()` is false, refuse to store the secret and show a message. Never store plaintext.
  - **`ObsWatch`:**
    - connects on start if configured;
    - **polls `obs.status` every 10 s** and emits the IPC event `obs.status`;
    - feeds `blockReason`;
    - on `obs.recording_ready`:
      1. validate that `path` is under `obsFolders` (adding `record_folder` from `check_settings` if it is empty);
      2. derive `friday_date` from `recorded_at_local`;
      3. call `projects.import`.
  - **IPC:**
    - `obs.connect {password}`: stores the secret, sets `obsConfigured=true`, and returns status plus the settings check
    - `obs.status`
    - `dialog.pickRecording`
    - `projects.import {path, fridayDate}`: path validated against roots or a user-picked file
    - `projects.list`
  - **`ObsSettings.tsx`:** host, port, password, a **Test connection** button, and warnings when auto-record is off or unknown.

- [ ] **Step 1: Write the failing tests:**
  - `password stored encrypted, never in settings.json`
  - `poll emits status every 10 s (fake timers)`
  - `recording_ready outside obsFolders rejected`
  - `recording_ready inside → projects.import with friday_date from local time`
  - `app start while OBS recording → blockReason obs_active on first poll`
  - `OBS configured but refused → obs_unknown`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat(app): OBS settings, keychain secret, 10 s polling, recording import`

---

### Task 16: Labels, the labelling view, the evaluator

**Depends on:** Tasks 4 and 14. `eval/score.py` depends on nothing and can be built early.

**Files:**
- Create: `engine/src/jumuah_engine/labels.py`, `engine/tests/test_labels.py`, `eval/score.py`, `eval/tests/test_score.py`, `app/src/renderer/screens/Label.tsx`, `app/tests/unit/label.test.tsx`

**Interfaces:**
- Produces:
  - **The label holds events, not cuts** (spec §10):

    `{friday, project_id, source: "youtube:<id>"|"obs:<content_key>", mode: "blind"|"prefilled", split: "heldout"|"dev", variant: "standard"|"guest_single_language"|"dutch_first"|"no_jalsa"|"late_start", events: {open_first_word: s|null, seated: s|null, stand_start: s|null, dua_last_word: s|null}, labeller, labelled_at}`

    Times are seconds from the source start.
  - **Validation:**
    - for `standard`, all four events are present and ordered;
    - for `guest_single_language`, `seated` and `stand_start` may be null;
    - for `late_start`, `open_first_word` may be null;
    - heldout ⇒ blind.
  - **Storage:** `<appData>/labels/<friday>.json`, plus `labels.export` to `eval/labels/` (repo) on request.
  - `assign_splits(fridays, heldout_n=20)`: the **most recent 20** are heldout (the owner labels about 60).
  - **RPC:** `labels.get {project_id}` (returns `proposal: null` for heldout), `labels.save`, `labels.list`, `labels.export`.
  - **IPC:** `labels.get`, `labels.save`, `labels.list`.
  - `score.truth_cuts(events) -> cuts`: p1_start = open_first_word − 1.0; p1_end = seated; p2_start = stand_start; p2_end = dua_last_word + 1.0. Null events give null cuts.
  - `score.TOLERANCES = {"p1_start": (-1.5, 0.2), "p1_end": (-1.0, 2.0), "p2_start": (-2.0, 0.5), "p2_end": (-0.5, 2.0)}`. **error = proposal − truth.**
  - `score.friday_ok(proposal, truth) -> dict[str,bool]`: per cut plus `"all"`; a null truth cut must be null in the proposal.
  - `score.wilson(k, n, z=1.96) -> (lo, hi)`, clamped to [0, 1].
  - `score.report(results) -> {per_cut_accuracy, friday_rate, wilson, median_abs_error, p95_abs_error}`.
  - **`Label.tsx`:**
    - the source video via `jmedia://` (the `source` artifact);
    - four **Mark** buttons named after the events;
    - nudges of ±0.1, ±0.5 and ±1 s;
    - a variant dropdown;
    - **in heldout mode no proposal is requested or rendered**.

- [ ] **Step 1: Write the failing tests:**
  - `test_standard_requires_four_ordered_events`
  - `test_single_language_allows_null_middle_events`
  - `test_heldout_must_be_blind`
  - `test_latest_20_heldout`
  - `test_truth_cuts_offsets`
  - `test_friday_ok_boundaries` (p1_start error −1.5 → ok, −1.51 → no, +0.2 → ok, +0.21 → no)
  - `test_wilson_19_of_20` (`approx((0.7639, 0.9911), abs=1e-3)`)
  - `test_wilson_10_of_10` (`lo ≈ 0.7225`, `hi == approx(1.0)`)
  - `test_report_median_p95`
  - the Vitest test `heldout label view never requests proposal`
- [ ] **Steps 2–4:** fail → implement → pass.
- [ ] **Step 5: Commit** `feat: event-based labels, blind labelling view, accuracy evaluator`

---

### Task 17a: Packaging and CI tier 1

**Depends on:** Tasks 8–16, and O2.

**Files:**
- Create: `app/electron-builder.yml`, `app/build/afterPack.cjs`, `app/build/linux/jumuah-editor.apparmor`, `app/build/linux/postinst.sh`, `.github/workflows/ci.yml`

**Interfaces:**
- Produces:
  - **`electron-builder.yml`:**
    - `appId: nl.alhimmah.jumuaheditor`, `productName: Jumuah Editor`.
    - `extraResources`: `engine/` (src, pyproject, uv.lock), `locks/`, and `bin/uv(.exe)` fetched by `scripts/fetch_uv.mjs` with the pinned version and SHA-256. **Not in asar.**
    - **mac:** `dmg`, arm64, `identity: "-"`, `hardenedRuntime: false`, `gatekeeperAssess: false`. `afterPack.cjs` re-signs inside-out (nested binaries and helpers first, then the app) with `codesign --force -s - --timestamp=none`.
    - **win:** `nsis`, `oneClick: false`, `perMachine: false`, default dir `%LOCALAPPDATA%\Programs\Jumuah Editor`.
    - **linux:** `AppImage` + `deb`. The deb `afterInstall` runs `postinst.sh`, which installs `/etc/apparmor.d/jumuah-editor` (`abi <abi/4.0>, profile jumuah-editor /opt/Jumuah*/jumuah-editor flags=(unconfined) { userns, }`) and loads it with `command -v apparmor_parser >/dev/null && apparmor_parser -r … || true`.
    - The AppImage needs the userns sysctl on Ubuntu 24.04. This is documented in the README; the app never runs with `--no-sandbox`.
  - **`ci.yml`** runs on push/PR with the matrix `windows-latest`, `macos-latest`, **`ubuntu-24.04`**:
    - `uv sync` (engine); `uv run ruff check`; `uv run pytest` (engine, scripts, eval);
    - `npx eslint . && npx tsc --noEmit && npx vitest run`;
    - `python scripts/check_licenses.py`;
    - **dependency licence scans:** `uv run --with pip-licenses pip-licenses --fail-on "GNU Affero General Public License v3 (AGPLv3);GNU General Public License v3 (GPLv3)"` and `npx license-checker --production --failOn "AGPL-3.0;GPL-3.0;GPL-2.0"`;
    - **Linux only:** `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`; `sudo apt-get install -y xvfb libgtk-3-0 libnss3 libasound2t64`; `xvfb-run -a npx playwright test`;
    - `npx electron-builder --dir`;
    - **macOS:** `codesign --verify --deep --strict --verbose=2 "<app>"`; `spctl --assess -vv "<app>"` (expected *rejected*, logged and not failing);
    - **Linux:** launch the unpacked app's binary under `xvfb-run -a` for 10 s, expecting no crash.

- [ ] **Step 1:** Write the config, scripts and workflow. **Step 2:** Push a branch. Expected: green on all three OSes; fix anything red. **Step 3: Commit** `ci: tier 1 checks and packaging for dmg/nsis/AppImage/deb`

---

### Task 17b: CI tier 2 (nightly)

**Depends on:** Task 17a.

**Files:**
- Create: `scripts/fake_mirror.py`, `.github/workflows/nightly.yml`

**Interfaces:**
- Produces:
  - `fake_mirror.py`: serves a local `locks/` override with tiny fake models and the real pinned ffmpeg for the runner's OS, with Range support.
  - **`nightly.yml`** (scheduled plus manual):
    - on all three OSes, run the **packaged app's** `provision()` against the fake mirror until `current.json` exists and the selftest is ok;
    - run Task 7's tests with `JUMUAH_FFMPEG_DIR` set (asserting only `libx264`);
    - **on macOS:** "the ad-hoc signature stays valid and quarantine is stripped": set `com.apple.quarantine` on the copied app and engine tree with `xattr -w`, run the inner binary `Contents/MacOS/Jumuah Editor` headless to first-run completion, then require `codesign --verify` to pass on the engine dir and `xattr -l` to show no quarantine. **Real Gatekeeper behaviour (Safari download, Open Anyway) is checked only in Task 20.**
  - The real `mlx`/`cuda12` wheels arrive in Stage 1, when the extras are filled. This is noted in the workflow header.

- [ ] **Step 1:** Write the files. **Step 2:** `gh workflow run nightly.yml`. Expected: green, and the logs show `current.json` plus `codesign: valid on disk`. **Step 3: Commit** `ci: nightly provisioning and macOS re-sign checks`

---

### Task 18: Test media inventory (runs in parallel from Task 16 onward)

**Depends on:** Tasks 7 and 15b (import), and O6.

**Files:**
- Create: `scripts/fetch_test_media.py`, `docs/stage0/test-media.md`

- [ ] **Step 1:** Implement `fetch_test_media.py --channel-url https://www.youtube.com/@alhimmah --limit 70 --out test-media/`. It runs `uv run --with yt-dlp` (as a Python package) and filters titles containing "Vrijdagpreek". It writes `inventory.json` with duration, fps and VFR via ffprobe. VFR = `r_frame_rate != avg_frame_rate`, or packet-duration variance in a 60 s sample.
- [ ] **Step 2:** Run it. Expected: ≥ 60 files. If bot checks block it, use `--cookies-from-browser chrome` **with the owner's consent**.
- [ ] **Step 3:** Import each file through the app (`projects.import`), and spot-check 5 of them in the Label view to see whether the YouTube copies are **full, unedited streams**. If they aren't, **stop and tell the owner**; the test set then comes from OBS originals collected weekly.
- [ ] **Step 4:** Record the guest-imam Fridays and the OBS originals from O6. The owner starts labelling (the held-out 20 are blind) as soon as the import works. **Step 5: Commit** `docs(stage0): test media inventory` (no media).

---

### Task 19a: YouTube spike — owner setup (Day 1)

This task is O3. Record the project ID, the consent-screen status ("In production", unverified), and the **date the audit form was submitted** in `docs/stage0/youtube-spike.md`. Commit that file.

### Task 19b: YouTube spike — run

**Depends on:** Task 19a.

**Files:**
- Create: `scripts/youtube_spike.py`
- Modify: `docs/stage0/youtube-spike.md`

- [ ] **Step 1:** Implement `youtube_spike.py`. It uses `google-auth-oauthlib` InstalledAppFlow (loopback + PKCE), and stores tokens in the OS keychain via `keyring` (never in files). It:
  - uploads a generated 5 s clip as `unlisted`;
  - reads back `status.privacyStatus` and `uploadStatus`;
  - sets a thumbnail;
  - inserts a 1-cue `nl` caption;
  - adds the clip to the playlist "Jumuah Editor test";
  - prints every response status and the granted scopes.
- [ ] **Step 2:** The owner runs it. **This is outward-facing, so get explicit OK.** Record:
  - whether the upload landed **private**;
  - the scopes needed;
  - the quota units used (Cloud console).

  Delete the test video afterwards, with the owner's OK. **Note the token date (day 0).**
- [ ] **Step 3:** On day 8 or later, run the token refresh only, and record whether it succeeded.
- [ ] **Step 4: Commit** `docs(stage0): YouTube API spike results`

---

### Task 20: MacBook real-Friday check and the Stage 0 exit

**Depends on:** Tasks 17a, 15b, and O5.

**Files:**
- Create: `docs/stage0/macbook-friday.md`, `docs/stage0/exit-report.md`

- [ ] **Step 1 (remote):** Download the dmg from the GitHub Release **in Safari** (so it is quarantined), do *Open Anyway*, and run first-run setup. Expected:
  - `current.json` exists;
  - the selftest is ok;
  - `ffmpeg.capabilities` reports **`h264_videotoolbox: true`**.

  Record the timings and disk use.
- [ ] **Step 2:** Configure OBS in `ObsSettings`. Expected: connected; record what `check_settings` reports for auto-record (true, false or unknown).
- [ ] **Step 3 (a real Friday):** Expected:
  - the IPC status shows streaming and recording; `blockReason = obs_active`;
  - **no setup or update activity; app CPU < 5%** (Activity Monitor / `ps`).
- [ ] **Step 4:** After the stream, `obs.recording_ready` fires, the path is validated, and the project appears in the Library. No analysis runs.
- [ ] **Step 5:** Install the Windows `.exe` on the owner's laptop **after O1**, and the AppImage/deb in an Ubuntu 24.04 VM. Expected: `current.json` exists on both. If Windows is blocked, the Ask-IT screen shows the four paths.
- [ ] **Step 6:** Write `exit-report.md` against spec §12, with a checkbox for each:
  - installers launch on 3 OSes;
  - the macOS first run passes after a Safari download;
  - the YouTube spike is complete, including the day-8 token result;
  - **≥ 30 Fridays labelled with ≥ 15 blind held out** (the exit minimum; the target is 60 with 20 held out);
  - `colleague-grant.md` records the grant **or** the rewrite decision.

  **Commit** `docs(stage0): exit report`.

---

## Stage 1 inputs (the handoff)

The Stage 1 plan (`docs/superpowers/plans/<date>-stage-1-mvp.md`) is written from spec §9.4–§9.11, §9.17 and §10, plus these Stage 0 outputs:

| File | Decision it feeds |
|---|---|
| `docs/stage0/tooling-check.md` | Whether Electron e2e can run locally; the ASR codes for `isPolicyBlock` |
| `docs/stage0/youtube-spike.md` | Private-lock handling; scopes; quota budget; token lifetime → whether re-login UX is needed |
| `docs/stage0/test-media.md` + labels | VFR prevalence (§9.10); the size of the dev and held-out sets; whether YouTube copies are usable |
| `docs/stage0/macbook-friday.md` | Real timings and disk; VideoToolbox availability; OBS auto-record readability |
| `docs/stage0/colleague-grant.md` | Reuse or rewrite of the YouTube, OAuth and normalizer code |

**Deferred to Stage 1, by plan review:**
- the own-release Python mirror;
- `uv cache prune`;
- the custom macOS updater plus minisign (spec §9.2 steps 9–10);
- filling the `mlx`/`cuda12`/`cpu` extras.

Run the owner's at-least-3-reviewers rule on the Stage 1 plan before execution.
