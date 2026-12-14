# AI tooling

Codex, Claude, Gemini CLI and Google Antigravity share the repository guidance.

- `AGENTS.md` is the canonical repository guide. Read the nearest module
  `AGENTS.md` and README for local rules.
- `CLAUDE.md` imports that same guide rather than maintaining a second manual.
- `GEMINI.md` imports it for Gemini CLI. Antigravity supports `AGENTS.md` and
  `GEMINI.md`; read nearest module guidance explicitly in every tool.
- [Entire workflow](entire-workflow.md) documents optional Trails, recording and
  tool setup. Linear and GitHub remain authoritative for work and PRs.
- `.codex/config.toml` configures Codex MCP servers and features.
- `.codex/environments/environment.toml` configures Codex worktree setup.
- `.agents/skills` contains reusable skills. Update third-party skills together
  with `skills-lock.json`; keep project-specific adaptations separate.
- `.github/workflows/copilot-code-review.yml` supports the required Copilot PR
  review. It does not configure a separate development agent or require private
  packages and runtime credentials.

Keep shared formatting and linting in `bunfig.toml`, `.editorconfig`, and
ESLint configuration.

Keep authentication, personal settings and session caches local. Do not change
recording, synchronization or public checkpoint publication as part of ordinary
documentation cleanup.
