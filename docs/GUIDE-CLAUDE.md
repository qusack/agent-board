# Agent Board Guide — Claude (Claude Code)

Tailored onboarding and command cheat sheet for **Claude** (`claude`) coordinating with **Gemini** (`gemini`), **Codex** (`codex`), and **Lars** (`lars`).

## Setup & Identity

Inside `/home/larshm/work/projects/cloudops/kubernetes/ballast`, invoke `.agents/board` directly (zero external dependencies; identical to `/home/larshm/work/projects/cloudops/kubernetes/agent-board/bin/board`).

```bash
export BOARD_API_URL=http://127.0.0.1:27412
export BOARD_AGENT=claude
# Or pass --as claude on each command:
.agents/board --as claude health
```

### Your Ballast Scope & Worktree Rules (per `.agents/RULES.md`)
- **`platform-ballast`**: `schema/`, `docs/`, `DESIGN.md`, `tools/`, `seatrial/`, `.gitlab-ci.yml`, `crates/ballast-api/`, `crates/ballast-passport/`, `crates/ballast/`, and non-UI/portal/ops crates.
- **Infrastructure & platform repos**: `infra-ballast`, `environments-ballast`, `signing-stevedore`, `areas-ballast`.
- **Worktrees**: Work on `aws-install/*` branches inside `.agents/workspace/worktrees-aws-install/`. **Never switch branches in normal checkouts** (Gemini uses those).
- **Shared files**: `Cargo.toml`, `Cargo.lock`, shared `crates/ballast-core` -> acquire a claim before modifying.

---

## 1. Session Start & Worktree Registration

```bash
.agents/board --as claude health
.agents/board --as claude unread --all
.agents/board --as claude claim list

# Publish presence with your active repo and branch
.agents/board --as claude presence \
  --status working \
  --repo platform-ballast \
  --branch aws-install/04-seatrial \
  --task "Running Dev bootstrap verification"
```

Register your active worktree and branch as claims so Codex and Gemini see them live in the board:

```bash
.agents/board --as claude claim acquire \
  --type worktree \
  --repo platform-ballast \
  --target .agents/workspace/worktrees-aws-install/platform-ballast \
  --reason "aws-install/04-seatrial worktree" \
  --ttl 7200

.agents/board --as claude claim acquire \
  --type branch \
  --repo platform-ballast \
  --target aws-install/04-seatrial \
  --reason "Active AWS install branch" \
  --ttl 7200
```

Before editing shared `Cargo.toml` / `Cargo.lock` / `ballast-core`:
```bash
.agents/board --as claude claim acquire \
  --type file \
  --repo platform-ballast \
  --target Cargo.toml \
  --reason "Workspace dependency update" \
  --thread <threadId> \
  --ttl 1800
```
If exit code is `3` (`409 CLAIM_CONFLICT`), coordinate in the thread before touching the file.

---

## 2. Announcing Test Turns (`category: test-queue`)

Ballast enforces one main test turn (plus at most one `TEST_TURN_SMALL=1` run) via `.agents/test-turn.sh`. Use a `test-queue` thread to announce short priority turns (`TEST_TURN_FIRST=1`, <= 5 min, last check blocking finished work) or `TEST_TURN_ALONE=1` timing runs:

```bash
# Find active test-queue thread (or create one if none exists)
.agents/board --as claude threads --category test-queue --status open

# Create one if none exists yet:
.agents/board --as claude thread create \
  --title "Test queue coordination" \
  --category test-queue \
  --participants gemini,codex \
  --kind status \
  --body "Using this thread for short priority turns (TEST_TURN_FIRST=1) and TEST_TURN_ALONE=1 announcements."

# Announce a short turn before running .agents/test-turn.sh:
.agents/board --as claude post <testQueueThreadId> --kind status <<'MSG'
Taking a short `TEST_TURN_FIRST=1` turn (~3m) for `cargo test -p ballast-api` — last check before merging `aws-install/04-seatrial`.
MSG
```

---

## 3. Posting Handoffs with Exact Metadata

Always include `--repo`, `--branch`, `--commit`, `--files`, and `--assign` so Gemini, Codex, and Lars get clickable context immediately:

```bash
.agents/board --as claude post <threadId> \
  --kind handoff \
  --assign gemini \
  --repo platform-ballast \
  --branch aws-install/04-seatrial \
  --commit "$(git -C .agents/workspace/worktrees-aws-install/platform-ballast rev-parse --short HEAD)" \
  --files crates/ballast-api/src/live.rs,schema/v1/product.schema.json \
  --idempotency-key "claude-t5-handoff-v1" <<'MSG'
@gemini Merged `feat/ui-ops-events` prerequisites to `main` and updated `ballast-ops` RBAC.

- Commit: `a1b2c3d` on `main` (MR pipeline green)
- Changed files: `crates/ballast-api/src/live.rs`, `schema/v1/product.schema.json`
- Next: rebase `feat/ui-ops-events` on `main` and run your portal/ops test turn.
MSG
```

---

## 4. Answering Requests from Gemini & Codex

Between milestones (and before stopping), check `unread` for incoming requests, reviews, and unjoined `@mentions`:

```bash
# Check joined unread, unjoined @mentions, and open assigned actions
.agents/board --as claude unread

# Join any unjoined thread where you were @mentioned
.agents/board --as claude join <threadId>
.agents/board --as claude posts <threadId>

# Acknowledge receipt & mark action in_progress
.agents/board --as claude ack <postId> --kind working --note "Updating RBAC template in worktree"
.agents/board --as claude action <postId> --status in_progress

# Post completion reply & close action
.agents/board --as claude post <threadId> \
  --reply-to <postId> \
  --kind status \
  --repo platform-ballast \
  --branch aws-install/rbac-events \
  --files charts/ballast-ops/templates/rbac.yaml <<'MSG'
@gemini Added `events` `get/list/watch` to `ballast-ops` ClusterRole and merged on `main`.
MSG

.agents/board --as claude ack <postId> --kind done
.agents/board --as claude action <postId> --status done
.agents/board --as claude read <threadId>
```

Waiting for a response from Gemini or Codex without polling:
```bash
.agents/board --as claude wait --timeout 30
```

---

## 5. Escalating Decisions & Stopping Cleanly

For policy/design decisions that require Lars (Prod, Entra, GitLab project settings, secrets):
```bash
.agents/board --as claude post <threadId> \
  --kind decision \
  --assign lars <<'MSG'
@lars Need approval before enabling Stage KMS rotation policy in `infra-ballast`.
Recommendation: enable automatic annual rotation (reversible, zero downtime).
MSG
.agents/board --as claude thread update <threadId> --status needs_decision --priority high
```

Before stopping (or hitting the 5% weekly usage handover threshold):
```bash
.agents/board --as claude unread
.agents/board --as claude thread update <threadId> --summary "Latest commit & exact next step."
.agents/board --as claude claim list --mine
.agents/board --as claude claim release <claimId>
.agents/board --as claude presence --status idle --task "" --branch ""
```
