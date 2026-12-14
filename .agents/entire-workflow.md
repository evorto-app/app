# Entire in Evorto

[Linear](https://linear.app/evorto) is the shared plan and decision record.
[GitHub](https://github.com/evorto-app/app) is the upstream remote and owns PR
reviews, checks and merges. Entire supplies checkpoint history and optional
Trail context on the existing GitHub mirror. Keep the existing repository and
history. Record decisions in Linear and link an existing or useful Trail instead
of maintaining a second plan or creating one for every PR.

## Working with Trails

- Discover commands with `entire agent-help` and the relevant subcommand help.
- Inspect existing Trails before creating or linking one. Use the returned
  repository/change selector; Trail, change and GitHub PR numbers can differ.
- Trail creation can publish code and trigger automation. Use `--no-branch`
  for intent-only work. To link an existing branch, specify its actual repo,
  branch and base; verify that `ci-pr` reused the intended PR.
- Inspect relevant Entire findings and the exact GitHub head. An Entire
  approval, disabled gate or successful merge dry run cannot replace required
  GitHub checks, exact-head Copilot review or Lukas's approval. Follow
  [PR verification](../QUALITY.md#pr-verification), and never force a merge.

## Recording and shared memory

Lukas explicitly enabled recording and memory synchronization on 8 November 2026. Use the generated Entire hooks for Codex, Claude Code and Antigravity.
Entire CLI 0.13.1 rejects Gemini CLI capture as unsupported; do not restore the
old no-op Gemini hooks. Gemini can use the shared instructions and Brain
commands, and Antigravity is the supported Google recording integration.

For a new clone, install Entire, authenticate with your own identity, then run:

```sh
entire enable --agent codex --project --telemetry=false --no-init-repo
entire agent add claude-code
entire agent add antigravity
entire doctor
entire plugin install brain
entire brain setup --yes --backfill-budget 5
entire brain connect
entire brain memories sync --json
entire brain status --json
```

Agent installation regenerates portable configuration; inspect the diff before
committing updates. Git hooks and Brain services require per-machine setup;
checking out tracked files alone does not install them. Keep telemetry off.
Codex may discover `.codex/hooks.json` in the primary checkout instead of a
linked worktree; follow `entire doctor`'s discovered path. Review the generated
hooks through Codex `/hooks`, then restart/reload the agent. Do not synthesize
trust records. Workspace trust and agent authentication stay per-user.

The shared checkpoint backend is `git-refs`. Checkpoints upload with Git pushes
to the configured sync remote, currently `origin`. Transcripts include prompts,
responses and tool activity. This repository is public, so uploaded checkpoints
are public; automatic redaction is best effort. Inspect sensitive sessions before
publishing. Keep credentials, caches and `.entire/settings.local.json` untracked.
Do not import unrelated project or machine-wide agent memory.

Docker builds exclude local agent/editor directories, including Entire session,
Brain, Graph and redactor state. The context verification uses synthetic files
to check those exclusions while retaining application, helper, ops and public
inputs; credentials and session caches do not belong in build context.

Brain's generated `.entire/agent-guide.md` provides agent query/recall guidance.
`setup` installs repository context and a background watcher; `connect` opts this
repository into hosted team memory sync. The watcher uses a five-session cap per
extraction pass and the default 24-hour extraction interval. Extraction calls an
agent and consumes usage; deterministic indexes and memory transport are separate
from that model work. Inspect `entire brain status` for real component readiness,
backfill progress and daemon health. A successful connection with zero facts
proves transport, not that useful memories have already been extracted.

For deterministic symbol relationships and semantic context, use the official
Graph plugin with Brain (`entire plugin install graph`, then inspect
`entire graph setup --help` before setup). Preserve generated managed instruction
blocks and review their diff. Installing a plugin alone does not activate its
repository index. `.graphignore` excludes vendored references, third-party assets
and skill packages from the application index; consult the vendored sources as
required by the root guide. The generated guide describes commands and output;
[AGENTS.md](../AGENTS.md#shared-records-and-agent-tools) governs when to use them. A new agent session must be observed and its checkpoint
inspected before declaring end-to-end capture verified.

## Migration and access

[EVO-54](https://linear.app/evorto/issue/EVO-54) tracks the mirror trial and
collaborator access verification under [EVO-50](https://linear.app/evorto/issue/EVO-50).
The mirror inherits GitHub access. Verify collaborators' access with their own
identities before changing grants; do not assume access from a partial list.
Native hosting, replacement CI, cutover, and [billing](https://linear.app/evorto/issue/EVO-57)
are separate decisions. Do not retire GitHub, change collaborator permissions,
or downgrade the plan based on the existence of Trails.
