# The 9-stage review pipeline

A review process for any code change, written so it can be dropped into any product.
Run it after **any coding work that changes repository files** (app, server, scripts, or
config that affects behaviour) and before calling the work done or deploying it.

To use it in another product: copy the "Pipeline" section into that repo's `CLAUDE.md`
(or `AGENTS.md`), and fill in the "Product-specific values" table at the bottom.

---

## Ground rules (apply to every stage)

1. **Verify, never assert.** Turn every claim into a check you run, and read its output in the
   same turn before saying "done", "fixed" or "passes". A guard you have not seen fail is not
   verified. Prefer a live probe or the real artifact over reasoning about what the code should do.
   A gate that only checks what must be *absent* lets a feature vanish silently: assert presence too.
2. **Minimum code, surgical changes.** Every changed line traces to the request or a finding.
   Remove what your own change orphaned; never delete pre-existing code without an explicit yes.
3. **Tests assert behaviour, not formatting.** An assertion tied to source text breaks on a
   reformat, and loosening it removes the guard.
4. **No silent skips.** If a stage cannot run (tool, credential, network, reviewer unavailable),
   say which stage, why, and what local substitute you ran instead.
5. **No silent discards.** Every finding is either fixed or parked with a written ruling:
   `Ruling: <what was decided> — <why> — <what it costs if wrong>`.
6. **Reviewers are independent.** Give a reviewer the code, the requirements and the binding
   constraints, never your conclusion. Never tell a reviewer "do not flag X" or "at most Minor".
7. **Workers never review themselves.** An implementer never spawns its own reviewer and never
   commits; the coordinator commits and dispatches the review.
8. **Cost is surfaced first.** Before fanning out more than ~3 agents or a paid second-opinion
   pass (e.g. Codex), state the expected cost and get a yes.
9. **Anti-sycophancy.** On pushback, defend with evidence or own the mistake; no reflex agreement.

---

## Pipeline

### Stage 1 — Bloat audit (pre)
Before any other review, audit the diff and the files it touches for what AI coders
over-produce:
- dead code, helpers used once, middleman functions;
- safety checks for impossible cases, re-validation of already-validated data;
- "just in case" leftovers, settings nobody changes, speculative abstractions.

Investigate before flagging (watch for dynamic calls, reflection, string-built names).
Strip bloat **introduced by this change** now. Queue **pre-existing** bloat as questions for the
owner; never delete it without a yes.
Tool: `code-upgrade` skill → Bloat Audit (`~/.claude/skills/code-upgrade/bloat-audit.md`).

### Stage 2 — Baseline
- `git status` and the list of changed files.
- Run the unit tests and the build/type check for the touched area; record the exact result
  line (e.g. `194 files, 3143 tests passed`).
- For type checks, compare against a saved baseline of pre-existing errors so only *new*
  errors count.

### Stage 3 — Code review
A cold review of the whole diff against the base commit (what is in production, not a stale
remote branch), prioritising bugs, security and correctness.
Tool: gstack `/review` or a fresh code-review subagent given: the diff file, the requirements,
and the binding constraints.
Output shape: worst 3 issues first, then minor issues, then what works; every finding as
`file:line — problem — fix`.

### Stage 4 — Security review
Required when the change touches **auth, permissions, network input, storage, admin paths,
parsers, external URLs, secrets, payments/billing, webhooks or email**.
Tool: `/cso` (or a security-focused subagent).
Check at least: who can call each new route (session vs. public), rate limits, idempotency of
webhooks and payment events, what is logged or mailed (no secrets, tokens or codes), guessable
identifiers, and what an attacker gains by replaying or reordering events.

### Stage 5 — Adversarial challenge
A second opinion from a *different* model or tool that tries to break the change.
Tool: `codex` (`/codex` challenge); fallback: the closest available independent agent.
Keep it bounded (scope + token budget) and get the cost yes first.
Practical note: run Codex with `< /dev/null`, or it can hang waiting on stdin.

### Stage 6 — Consolidate findings
Merge all findings from stages 1–5, remove duplicates, classify:
- **Critical / Important**: must be fixed before completion.
- **Minor / P2 / P3**: fix if cheap, otherwise park with a ruling.
- **Pre-existing**: list for the owner, do not fix inside this change.
Write the list and every ruling to a ledger file (see "Ledger" below).

### Stage 7 — Patch + re-review (fix loop)
For each round:
1. Send the findings to the **same implementer** (it keeps its context), test-first:
   it writes the failing test, watches it fail, fixes, watches it pass.
2. The implementer runs the suite and the type gate and appends a section to its report.
3. The coordinator inspects the diff, re-runs the suite, commits.
4. Build a review package for **just that round** (base = commit before the round).
5. A **scoped re-review** (cheap-to-mid model): "Is each finding closed, with file:line
   evidence? Did the fix break anything nearby?" It does not wander into untouched code;
   new findings on untouched code go to the ledger, not the loop.

Repeat until every Critical/Important finding is closed.
Round cap: after 3 rounds on the same finding, escalate to a stronger model; after 5, stop,
write a ruling, and tell the owner. Past the cap, more rounds do not converge.

### Stage 8 — Bloat audit (post)
Re-run the stage 1 audit over the **final cumulative diff**. Fix rounds breed bloat
(orphaned helpers, dead branches from reworked fixes); clean it here so the final gate reviews
lean code. Same rules as stage 1.

### Stage 9 — Final gate: gstack `/review` + Cubic
1. gstack `/review` (pre-landing review) on the final branch, against the production base.
2. Cubic, from the repo root:
   ```
   cubic review --base <base-sha> --json > cubic-rN.json
   ```
   Cubic is stochastic. Re-run after **every** fix batch until **two consecutive rounds show no
   new P0/P1 findings**. Any fix resets the counter to 0.
3. P0/P1 findings block completion unless fixed, or documented as a pre-existing/architectural
   deferral with a concrete follow-up.
4. A finding that was parked earlier at a lower priority but comes back as P1 gets re-judged on
   its merits. Reversing an earlier ruling is fine; write the reversal in the ledger.

---

## After the pipeline: deploy gates

The pipeline ends at "ready to deploy", not at "deployed".
1. **Owner go**, explicitly, for each deploy. Approval for one step does not carry to the next.
2. **Every external prerequisite proven live first**: e.g. a mail sender actually accepted a
   test send, webhooks registered, config IDs created. Changes at external providers can take
   hours to propagate (Microsoft 365 app permissions took ~2 h); poll, don't assume.
3. **Backups before touching production**: database dump, the current build artifact, the env
   file. Write down the rollback line.
4. **Deploy the reviewed commit only**: fast-forward the production branch to it; never copy
   whole source files onto the server.
5. **Check every deliverable separately.** An API deploy does not publish a static site; config
   values read at start-up need a restart; a restart flag that re-reads the shell environment
   can wipe values the process manager holds.
6. **Post-deploy checks**: health endpoint reports the new commit (from inside and outside),
   key public endpoints return the expected data, error log has no new lines, the live site
   matches the release byte for byte (`md5` of live vs. repo).
7. **Live acceptance tests** with the owner for anything involving money or real users
   (a real purchase, an upgrade, a refund), as owner stop points.

---

## Ledger

Keep one ledger file per plan (git-ignored scratch, e.g. `.superpowers/sdd/<plan>/progress.md`).
It is the recovery map when an agent session runs out of context. Write to it after every step:
- task completions: `Task N: complete (commits abc1234..def5678, review clean)`
- every ruling and every parked finding
- every Cubic round and its P0/P1 count (`clean 1/2`, `clean 2/2`)
- deploys: commit, backups, env changes, check results, rollback line

After a context reset, trust the ledger and `git log` over memory.

---

## Model choice (when agents do the work)

| Role | Model tier |
|---|---|
| Implementer, plan text contains the full code | cheapest |
| Implementer, prose spec, 1–2 files | mid |
| Implementer, multi-file / judgment | standard–strong |
| Task reviewer | mid (floor) |
| Scoped re-review of a small fix | cheap–mid |
| Whole-branch final review, gstack `/review` | strongest available |
| Fix-loop rounds 4–5 | one tier above the stuck implementer |

Always name the model explicitly; an omitted model inherits the (usually most expensive)
session model. Hand artifacts over as files (brief, report, diff package), not pasted text.

---

## Product-specific values (fill in per product)

| Item | This product |
|---|---|
| Base commit = what runs in production | |
| Test command | |
| Build / type-check command + baseline file | |
| Paths that always need stage 4 (security) | |
| Production deploy steps (incl. static site, if separate) | |
| Health endpoint that reports the commit | |
| Backup commands + rollback line | |
| Owner stop points (live money, store submissions, account-wide settings) | |
| Things that must never appear in user-facing text or logs | |
