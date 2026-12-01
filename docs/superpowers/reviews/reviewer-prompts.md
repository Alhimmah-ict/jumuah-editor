# Reviewer prompts for the Jumuah Editor design (v2, 2026-11-26)

The first run on 2026-11-24 used web lookups and long reports. All three critical reviewers stalled (watchdog: no progress for 600 s) before writing anything. The builder check finished, and its report is in this folder.

v2 avoids those stalls:
- no web lookups;
- no extra files;
- the report is written in small steps;
- the report is short.

If a report in this folder is missing, dispatch that reviewer with the COMMON block followed by its own block.

## COMMON

You are a critical reviewer of a software design document. Work fast and write as you go.

Read ONLY this file: C:\Users\SCO LAPTOP\Desktop\development\JUMUAH EDITOR\docs\superpowers\specs\2026-11-24-jumuah-editor-design.md

Do NOT do any web searches or fetches, and do not read any other file. If a claim needs outside verification, list it under "Claims to verify" instead of checking it.

**Context.** "Jumuah Editor" is a cross-platform desktop app (Electron + React UI, Python engine). It splits the recorded Friday khutbahs of a Dutch mosque into an Arabic Part 1 and a Dutch Part 2, cleans the sound and optionally fixes lip-sync. It also makes editable subtitles (Arabic, Dutch, English), publishes to YouTube and prepares social clips, with two human approval gates. The target is that at least 95% of Fridays need no correction to the cut points.

**Binding decisions.** Decisions marked "(owner)", and those listed under "By the owner" in §15, are binding. Only challenge one if you have strong evidence, and do it in a separate section, "Owner decisions to revisit". Everything else is open to criticism.

**Write your report in steps** to the path given below, so your progress is saved even if you are interrupted:
1. As soon as you have read the doc, create the file with a "## Top 3 problems" section: worst first, 2–4 lines each.
2. Append "## Findings": up to 15 findings, ranked. Give each as: [Critical/Important/Minor] §section — the problem — a concrete failure scenario — a specific improvement (2–4 lines each).
3. Append "## Claims to verify", then "## Owner decisions to revisit" (or "none"), then "## What is strong" (at most 5 bullets).

Keep the whole report under about 180 lines, and keep your reasoning between steps brief. Then reply with a 10-line summary.

## Reviewer 1: Detection & media accuracy (model: sonnet; opus subagents stalled 3x in this environment, sonnet runs finished in under 1 min)

Report path: C:\Users\SCO LAPTOP\Desktop\development\JUMUAH EDITOR\docs\superpowers\reviews\2026-11-24-review-1-detection-media.md

**Your angle:** will this design reach 95% or better correct splits and good sound? Scrutinize:
- the signals and the segmentation model (§9.4–9.5)
- the boundary rules and the flagging
- the evaluation method and tolerances (§10): test-set size and statistical power, label bias, leakage
- the sound chain (§9.6)
- the lip-sync measurement (§9.7)
- frame-accurate rendering (§9.10)
- subtitle timing and Quran matching (§9.8)

Look for missing failure modes, for example: reverberant mosque audio, audience noise, the imam partly hidden by the minbar, camera auto-exposure or zoom, guest-imam variants, late-starting recordings. Look also for simpler or more robust alternatives.

## Reviewer 2: Platform & delivery engineering (model: sonnet; see the note on reviewer 1)

Report path: C:\Users\SCO LAPTOP\Desktop\development\JUMUAH EDITOR\docs\superpowers\reviews\2026-11-24-review-2-platform-delivery.md

**Your angle:** will this build, install, run and update on these three systems?
- macOS on Apple Silicon, unsigned.
- Windows x64, including an IT-managed laptop where the Defender ASR rule "block executables unless they meet a prevalence, age or trusted-list criterion" is enforced.
- Linux.

It is developed on that same Windows laptop: Intel i5-1135G7, 16 GB of memory, no NVIDIA GPU.

Scrutinize:
- the Electron + Python architecture (§9.1)
- first-run setup with uv (§9.2): portable Python, MLX/CUDA/CPU wheels, model downloads, macOS quarantine and ad-hoc signing of downloaded binaries, Windows ASR
- the ffmpeg builds and hardware encoders on each platform
- the performance budgets
- IPC and the media protocol
- the OBS websocket integration
- auto-update without signing
- the CI matrix and packaging (§11)
- security (§9.15)
- licence compliance for a public MIT repo (models, GPL ffmpeg, Quran texts)
- storage

Identify what will break and propose concrete fixes.

## Reviewer 3: Product, scope & risk, adversarial (model: sonnet)

Report path: C:\Users\SCO LAPTOP\Desktop\development\JUMUAH EDITOR\docs\superpowers\reviews\2026-11-24-review-3-product-risk.md

**Your angle:** act as a skeptical senior product engineer whose job is to find why this project would fail for a small mosque team, even if the code works. Scrutinize:
- whether the weekly workflow fits a volunteer-run mosque: OBS stops → analysis → Gate 1 → render → Gate 2 → YouTube and social
- how much operator time each Friday costs
- the stages, their exit criteria (§12) and the effort estimate
- the realities of YouTube OAuth, quota and captions (§9.12)
- LLM translation of religious content, and the handling and attribution of Quran and hadith (§9.8)
- how realistic the social package is (§9.13)
- privacy
- the maintenance burden after delivery, including the yt-dlp dependency
- what can be cut without hurting the goals, and what is missing

Propose concrete changes.

## Builder check (done 2026-11-24; prompt kept for reference; model: sonnet)

You are a talented software engineer, experienced with cross-platform desktop apps (Electron + Python) and audio/video ML pipelines. You've been handed a design document and asked to put together a plan to build what it describes. You will not be able to talk to the person who wrote it.

Read the design doc above.

Report only the questions you'd still need answered before you could plan this well: places where you'd have to guess, and a wrong guess would matter. For each, give the question and why the answer changes the plan. Rank them by importance.

Skip anything the document explicitly leaves to the builder, and anything you could reasonably decide yourself. Skip nitpicks about wording. If nothing important is left, say "nothing important left".

Write your answer to docs/superpowers/reviews/2026-11-24-builder-check.md.
