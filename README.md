# Evorto

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) and is maintained on Angular 22 with Bun-first tooling.

## Product and engineering guides

- [Product](PRODUCT.md) defines the requirements and distinguishes replacement scope from later work.
- [Feature map](docs/product/features.md) shows where to start each workflow, what to verify and what is missing.
- [Permission map](docs/product/permissions.md) explains who may act, the scope of each grant and where it is enforced.
- [Architecture](ARCHITECTURE.md) describes the implementation. [Quality](QUALITY.md) covers verification and release checks.

The former root [application review queue](docs/archive/APPLICATION_REVIEW_QUEUE.md)
is a historical snapshot. The [latency playbook](infrastructure/scaleway/LATENCY_IMPROVEMENT.md)
now sits beside [monitoring](infrastructure/scaleway/LATENCY_MONITORING.md).

## Prerequisites

- Bun 1.4.5 runs the package manager, formatter, development tools, tests and application.
- Docker Compose 2.24.0 or later is required for the local Docker-backed runtime and E2E flows.

Docker image builds compile Angular and ops with native builder tools, then
assemble the runtime with target-platform Bun and a separate production
dependency install.

## Local Environment Files

This repo uses three local env files:

- `.env` — untracked developer secrets
- `.env.dev.local` — tracked shared default dev config
- `.env.dev` — generated worktree-specific overrides via `bun run env:runtime`

Codex and T3 Code share a dependency setup script. It installs frozen
dependencies, copies a missing `.env` from the primary checkout with
owner-only permissions, and leaves an existing `.env` untouched. Set
`FONT_AWESOME_TOKEN` in the primary checkout's `.env` before creating a worktree. For an existing worktree, add
it to that worktree's `.env` or export it for registry access. Setup does not start Docker or generate `.env.dev`.

In T3 Code, open **Settings → Code → Projects → Actions** for Evorto and import
the **Setup Worktree** action from `t3.json`. It runs after worktree creation and
finishes before the agent starts. If the worktree predates the setup script,
the action runs the copy from the project checkout. Run the same action
manually to set up an existing worktree.

Local package commands use `bun run env:run -- <command>` to resolve their own
environment instead of reading `.env.dev`. Each command retains caller-provided
values ahead of `.env.dev.local`, generated runtime defaults, and `.env`. The
resolved environment stays in memory, and the command replaces the resolver
process so signals and exit status remain native. `env:runtime` still atomically
writes an owner-only `.env.dev` for standalone inspection.

Use `.env.example` as the no-secret checklist for values that must be copied
into `.env` or exported before Docker can start. `bun run docker:check` reports
which required values are still missing before any Docker containers are
stopped, reset, or started.

`bun run docker:start` resets the local database and seeds upcoming events
relative to today. Open **Welcome evening** for a free registration walkthrough.
[Pause the demo](helpers/README.md#pause-the-demo-for-playwright) before
running Playwright on the same ports. Playwright creates its own stack with
fixed dates. Use `bun run docker:resume` to restart the paused demo.

Use `bun run docker:ps` to inspect the generated worktree Compose project.
Bare `docker compose ps` does not resolve the worktree runtime environment, so
it can show an empty project even while the isolated stack is running.

`.env.local`, `.env.runtime`, and `.env.ci` are unsupported in this repo.

## Git workflow

Use feature branches and GitHub PRs with ordinary Git and the GitHub CLI or
website. Follow `AGENTS.md` for the Linear issue-first workflow, verification,
and review requirements.

For multi-phase changes, use [GitHub stacked PRs](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests)
with one reviewable branch per phase, based on its immediate predecessor. The
optional `gh stack` extension provides local stack management; it is not a
project dependency.

## Release documentation

We use Knope for release notes.

- Include the [required change file](QUALITY.md#release-and-change-files) in every PR.
- Target the single package as `default` in change-file frontmatter, followed by
  the appropriate `patch`, `minor`, or `major` change type.
- Do not rely on conventional commits or PR titles as release documentation.
- Knope Bot prepares the version, changelog, and GitHub draft in the
  `knope/release` pull request. After that pull request merges, the release
  workflow publishes only the exact draft whose tag points to the merged commit
  and only after production provider certification passes. Do not manually
  publish the draft or run a second release command around this gate.

## Development server

To start a local development server, run:

```bash
bun run dev:start
```

The dev server uses the live clock by default. If you seeded with an explicit
`E2E_NOW_ISO`, pass the same value when starting it.

Once the server is running, open the local URL printed by the Angular dev
server. To inspect the resolved origin separately with the same environment
overrides, run `bun run env:run -- printenv BASE_URL`; `.env.dev` may be absent
or stale. The application automatically reloads when source files change.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
bun run dev:ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
bun run dev:ng generate --help
```

## Building

To build the project run:

```bash
bun run build:app
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Shared Mac verification slot

Use `bun run verify:local` for the full gate on macOS, or
`bun run verify:local:baseline` for the complete browser baseline alone. Both
reserve the same per-user slot across worktrees and use the registered dev
Auth0 origin at `http://localhost:4200`. Keep the generated ports for other
work. The wrapper provisions disposable PostgreSQL for the full gate without
reusing a retained worktree database and uses a fresh Compose project for each
browser run. It requires a local Unix Docker endpoint and checks the port and dev
callback before building or seeding. Running Evorto worktree or verification
containers can block the gate even without a port conflict (except the recognized
Stripe listener). Other Docker projects can keep running unless they occupy a
required port. If busy, wait or switch to non-Docker work;
do not stop another job or restart Docker. An interrupted run keeps the slot
while its owned processes and Docker stack settle, up to 310 seconds. If the
timeout is reached, the process group is killed and Docker resources may remain;
check for owned leftovers before retrying. The lower-level commands below do not
take the shared slot by themselves.

In Conductor, add a local-only, manual **Run full local gate** action with
`bun run verify:local`. Leave action run mode Concurrent; Nonconcurrent stops
actions in other workspaces rather than waiting. In Codex, call the same
command from the PR worktree. Do not start Docker from either setup hook.

## PR checks and the optional full local gate

Formatting uses Bun's built-in `bun fmt` through `format:write` and
`format:check`. Its Angular parser override and vendored-reference exclusions
live in `bunfig.toml`; shared indentation and quote preferences remain in
`.editorconfig`. Standalone Prettier and its Tailwind plugin are not required.
`eslint-config-prettier` only disables conflicting ESLint formatting rules.

Run relevant tests locally and record the results and any gaps. Keep a PR in
draft during iteration. Marking it ready starts the full hosted PR Quality gate;
the required `CI/gate` must pass before merge. Use auto-merge only after merge
approval. The hosted gate does not include the full Playwright product baseline:
run the affected browser cases locally when needed.

For a full local run on macOS, use `bun run verify:local`. It owns the shared
slot, checks the checkout and callback origin, and provisions isolated test
services. The individual checks below assume you have already arranged their
prerequisites, including a disposable PostgreSQL instance.

```bash
bun install --frozen-lockfile
bun run release:validate
bun run format:write
bun run format:check
bun run lint
git diff --exit-code
test -z "$(git status --porcelain=v1)"
bun run test:unit:server
bun run test:unit --watch=false
bun run test:integration:postgres:local
bun run infra:check
bun run image:security:local
bun run test:e2e:baseline
```

Every collected test must pass with zero skips, todos, fixmes, expected
failures, retries/flakes, interruptions, or focused tests in a full run.
Missing prerequisites mean that a full local run is incomplete. Focused
commands with forwarded file, filter, project, shard, `--changed`, or reporter
arguments are valid targeted evidence, not proof of a complete suite. See [QUALITY.md](QUALITY.md) for the done criteria and
[tests/README.md](tests/README.md) for the disposable PostgreSQL prerequisite.
The infrastructure commands validate and scan both Terraform roots, then build,
inspect, inventory, and vulnerability-scan the real Linux/amd64 runtime image.
The required image check runs `build:app` inside Docker with the pinned Bun
toolchain and frozen dependencies, covering the production browser, server, and
ops bundles. CI and the local gate use that build instead of compiling the same
application again in the unit-test job. `bun run build:app` remains available
for development. The existing CI job names are retained for check references.

The optional full local run also includes `test:e2e:baseline`, which runs
every functional and documentation baseline case together, sharing database
and authentication setup and exporting the generated guides. The separate
`test:e2e` and `test:e2e:docs` commands remain available for iteration.

The protected GitHub **Production Provider Certification** job runs Auth0,
Google Maps and live ESNcard checks before publishing a release. Running the
same checks locally is optional for provider changes or diagnosis. See the
[certification policy](QUALITY.md#production-provider-certification) for the
local commands.

The baseline E2E secret set and
certification environment supply a test-mode `STRIPE_TEST_API_KEY`, which is
mapped to the application's `STRIPE_API_KEY` name only inside test steps.
Production Stripe credentials remain separate and must be exposed only to the
operational command that requires them.

Stripe tax-rate information always belongs to a configured payment account.
The target schema enforces that shape directly, and server writers lock the
organization before reading its account. Only the first account attachment is
supported; changing or removing an attached account is unavailable.
The separate old-to-new data transfer must verify every legacy tax rate with
the provider and record its exact account ownership. Nullable staging rows and
production backfills are not part of the fresh-schema release.

The final Playwright runs must exercise the exact checkout being pushed. Stop
an unknown reused server and let the gate own a fresh stack, or start the exact
checkout yourself and verify its provenance; a successful `/readyz` response
alone does not prove commit identity.

## Running unit tests

To execute Angular/UI unit tests, use the following command:

```bash
bun run test:unit
```

## Running end-to-end tests

Install the matching Playwright browsers once after dependency install or Playwright upgrades:

```bash
bun run test:e2e:install
```

Local runs use Playwright's bundled Chromium by default. For exploratory runs
on a machine that already has Google Chrome installed, set
`E2E_BROWSER_CHANNEL=chrome` instead of downloading the bundled browser.

To run the complete functional and documentation baselines with shared setup:

```bash
bun run test:e2e:baseline
```

For a functional-only iteration, run:

```bash
bun run test:e2e
```

For a documentation-only iteration, run:

```bash
bun run test:e2e:docs
```

The scripts already select their projects. Appending another `--project`
adds to that selection. For a headed run or the credential-gated integration
projects, use the corresponding script.

```bash
bun run test:e2e -- --headed --workers 1
bun run test:e2e:integration
```

For deterministic runtime/test setup and Playwright project details, see [tests/README.md](tests/README.md) and [helpers/README.md](helpers/README.md).

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
