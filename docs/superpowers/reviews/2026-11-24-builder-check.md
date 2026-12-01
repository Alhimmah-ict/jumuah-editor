# Builder check: Jumuah Editor design (2026-11-24)

Open questions, ranked by how much a wrong guess would cost.

1. **Is the labelled test set available, and when?**
   The spec needs at least 30 labelled past Fridays and at least 4 original OBS recordings. Stage 0 exits on "30 Fridays labelled", and Stage 1 exits on a 95% held-out result. Who downloads the @alhimmah videos, and who labels them? Are the YouTube copies full, unedited streams (the spec says "verify")? Are the Fridays varied enough (guest imams, Arabic-only, Dutch-first) and do they come with different camera framings?
   *Why it matters:* the whole Stage 1 plan depends on this. If the labels arrive late, or the YouTube copies are re-encoded or trimmed, the segmentation work can't be tuned or proven. It would also force a plan that starts with a rule-based baseline and collects data first. The amount of held-out data (about 10 Fridays) is also small for proving 95%. Is "95% on about 10 Fridays" really the bar, or should it be a confidence bound?

2. **What does the camera actually show, and is the imam's posture reliably visible?**
   The design leans on pose estimation (sitting vs standing) as a primary signal. There is no description or sample of the framing: the imam behind a minbar, how much of his body is visible, whether he is occluded by the minbar when seated. Can I see 2–3 real recordings before committing?
   *Why it matters:* if the camera only shows head and shoulders, or the minbar hides his body, posture is weak and the plan must give more weight to audio/language/speaker signals and to the OBS hotkey markers. That changes Stage 1's architecture and effort. The spec says Part 1 ends when the imam "has sat down" and Part 2 starts as he "begins to stand", so the cut definition itself depends on posture being visible.

3. **Is the Mac-first requirement firm for development and testing, and how much MacBook access do I get?**
   Dev is on an Intel Windows laptop with no GPU, yet the production target is Apple Silicon with MLX, VideoToolbox and Metal. The spec admits Mac access is the biggest schedule uncertainty. Can I have a remote or regular Mac session, or only CI runners? Is the CPU-only Windows path (about 90 min per Friday) a real requirement or just best effort?
   *Why it matters:* it decides whether I develop ML pieces on CPU and port later, or need a Mac early. It also affects which ASR backends I build first, and whether Windows and Linux are tested seriously or only built.

4. **Who owns the owner-facing items that gate stages, and what is the fallback if they slip?**
   Stage 2 needs a Google Cloud project with an OAuth client and a YouTube quota. The 7-day refresh-token behaviour of an unverified "In production" app is unproven. Stage 3 needs an Anthropic key. There is also an unconfirmed licence on the colleague's code. Is anything in this list likely to block? Can I assume YouTube API quota and caption-upload permission are fine, or should Stage 2 plan for a manual upload fallback?
   *Why it matters:* it decides whether YouTube work can start in parallel with Stage 1 or must wait. If the colleague's code can't be reused, the reuse list in §13 becomes new work (OAuth, resumable upload, normalizer, phrase lists).

5. **Is the Claude model named in the spec real and available to this account?**
   The spec fixes `claude-opus-5-5`, a beta flag `server-side-fallback-2026-07-01`, a `fallbacks: "default"` option, and prices of $4/$20 per million tokens. I can't verify any of these from the document. Should I treat them as fixed, or confirm against the current API docs and pick the model myself?
   *Why it matters:* a wrong model ID or an unavailable beta fails every translation and metadata call at runtime, and the cost estimate ($1–2 a Friday) is built on those prices. If I'm free to choose, I can plan a configurable model setting with a tested fallback.

6. **What counts as "within tolerance" when the ground truth itself is subjective?**
   Tolerances are measured against the owner's own marks, pre-filled by the detector. That biases labels toward the detector (labels near the detector's proposal), which inflates the measured accuracy. Is it acceptable to label blind (no pre-fill) on the held-out third? Is one labeller (the owner) enough?
   *Why it matters:* it changes the labelling tool (a blind mode) and the credibility of the 95% gate. A pre-filled held-out set would pass a gate that production wouldn't.

7. **Is "Gate 2 uploads only; social is manual" confirmed, and what is in scope for the social clips in v1?**
   The decisions log says "a mix of automatic posting and prepared files", but G7 and the non-goals say nothing is auto-posted except YouTube. Also, "Arabic clips: Arabic subtitles with a Dutch line below" depends on all five subtitle tracks being good. Which wins?
   *Why it matters:* it settles whether any Meta/TikTok API work belongs in the plan. (I would assume none, per §5.)

8. **How many operators and machines, and does the app need to handle concurrent or repeat runs?**
   One MacBook is the only production machine. If a second person or machine could process the same Friday, project folders and the YouTube upload need locking and duplicate-upload protection. Can I assume a single operator on a single machine?
   *Why it matters:* it affects the dedupe and idempotent-upload design (a double upload would be public and visible).
