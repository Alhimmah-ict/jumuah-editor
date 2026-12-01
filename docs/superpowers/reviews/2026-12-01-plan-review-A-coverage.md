## Top 3 problems

1. **The labelling exit criterion (>= 30 Fridays, >= 15 blind) cannot be reached with the plan as written.**
   - There is no ingest path from `test-media/` into the Library.
   - There are no label RPCs.
   - The label schema cannot hold single-language Fridays.
   - It is unclear whether a label is an event time or a cut time.
2. **The OBS flow that Task 20 Steps 2-4 test is never wired.**
   - Nothing connects the pieces: no IPC channel for `obs.connect`, no keychain storage, no engine-to-main event for "recording ready", and no ffprobe path or `friday_date` for `create_from_source`.
3. **First-run provisioning has unowned steps.**
   - Nothing extracts the ffmpeg archives or finds the binary.
   - Nothing builds the python-build-standalone mirror.
   - Nothing says how main finds the bundled uv.
   - The `current.json` schema is undefined.
   - Tasks 9 and 13 consume things that later tasks produce.

## Findings

1. [Critical] Tasks 8, 16, 18 — Labelling has no ingest path and no RPC.
   - `labels.get/save` exist as IPC channels, but Task 16 defines no engine RPC methods `labels.*`.
   - No IPC channel such as `projects.import` calls `projects.create_from_source` for the files fetched in Task 18. `dialog.pickRecording` returns a path with nowhere to send it.
   - `labels.source` is `youtube:<id>`, but `create_from_source` takes a path.
   - `proxy.mp4` is a Stage 1 artifact, so the view only has the source, and the plan never registers the source as an artifact for `jmedia://`.
   - Consequence: the owner cannot label the 60 Fridays.
   - Fix: add to Task 8 the channels `projects.import(path, fridayDate)` and `labels.list`. Add to Task 16 the engine RPCs `labels.get/save/list`, and name where labels are stored (app-data, with an export to `eval/labels/`). In Task 4, make `create_from_source` register the source as artifact kind `source`.

2. [Critical] Task 16 — The label semantics conflict with spec §10, and the schema excludes the spec's own topologies.
   - Spec §10 labels four events (first opening word, fully seated, start of standing, last du'a word) and scores cuts against tolerance windows. The plan stores `p1_start` etc. with "Mark here" buttons and never says whether they are events or the ideal cut. The sign convention for `friday_ok` (proposal minus truth?) is only implied by one test.
   - `p1_start < p1_end <= p2_start < p2_end` needs four cuts, so `guest_single_language` and part-less Fridays cannot be saved.
   - Consequence: Stage 1 scores against the wrong reference, or those Fridays are unlabellable.
   - Fix: store events (`open_first_word`, `seated`, `stand_start`, `dua_last_word`) and derive the cuts. Define `error = proposal - truth`. Allow `p2_*` or `p1_*` to be null when `variant` is single-language, and test that.

3. [Critical] Tasks 8, 15, 20 — The OBS flow is unwired.
   - Missing:
     - an IPC channel or UI for `obs.connect`;
     - a keychain store (spec §9.3 and §9.15 require it; Task 9 only passes `_secrets`);
     - a notification such as `obs.recording_ready` to carry `on_record_stopped(cb)` from Python to main;
     - an ffprobe path passed to the engine;
     - a source for `friday_date`.
   - Task 15 also has the engine call `Library.create_from_source` directly. Task 4 says only main calls it, so the two tasks disagree.
   - Task 13 polls only at setup time, and nothing polls OBS every 10 s (§9.3).
   - Consequence: Task 20 Steps 2-4 (connect, `obs_active`, "project appears") have nothing to run on.
   - Fix: add a Task 15b, or extend Task 8, with `obs.connect` (secret from `safeStorage` or keytar), the `obs.recording_ready` notification (main validates the path, then creates the project), a 10 s `obs.status` poll in main, and `friday_date` taken from the recording's local date. Fix the Task 4 docstring to say "main or the OBS watcher".

4. [Important] Tasks 6, 7, 11 — Archives are downloaded but never extracted.
   - `download()` returns an archive (zip, tar.xz, or zip for macOS).
   - Nothing extracts it, marks it executable, or sets `JUMUAH_FFMPEG`/`JUMUAH_FFPROBE`.
   - Task 15's `validate_recording` and Task 7's `detect_encoders` then have no binary path.
   - Fix: add `ffmpeg_probe.install(archive, dest) -> (ffmpeg, ffprobe)` to Task 7 with a test. Provision step 5 calls it, and the engine reads the paths from `ffmpegDir/paths.json`.

5. [Important] Tasks 9, 11, 13, 17 — Missing artifacts and forward references.
   - Task 9 consumes `current.json` from Task 11, and Task 13 consumes `obs.status` from Task 15. Both are produced later.
   - `current.json` has no schema (`{version, path, previous}` is only implied).
   - `UV_PYTHON_INSTALL_MIRROR`: the spec says python-build-standalone is mirrored on our own Release assets. No task creates that mirror or the `kind: "python-mirror"` lock entries. The nightly uses a "fake mirror" that is never built.
   - Task 11 never says how main locates the bundled uv at `bin/uv` (Task 17 produces it).
   - Task 8 needs the engine (`engine.ping`, `projects.list`) before Task 9 exists.
   - Fix: add a `current.json` schema line to Task 11 and a "uv path from `process.resourcesPath`" dependency. Add the mirror upload as a Task 17 step. Either move Task 9 after 11 and Task 13 after 15, or mark the dependencies as stubbed.

6. [Important] Task 14 — The resolver and `roots()` have no source.
   - Task 4 produces `projects.get` and `list`, but `Library.artifact_path` has no RPC. The resolver needs `artifacts.resolve(projectId, artifactId)`.
   - `roots()` "includes registered OBS recording folders", but no task registers them. Task 15's `check_settings` returns `record_folder`, and nobody stores it.
   - Fix: add the RPC `artifacts.resolve` to Task 4. Add a persisted `obs_folders` setting that is written by `obs.check_settings` and read by `roots()`.

7. [Important] Tasks 1, 17 — The CI gates are narrower than spec §11.
   - `check_licenses.py` checks only the lock files and the register. Spec §11 requires scanning installed dependencies (pip-licenses, license-checker) for AGPL and for GPL inside `app/` and `engine/`.
   - Tier 1 omits lint and type-check. It says `ubuntu-latest`, but the spec requires ubuntu-24.04 for the AppArmor and userns case.
   - Fix: add `pip-licenses --fail-on` and `license-checker --failOn` steps to `ci.yml`. Add `eslint`, `tsc --noEmit` and `ruff`. Pin the Linux matrix entry to `ubuntu-24.04`.

8. [Important] Task 19 — The spike misses spec §9.12/§17 items.
   - There is no step to set the consent screen to "In production" before the 8-day refresh test. Question 2 depends on it.
   - There is no step to submit the audit form early, only a question about its "status".
   - The 8-day wait gates the whole task, but the plan sets no calendar start.
   - Fix: add the owner actions "set consent screen to In production (unverified)" and "submit the audit form" to Step 2. Make Task 19 an early parallel start (schedule it first, with Task 0).

9. [Important] Tasks 1, 20 — The colleague's MIT grant has no task.
   - Spec §12 Stage 0 scope and §13 require "a written MIT grant or a decision to rewrite" before Stage 0 ends. The plan only lists it in the Task 20 Step 6 checklist.
   - Consequence: it is discovered on the last day.
   - Fix: add an owner-action step in Task 1 ("ask the colleague for a LICENSE PR or signed note; record the answer in `docs/stage0/colleague-grant.md`"). Task 20 checks that file.

10. [Important] Task 12 — The policy-block detector misses the most likely failure.
   - `isPolicyBlock(err)` only sees a Node `spawn` error. When ASR blocks the managed `python.exe` or an engine `.pyd` that `uv` launches, `uv` exits non-zero with text such as "Access is denied (os error 5)".
   - Task 0 records only the Node spawn error for a blocked binary.
   - Fix: also record a blocked `uv python install` or `uv sync`, and let `isPolicyBlock` match the uv exit code plus stderr patterns. Add a test with a fake uv runner that prints `os error 5`.

11. [Minor] Tasks 2, 3, 9 — Contracts without an owner.
   - Task 9 says "the engine strips `_secrets` before logging", but Task 2's rpc has no behaviour or test for it. It is also not stated how `_secrets` reaches handlers.
   - `jobs.resume_all` is added in Task 9 but Task 9's Files list names no engine file. Nothing says who calls `Runner.run` after `jobs.submit`.
   - Task 2 does not add a `download` CLI subcommand or a build-system to `pyproject.toml` (needed to import `jumuah_engine` from the venv). Task 11 adds the CLI "here" without a file entry.
   - Fix: add `rpc.Server` support for `_secrets` (popped before logging) plus a test to Task 2. Add the engine files to Tasks 9 and 11.

12. [Minor] Misc.
   - Task 16: `test_wilson_10_of_10` asserts `hi == 1.0`. Floating-point may give 0.9999999999999999 or 1.0000000000000002, so clamp with `min(1.0, hi)` or use approx. The numeric values are correct by my calculation: 19/20 gives (0.7639, 0.9911) and 10/10 gives lo 0.7225.
   - Task 13: the DST dates are right (EU DST began Sun 2027-03-28). The tests do not straddle the switch itself, but they cover both offsets and the Friday dates are correct.
   - Task 4: a second recording on the same Friday collides with the folder `<root>/<YYYY-MM-DD>/`.
   - Task 10: Node `fetch` ignores `HTTPS_PROXY`, so preflight may report "unreachable" where uv works. A HEAD to `github.com` does not prove the Releases CDN is reachable.
   - Review Focus item 1 lists Task 13 but omits Tasks 4, 6, 7, 11 and 15.
   - Spec §9.2's `taskpolicy -c background` priority is not in any task.

## What is strong

- The Stage 0 scope maps closely to the spec's scope row: tooling gate, atomic engine, ASR path, guard, `jmedia`, spikes and CI. The numbers I checked are correct.
  - Wilson values: 19/20 gives (0.7639, 0.9911). 10/10 gives a lower bound of 0.7225.
  - Friday dates: 2026-12-04, 2027-03-26 and 2027-04-02 are all Fridays.
  - UTC offsets: +1 in March and +2 in April.
  - Tolerances: they match spec §10.
- The Global Constraints and the Review Focus list fix the cross-cutting rules in one place (IDs not paths, secrets over stdin, no AGPL/GPL, Amsterdam time).
- Tests are concrete and failure-oriented: spaces and non-ASCII paths, crash between sync and pointer flip, resume bound, symlink and junction escapes, blind-mode assertion.
