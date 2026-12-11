# RESUME HERE: Jumuah Editor planning (updated 2026-11-27)

## How to resume
- **Same conversation:** open a terminal in `C:\Users\SCO LAPTOP\Desktop\development\JUMUAH EDITOR` and run `claude --continue`, or use `/resume`.
- **New session:** say "Resume the Jumuah Editor plan". Claude reads this file first, then the design doc.

## Where we are
1. Brainstorming with the owner: **done** (decisions in the design doc, §15).
2. Design v1 written on 2026-11-24.
3. **Reviews done** (reports in `docs/superpowers/reviews/`):
   - builder check
   - review 1: detection & media
   - review 2a: packaging
   - review 2b: CI, security & licences
   - review 3: product & risk

   Opus/Fable reviewer subagents kept stalling in this environment (watchdog, 600 s). The Sonnet runs with short, incremental reports worked. See `reviewer-prompts.md`.
4. **Design v2 approved by the owner on 2026-12-01** (automatic lip-sync added). The Stage 0 plan is written: `plans/2026-12-01-stage-0-foundations.md`. Three plan reviewers ran on 2026-12-01 (reports `reviews/2026-12-01-plan-review-*.md`). Plan v2 has all 36 review findings folded in. Next: the owner reviews the plan, picks an execution method, and starts the Day-1 owner requests (O1–O6).

## Next steps (in order)
1. (Done on 2026-12-01: answers are in §18.)
2. Update the design doc with the answers. Remove the "pending §18" markers, and update §10 if Q2/Q3 change the tolerances or gates.
3. Hand over the doc with a short list of Claude's calls (§15) to check. **The owner approves the design.**
4. Invoke `superpowers:writing-plans` and write the implementation plan, Stage 0 and Stage 1 in full detail.
5. **Owner's standing rule:** at least 3 independent critical reviewer agents review the implementation plan. Use Sonnet, short incremental reports and no web lookups, which avoids the stalls. Fold in the improvements, then present the plan.
6. The owner approves. Start Stage 0 with the 30-minute tooling check on the Windows laptop.

## The 7 open questions (§18)
1. **Publishing timing.** Publish the videos once cuts and sound are approved and add subtitles later (recommended), or hold them until the subtitles are approved? And how soon after Jumu'ah should they be online?
2. **End of Part 1.** Right after the last words + 1 s (recommended), or until the imam is fully seated?
3. **Labelling effort.** About 60 Fridays (≈3 h, solid proof) or about 30 (≈1.5 h, weaker)? Can a second person label 5?
4. **Subtitle reviewers.** Who checks Arabic and English? Should English wait if nobody can?
5. **Camera.** During the sitting, is the imam visible: whole body, head and shoulders, or hidden?
6. **MacBook access while building.** Remote (screen sharing/SSH), or only on site?
7. **Maintainer.** Is the owner the named maintainer, with 30 minutes a month?

## The owner can do these anytime (design doc §17)
- **IT:** path exclusions (install folder plus `%LOCALAPPDATA%\Jumuah Editor\`).
- **Google Cloud:** a project, YouTube Data API v3, a Desktop OAuth client. **Submit the YouTube API audit form early**, because uploads from unaudited projects stay private.
- **Anthropic:** an API key (needed from Stage 2).
- **OBS:** the WebSocket server with a password, "Automatically record when streaming", and the recording folder.
- Copy OBS recordings over time (target ≥ 10), and note which Fridays had guest imams.
- A written MIT grant from the colleague for reusing his KhutbahEditor code. Without it, those parts get rewritten.

## Key facts
- The colleague's repo (reference only): github.com/Frequence-xx/KhutbahEditor. Re-clone it into the session scratchpad if needed.
- The owner's code-review process: `9-stage-review-pipeline.md` in the project root applies to every code change.

## EXECUTION STATUS (updated 2026-12-10)
- **Stage 0 is being executed in subagent-driven mode** on git branch `stage-0` (pushed to the public repo https://github.com/Alhimmah-ict/jumuah-editor).
- **Ledger (the source of truth for progress):** `.superpowers/sdd/2026-12-01-stage-0-foundations/progress.md` (git-ignored). On resume, read it first, together with `git log --oneline`.
- **Done and reviewed:** Tasks 0–16, 17a (tier-1 CI), 17L (GPL obsws-python replaced), 17b (nightly provisioning CI), 18 (test media: 55/70 YouTube + 10 OBS originals imported) and 18T (engine TLS via OS trust store — fixed a real first-run ffmpeg download failure on the owner laptop). Windows + Linux CI green; macOS hosted runners have never started (capacity) — re-check before Task 20.
- **Waiting on the owner:**
  - Task 18 follow-ups: consent for `--cookies-from-browser` (15 videos left after a YouTube bot check), guest-imam Fridays, the 2025-07-04 files, the 5-file Label-view spot-check (docs/stage0/test-media.md)
  - O3 (Google Cloud project, YouTube API, OAuth client, audit form) → Tasks 19a/19b
  - O5 (MacBook OBS WebSocket and remote access) → Task 20
  - O4 (the colleague's MIT grant) → Stage 0 exit
  - O1: IT must also allow the packaged app. Windows blocks `app/release/win-unpacked/Jumuah Editor.exe` ("Access denied").
- **After that:** the final whole-branch review (see the ledger's deferred minors), then finishing the branch.
- **How to resume:** say "Resume the Jumuah Editor plan", then re-invoke `superpowers:subagent-driven-development`.
- **Subagent models:** Sonnet for implementers and reviewers. Opus/Fable subagents stalled here, and a Sonnet implementer stalled once too; resuming it with SendMessage worked.
