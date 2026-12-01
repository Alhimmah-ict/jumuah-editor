# Jumuah Editor — Design (v2)

**Dates:** v1 2026-11-24 · v2 2026-11-27, after review
**Status:** Reviewed: a builder check plus four critical reviews (reports in `docs/superpowers/reviews/`). The owner answered §18 on 2026-12-01. **Approved by the owner on 2026-12-01.**
**Owner:** Al-Himmah ICT
**Successor to:** KhutbahEditor (github.com/Frequence-xx/KhutbahEditor). Its README says MIT, but the repo has no LICENSE file. Never released, never used in practice.

---

## 0. What changed in v2 (review outcomes)

| Area | Change | Source |
|---|---|---|
| Plan | Re-cut so a **usable end-to-end version ships first**: OBS → cuts → sound → approve → render → approve → YouTube. Subtitles and clips come after. Effort re-estimated with ranges. | product review, builder check |
| Operator time | Budget: **≤ 15 min on a normal Friday**. Gate 1 opens on a short **"needs attention"** list. | product review |
| Detection | Start with a **transparent rule-based detector**. Add a probabilistic model only if the data shows it's needed. **Flag rules that don't depend on the model.** Posture is read from **head and face**, normalized per Friday, because the minbar rail hides the legs. | accuracy review, product review |
| Accuracy proof | **Blind labels** for the held-out set, a time-based split, cross-validation, confidence intervals and per-cut metrics. A Friday whose cut the operator changed counts as a failure. | accuracy review, product review, builder check |
| Compute | Stage 1 runs speech recognition **only around candidate cuts**. Full transcription moves to the subtitle stages. | accuracy review, CI review |
| Lip-sync | **Automatic measurement and correction** (owner, 2026-12-01), with strict confidence rules, a drift check, a manual override, and a proof using artificially shifted recordings. This replaces the reviewers' "manual only" proposal. | owner; accuracy review (risk handling) |
| Rendering | Detect **variable frame rate**, trim by timestamps, and **check A/V against the source** after rendering. | accuracy review |
| Sound | Risk-based A/B snippets, a short-term-loudness leveller, an LRA check, and a blind A/B before Stage 1 exit. | accuracy review |
| Subtitles | Quran matches show **sura:aya** and need **one-click confirmation**. A **hadith policy**. Machine translation is visibly labelled. | accuracy review, product review |
| YouTube | The OAuth/upload spike moves to **Stage 0**. **Uploads from an unaudited API project stay private** until Google audits it. Uploading by hand in YouTube Studio becomes a full fallback. Duplicate-upload guard and an "unpublish" button. Voice-match imam naming dropped (privacy). | product review |
| Social | Stage 4 starts with **one operator-picked clip plus a WhatsApp text**. | product review |
| Packaging | macOS ad-hoc re-signing and quarantine handling; **a custom macOS updater**; backend-specific dependency sets chosen **before** install; **atomic engine updates with rollback**; a Windows ASR **path exclusion** plus an "ask IT" screen; a first-run preflight; Linux AppArmor and glibc minimums; a named ffmpeg per OS with a test-encode probe. | packaging review |
| Security | Media served by **opaque IDs**; paths validated in main; secrets over stdin; a hashed supply chain; **signed update metadata** (minisign). | CI/security review |
| Licences | `models.lock` with SPDX identifiers and a CI check. ffmpeg as a **separate GPL program downloaded at runtime**. Quran texts and translations **fetched at runtime only**, from an allow-list. The colleague's code is reused **only after a written MIT grant**, otherwise rewritten. | CI/security review |
| Operations | A Friday **runbook**, a **manual fallback**, a **health check**, a monthly maintenance slot, and **no setup or updates during streams or on Fridays**. | product review, packaging review, CI review |

---

## 1. What this is and why

Every Friday, the Al-Himmah mosque in Zaandam livestreams the Jumu'ah khutbah to the YouTube channel **@alhimmah** with **OBS Studio** on the mosque's MacBook. Today the whole stream is published as one "Vrijdagpreek" video. The khutbah has two parts, separated by the imam's short sitting (jalsa): **Part 1 is in Arabic, Part 2 in Dutch**.

Jumuah Editor turns each Friday recording into:
- **two separate videos**, Part 1 (Arabic) and Part 2 (Dutch), each cut at the right moments;
- **clean, even sound**, plus **automatic lip-sync correction**;
- **five subtitle tracks**, all editable;
- **YouTube publishing** to @alhimmah;
- **ready-to-post clips and texts** for WhatsApp, Instagram, Facebook and TikTok.

It does all this **without rendering or uploading anything the operator hasn't approved**.

**The bar:** at least **95% of Fridays need no correction to the cut points**, and **every cut the system is unsure about is flagged**.

**Why the colleague's app falls short of that bar:**
- It finds the split from audio only: the longest silence plus a few Arabic phrases.
- It forces Arabic speech recognition on everything, so it can't hear the switch to Dutch.
- Its lip-sync model path is hardcoded to the colleague's own PC.
- Its sound treatment is only a static gain plus a limiter.
- Its YouTube-link input is broken.

**What this design does instead:** it combines independent evidence, measures accuracy on real Fridays, and keeps measuring in production.

---

## 2. Users, machines, cadence, time budget

- **Operator:** the mosque's ICT person, possibly volunteers. The app's screens are in **English**.
- **Production machine:** the mosque's **MacBook (Apple Silicon, ≥ 24 GB)**, which also runs OBS for the livestream.
- **Also supported:** **Windows x64** and **Linux x64**. Each install runs standalone.
  - **The owner's Windows laptop (CPU only) must be fully functional** (owner, 2026-12-01). Every feature works there, only slower, so the owner can test locally. Every stage's exit includes a full run on that laptop. Linux is built and tested in CI.
- **Development machine:** the owner's Windows 11 laptop (i5-1135G7, 16 GB, no NVIDIA). IT enforces the Defender ASR rule "block executable files unless they meet a prevalence, age, or trusted list criterion", and the owner can arrange exceptions.
- **Cadence:** one khutbah a week (Jumu'ah at 13:00). Recordings run about 45–75 minutes.
- **Operator time budget** *(Claude's proposal)*: **≤ 15 minutes per normal Friday** for the video gates. Subtitle review is extra, and how much depends on §18 Q1/Q4.

---

## 3. Structure of a Friday (confirmed by the owner)

| # | Segment | In output |
|---|---|---|
| 1 | Pre-roll (people arriving) | left out |
| 2 | Imam greets from the minbar and sits | left out |
| 3 | Adhan (muadhin); the imam sits during it | left out |
| 4 | Imam stands: **Arabic khutbah**, opening "Inna al-hamdu lillah…" | **Part 1** |
| 5 | Imam sits (about 30–60 s; silent du'a, murmurs) | left out |
| 6 | Imam stands: **Dutch khutbah** (may open with Arabic formulas), ending with the closing du'a | **Part 2** |
| 7 | Iqama (muadhin) | left out |
| 8 | Prayer | left out |

The order is normally always the same. **Guest imams sometimes differ:** Arabic only, Dutch only, or Dutch first.

---

## 4. Goals

- **G1 Split** *(owner)*:
  - **Part 1** starts about 1 s before the first word of the opening and ends **once the imam is fully seated** (owner, §18 Q2).
  - **Part 2** starts as the imam begins to stand up and ends about 1 s after the last word of the closing du'a.
- **G2 Accuracy** *(owner: 95%; the definition is Claude's, §10)*:
  - On a time-based held-out set labelled blind, **≥ 95% of Fridays** need no change to any cut.
  - **Every** Friday with a wrong cut has that cut flagged.
  - Both numbers are reported with confidence intervals.
- **G3 Sound** *(owner)*:
  - Noise and hum reduced, the voice levelled.
  - −14 LUFS integrated, true peak ≤ −1 dBTP, a bounded loudness range.
  - No artefacts on recitation, and no A/V shift introduced.
- **G4 Lip-sync, automatic** *(owner, 2026-12-01: "it needs to be automatic and not manually")*:
  - measured on every Friday and **corrected automatically** (§9.7);
  - the result is shown on the review page and covered by the Gate 1 approval;
  - the manual slider stays as an override only.
- **G5 Subtitles** *(owner)*: five tracks:
  - Arabic (P1)
  - Dutch translation (P1)
  - English translation (P1)
  - Dutch (P2)
  - English translation (P2)

  **Every track is editable, text and timing.** Quran verses use canonical text and an established, attributed translation.
- **G6 YouTube** *(owner)*: both parts go to @alhimmah, cross-linked, with title, description, thumbnail, captions and playlist.
- **G7 Social package** *(owner: WhatsApp, Instagram, Facebook, TikTok)*:
  - Ready-to-post files; YouTube is the only automatic posting.
  - *Claude's call:* start with **one operator-picked clip plus a WhatsApp text** per Friday, and extend after 8 weeks of real use.
- **G8 Automatic start** *(owner)*: when OBS stops, the app picks up OBS's recording and starts processing. Local files also work as input. YouTube links are **optional and best effort** (yt-dlp breaks often).
- **G9 Approval gates** *(owner)*:
  - **Gate 1** approves the edit (cuts, sound, sync); only then is the final video rendered.
  - **Gate 2** approves the result; only then is anything uploaded or exported.
  - **Subtitles and clips get their own approval** before upload or render (see §18 Q1).
- **G10 Desktop app on macOS (Apple Silicon), Windows x64 and Linux x64** *(owner)*.

---

## 5. Non-goals (v1)

- Processing during the live broadcast.
- Separate audio recordings (dual-file alignment).
- Automatic posting to WhatsApp (it has no API), Instagram, Facebook or TikTok. Possible later.
- Website and podcast.
- Code signing and notarization. Possible later; the custom macOS updater, §9.2, covers the unsigned case.
- Voice biometrics, such as recognizing the imam by voice.
- Multi-mosque use, a cloud service, accounts, multi-camera editing, colour correction, Intel Mac builds.

---

## 6. Anti-goals

- Rendering or uploading anything without explicit approval.
- **Duplicate public uploads** after a crash or retry.
- Cutting into the imam's words, or ending a part mid-verse.
- Changing Quran text, or machine-translating Quran verses. **Locking a wrong verse as "canonical".**
- Presenting a machine translation of a hadith as an authoritative translation.
- Silent guessing: an unsure cut must be flagged.
- Disturbing the livestream, whether by CPU load, by setup or updates during a stream, or by **filling the disk OBS records to**.
- Sending audio or video to any cloud service (only text goes out).
- Packaging that antivirus commonly flags (PyInstaller).
- Losing or modifying the original recording, or auto-deleting an unpublished one.

---

## 7. Constraints

- **Development on Windows under ASR.** Development uses widely distributed binaries (Node, the official Electron build, uv, Python, ffmpeg). Installed and first-run files on managed Windows need an IT **path exclusion** (§9.2), and the owner confirmed one can be arranged.
- **Unsigned builds** *(owner)*:
  - macOS: first launch through *System Settings → Privacy & Security → Open Anyway*; ad-hoc signatures everywhere; updates through the custom updater.
  - Windows: SmartScreen "Run anyway".
  - Linux: AppImage/.deb.
- **Minimum OS** *(Claude's call; verify in Stage 0)*: macOS 14+, Windows 10 22H2+ / 11, Linux with glibc ≥ 2.28 (for example Ubuntu 20.04+).
- **Public MIT repo** *(owner)*:
  - No secrets in the repo.
  - Every dependency and model file is in a licence register that CI checks (§11).
  - No AGPL. No non-commercial or gated weights bundled.
  - GPL ffmpeg is only a separate program, downloaded at runtime.
- **Paid AI is text only** *(owner)*: the Claude API, with an owner-supplied key.
- **YouTube:**
  - The Data API quota is 10,000 units per day by default.
  - **Uploads from API projects that haven't passed Google's audit are restricted to private** (per the videos.insert documentation; *verify the current wording in the Stage 0 spike*).
- **Varied hardware:** the backend is picked by a hardware probe (§9.2).

---

## 8. Approaches considered

| | Approach | Verdict |
|---|---|---|
| A | A local web app on the MacBook | Rejected by the owner: he wants a real desktop app on 3 OSes. |
| **B** | **Electron + React desktop app with a Python engine** | **Chosen by the owner.** |
| C | An automatic engine plus existing tools | Rejected: cuts can't be approved before rendering, and clip subtitles can't be edited. |

Claude's calls within B:
- **Electron, not Tauri.** Tauri compiles native binaries on the dev laptop, which ASR blocks.
- **A Python engine.** The ML ecosystem it needs is in Python.
- **The engine is set up by uv on first run, not with PyInstaller.** This avoids antivirus flags and allows incremental and atomic updates.
- **Detection starts rule-based, not as a probabilistic model.** It is transparent and quick to tune; a probabilistic model is added only if measurements demand it (§9.5).

---

## 9. Design

### 9.1 Architecture

```
┌──────────────────── Electron app ────────────────────┐
│ Renderer (React + TypeScript)                        │  library, review tabs, player,
│   ▲  typed IPC via contextBridge (allow-list)        │  timeline, subtitle editor
│ Main process (TypeScript)                            │  window, tray/menu bar, keychain, OAuth,
│   ▲  JSON-RPC 2.0 over stdio (+ progress notices)    │  updater, engine supervisor, path checks
└───┼──────────────────────────────────────────────────┘
    ▼
 Engine (Python 3.12, uv-managed, versioned dir)          job queue (SQLite), OBS watcher,
   ├─ ffmpeg / ffprobe (separate GPL program, pinned)      analysis, rendering, YouTube, Claude
   ├─ ML models (models.lock: url, sha256, SPDX)
   └─ Project folders (one per Friday)
```

- **Jobs.** Every long step is a job with persisted state, progress, cancel and resume. The engine restarts if it crashes, and jobs resume from their last completed step.
- **The engine RPC takes project IDs and artifact IDs, never raw paths.** Main validates any user-chosen path (import, export folder) against allowed roots before passing it on.
- **Secrets** (the YouTube token, the Claude key, the OBS password) go to the engine per call over stdin, never through environment variables.
- **Media protocol:** `jmedia://<projectId>/<artifactId>`. Main resolves the ID from a table, applies `realpath` plus an allow-list (project folders plus registered OBS source files), supports range requests, and is tested against traversal and symlinks on all three OSes.
- **Project folder per Friday.** The original recording is never modified. The folder holds:
  - `source.json` (a pointer to the original, plus content hash and duration)
  - `proxy.mp4`
  - `analysis/*.json`
  - `edit.json` (every operator decision, plus approval records)
  - `subtitles/*.json`
  - `renders/`
  - `exports/`
  - `log.txt`
- **Start at login with a tray or menu-bar presence.** When the app starts, it scans OBS's recording folder for unprocessed recordings and offers to process them.

### 9.2 First run, engine setup, updates

**1. Preflight.** The setup screen checks, before anything else:
- the OS minimum;
- free disk space: about 2.5× the planned downloads (8+ GB with CUDA);
- that it can reach every host: PyPI, files.pythonhosted.org, GitHub Releases, Hugging Face;
- proxy and system certificates (`UV_NATIVE_TLS=1`).

It names any failure plainly.

**2. Hardware probe first.** A stdlib-only Python script, run with the bundled uv's managed Python, picks the backend: `mlx` (Apple Silicon), `cuda12` (NVIDIA) or `cpu`.

**3. Dependencies per backend.**
- uv extras (`mlx`, `cuda12`, `cpu`) with explicit index pins (`[tool.uv.sources]`).
- A lock per platform and extra.
- `uv sync --frozen --extra <backend>` runs with hash checking.
- uv is kept in app-data: `UV_PYTHON_INSTALL_DIR`, `UV_CACHE_DIR`, `UV_PROJECT_ENVIRONMENT` and `--python-preference only-managed`.
- python-build-standalone is **mirrored on our own Release assets** (`UV_PYTHON_INSTALL_MIRROR`).
- The uv binary is pinned by SHA-256.
- After setup: `uv cache prune --ci`.

**4. Models and ffmpeg.**
- A resumable HTTP-range downloader with SHA-256 checks against `models.lock` / `ffmpeg.lock`, which ship inside the release.
- Progress shown per component.
- A second mirror.

**5. macOS.**
- After setup, **ad-hoc re-sign** every Mach-O under the engine and ffmpeg directories (`codesign --force -s -`).
- **Strip quarantine** from the app-data folder (`xattr -dr com.apple.quarantine`).
- At build time, an afterPack hook runs `codesign --force --deep -s -` on the .app, and CI verifies it with `codesign --verify --deep`.

**6. Windows.**
- Per-user install (`perMachine: false`) into a fixed folder.
- The IT **path exclusion** covers the install folder and `%LOCALAPPDATA%\Jumuah Editor\`.
- If a spawn is blocked (EACCES or the ASR error code), the app shows an **"Ask IT to allow these folders"** screen with the exact paths.

**7. Linux.**
- AppImage plus .deb.
- The .deb installs an **AppArmor profile**, because Ubuntu 24.04's unprivileged-namespace restriction breaks Electron's sandbox.
- AppImage limits are documented.
- CI launch-tests on ubuntu-24.04 under xvfb.

**8. Engine updates are atomic.**
- Build `engine-<version>/` side by side; uv's cache hardlinks keep this cheap.
- Run `python -m engine --selftest`.
- Flip a `current` pointer, and keep the previous engine for rollback.

**9. App updates.**
- **Windows:** electron-updater with NSIS. Errors are surfaced, with a manual-download fallback.
- **Linux:** AppImage updates itself (zsync). The .deb is updated by hand (documented).
- **macOS:** a **custom updater**, because Squirrel.Mac requires signing. Node downloads the zip, so no quarantine flag is set. It verifies the SHA-256 against the **minisign-signed** release manifest, swaps the .app through a helper (`ditto`, `xattr -cr`, ad-hoc re-sign) and relaunches. **No Open Anyway step after updates.**
- **All platforms:** update metadata is verified with an embedded minisign public key.

**10. Scheduling guard.** Setup and updates **never run while OBS is streaming or recording, and never on Fridays between 11:00 and 16:00**. They run at low priority (`taskpolicy -c background` on macOS, below-normal priority on Windows).

**11. Offline.** After setup, everything except YouTube, Claude and URL downloads works offline.

### 9.3 Inputs and automatic start

- **Sources:**
  1. The **OBS recording** (automatic, the primary source).
  2. A **local file**.
  3. A **YouTube URL**: optional, best effort, through yt-dlp as a Python package with a controlled update channel. Never on the critical path.
- **OBS connection:** obs-websocket v5 at `localhost:4455`. An empty OBS password is refused, and the password is kept in the keychain. On connecting, the app checks "Automatically record when streaming" and warns if it's off.
- **Recording-ready signal:** the **record-stopped event with the final `outputPath`**, then **ffprobe validation** (duration > 0, readable index/moov). If remuxing changes the file, wait for the final file. After an app restart, scan the recording folder instead.
- **During jobs:** OBS stream and record status is polled every 10 s. If either becomes active, the job **pauses**, or drops to minimum priority with capped ffmpeg threads.
- **Free-space guard:** before each job, need = 1.5× source + proxy + renders. If there isn't enough room, the job is refused, so the disk OBS records to is never filled.
- **Dedupe:** by a content hash of the first 1 MB plus the duration.
- **Optional chapter markers:** OBS hotkey markers (Hybrid MP4, OBS 30.2+; *verify that ffprobe can read them*) are treated as hints only.

### 9.4 Analysis pipeline

Every step is cached and can resume. Budgets are measured, not assumed (§11).

1. **Probe:**
   - container, codecs, **VFR detection and dropped-frame count**, start-time offsets;
   - extract 16 kHz mono audio for analysis and 48 kHz audio for processing;
   - proxy (540p H.264, keyframe every 1 s);
   - waveform peaks.
2. **Voice activity:** a neural VAD (Silero, MIT) plus energy. *Verify on recitation*; Silero is reported to miss melodic recitation.
3. **Language ID** over windows of 2–5 s: P(ar), P(nl), P(other), smoothed.
4. **Voice similarity:** a per-recording speaker clustering (ECAPA-class embeddings, *licence per models.lock*) separates the imam from the muadhin. **The embeddings are computed per recording and never stored as voiceprints.**
5. **Posture, from head and face** (the minbar rail hides the legs):
   - Person, face and pose detection at about 4 fps (an Apache-2.0 detector, *exact model per models.lock*).
   - The imam is the person at the minbar who is standing while khutbah speech is active.
   - **Per-Friday normalization:** head height and face-box size are measured relative to that Friday's own standing baseline (taken mid-khutbah-1).
   - **Independent cheap cues:** the vertical drop of the head or face box, and frame difference or optical flow in the minbar region.
   - Shot and zoom changes are detected and reset the baseline.
   - Output: P(standing), P(seated/low), P(not visible) per frame.
6. **Anchor ASR, Stage 1 only.** Speech recognition runs on **anchor windows** only: about 3 min around each candidate boundary, plus the first and last minutes of speech. Word timestamps come from forced alignment.
7. **Anchor phrases:** fuzzy matching on normalized Arabic for the opening ("إن الحمد لله نحمده ونستعينه…"), "أما بعد", **the Arabic openings of khutbah 2**, the closing du'a, "أقم الصلاة", adhan phrases and iqama phrases ("قد قامت الصلاة").
8. **Cut finding** (§9.5).
9. **Sound analysis** per part:
   - integrated and short-term loudness, LRA;
   - noise floor, 50 Hz hum, clipping, reverb estimate;
   - **risk snippets** picked: loudest, quietest, recitation, noisiest.
10. **Full transcription for subtitles** (Stage 2+) and **clip suggestions** (Stage 4) run as separate jobs after Gate 2, or in parallel, per §18 Q1.

### 9.5 Finding the cuts

**Step 1: a rule-based detector (the Stage 1 baseline).** It reads the Friday as a sequence of posture events and speech regions:

- **Adhan / khutbah 1 boundary.** The primary signal is the **imam's stand-up after a seated period with someone else's (the muadhin's) voice**. The first opening anchor confirms it.
- **The jalsa.** The **seated period** between two standing speech blocks of the imam. Confirmed by a speech gap and a language change (Arabic → Dutch). An **Arabic opening of khutbah 2 is expected**, so language alone never decides.
- **End of Part 2.** The imam's last word before **the muadhin's voice or iqama phrases**, or before he leaves the frame.
- **Topologies supported:**
  - standard;
  - **no visible jalsa** (falls back to the speech gap plus the second-opening anchor; flagged);
  - **single language** or **Dutch first** (parts are labelled by detected language; a banner shows);
  - **late start** (no opening found, so Part 1 starts at the recording start; flagged).

**Step 2: a probabilistic model only if needed.** If the rule-based detector misses the §10 gate on the development set, add a hidden semi-Markov model over the same signals, with duration priors learned from the labels. **Its confidence must be calibrated** (reliability plot, temperature scaling) before any threshold uses it.

**Flag rules.** These are independent of any model, and the policy is **flag whenever in doubt**. A cut is flagged when:

- two signals disagree by more than their limits (for example, the posture event is more than 3 s from the speech gap);
- any expected signal is missing (no posture track, no anchor, no language change);
- a duration falls outside the learned ranges, or the features look unlike the training Fridays (novelty);
- the topology isn't standard;
- a model's calibrated confidence falls below its threshold (only if Step 2 exists).

**Boundary refinement** (defaults, tuned on the development set):

| Cut | Rule |
|---|---|
| Part 1 start | 1.0 s before the first opening word, snapped to the quietest 100 ms in [−1.5, −0.5] s. Never inside or before the adhan's last word + 0.5 s. |
| Part 1 end | **The moment he is fully seated** (owner): the head height settles at its seated level. Never before his last word + 0.5 s; capped at last word + 4 s, flagged if the cap is hit. 0.3 s audio fade-out. |
| Part 2 start | When he starts to stand, but no more than 3 s before his first word, and never inside a word. 0.3 s fade-in. |
| Part 2 end | The last word of the imam's closing du'a + 1.0 s. Never includes muadhin or iqama audio. 0.3 s fade-out. |

**Structure check on the review page.** "Standard Friday: Arabic → sitting → Dutch ✓". The operator only needs to act when the banner shows something unusual.

### 9.6 Sound

**The chain.** It runs at render time on 48 kHz float audio, sample-accurate, with no lookahead shift against the video:

1. High-pass at about 70 Hz.
2. A hum notch at 50 Hz and its harmonics, **only if hum is detected**.
3. Noise reduction (DeepFilterNet3, MIT/Apache-2.0):
   - attenuation limit set by strength (*off / light / normal / strong*);
   - **automatically "off" or "light" when the noise floor is already low**;
   - **must be verified on reverberant recitation** (no smearing of sustained notes);
   - fallback: ffmpeg `arnndn` or `afftdn`.
4. **Optional light de-reverb** (strength setting; default off until listening tests show a benefit).
5. A **short-term-loudness leveller** (speech-tuned, slow) that evens out the imam turning away from the mic.
6. A static gain to −14 LUFS integrated, then an oversampled true-peak limiter at −1 dBTP.
7. AAC-LC, 192 kbps, 48 kHz.

**Review.** An A/B player on the **risk snippets** (§9.4 step 9) with the strength selector. The settings are remembered.

**Automatic checks** (the render fails if any is missed):
- loudness within ±1 LU;
- TP ≤ −1 dBTP;
- **LRA within a bounded range**, with no limiter pumping (count of gain-reduction events);
- no clipping;
- duration match;
- the A/V check in §9.10.

**Acceptance before Stage 1 exit:** a blind A/B by the owner on 5 Fridays, including recitation passages.

### 9.7 Lip-sync option

**Automatic** (owner, 2026-12-01). The camera frames head and shoulders (§18 Q5), so the imam's face is large enough for audio-visual sync models.

**Measurement, every Friday:**
- An audio-visual sync model on face crops of the imam: SyncNet-family or a successor, with the *weights' licence checked per models.lock*.
- It runs on **≥ 20 windows** of 5–10 s across both parts, wherever the imam speaks and his face is visible.
- **Consensus:** the median offset, the spread, and the number of valid windows.
- **Drift check:** the start, middle and end thirds are measured separately.

**Decision rules** (no silent changes; the result always appears on the review page):

| Situation | Action | Shown as |
|---|---|---|
| Confident (≥ 12 valid windows, spread ≤ 1 frame) and within 1 frame of the remembered offset | Apply the measured offset | "Sync ✓ −80 ms (auto)" |
| Confident but different from the remembered offset | Apply the measured offset and update the remembered one after approval | **Needs attention** (info): "Sync changed: −80 → −200 ms" |
| Confident drift (the thirds differ by > 1 frame, consistently) | Apply a linear correction (sample-accurate audio resampling) | **Needs attention** |
| Not confident (face hidden, too few windows) | Apply the remembered offset | **Needs attention**: "Sync could not be measured" |

**Override:** the manual slider (−500…+500 ms, 10 ms steps, with an instant 10 s preview) stays available.

**Applying it:** at render time the audio is shifted or resampled with sample accuracy. The video is never changed.

**Proof (Stage 1 exit):**
- On the labelled Fridays, the audio is **artificially shifted** by known offsets (±40…±400 ms) and by small drifts.
- The estimate must land **within ±1 frame in ≥ 95% of cases**, and the **"not confident" fallback must catch the rest**.
- On unshifted Fridays, **false "sync changed" notices must stay at 0**.

### 9.8 Subtitles and translation *(Stages 2–3)*

**Tracks.** Five (G5). Each cue is stored as JSON:

`{id, start, end, text, source_ids, origin: asr|quran|translation|manual, verified: bool, stale: bool}`

**Choosing the ASR model.** The final model is picked by word error rate on hand-corrected samples (3 Fridays per language). Whisper large-v3 is the baseline; alternatives are evaluated within the licence rules. Backends: MLX (Apple Silicon) and CTranslate2 (CUDA/CPU), behind one interface.

**Mixed languages.** Each segment is transcribed in its own detected language. Arabic quotes inside Part 2 appear in the Dutch track as marked translations.

**Quran:**
- Transcript segments are matched against the Quran text with a **high threshold and a minimum length (≥ 5 words)**, using normalized fuzzy matching.
- A match shows **sura:aya** on the cue. The operator **confirms it in one click** before it is used.
- A confirmed cue gets canonical Arabic text and an established translation, and is locked. Unlocking it is explicit.
- **Cue timing on matched verses** comes from per-verse alignment against the canonical text.
- **Unmatched segments** stay plain ASR text marked *unverified*.

**Quran sources and licences:**
- Texts and translations are **fetched at runtime only, never committed to git**.
- Only translations on an **allow-list with verified licence terms** can be selected. Others show "licence unknown" and are blocked.
- Attribution goes in the YouTube description.
- Whether cue splitting within a verse is allowed by the licence terms is checked first (*verify*).

**Hadith policy:**
- Hadith and du'a quotations are **flagged for review**.
- A translation of a hadith is labelled *"machine translation – not an authoritative translation"* until a reviewer marks it verified.
- No source attribution is made up.

**Machine-translation labelling:**
- Machine-translated cues are visibly marked in the editor.
- The YouTube description carries a line saying "subtitles partly machine-translated" *(Claude's default; the owner can turn it off)*.

**Cue rules:**
- At most 2 lines; at most 42 characters per line for Latin scripts and about 38 for Arabic; right-to-left for Arabic.
- Reading speed at most 17 characters per second for NL/EN.
- Each cue lasts 1–7 s.
- **Translated cues may extend into the following gap**, up to a limit.
- Rule breaches show warnings, not blocks.

**Translation via the Claude API:**
- **Model** `claude-opus-5-5` *(verified against Anthropic's model table on 2026-11-24; configurable in Settings; availability checked at startup through the Models API)*.
  - Effort `high` for translation and `medium` for metadata.
  - Adaptive thinking.
  - Structured outputs: `{cues:[{id,text}]}`, validated by count and IDs, with a retry on mismatch.
  - Streaming.
- **Prompt cache prefix:** the system prompt, style guide, glossary and **full source transcript**. It is reused across directions and chunks of about 40 cues.
- **Refusals:** server-side `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`). Always check `stop_reason`. A refusal marks the cues *needs manual translation* and never blocks the rest.
- **Cost:** about **$1–2 per Friday** ($4/$20 per MTok), shown per Friday in the app.

**Glossary** (editable): the mosque's spellings (e.g. "Qor'aan"), honorifics, names.

**Editing (owner requirement):**
- When source text is edited, dependent translated cues are marked **stale**, with a "Re-translate stale cues" button.
- Manual edits are never overwritten without confirmation.

**Outputs:**
- SRT and VTT per track.
- YouTube captions (ar/nl/en on P1; nl/en on P2), uploaded **after the subtitle approval**.
- Burned-in ASS (libass with HarfBuzz) for clips.
- Transcripts per part as TXT and PDF *(Claude's call: DOCX dropped)*.

### 9.9 Review screens and Gate 1

The app has three areas: **Library** (Fridays with their status), the **Project** view, and **Settings**.

```
┌ Jumuah Editor ───────────────────────────────────────────────────────────────┐
│ FRIDAYS        │ Fri 28 Nov 2026 · Shaykh Saïd Amrani        [Make final ▸] │
│ ● 28 Nov  ⚠ 1  │ NEEDS ATTENTION (1)   · P2 end: imam and iqama close (⚠)   │
│ ✓ 21 Nov       │ Structure: Arabic → sitting → Dutch ✓   Sound ✓   Sync 0 ms│
│ ✓ 14 Nov       │ ┌───────────── video ─────────────┐  P1 start 07:42.1  ✓  │
│                │ │                                 │  P1 end   19:05.6  ✓  │
│                │ └─────────────────────────────────┘  P2 start 19:51.2  ✓  │
│                │ ▶ 10 s around cut   ◀ 0.5s  0.5s ▶   P2 end   44:18.0  ⚠  │
│                │ audio    ▁▃▅▇▅▃▁▁▁▃▅▇▆▅▃▁▁▁▁▁▃▅▇▆▅▃▂▁▁▁▁                   │
│                │ language ░░▓▓▓▓▓▓▓▓▓▓░░░▒▒▒▒▒▒▒▒▒▒▒▒▒░░   ▓ Arabic ▒ Dutch  │
│                │ posture  ▁▁██████████▁▁▁█████████████▁▁   █ standing        │
│                │ cuts       ▲P1        ▲  ▲P2           ▲                   │
└────────────────┴─────────────────────────────────────────────────────────────┘
```

**Needs attention first.** Gate 1 opens on a short list of flagged items only. Everything else is collapsed as "OK (defaults)". A normal Friday means checking the list and clicking **Make final**.

**Cuts.**
- The proxy player and a timeline with lanes for audio, speech, language, posture and speaker, plus the anchors.
- The four cut markers, with flags.
- "Play 10 s around this cut", nudges (±0.1/0.5/1 s), drag, and shortcuts.
- "Preview Part 1 / Part 2" as a virtual edit, without rendering.

**Sound.** The risk-snippet A/B player and the strength selector.

**Sync.** The automatic result (offset, confidence, drift), with the manual slider and preview as an override.

**The Gate 1 button "Make final ▸"** records who approved, when and what in `edit.json`, then starts rendering.

**Separate approvals.**
- The **Subtitles** tab has its own **"Approve subtitles ▸"**, which uploads the captions.
- The **Clips** tab has its own **"Make clips ▸"**.
- Whether they block publishing of the videos is §18 Q1.

**Saving.** Every decision is saved immediately.

### 9.10 Rendering (after Gate 1)

**Video.**
- A full re-encode per part gives frame-exact cuts with no keyframe snapping.
- Encoder: VideoToolbox (macOS), NVENC (NVIDIA), QSV (Intel, if a 1-second test encode succeeds), otherwise libx264 CRF 18 / preset medium.
- Output: H.264 High, yuv420p, source resolution, MP4 `+faststart`.

**Timing.**
- **Variable frame rate (detected at probe):** audio and video are trimmed by **the same source timestamps (PTS)**. Constant frame rate is forced only with timestamp-preserving frame selection, never by naive drop/duplicate.
- **Constant frame rate:** a straight trim.

**Audio.** The §9.6 chain plus the manual offset (§9.7).

**Automatic checks** (the render fails if any is missed):
- the §9.6 sound checks;
- the first and last PTS of video and audio are aligned;
- **an A/V alignment check against the source at 5 anchor points**: the speech envelope of the output is compared with the source's at the same video frames, and the shift must be ≤ 1 frame;
- VAD on the first and last 2 s finds no clipped word.

**Outputs:**
- **thumbnails:** a fixed template with editable text;
- **transcripts** (when available);
- **clips** (Stage 4).

Changes after rendering re-render only the affected outputs.

### 9.11 Gate 2 and publishing

**Final review page.** Each rendered part (quick start and end check), the metadata, and what will be published.

**"Publish ▸"** uploads Part 1 and then Part 2 (resumable), then:
- sets the thumbnails and the playlist;
- updates both descriptions with cross-links.

Visibility: public (default), unlisted or scheduled.

**Private-lock handling.**
- While the Google Cloud project isn't audited, YouTube keeps API uploads private.
- The app says so and offers **"Open in YouTube Studio"** links so the operator can set each video to public (one click each).

**Manual route (first-class).**
- **"Export for YouTube Studio"** writes the files, the title and description text, and the SRTs to a folder, for uploading by hand.
- This route is the standing fallback if the API path fails.

**Duplicate-upload guard.**
- The upload session URI and the resulting video ID are persisted **before** any retry.
- A completed upload is never re-run.
- After a crash, the app checks the channel for the project's unique marker (a hidden tag or ID line in the description) before uploading again.

**Unpublish.** A **"Set to private"** button on published items.

**Notifications.** Per-item status and retry, plus an OS notification when done.

### 9.12 YouTube

- **Spike in Stage 0.**
  - OAuth as an installed app (loopback + PKCE), with scopes for upload, thumbnails, playlists and captions (captions likely need `youtube.force-ssl`; *verify*).
  - Check the **private-lock**.
  - Check **refresh-token lifetime** with the consent screen "In production" (unverified, fewer than 100 users). In "Testing" the token expires after 7 days.
  - Owner action: **submit Google's YouTube API audit form early** (§17).
- **Quota per Friday** (*verify the unit costs*): roughly 2 uploads + up to 5 captions + 2 thumbnails + 2 playlist adds + 2 description updates. That should stay under 10,000 units a day, and the app shows the estimated units before publishing.
- **Metadata:**
  - *Stage 1:* a template in the channel's style, `{Onderwerp} | {Imam} | Vrijdagpreek – Deel 1 (Arabisch)` / `… – Deel 2 (Nederlands)`. The operator types the topic, and the **imam comes from a dropdown with a default**.
  - *Stage 2+, once a Dutch transcript exists:* Claude drafts the topic, description and tags (effort `medium`). The operator edits them at Gate 2.
- **Reuse:** the colleague's resumable upload, playlist and OAuth loopback code, **only after his written MIT grant** (§13).

### 9.13 Social package *(Stage 4)*

- **Start:**
  - **One** clip per Friday, **picked by the operator** by dragging in and out points. Claude may suggest 1–3 candidates with reasons; the operator chooses.
  - A **9:16, 1080×1920** clip at −14 LUFS with burned-in subtitles: Dutch clips with Dutch subtitles; Arabic clips with Arabic subtitles plus a Dutch line.
  - The crop follows the imam (smoothed track).
  - Text files: `caption.txt` (post text, hashtags, YouTube link) and `whatsapp.txt` (both links).
- **After 8 weeks of real use:** add more clips or platform variants only if the start version is actually used.
- **Content rule:** a clip must start and end on sentence boundaries and never mid-verse, and the operator sees the surrounding 30 s before approving, to avoid out-of-context cuts.
- **Platform limits** (length and size) live in one config file, verified at build time.

### 9.14 Settings

- OBS connection
- library folder
- YouTube account and the audit-status note
- Claude key, model, and cost per Friday
- glossary
- Quran text style and translations (allow-listed)
- imam list with a default
- title and description templates
- thumbnail template
- sound defaults
- default sync offset
- retention
- start at login
- updates
- hardware/backend info
- **Health check:**
  - engine self-test
  - ffmpeg encoders (by test encode)
  - OBS connection
  - YouTube token
  - Claude key
  - free space
  - model checksums
- **Storage:** usage, plus "Uninstall engine and models"
- **Accuracy dashboard** (§10)

### 9.15 Security and privacy

**Electron hardening:**
- `contextIsolation`, a sandboxed renderer, no `nodeIntegration`, a strict CSP, no remote content;
- navigation and new-window blocking;
- typed IPC with an allow-list;
- **all external text (YouTube titles, subtitles) is rendered as text, never as HTML**.

**Secrets:**
- kept in the OS keychain;
- passed to the engine per call over stdin;
- scrubbed from logs.

**Supply chain:**
- `uv sync --frozen` with hashes;
- the pinned uv binary hash;
- `models.lock` / `ffmpeg.lock` hashes shipped in the release;
- **update manifests signed with minisign** (the public key is embedded in the app);
- protected release tags and maintainer 2FA.

Integrity rests on the release account; this is documented.

**Engine boundary:**
- the RPC takes IDs only, and paths are validated in main;
- yt-dlp runs only on explicit operator request.

**Privacy:**
- Recordings stay local. Only transcript text goes to Anthropic (*verify Anthropic's API data-retention terms; record them in docs/PRIVACY.md*).
- **No stored voiceprints:** speaker embeddings live per recording only.
- A note for the mosque, outside the software: frame the camera on the minbar, not on worshippers.

### 9.16 Storage and retention

**Per Friday:** source 2–6 GB, proxy ~0.3 GB, renders 1–2 GB, clips ~0.1 GB. Over a year, with renders kept, that adds up to roughly 200–400 GB.

**Rules:**
- A free-space check before each job (§9.3).
- A warning at **50 GB** free.
- Analysis caches and proxies are deleted 30 days after publishing.
- Originals are deleted **8 weeks after Gate 2 approval**, and **never if unpublished**. The app **asks before deleting**.
- Renders are kept until the operator deletes them; the Storage panel shows them by size.

### 9.17 Operations

- **Friday runbook** (one page, in the app's Help and in `docs/`):
  - what to check before 13:00 (OBS connected, free space, health check green);
  - what happens automatically;
  - what to do if something fails.
- **Manual fallback, always available:** if the app fails, publish as today (upload the OBS file), or cut by hand with "Export for YouTube Studio" once the cut points exist.
- **Health check** before every Friday (Settings), with a notification if anything is red on Friday morning.
- **Mac energy:** the app holds a no-sleep assertion while jobs run, and the runbook lists the MacBook settings (no sleep on power while the app runs).
- **Maintenance:**
  - a named maintainer (§18 Q7) with a **monthly 30-minute slot**: update yt-dlp through its channel, check models and APIs, apply app updates (never on Fridays);
  - everything pinned; a changelog for every release.

---

## 10. Accuracy programme: how the 95% is proven

**Data:**
- Past Fridays from @alhimmah: a target of **≥ 60** labelled if available, **minimum 30** (§18 Q3).
- **OBS originals:** at least 10 over time. Every Friday after Stage 0 adds one.
- Guest-imam and unusual Fridays are **deliberately included**.
- *Verify in Stage 0* that the YouTube copies are full, unedited streams, and measure how they differ from the OBS originals.

**Synthetic variants.** Real recordings edited to start late, lack the jalsa, contain only one language, or put Dutch first. They cover the topologies even without real examples.

**Labels:**
- Four event times per Friday, defined precisely:
  - the first word of the opening;
  - the moment he is fully seated;
  - the start of standing;
  - the last word of the du'a.
- **The held-out set is labelled blind (no pre-fill).** Development labels may be pre-filled.
- If possible, a **second person labels 5 Fridays** to measure labelling error.
- Clipped-word checks are computed automatically from forced alignment, so no word-level labels are needed.

**Splits:**
- **Held-out set: the most recent Fridays, by time** (≥ 15, never used for tuning).
- Development uses **cross-validation** over the rest.
- Report **Wilson 95% intervals**.

**Success unit.** A Friday is a success only if **no cut needed changing**:
- flagged but unchanged counts as success;
- any change counts as failure.

Per-cut accuracy and error distributions (median and p95, in seconds) are reported too.

**Tolerances** *(Claude's proposal; the owner can tighten them)*:

| Cut | Allowed error | Hard rule |
|---|---|---|
| Part 1 start | −1.5 … +0.2 s | no clipped word |
| Part 1 end (fully seated) | −1.0 … +2.0 s | no clipped word |
| Part 2 start | −2.0 … +0.5 s | no clipped word |
| Part 2 end | −0.5 … +2.0 s | no clipped word, no iqama audio |

**Gates for Stage 1 exit:**
- **≥ 95% success on the held-out set**;
- **0 unflagged failures** on the held-out set and the synthetic variants;
- both reported with intervals.

With 60+ labelled Fridays the interval becomes meaningful. With 30, the claim rests more on production monitoring.

**Production monitoring.** Every approved Friday logs the proposal against the final cuts. The **accuracy dashboard** shows a rolling 12-week no-change rate and the error per cut. A drop below 95% triggers an investigation. Approved Fridays can join the test set.

**Sound.** The automatic checks in §9.6, plus the blind A/B before Stage 1 exit.

**Subtitles.** Word error rate is used for model choice only. Subtitles are outside the 95% gate (they are reviewed by people).

---

## 11. Build, test, release

**Repo** (public, MIT): `app/` (Electron + React + TS), `engine/` (Python, uv), `eval/`, `docs/`, and `NOTICE`.

**Licence register:**
- `models.lock` and `ffmpeg.lock`: URL, SHA-256, SPDX licence, and where the licence claim comes from (the weight's own card, not the code repo).
- OFL font texts are shipped.
- A "branding not covered by MIT" note.
- **CI licence scanner:** pip-licenses plus license-checker. It fails on AGPL, on GPL inside the app or engine trees, and on NC or gated weights.

**CI tiers** (GitHub Actions; windows-latest, macos-latest arm64, ubuntu-latest):
- **Tier 1, every push or PR:**
  - lint, type-check, unit tests (TS and Python);
  - path-traversal tests for the media protocol;
  - the evaluator on cached features;
  - packaging builds;
  - `codesign --verify --deep` on the macOS artifact;
  - an Electron launch test under xvfb on Linux.
- **Tier 2, nightly:**
  - a small model set, cached by `models.lock` hash;
  - **60 s of real speech** with a known transcript (CC0/CC-BY);
  - a 10-minute real khutbah excerpt (with the owner's consent; *not in the public repo*, held in a private CI cache) through the whole pipeline on CPU.
- **Tier 3, before each release, on the MacBook:**
  - full analysis and render on 3 recordings, including VideoToolbox and MLX;
  - **a per-step timing table** (a release gate on the Mac; the CPU budget is informational).

**Packaging:**
- electron-builder: a `.dmg` (arm64, ad-hoc signed by an afterPack hook), an NSIS `.exe` (x64, per-user), and an AppImage plus a `.deb` (x64, with an AppArmor profile).
- The engine source and uv go in `extraResources`, not asar.

**Releases.** A tag triggers CI, which publishes a GitHub Release with SHA-256 sums and a minisign-signed manifest.

**Install docs** per OS, with screenshots (Open Anyway, SmartScreen, IT exclusion paths).

**Dev on the Windows laptop:**
- Electron dev mode plus a uv environment.
- **Stage 0 opens with a tooling check** (about 30 minutes; anything blocked gets an IT exclusion for the dev folder).

**Process.** Every code change follows the owner's `9-stage-review-pipeline.md`.

---

## 12. Stages, with exit criteria

| Stage | Scope | Exit criteria |
|---|---|---|
| **0. Foundations + spikes** | Tooling check; a **written MIT grant from the colleague or a decision to rewrite**; repo and licence register; Electron shell; engine skeleton (uv, RPC with IDs, jobs); first-run setup with preflight, backend extras, atomic engine dir, macOS re-sign and quarantine strip, "ask IT" screen; CI tiers 1–2; installers for 3 OSes; **the app plus OBS on the MacBook during one real Friday** (no processing during the stream); **YouTube OAuth/upload/private-lock spike**; test media collected; the labelling view (blind mode) | Installers launch on all 3 OSes; macOS first run passes after a quarantined download; the YouTube spike is documented; ≥ 30 Fridays labelled (≥ 15 of them blind, held out) |
| **1. MVP used every Friday** | Rule-based detector plus flag rules; anchor-window ASR; posture (head/face); sound chain; **automatic lip-sync** (§9.7); Gate 1 with "needs attention"; rendering with A/V checks; Gate 2; **YouTube publishing** (template metadata, duplicate guard, private-lock handling, Studio export); runbook; health check; accuracy dashboard | **≥ 95% held-out success, 0 unflagged failures** (with intervals); sound checks plus the owner's blind A/B; **4 consecutive real Fridays** run end-to-end on the MacBook within the 15-minute operator budget; **the same flow runs fully on the owner's Windows laptop (CPU)** |
| **2. Dutch subtitles** | Full transcription job; Dutch Part 2 track; subtitle editor; subtitle approval and caption upload; Claude-drafted title/description/tags; transcripts (TXT/PDF) | The owner rates the Dutch subtitles as needing only light edits on 3 real Fridays |
| **3. Arabic + translations** | Arabic Part 1 track; Quran matching with confirmation; hadith policy; Claude translations (NL/EN), cost display | Five tracks on 3 real Fridays; the owner's (or the named reviewer's) sign-off; 0 wrong Quran locks in the test set |
| **4. Social start** | One clip per Friday, 9:16 with burned-in subtitles, caption and WhatsApp texts | A package accepted on 2 real Fridays; revisit after 8 weeks of use |
| Later (optional) | More clips per platform; automatic posting to Meta/TikTok; display-only sync measurement; signing; Intel Mac | — |

**Effort (rough, part-time, with a 2× risk factor in Stage 1):**

| Stage | Weeks |
|---|---|
| 0 | 3–5 |
| 1 | 6–10 |
| 2 | 3–4 |
| 3 | 4–6 |
| 4 | 2–3 |

That is **about 4½–7 months** in total. **The first real Friday in use comes at the end of Stage 1, about 2–3½ months after the start.**

The biggest uncertainties:
- how quickly the Fridays get labelled;
- access to the MacBook (§18 Q6);
- whether the rule-based detector reaches 95% or needs the probabilistic model.

---

## 13. Reuse from the colleague's KhutbahEditor

**Gate.** A **written MIT grant** from the colleague (a LICENSE PR or a signed note), before Stage 0 ends. Without it, **rewrite clean-room**; the normalizer and phrase lists are small.

**What to reuse, if granted (with per-file headers and his copyright in LICENSE/NOTICE):**
- the Arabic normalizer and phrase lists;
- the resumable YouTube upload, playlists and OAuth loopback;
- the JSON-RPC sidecar pattern and the navigation-guard tests;
- the test-fixture generator;
- (optionally) the yt-dlp ingest. It reportedly needs a JS runtime for YouTube; *verify*.

**Not reused:**
- the detection pipeline;
- the SyncNet integration;
- the static-gain "loudnorm";
- the keyframe-snapped smart-cut;
- PyInstaller packaging.

---

## 14. Risks and mitigations

| # | Risk | Mitigation | Checked in |
|---|---|---|---|
| R1 | ASR blocks dev tools, the installer, first-run downloads or updates | Tooling check; IT path exclusion; "ask IT" screen; per-user install path | Stage 0 |
| R2 | First-run setup fails (network, proxy, disk, mirror) | Preflight; resumable, hashed downloads; own PBS mirror; persistent uv cache | Stage 0 |
| R3 | macOS: invalid signatures, or the quarantine flag on downloaded code | afterPack ad-hoc signing; re-sign plus quarantine strip after setup; CI quarantined-download test | Stage 0 |
| R4 | Updates break the engine | Side-by-side engine, self-test, pointer flip, rollback; never on Fridays or during streams | Stage 0 |
| R5 | Posture unreliable (minbar rail, zoom, framing) | Head/face features, per-Friday normalization, cheap independent cues, flag rules | Stages 0–1 |
| R6 | Too few labelled Fridays for a strong 95% claim | ≥ 60 target; blind held-out set; synthetic variants; production monitoring | Stages 0–1 |
| R7 | YouTube private-lock or token expiry | Stage 0 spike; audit form early; Studio export fallback; one-click make-public links | Stage 0 |
| R8 | Duplicate public uploads | Persisted session/video IDs; channel check before re-upload | Stage 1 |
| R9 | VFR recordings drift lip-sync after cutting | VFR detection; PTS-based trim; A/V check against the source | Stage 1 |
| R10 | Processing disturbs the livestream or fills its disk | OBS status polling, pause; free-space guard; no setup or updates during streams | Stages 0–1 |
| R11 | Wrong Quran lock; bad hadith or Quran translation | Thresholds, a sura:aya display, one-click confirmation; hadith policy; MT labels; a named reviewer | Stage 3 |
| R12 | Licences (ffmpeg GPL, Quran translations, weights, the colleague's code) | Lockfiles with SPDX; CI scanner; runtime-only Quran assets; written grant or rewrite | Stage 0+ |
| R13 | Maintenance rot after delivery (yt-dlp, models, APIs, Electron) | Named maintainer and monthly slot; pins; health check; yt-dlp off the critical path | Stage 1+ |
| R14 | Operator overload means rubber-stamp approvals | "Needs attention" list; 15-minute budget measured on real Fridays; subtitles and clips off the video path | Stage 1 |
| R16 | Automatic lip-sync applies a wrong offset | Confidence rules; the remembered offset as prior; every change shown in "needs attention"; a synthetic-shift proof; manual override | Stage 1 |
| R15 | Budgets missed on CPU machines | Anchor-window ASR in Stage 1; timing table as a Mac-only release gate | Stage 1 |

---

## 15. Decisions log

**By the owner (2026-11-24):**
- Two parts, Arabic P1 and Dutch P2, split at the sitting.
- Khutbah speech only.
- Lip-sync is stable but must be an option.
- Volume and noise cleanup.
- Outputs: MP4s, YouTube on @alhimmah for both parts, subtitles, social.
- Subtitles: AR P1, NL P2, NL translation of P1, EN on both. **All editable.**
- Social: WhatsApp, Instagram, Facebook, TikTok, as a mix (YouTube automatic, the rest files).
- Paid AI for text only.
- **Two approvals:** before making the final versions, and before uploading.
- Production on the mosque MacBook (≥ 24 GB, streams with OBS); built on the owner's Windows laptop.
- **A desktop app on Windows, macOS and Linux.**
- No signing for now.
- Public open-source repo.
- IT exceptions can be arranged.
- English screens.
- The colleague's app was never really used.

**Claude's calls (v2; for the owner to check):**
- Electron; a uv-provisioned engine; a full re-encode.
- **Rule-based detection first**, model-free flag rules, and head/face posture.
- Anchor-window ASR in Stage 1.
- The lip-sync decision rules and thresholds in §9.7 (the automatic behaviour itself is the owner's decision).
- The VFR/PTS handling and A/V check.
- The sound chain with a leveller, LRA check and risk snippets.
- The accuracy programme (blind held-out set, time split, intervals, success unit, tolerances).
- **MVP-first stage order with YouTube in Stage 1.**
- The 15-minute operator budget with "needs attention".
- Separate subtitle and clip approvals.
- Template metadata in Stage 1, Claude drafts from Stage 2.
- **The imam dropdown (no voice-match).**
- Quran confirmation, hadith policy and MT labels.
- One clip to start in Stage 4.
- yt-dlp optional.
- Transcripts as TXT/PDF.
- The custom macOS updater; minisign; IDs instead of paths; secrets over stdin.
- The licence register with a CI check; the colleague-grant gate.
- The minimum OS versions.
- The retention rules.
- The runbook, health check and monthly maintenance.
- The MacBook-first testing depth.

---

## 16. Left to the builder

- Exact libraries and model versions, chosen by evaluation and within the licence rules.
- Visual design details.
- IPC shapes, state management, file formats.
- Thresholds and tunables, provided they meet §10.
- Encoder settings, provided they pass the checks.

---

## 17. External setup the owner does

1. **IT:** path exclusions on managed Windows for the install folder and `%LOCALAPPDATA%\Jumuah Editor\`, plus the dev folder if the tooling check needs it.
2. **Google Cloud:**
   - a project, the YouTube Data API v3, and an OAuth client of type *Desktop app*;
   - the consent screen set "In production" (unverified) after the Stage 0 spike;
   - **submit the YouTube API audit/quota form early** (it lifts the private-lock).
3. **Anthropic:** an account, billing and an API key (needed from Stage 2).
4. **OBS on the MacBook:**
   - turn on the WebSocket server with a password;
   - turn on "Automatically record when streaming";
   - note the recording folder;
   - optionally use Hybrid MP4 for chapter markers;
   - set energy settings per the runbook.
5. **Test media:** copy OBS recordings over time (target ≥ 10), and point out Fridays with guest imams or unusual patterns.
6. **Labelling:** ≥ 30 Fridays (target 60), with the held-out third **blind**. About 3 minutes each.
7. **The colleague:** a written MIT grant (§13).

---

## 18. Questions for the owner (answered 2026-12-01 unless noted)

**Answers:**
- **Q1:** recommendation approved. The videos go online once cuts and sound are approved; subtitles are added after the owner reviews them. No hard deadline was given; *Claude's default:* aim for the same Friday evening.
- **Q2:** Part 1 ends **when the imam is fully seated**.
- **Q3:** the owner will label **about 60 Fridays** (≈ 3 hours, spread over a few weeks). The held-out third (≥ 20 of them, the most recent) is labelled blind. A second labeller is optional.
- **Q4:** the owner checks all subtitles himself (Arabic, Dutch, English).
- **Q5:** the camera shows **head and shoulders only**. Posture comes from head height and face-box position (§9.4), which this design already uses.
- **Q6:** the MacBook **can be reached remotely** for testing (screen sharing / SSH). Tier 3 runs and Mac debugging happen remotely.
- **Q7:** the owner is the named maintainer (30 minutes a month).

**The original questions:**

1. **Publishing timing.** Should the two videos go online as soon as cuts and sound are approved, with subtitles added after you've reviewed them (recommended; Friday's videos never wait for translation)? Or should they wait until the subtitles are approved too? And how soon after Jumu'ah should they be online: Friday evening, Saturday, or no rush?
2. **End of Part 1.** Should it end right after the imam's last words (+1 s, recommended), or continue the few seconds until he is fully seated?
3. **Labelling effort.** About 60 past Fridays (about 3 hours of marking, which gives a statistically solid 95%), or about 30 (about 1.5 hours, a weaker proof that leans on weekly monitoring)? Can someone else label 5 Fridays to check consistency?
4. **Subtitle reviewers.** Who checks the Arabic and the English subtitles? If nobody can check English, should English wait until someone can?
5. **Camera.** During the sitting between the two khutbahs, is the imam still visible on camera: whole body, head and shoulders, or mostly hidden by the minbar?
6. **MacBook access while building.** Can the MacBook be reached remotely for testing (screen sharing or SSH), or only when someone is at the mosque?
7. **Maintainer.** Will you be the named maintainer, with a 30-minute check once a month?
