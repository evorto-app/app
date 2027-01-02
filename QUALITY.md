# Quality Context

Evorto quality means the app preserves core product behavior, remains understandable to future agents, and can be verified without relying on chat history or human memory.

For warm-path performance defects, use
[the latency improvement playbook](infrastructure/scaleway/LATENCY_IMPROVEMENT.md) and the
[Scaleway latency monitoring runbook](infrastructure/scaleway/LATENCY_MONITORING.md).

Avoid a heavy requirements/test matrix for now. Use a lightweight behavior and verification model:

1. Describe important workflows.
2. Verify those workflows with the right tool.
3. Keep generated docs and tests current.
4. Provide clear evidence before finishing.

## What Good Means

A good Evorto change is:

- correct for the product workflow
- tenant-safe
- permission-safe
- type-safe
- SSR-safe where relevant
- payment-safe where relevant
- documented if it affects user/admin behavior
- discoverable through the UI
- verified through tests and/or Browser walkthroughs
- consistent with existing architecture choices
- written for the viewer’s task: review visible copy, tooltips, accessible names, and errors for leaked implementation details; keep diagnostic information in logs and explain settings only where they help an authorized user decide

A change is not done if:

- it only works by typing a hidden URL
- it bypasses roles/capabilities
- it weakens tenant isolation
- it fakes Stripe/payment state
- it leaves essential generated docs stale
- it adds a new workflow without a repeatable verification path
- it silently ignores errors
- it relies on unclear assumptions that should have been raised

## Lightweight Behavior and Verification Model

Start with the [feature map](docs/product/features.md) for entry points and
observable outcomes. Check the [permission map](docs/product/permissions.md)
for who can act and who must be denied. [Product](PRODUCT.md) records agreed
behavior, including work still to ship. Keep coverage of existing paths until
their replacements land. Verify a new target before updating a user guide or
removing a documented gap.

For each meaningful change, agents should identify:

- affected workflow
- affected persona
- affected tenant boundary
- affected capabilities/permissions
- expected user-visible behavior
- verification performed
- remaining risks or watchpoints

This is not a rigid ID system. Do not introduce a complex requirements matrix unless explicitly requested.

## Behavior-focused automated tests

Automated tests verify observable behavior: inputs and outcomes, rendered
interactions, validation, permissions, tenant isolation, payment state,
concurrency, and failure recovery. Test operational tools through their real
outputs and side effects, including documentation publication and cleanup.

Do not add word blacklists, editorial-policy tests, source-string or AST checks
for preferred implementation patterns, or tests that inspect other tests for
particular assertions. A code rearrangement that preserves behavior should not
break a test. Use TypeScript for type correctness and ESLint for important,
mechanically checkable structural rules, including module boundaries and Effect
runtime ownership. Add focused lint rules when they catch a concrete structural
mistake with clear diagnostics and few false positives; prefer existing rules
before introducing custom ones. The Effect boundary rule already warns about
internal `Effect.run*`, `Runtime.run*`, and managed-runtime execution, and import
restrictions enforce client/server boundaries.

Workflow YAML is parsed by ESLint as part of `bun run lint`. Its structural rules
check immutable action/workflow references, explicit permissions declarations,
and step-scoped secret use. Local action references and explicit reusable-workflow
secret forwarding remain supported. These checks replace indentation-sensitive
source tests; release-tag comments remain authoring guidance.

Keep editorial wording and subjective design preferences in repository guidance
and review. Fix awkward wording when found without making it a CI failure.

Keep assertions on accessible names and messages when they prove a real user
interaction or distinguish meaningful outcomes. Verify those through rendered
components or journeys, rather than searching template or test source. Secret
redaction and public-error sanitization are observable security behavior and
still need tests.

When reviewing existing source-inspection checks, delete editorial and
implementation-preference assertions. For a real uncovered risk, replace the
source check with the smallest useful behavior test. Move important structural
constraints into lint when appropriate, rather than maintaining source-scanning
test suites. Do not mechanically turn every deleted assertion into a lint rule
or duplicate existing journey coverage. Custom lint rules can have small valid
and invalid input tests that verify the rule's diagnostic behavior.

## Browser Plugin vs Playwright

Use the Codex in-app Browser plugin for exploratory and manual-style
verification.

Good Browser use cases:

- understand current page structure
- reproduce a bug
- inspect console errors
- inspect network behavior
- validate a changed UI visually
- check that a flow feels usable
- find selectors or stable user paths before writing Playwright
- verify that a new page is reachable through a click path

Use Playwright for repeatable verification.

Good Playwright use cases:

- essential regression coverage
- deterministic end-to-end flows
- CI coverage
- generated product documentation
- screenshot-backed user/admin docs
- proving that a bug is fixed

Preferred flow for UI behavior changes:

1. Use Browser to explore and validate manually.
2. Add or update Playwright coverage for the durable expected behavior.
3. Update generated documentation when the user/admin workflow changes.

If Browser is unavailable because the plugin, pane, or control transport is not
healthy, keep durable validation moving with Playwright and record the Browser
blocker explicitly. Do not treat Playwright, screenshots, or system Chrome as a
substitute for a requested in-app Browser walkthrough.

## Unit Tests

Use unit tests for deterministic logic close to the source.

The server-unit suite executes release-command fixtures with real `jq`. Install
`jq` on `PATH` before running `bun run test:unit:server` (`brew install jq` on
macOS, or `sudo apt-get install jq` on Debian/Ubuntu). Check it with
`jq --version`. Missing `jq` fails the release-command cases with an installation
hint; it does not prevent test collection. The fixtures stub GitHub and Git
commands, so these tests do not publish a release or contact those services.

Good unit-test targets:

- pure transformation logic
- schema validation behavior
- permission/capability helper logic
- date/time calculations
- registration eligibility calculations
- capacity/waitlist calculations
- simple/advanced configuration conversion and warning rules
- add-on attachment, included-entitlement, stock, redemption, undo, and
  cancellation calculations
- organizer/check-in and unilateral-cancellation capability checks
- transfer/resale state transitions where isolated
- receipt/payment helper behavior where isolated

Do not use unit tests as a substitute for verifying complete user flows.

## Playwright Regression Tests

Use Playwright for important user journeys and integration behavior.

High-value Playwright flows include:

- discovering role-eligible published events
- creating an event from a template
- configuring participant and organizer signup settings
- switching simple/advanced registration configuration without mutating existing
  event snapshots
- attaching reusable add-ons to one or more registration options, including
  included and optional quantities
- submitting an event for review
- returning an event to draft
- publishing an event
- registering for a free event
- registering for a paid event
- receiving registration confirmation / QR code
- joining a waitlist
- cancelling a registration
- transferring/reselling a registration
- checking in participants
- checking in guest quantities
- redeeming and immediately undoing registration add-ons from a scanned ticket
- organizer whole-registration cancellation, including add-on refund and stock
  handling; keep existing standalone add-on tests until
  [EVO-148](https://linear.app/evorto/issue/EVO-148) removes that path
- submitting a receipt
- reviewing a receipt
- managing roles/capabilities
- tenant branding/settings/legal page behavior

Keep tests deterministic. Prefer seeded scenario handles over fuzzy discovery.
Relaunch coverage should include happy paths plus the critical permission,
tenant, payment, and recovery-path failures that would make shipping unsafe if
broken. Do not turn this into a broad matrix for its own sake.

Avoid noisy Playwright tests that only assert implementation details without protecting meaningful behavior.

## Playwright-Generated Documentation

Generated documentation is product documentation first and verification evidence second.

Essential product flows should have generated documentation with screenshots where helpful.
Documentation generation should happen through explicit docs commands. List or
discovery commands do not clean or rewrite generated docs output.

Organize generated docs by feature area, such as:

- events
- templates
- registrations
- payments
- check-in
- roles and permissions
- tenant settings
- receipts
- documentation/help

Persona tags or metadata may be added later.

When a user/admin workflow changes, update the generated documentation scenario as part of the change.

## Visual and Manual Verification

Use screenshots for visible UI changes.

Use Browser verification for:

- layout changes
- Angular Material component behavior
- Tailwind responsive behavior
- forms
- modals/dialogs
- event cards/lists
- registration flows
- check-in flows
- admin settings
- generated documentation pages

For visible UI changes, evidence should usually include:

- a short description of the browser walkthrough
- screenshot(s) if the visual result matters
- confirmation that console/network behavior was checked when relevant
- Playwright coverage or explanation why it was not useful

## Manual Review Queue

Use this compact queue when a Codex in-app Browser walkthrough is requested and
the Browser control transport is healthy. It complements, but does not replace,
the durable Playwright and generated-documentation coverage.

1. **Anonymous event discovery and member access:** verify that a signed-in member sees an ordinary
   published event through any sign-up choice available to them and gets a clear
   ineligible result from a direct link when none match. Verify that a person
   who is not signed in sees ordinary events only through choices available to
   roles assigned by default to new members, sees only public event information,
   and must sign in before registering. Follow a direct link to an event absent
   from that public list and verify a clear sign-in state without restricted
   choices or a false information-only message. Separately verify that an
   information-only announcement appears only to signed-in members holding a
   selected role, that selecting roles neither grants access nor sends a
   message, and that choosing no roles keeps it link-only.
2. **Participant registration and profile:** inspect free, paid, waitlist,
   cancellation, ticket, and receipt states.
3. **Organizer authoring and check-in:** create or edit a template/event,
   inspect event management, and exercise scanner feedback, add-on redemption
   and undo, and guest check-in. For scanner review, prefer a deterministic
   registration-result URL; emulate a camera only when that path is reliable.
4. **Tenant administration and finance:** inspect settings, roles, finance
   navigation, receipt review, reimbursement recording, and tax-rate access.
5. **Platform administration:** inspect organization overview and configuration,
   email delivery outcomes, platform change history, and links into tenant
   pages. Verify tenant operations there rather than in duplicate global
   screens. Keep custom-domain and impersonation boundaries explicit.
6. **Required production providers:** the Release workflow must complete the
   protected **Production Provider Certification** job. It runs the Auth0
   Management and Google Maps integration projects before active-card add,
   refresh, remove, expired-card status, and provider-error UX. Use its manual
   dispatch for rotation checks; see [the certification policy](#production-provider-certification).

## Done Criteria

### PR verification

Run focused local checks that prove the behavior your change touches. Record
commands, results, and remaining gaps on the PR. Keep it in draft while iterating;
the full hosted PR Quality workflow is deferred and the draft gate cannot pass.
Request and triage Copilot review on the draft. Re-request it after fixes and
verify the current head was reviewed before marking the PR ready. If Copilot
is unavailable, report the blocker instead of advancing the PR. Marking it
ready triggers the full required `CI/gate`; pushes to a ready PR trigger fresh
checks. If retrying CI, use the latest run for the current PR head. Do not
duplicate the hosted gate on the Mac by default; use `bun run verify:local`
when you specifically need a full local run.

Run lint and formatting checks relevant to the completed change before handoff,
not after every edit. Use `bun fmt --check <files>` for Markdown-only changes.
`bun run lint` and `bun run format:write` can edit files: use them intentionally
and review the diff. IDE diagnostics are optional when they add evidence.
The full Playwright baseline runs on protected main, not as part of `CI/gate`.

Cover important behavior the hosted gate does not exercise: for example, run
targeted Playwright cases or show a browser walkthrough for affected flows.
For permissions, payments, and capacity, choose tests that prove the invariant.
On macOS, use the shared Evorto verification slot for heavyweight runs.
The report must distinguish a focused pass from a complete suite. Canonical
unfiltered Vitest and Playwright scripts still enforce completeness; selectors
that reduce collection are not evidence of a complete run.

Marking ready is not merge approval. After Lukas approves, auto-merge may wait
for required checks and reviews on the current PR; do not bypass protections.

### Temporary image risk acceptance (EVO-170)

Lukas Heddendorp owns the decision to retain the pinned Google Distroless
Debian 13 image while [Debian lists CVE-2026-146838](https://security-tracker.debian.org/tracker/CVE-2026-146838)
as vulnerable but explicitly records `[trixie] - glibc <no-dsa> (Minor issue)`.
This is a local character conversion issue. The HIGH finding remains visible.
Neither absence of a fix nor absence of an advisory suffices.

Acceptance expires after each scan. Local, PR, staging and promotion checks
require the empty pinned `distroless-runtime` stage and final `production`
inheritance, the 14 reviewed amd64 base layers matching `rootfs.diff_ids`,
Debian packages attributed to that base, the Node inventory, and only this HIGH
finding in the pinned libc6 layer from glibc `2.41-12+deb13u6`. Trivy writes the full
HIGH/CRITICAL JSON report. Scanner errors still fail the step. Python 3 checks
the report and fetches the [official tracker](https://security-tracker.debian.org/tracker/data/json)
over HTTPS each time. Allow at most two hours from Last-Modified for feed
generation and the one-hour cache. To catch earlier package publication, also
check the official amd64 indexes over HTTPS against their InRelease hashes
with a five-minute HTTP cache limit. Expect trixie u5, trixie-security u6
and no libc6 in trixie-updates. Debian's optional `next_point_update: true`
signals a [scheduled update](https://salsa.debian.org/security-tracker-team/security-tracker/-/blob/master/data/next-point-update.txt).
All status and publication checks still apply. An outage, missing coverage, additional
findings including secrets, or changed trixie evidence blocks the gate.

On a fix or changed assessment, review immediately, update the base digest
to a fixed build, remove the temporary checker and tests, and restore direct
Trivy table output with exit code 1 for findings in all four image checks.
Verify the fixed image and SBOM before merging. To exercise the policy against
a captured report from either pinned scanner, run
`python3 -B ops/scaleway/test-image-scan.py <report.json>`.

### Production provider certification

The protected GitHub **Production Provider Certification** job is the required
live-provider gate. It must pass before release publication; missing credentials
or failed/incomplete outcomes must block certification. Local provider runs are
optional for diagnosing failures or verifying provider changes, not a prerequisite
for GitHub. For a full local diagnostic, use the approved credentials and run
`bun run test:e2e:integration` and `bun run test:e2e:live-esncard:release`.
Missing credentials are errors, not skips. A local run never replaces the
protected gate.

Stripe tax-rate metadata has non-null account ownership in the fresh target
schema. Event, template, tax-rate import, and first-account attachment writers
must take the same tenant-row lock before changing paid or tax-rate
configuration. Changing or disconnecting an attached payment account is not a
supported product flow; do not add account rotation, remapping, or nullable
compatibility paths. The separate old-to-new data transfer must fail closed
unless provider verification can assign exact account ownership; nullable
staging rows and production backfills are not a supported release path.

Repository-owned workflows pin every external action to a reviewed full commit
SHA and retain a readable release/tag comment. Workflow- and job-level
environment blocks must not contain Actions secrets: validate required values
before checkout/tool setup, then expose each secret only to the install, build,
runtime, or certification step that needs it. Copilot cloud-agent runtime
credentials belong in GitHub Agents secrets/variables, not broad setup-workflow
environment.

Docker-backed Playwright follows explicit ownership. When Playwright starts
`docker:webserver`, that process removes its own project-scoped Compose objects
on exit or shutdown. When `reuseExistingServer` finds a running app, Playwright
does not own that stack and leaves it running. A final gate must not trust an
unknown reused server: stop it and let the gate start a fresh stack, or start
the exact checkout being pushed and verify that provenance explicitly.
`/readyz` proves behavior, not commit identity. `docker:resume` is valid only
for an already initialized plain PostgreSQL/MinIO/Mailpit/Stripe/web/worker
Compose project whose one-shot database and bucket setup completed
successfully. Use `docker:start` for an intentional schema reset and reseed;
the disposable Playwright-owned stack removes its project volumes on exit.

For a typical change, before finishing:

- relevant local checks are recorded, and required hosted checks pass before merge
- lint/format expectations are satisfied
- new or changed behavior has tests where practical
- Browser walkthrough was performed for UI behavior changes
- Playwright coverage was added or updated for durable behavior
- generated docs were updated for relevant user/admin workflow changes
- screenshots are provided for visual changes
- the feature has a discoverable click path
- the PR includes its required change file
- any unresolved design watchpoint is called out

For a bug fix:

- reproduce the bug where practical
- add or update a test that would have failed before the fix
- verify the fixed behavior
- mention any related generated docs or screenshots if user-visible

For a new feature:

- verify the happy path
- verify important edge cases
- add Playwright coverage for the durable flow
- update generated documentation
- check tenant/permission boundaries
- provide Browser evidence for the implemented UI

For a refactor:

- keep behavior unchanged
- run targeted tests that prove the affected behavior is unchanged
- avoid changing product behavior accidentally
- mention if any product behavior changed intentionally

## High-Risk Areas

Use extra caution when touching:

- tenant resolution
- tenant isolation in queries and caches
- roles and capabilities
- event review/publishing lifecycle
- ordinary event and announcement discovery
- registration options
- registration exclusivity
- capacity limits
- waitlists
- guest quantities
- add-on entitlement, stock, redemption, cancellation, and partial-refund state
- Stripe checkout/webhooks/refunds
- transfer/resale
- QR code check-in
- receipts/reimbursements
- event archival
- SSR/auth/cookie behavior
- generated documentation flows
- local runtime/worktree isolation

## Browser Evidence Expectations

When Browser verification is used, summarize:

- page or flow checked
- user path followed
- visible result
- whether console/network looked clean, if relevant
- screenshots captured, if relevant
- any issue found and fixed

Do not claim Browser verification was performed if it was not.
If Browser could not be used, name the blocker and summarize the fallback
validation separately.

## Playwright Evidence Expectations

When Playwright is used, summarize:

- command or project run
- tests added or updated
- result
- generated docs affected
- trace/video/screenshot evidence if relevant

Use Playwright traces/videos when they help explain a failure or validate a complex workflow.

## Release and Change Files

Add a new Knope change file in `.changeset/*.md` for every PR, including
CI-only, test-only and docs-only changes. Keep the entry proportional to
what changed. The separate Knope Bot check enforces change documentation;
`knope --validate` checks configuration and file validity, not whether the PR
adds a file.

Use the following criteria to decide what to highlight as release-relevant,
not whether to include a change file.

A change is release-relevant when it affects:

- user-visible behavior
- admin-visible behavior
- API/runtime behavior
- schema/data behavior
- payment behavior
- generated documentation
- deployment/runtime expectations

## Open Questions and Watchpoints

Root docs may include open questions when they are actionable.

A good watchpoint includes:

- current default
- when to raise it
- what not to decide casually

Agents should mention a watchpoint when working nearby instead of silently choosing a product direction.

## Quality Watchpoints

### Generated documentation coverage

Current default: every essential product flow should eventually be documented through Playwright-generated docs.

Raise this when: adding or changing a user/admin flow.

Do not: ship an important workflow change while leaving docs knowingly stale.

### Browser versus Playwright

Current default: Browser is for exploration and manual validation; Playwright is for durable regression and documentation.

Raise this when: a flow is hard to verify repeatably or Browser finds behavior that should become a regression test.

Do not: rely only on screenshots for behavior that should be covered by Playwright.

### Hidden pages

Current default: new pages and features need discoverable click paths.

Raise this when: adding routes, admin pages, settings pages, documentation pages, or feature entry points.

Do not: leave functionality accessible only through a manually typed URL unless it is explicitly internal/debug-only.

### Permission-sensitive changes

Current default: role/capability checks are product behavior and must be verified.

Raise this when: changing visibility, registration eligibility, event review/publishing, tenant settings, or admin workflows.

Do not: relax permission checks to make tests or UI flows pass.
