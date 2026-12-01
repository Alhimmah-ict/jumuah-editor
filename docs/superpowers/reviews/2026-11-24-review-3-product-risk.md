# Review 3: Product risk (skeptical senior product engineer)

## Top 3 problems

1. **The project is sized for a staffed product team but run by volunteers.** Five subtitle tracks, YouTube, four social platforms, a Python/Electron/ML stack on three OSes, and a 30-Friday labelling programme add up to far more than "8-11 weeks part-time". After delivery nobody owns the maintenance (yt-dlp, model pins, Electron, OAuth, API model IDs). The most likely failure is a project that is 70% done, or one that works for 3 months and then rots.
2. **Operator time per Friday is never budgeted, and it is probably 60-120 minutes.** Gate 1 spans cuts, sound A/B, sync, five subtitle tracks, clips and metadata. Gate 2 adds another review. Nobody is budgeted to review Arabic, Dutch and English subtitles of religious content. Real behaviour: people click "approve" without reading, which defeats the gates, or the pipeline stalls on Friday evening.
3. **The 95% gate is statistically weak and partly self-referential.** There are about 10 held-out Fridays, so 95% means 10/10 and the confidence interval is huge. The tolerances are Claude's own. The labels are pre-filled by the detector, which creates anchoring bias. The test set (YouTube copies) is not the production input (OBS recordings, only 4 of them).

## Findings

1. [Critical] §12 / "Rough effort" — The estimate is not credible. Stage 0 alone (3-OS installers, uv first-run, JSON-RPC, CI, labelling UI, 30 labelled Fridays) is several weeks. Stage 1 combines an HSMM, pose, LID, diarisation, DeepFilterNet, SyncNet, OBS, a review UI and rendering. Scenario: week 12, stage 1 is still tuning, stages 2-4 are never started, and the mosque has nothing in use. Improvement: re-plan so that a usable end-to-end MVP ships first (see "Proposed cuts") and each stage ends in something the mosque runs every Friday. Estimate in ranges with an explicit 2x risk factor on stage 1.

2. [Critical] §9.9/§9.11/§4 G9 — Operator time is not budgeted, and the gates are heavy. Scenario: the ICT volunteer has the Friday-evening slot after prayer, and a full Gate 1 (listen to cut points, A/B sound, sync, scan 5 tracks, clips, metadata) takes an hour or more, so he clicks through. Improvement: define a time budget (e.g. under 15 min on a normal Friday). Gate 1 should open on a "needs attention" list: flagged cuts only, with everything else collapsed to "OK, defaults". Subtitles and clips must not block Gate 1 (see #3).

3. [Critical] §9.10/§12 — Subtitles, social and YouTube captions sit on the critical path of the approval flow. Scenario: the translation of Part 1 is late or refused, so publishing waits, and the khutbah (time-sensitive, ideally online Friday evening) goes out days late. Improvement: make publishing of the two videos independent of subtitle completion. Publish first, then add captions asynchronously as a "Gate 3 / later" step. Captions can be uploaded after the fact.

4. [Critical] §10 — The 95% definition is statistically weak. Held-out is about 10 Fridays of 30. Observing 10/10 gives a 95% lower confidence bound of roughly 74%. Scenario: the gate passes on 10/10, and in production 1 Friday in 6 needs correction, which is fine only if flagging works, yet "success" is defined without flagging. Improvement: restate the goal as "100% of bad cuts flagged AND at least 90% need no touch", report confidence intervals, and use leave-one-out/cross-validation over all labelled Fridays. Labels must be made WITHOUT pre-fill on a subset to measure anchoring bias. Include at least 10 real OBS recordings, not 4.

5. [Important] §10 — The test set is mismatched. YouTube copies (compressed, possibly with the pre-roll trimmed, possibly edited) differ from OBS originals (the production input). The guest-imam variants the doc says occur "sometimes" will be about 1-3 in 30 Fridays, so the HSMM is barely validated on them. Improvement: seed labelled guest/odd cases deliberately, and run the segmentation as a hybrid with a simple fallback (see #6).

6. [Important] §9.5 — The HSMM over five learned signals is over-engineered relative to the problem. The structure is rigid (a silence plus a posture change plus an Arabic-to-Dutch language switch). Scenario: the tuning debt (priors, emission calibration, per-signal bugs) eats stage 1, and an error in one pose model (camera angle changes) causes a quiet failure. Improvement: ship a rule-based detector first (language switch Arabic->Dutch plus the longest gap, plus the "Inna al-hamdu" anchor). Add posture as a veto/refiner only if the rule-based detector misses the 95% on the labelled set. Let the data justify each signal.

7. [Important] §9.12 — YouTube realities. Quota: caption inserts cost about 400 units each, and uploads about 1,600. Five captions plus 2 uploads is roughly 5,200 units; that is under 10,000 but leaves little room for retries and description updates (verify). An unverified OAuth app that uses sensitive scopes (youtube.force-ssl, upload) shows a warning, and Google can restrict or expire it; a new project's uploads via the API may also be locked private until an audit (verify). Scenario: first publish forces videos to private, and the ICT person has to fix it in Studio each week. Improvement: run the OAuth/upload/private-lock spike in Stage 0 before building anything else on top, not in stage 2. Make "download files and upload manually in YouTube Studio" a first-class fallback, since Studio accepts SRT/VTT.

8. [Important] §9.8 — LLM translation of religious content. Opus-class models can paraphrase hadith, render "Allah"/"Rabb" incorrectly, or add commentary. The doc locks Quran cues but says nothing about hadith, which are numerous in khutbahs and never mapped to a source. Scenario: a mistranslated or invented hadith attribution is published on the official channel under the mosque's name, and nobody on the team can check Arabic, Dutch and English. Improvement: add a hadith policy (no attributed translation without a verified source; mark as "unverified translation"). Name a human reviewer of record per language. Mark every machine-translated cue visually, plus a "machine translated" line in the YouTube description. Drop the English track from v1 unless someone can review it.

9. [Important] §9.8 — Quran matching is fuzzy against ASR output that is poor on reverberant recitation (the doc admits this in R5). Scenario: a false positive swaps in the wrong verse as "canonical", which is worse than a plain ASR error because it looks authoritative and is locked. Improvement: require a high match threshold plus a length minimum, show the matched sura:aya reference next to the cue, and let the operator confirm in one click. Treat "no match" as plain ASR text marked unverified. Check the Tanzil/translation licences before building (CC BY with "do not alter" terms, a verify item).

10. [Important] §9.13 — The social package is the least realistic part. Nothing is posted automatically, so every week someone manually posts four clips to four platforms (about 20-40 minutes). The crop-follows-imam, burned-in Arabic/Dutch and LLM clip picking each need tuning. Religious clips cut out of context are also a content risk (a selected sentence misrepresents the sermon). Improvement: cut it from v1 to a simple output: one 9:16 clip per Friday (or just a WhatsApp text with both links), picked by the operator by dragging in/out. Decide after 8 weeks of real use whether anyone actually uses it.

11. [Important] §14/§9.3 — Maintenance burden after delivery is not owned. yt-dlp breaks every few weeks, and bot checks make YouTube downloads unreliable. Electron, uv-pinned wheels, MLX, ONNX models, the Claude model ID (`claude-opus-5-5`, a beta header `server-side-fallback-2026-07-01`) and Google API changes all rot. The colleague's app was "never used" - a warning sign. Improvement: drop the yt-dlp input from v1 (OBS and local file are enough; the mosque has the originals), or isolate it as an optional plugin. Name an owner and a monthly maintenance slot, pin everything, add a "health check" self-test in the app, and write a 1-page runbook (what to do when the engine breaks on a Friday).

12. [Important] §9.2/§7 — Install and ops fragility on the production MacBook. A 4-6 GB first-run download via uv, unsigned ad-hoc builds requiring Open Anyway, no auto-update on macOS, an app that must be running at 13:00-14:30 alongside OBS (which has priority) and the same MacBook doing the encode. Scenario: macOS updates silently quarantine the helper binaries, or the Mac sleeps or reboots, and the Friday run fails. Improvement: add a "no-op safe" mode: if the app does not run, the plain OBS file is still uploaded as today. Document a manual fallback process. Check energy settings and test the OBS and app combination on one real Friday in Stage 0. Consider a signed build (the EUR 99/year is trivial against the support cost).

13. [Important] §9.15 / §6 — Privacy. Recordings stay local, but the transcript of a sermon goes to Anthropic, and the audience in the video (congregation, children in view?) is not discussed. Voice enrolment of imams (biometric voice embeddings) is personal data under the GDPR and a Dutch mosque is in the EU. Scenario: a guest imam or congregation member objects. Improvement: add a short privacy note: consent from enrolled imams, the embeddings stored locally only, a camera-framing rule to avoid showing worshippers, and a mention of the Anthropic data processing terms (verify retention). Drop voice-match imam naming; a dropdown with a default is enough.

14. [Minor] §9.7 — Lip-sync (G4) is an option the owner says is "stable for now". SyncNet is a heavy, fragile dependency (the colleague's own hardcoded path broke it). Improvement: ship only a manual slider and a remembered offset in v1. Automatic measurement is deferred until a real drift shows up.

15. [Minor] §9.14/§9.16/§9.1 — Scope in the periphery: transcript DOCX/PDF, an accuracy dashboard, menu-bar/start-at-login, retention policies, a thumbnail editor, Linux .deb and AppImage. The mosque uses one MacBook. Improvement: cut Linux, Windows packaging (keep Windows dev only), DOCX/PDF, and the thumbnail editor (a fixed template is enough). Keep the retention default as a simple "delete proxy after 30 days".

## Proposed cuts and reshaping (summary)

- v1 = OBS file -> auto-cuts with flags -> Gate 1 (cuts, sound only) -> render two MP4s -> Gate 2 -> YouTube upload. Target: under 15 minutes of operator time. Run it for 4-6 Fridays.
- v1.1 = Dutch Part 2 subtitles (Dutch ASR is the strong case) with an editor; captions uploaded after publishing.
- v1.2 = Arabic Part 1 subtitles plus Dutch/English translation, with Quran locking and a hadith policy.
- v2 = social clips, lip-sync measurement, Windows/Linux builds.
- Missing from the doc: a Friday-day runbook; a manual fallback; a named maintainer; a rollback/"unpublish" path; a duplicate-upload guard (YouTube resumable uploads that re-run after a crash); a time-critical SLA (is it needed on Friday evening or by Saturday?); a test of OBS and the app together under load; a clear owner for subtitle review.

## Claims to verify

- YouTube Data API unit costs (upload about 1,600, captions.insert about 400, thumbnails.set 50) and the 10,000/day default.
- Whether videos uploaded via an unverified API project are locked to private until an audit, and the unverified-app refresh-token behaviour in production vs testing status.
- Hybrid MP4 chapter markers in OBS 30.2+, and whether markers are readable by ffprobe.
- Tanzil licence terms (CC BY 3.0 with no-alteration conditions) and the licences of the Dutch and English translations.
- Silero VAD behaviour on recitation; DeepFilterNet's effect on recitation.
- The claude-opus-5-5 model ID, the $4/$20 pricing and the server-side-fallback beta header.
- Whether the @alhimmah YouTube copies are full unedited streams.
- GDPR status of voice embeddings, and Anthropic API data-retention terms.

## Owner decisions to revisit

- G9 "two approval gates" combined with the full scope behind them (G5 five tracks, G7 four-platform social): the gates are fine, but the scope in Gate 1 makes them unworkable for volunteers. I do not challenge the gates, only the Gate 1 content (move subtitles and clips out of the blocking path, see findings 2 and 3). This is a proposal on sequencing, not a reversal.
- G10 three-OS desktop app: with one production MacBook the evidence is strong that Windows/Linux packaging adds cost without a user. Suggest macOS first and the other two as "best effort, dev only".

## What is strong

- The anti-goals (§6) and the "never silently guess, flag instead" principle are right.
- The original recording is never modified, and renders only happen after approval.
- Quran text is canonical and never machine-translated.
- The evaluation-first programme (§10): labelled data, a held-out set, production monitoring.
- Keeping the final-render checks (loudness, drift, clipped-word VAD) as automatic render failures, and reusing none of the colleague's broken parts.
