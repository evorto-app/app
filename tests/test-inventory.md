# Playwright Test Inventory

Scope: Current Playwright tests and documentation journeys.

Updated: 2026-09-27

## How to Use This Inventory

Use this file as a quick orientation map before adding or trusting Playwright
coverage. `tests/README.md` remains the workflow reference for commands,
runtime variables, Docker behavior, and browser installation.

The Active Files list is a manually maintained orientation map. Update it when
adding or removing journeys. Playwright collection and complete-run reporting
determine the executable suite; no test scans this document for completeness.

The complete deterministic gate is `bun run test:e2e:baseline`. It collects
both baseline projects and executes their shared setup once. Documentation
export, protected-value redaction and completeness checks run in that same
invocation.

The current suite has two durable purposes:

- `tests/specs/**` proves product behavior and regression paths.
- `tests/docs/**` verifies product behavior while generating walkthrough
  documentation from real browser flows. A separate functional spec is only
  needed when it protects a distinct regression.

Real test titles should stay readable and should not carry placeholder
`@track(...)`, `@req(...)`, or `@doc(...)` metadata. Keep semantic tags such as
`@finance`, `@admin`, `@permissions`, and `@stripe` when they affect filtering
or inventory.

Browser/manual exploration is still the right discovery tool for flows that are
being stabilized. Once a flow decision is confirmed, persist the learning here
by adding or tightening a spec/doc journey instead of leaving only manual notes.

Event-detail recovery distinguishes missing or inaccessible events from
temporary loading failures. The functional suite checks the anonymous missing
event message, error-panel accessibility, and keyboard navigation back to Events;
component regressions retain retry recovery for temporary failures.

## Active Files

- Documentation journeys (`*.doc.ts`):
  - docs/admin/email-outbox.doc.ts [admin, globalAdmin]
  - docs/admin/global-admin.doc.ts [admin, globalAdmin]
  - docs/admin/general-settings.doc.ts [admin]
  - docs/admin/google-maps-location.doc.ts [admin, @needs-google-maps]
  - docs/admin/platform-tenant-operations.doc.ts [admin, globalAdmin]
  - docs/events/announcement-discovery.doc.ts
  - docs/events/event-approval.doc.ts
  - docs/events/event-discovery.doc.ts
  - docs/events/manual-approval.doc.ts [stripe]
  - docs/events/organizer-signup.doc.ts
  - docs/events/event-management.doc.ts
  - docs/events/register.doc.ts [stripe]
  - docs/events/registration-cancellation.doc.ts [stripe]
  - docs/events/registration-transfer.doc.ts
  - docs/finance/finance-overview.doc.ts [finance]
  - docs/finance/inclusive-tax-rates.doc.ts [finance]
  - docs/finance/receipt-review-reimbursement.doc.ts [finance]
  - docs/finance/receipt-submission.doc.ts [finance]
  - docs/profile/discounts.doc.ts [finance, @needs-live-esncard]
  - docs/profile/user-profile.doc.ts
  - docs/roles/about-permissions.doc.ts
  - docs/roles/roles.doc.ts [admin, permissions]
  - docs/scanning/addon-fulfillment.doc.ts
  - docs/scanning/check-in.doc.ts
  - docs/template-categories/categories.doc.ts
  - docs/templates/templates.doc.ts
  - docs/users/create-account.doc.ts [@needs-auth0-management]
  - docs/users/tenant-onboarding.doc.ts [admin]
  - docs/users/unknown-tenant-domain.doc.ts [public recovery]

- Functional tests (`*.spec.ts` / `*.test.ts`):
  - specs/admin/email-outbox.spec.ts [admin, globalAdmin]
  - specs/admin/general-settings.spec.ts [admin]
  - specs/admin/google-maps-location.spec.ts [admin, @needs-google-maps]
  - specs/admin/global-admin-tenants.spec.ts [admin, globalAdmin]
  - specs/admin/platform-tenant-operations.spec.ts [admin, globalAdmin]
  - specs/admin/roles-management.spec.ts [admin, permissions]
  - specs/admin/user-role-assignment.spec.ts [admin, permissions]
  - specs/auth/storage-state-refresh.test.ts
  - specs/discounts/esn-discounts.test.ts [finance]
  - specs/events/delete-event.spec.ts
  - specs/events/event-discovery-eligibility.test.ts
  - specs/events/event-list-card-details.spec.ts
  - specs/events/timezone-label.spec.ts
  - specs/events/events.test.ts
  - specs/events/free-registration.test.ts
  - specs/events/manual-approval.spec.ts [stripe]
  - specs/events/negative-registration-states.spec.ts
  - specs/events/organize-email-lists.spec.ts
  - specs/events/organizer-registration-export.spec.ts
  - specs/events/organizer-signup.spec.ts
  - specs/events/registration-addons.test.ts
  - specs/events/registration-page-readiness.test.ts [offline helper]
  - specs/events/registration-transfer.spec.ts
  - specs/events/share-event.spec.ts
  - specs/events/price-labels-inclusive.spec.ts [finance]
  - specs/finance/finance-overview-permissions.spec.ts [finance, permissions]
  - specs/finance/receipts-flows.spec.ts [finance]
  - specs/finance/stripe-webhook-replay.spec.ts [finance, stripe]
  - specs/finance/tax-rates/admin-import-tax-rates.spec.ts [finance]
  - specs/permissions/global-admin-route-guard.spec.ts [permissions]
  - specs/permissions/matrix.spec.ts [permissions]
  - specs/permissions/override.test.ts [permissions]
  - specs/permissions/tenant-isolation-tax-rates.spec.ts [permissions, finance]
  - specs/profile/create-account.spec.ts [@needs-auth0-management]
  - specs/resilience/core-load-recovery.spec.ts [admin, finance, resilience, templates]
  - specs/reporting/reporter-paths.test.ts
  - specs/scanning/scanner.test.ts
  - specs/screenshot/doc-screenshot.test.ts
  - specs/seed/seed-baseline.test.ts
  - specs/smoke/load-application.test.ts
  - specs/smoke/semantic-theme-colors.test.ts
  - specs/smoke/tenant-request-routing.test.ts
  - specs/smoke/local-tenant-isolation.test.ts
  - specs/template-categories/template-categories.test.ts
  - specs/templates/delete-template.spec.ts
  - specs/templates/event-discount-snapshot.spec.ts
  - specs/templates/paid-option-requires-tax-rate.spec.ts [finance]
  - specs/templates/registration-configuration.spec.ts
  - specs/templates/template-actions-permissions.spec.ts [permissions]
  - specs/templates/template-search.spec.ts
  - specs/templates/templates.test.ts

## Suite Ownership

- Events and registrations:
  - `docs/events/**`
  - `specs/events/**`
  - `specs/events/registration-page-readiness.test.ts` exercises the real
    readiness helper in offline Chromium against explicit DOM fixtures,
    covering event/sign-up read failures and a ready page with hidden errors;
    it does not replace authenticated application journeys
  - the dedicated registration-transfer spec and generated guide cover the
    free private-link create/claim flow, paid offer/self-claim boundaries,
    current-price review, in-place paid Checkout finalization, source-refund
    terminal failure that stays in its needs-attention state. The fixed-bundle
    candidate adds
    unchanged guest/add-on quantities and history, current-base pricing with
    recipient discounts only, and one exact plan/claim per original Stripe
    source. The source-aligned candidate now proves the append-only acquisition
    ownership/payment/component/refund-allocation ledger; final paid runtime
    coverage must execute those assertions, and PROD-002 remains open until that
    candidate passes the complete local gate
  - the generated registration-cancellation guide covers a free confirmed
    ticket with one included and two Stripe-settled optional add-on units,
    production-service redemption, participant cancellation, exact source and
    refund allocation, inventory restoration, signed terminal-failure and
    generation-1 success webhooks, and scanner/Profile status projections
  - `specs/discounts/esn-discounts.test.ts`
  - app event edit, lifecycle-action, and organizer-action guard coverage in
    `src/app/events`
- Templates and categories:
  - `docs/templates/templates.doc.ts`
  - `docs/template-categories/categories.doc.ts`
  - `specs/templates/**`
  - `specs/templates/event-discount-snapshot.spec.ts` adds two page scenarios
    for an edited or removed ESNcard price. Both preserve the visible form's
    submitted discount while a later template edit stays on the template, with
    event/template database readback. Cleanup owns only the created event graph
    and exact original template option/discount state; the shared discount
    fixture restores its original provider and user-card state independently.
  - `specs/template-categories/**`
  - template-category create/edit page-backed coverage with explicit database
    readbacks for created and edited rows
  - template-category docs create, edit and delete a deterministic category,
    read back the persisted rows, clean up the generated row, and explain the
    read-only category experience for users without management permission
  - `specs/templates/delete-template.spec.ts` deletes an unused template and
    an empty category, proves a used template is refused with its reason, and
    proves a category with templates keeps an unavailable delete button with
    an accessible explanation
  - `specs/events/delete-event.spec.ts` deletes unused draft and published
    events, proves an event with a cancelled sign-up is refused, and proves
    members and admins without edit-all access get no delete control
  - Both deletion specs check keyboard focus on Cancel and its return to the
    trigger after Cancel, Escape, and closing a refusal. On phones the template
    dialog returns focus to the actions menu button. A refusal focuses Close
    before keyboard dismissal. Deleting a category focuses Create category.
  - template permission coverage proves view-only users get neutral category
    navigation, a deliberate read-only category table, and no create, edit, or
    create-event actions
  - app category action guard coverage in `src/app/templates/categories`
  - app create/edit submit-guard coverage in
    `src/app/templates/shared/template-form`
  - app template detail reusable add-on label coverage in
    `src/app/templates/template-details`
  - app mapper and submit-guard coverage in
    `src/app/templates/template-create-event`
  - `specs/templates/registration-configuration.spec.ts` confirms every
    simple/advanced mode change, proves warning-only advanced states, requires
    the compatible advanced shape to be saved before a separate switch back to
    simple, preserves stable option IDs and hidden mappings, and verifies that later template edits do not rewrite an
    event-owned snapshot
  - shared registration-mode label coverage in `src/shared`
- Required Google Maps provider path:
  - `specs/admin/google-maps-location.spec.ts` proves the live loader,
    autocomplete search, place-details fetch, persisted Google place shape, and
    reload readback
  - `docs/admin/google-maps-location.doc.ts` generates the corresponding
    beginner operator guide and exercises the same credential-backed provider
    boundary under `@needs-google-maps`
- Roles and permissions:
  - `docs/roles/about-permissions.doc.ts`
  - `docs/roles/roles.doc.ts` creates an organization role through the real form,
    edits its description, hub visibility, and Members Hub permission,
    reloads the persisted result, assigns it to the regular member, and opens
    **Members Hub** in that member's authenticated session. A
    same-named hub role and member in a neighboring tenant prove that the hub
    does not combine cross-tenant membership.
  - `specs/admin/user-role-assignment.spec.ts` assigns and removes a disposable
    role through the real tenant user list, reads both changes back from the
    database and a fresh UI query, and cleans up its temporary user, membership,
    role, and assignment. A second page-backed case proves users with
    `users:viewAll` but without `users:assignRoles` see read-only role chips.
  - `specs/permissions/**`
  - `specs/permissions/override.test.ts` grants a regular user the Members Hub
    permission and verifies the Members Hub route renders a hub-visible
    role through the real page.
  - shared permission-guard denial coverage in `src/app/core/guards`
  - app Members Hub loading, success, and error state coverage in
    `src/app/internal-pages/members-hub`
  - route-manifest and event-review queue action coverage in `src/app/admin`
  - route-manifest specs in `src/app/finance`, `src/app/global-admin`, and
    `src/app/templates`
- Tenant/global admin:
  - `docs/admin/global-admin.doc.ts`
  - `docs/admin/general-settings.doc.ts`
  - `docs/admin/platform-tenant-operations.doc.ts` and
    `specs/admin/platform-tenant-operations.spec.ts` cover only the organization
    link and detail page: they follow **Open organization** to the organization's
    own pages. Events, templates, roles, scanning, receipts, finance, and
    registrations are covered by the ordinary tenant specs and guides
  - global-admin handler and PostgreSQL tests exercise explicit platform
    authority, audit outcomes, and required operator reasons for organization
    writes; ESLint restricts audit mutations
  - email-delivery tests execute enqueue/render behavior for the supported
    notification kinds; checkout-completion PostgreSQL tests and registration
    and transfer journeys inspect the persisted outbox outcomes
  - `specs/admin/email-outbox.spec.ts` and `docs/admin/email-outbox.doc.ts`
    cover single-dispatch outcomes, sent history, recipient/organization context,
    and refresh without resend; scenario cleanup belongs to the database fixture
  - email provider/dispatcher/lease units cover one attempt, explicit rejection,
    uncertain outcomes, bounded requests, abandoned claims and settlement fencing;
    the PostgreSQL delivery suite checks durable terminalization with a fake provider
  - `src/server/runtime/polling-worker-supervision.spec.ts` proves failure
    propagation, sibling interruption and shutdown finalizers
- Finance, receipts, tax, and Stripe:
  - `docs/finance/**`
  - `specs/finance/**`
  - `specs/permissions/tenant-isolation-tax-rates.spec.ts`
- Profile and account:
  - `docs/profile/**`
  - `docs/users/create-account.doc.ts`
  - app profile edit, event-card, receipt-card, and ESNcard action coverage in
    `src/app/profile`
- Scanning/check-in:
  - `docs/scanning/addon-fulfillment.doc.ts`
  - `docs/scanning/check-in.doc.ts`
  - `docs/events/event-management.doc.ts` (organizer overview context)
  - `specs/scanning/scanner.test.ts`
- Runtime, reporting, screenshots, and seed health:
  - `specs/auth/storage-state-refresh.test.ts` validates selected saved/inline state before context use and roundtrips synthetic cookies/local storage through offline contexts; it does not certify an age-based refresh policy.
  - `specs/reporting/reporter-paths.test.ts`
  - `specs/screenshot/doc-screenshot.test.ts`
  - `specs/seed/seed-baseline.test.ts` proves the seeded tenant has default
    roles, all template families, paid/free registration options, paid tax-rate
    wiring, reusable template add-ons, scenario handles, confirmed
    registrations, and checked-in scanner aggregates.
  - `specs/smoke/load-application.test.ts`
  - `specs/smoke/tenant-request-routing.test.ts` verifies the host-scoped test
    cookie with popups and cross-host redirects, document disposal, and project
    connection defaults.
  - `specs/smoke/local-tenant-isolation.test.ts` verifies tenant isolation in SSR
    and browser RPC across concurrent contexts on the same local origin.
  - `specs/smoke/semantic-theme-colors.test.ts` verifies the rendered success
    and warning role pairs for Evorto and ESN themes in light, dark, and
    increased-contrast modes.

## Intentional Gaps and Gates

- `specs/events/price-labels-inclusive.spec.ts` has active page-level coverage
  for paid inclusive tax labels, free options without tax labels, zero percent
  "Tax free" display, fallback tax labels when rate details are missing,
  discounted ESNcard prices retaining tax labels, and paid template detail
  summaries sharing the same inclusive price component.
- Event detail component coverage pins review and submit-for-review action
  guards for permission, status, and mutation-pending states so the page and
  handlers share the same lifecycle write boundaries.
- Event approval docs create a deterministic approval-flow event, assert the
  persisted draft/pending/published lifecycle states, verify review feedback
  and reviewer audit fields on a returned draft, then prove that a published
  event exposes no edit action and redirects a direct edit URL with the
  `event-locked` reason. The journey cleans up the generated event rows.
- Event-management docs create a disposable draft with a simple registration
  graph, edit its title and description, cancel and then confirm the explicit
  advanced-mode dialog, update a participant option's name, capacity, and
  approval mode, and save. Page reload, editor reopen, and database readback
  prove that every demonstrated value persisted before the generated graph is
  deleted.
- Event registration option component coverage pins participant registration and
  waitlist action disabling while a register or waitlist mutation is pending.
- `specs/events/free-registration.test.ts` covers the seeded free-registration
  happy path, confirms the persisted registration and confirmed counter, then
  restores the touched registration rows and registration-option counters.
- `specs/events/manual-approval.spec.ts` uses the seeded free and paid scenario
  handles with a deterministic application-mode override. It proves participant
  application without capacity or payment, authorized organizer approval, free
  confirmation, one paid Checkout claim/session, Stripe-backed confirmation,
  participant refresh, sequential duplicate-action safety, interrupted payment
  setup retry, and pending-payment cancellation with capacity release. The
  shared scenario helper restores registrations, event timing, option mode and
  counters, transactions, and approval outbox rows.
- `specs/events/event-list-card-details.spec.ts` proves the event list card
  shows a full event, a not-yet-open event with its opening time, the price of
  a paid event, how full an open event is to members (many, some, few; no exact
  counts), and the exact count to the organizer account. It also covers
  periodic capacity refresh, transitions through overlapping and separated
  windows without reload, and full application choices that still accept
  submissions, using disposable cloned events removed by cleanup.
- `specs/events/share-event.spec.ts` reads the signed-out, no-JavaScript event
  page like a link-preview service. It proves that only publicly listed events
  put their title, date, description and the section logo into the document
  head, while draft, role-restricted and link-only events keep the generic
  section head. It also covers the device share menu and the copy-link fallback.
- `specs/events/organizer-signup.spec.ts` creates disposable simple and
  advanced events with separate participant and organizer/helper categories.
  It proves role-filtered choices, no organizer guests or waitlist, capacity,
  participant/organizer exclusivity, immediate event-scoped access and removal,
  profile/pass copy, responsive grouped organizer operations, pending advanced
  applications, authorized approval, email/counter persistence, Axe checks,
  direct-URL denial, and deterministic cleanup.
- `specs/events/registration-addons.test.ts` adds page-backed coverage for a
  registration-time add-on and required question selected on a seeded free
  event, including required answer gating, persisted add-on purchase, persisted
  question answer, active-registration readback, and add-on availability
  decrement, then cleans up generated add-on/question data and restores touched
  registration rows and counters. Two isolated post-registration cases cover a
  free keyboard purchase through the authenticated page RPC at a mobile
  viewport with Axe and overflow checks, plus the explicit before/during
  sales-window denials. The paid case calls the production
  `purchaseRegistrationAddon` service under the exact fixture owner/tenant and
  Database/Stripe layers; a fail-closed Stripe client pins the connected-account
  Checkout POST, idempotency key, completion GET, and expanded charge GET. It
  proves canonical stock reservation, pending reload without entitlement,
  cancellation/transfer locks, production-finalizer settlement, real fee
  snapshot persistence, and order/transaction/purchase/immutable-lot/stock
  readback with exact cleanup. Handler/RPC unit and source coverage separately
  pins authenticated current-user and tenant forwarding into that service.
- `specs/events/registration-transfer.spec.ts` owns the functional private
  code-based offer/claim flow. Its fixed-bundle candidate keeps one confirmed
  registration id while ownership changes, preserves guest count, every
  included/free/purchased add-on quantity and fulfillment/check-in history,
  keeps capacity and stock unchanged, recalculates the recipient payment
  independently from current base prices with only the recipient's current
  eligible discounts, and creates one exact refund plan/claim per original
  Stripe source. Source-user discounts do not transfer, and database-only
  completion is limited to a wholly free bundle with no refund obligation. It
  also covers source self-claim denial and terminal refund failure. This candidate is not validated until the complete local gate passes.
- `src/db/schema/registration-concurrency.postgres.spec.ts` recreates the
  inverse shared-user lock timing between a transfer notification read and a
  parallel multi-user registration insert. It proves the point-in-time email
  read completes without a global user-row write lock, releases the blocked
  insert, and commits both registrations under a bounded lock timeout.
- `specs/events/negative-registration-states.spec.ts` adds page-backed waitlist
  coverage for full first-come-first-served options with explicit required
  answer gating, persisted waitlist registration readback, and persisted
  question-answer readback. It also leaves the waitlist and asserts the
  cancelled registration plus released waitlist counter, then restores touched
  registrations, generated questions, and option counters.
- `docs/events/registration-transfer.doc.ts` generates the dedicated private
  transfer-code guide, including private code entry without URL credentials, recipient review,
  persisted in-place ownership transition, and page-backed paid-transfer states
  for pending Checkout, successful ownership transfer with refund processing,
  terminal source-refund failure (kept in needs attention), and completed refunds.
  The source participant's event page shows the exact aggregate refund through
  processing, failure, retry, and completion while keeping the transferred
  ticket and all management actions unavailable. Its paid fixture
  includes guest/check-in state, paid and free add-ons with redemption and
  cancellation history, an earlier partial add-on refund, and two original
  Stripe sources. Before/after database assertions keep registration identity,
  quantities, fulfillment/refund history, capacity, and stock unchanged; verify
  that a historical source discount is replaced by recipient-current pricing;
  and prove distinct exact refund plans and claims without presenting a cash or
  manually settled paid-event fallback. Its paid helper and guide are realigned
  to the final append-only acquisition ledger. Type checking and test collection
  alone are not executable evidence; the complete journey must pass the local
  gate without incomplete outcomes.
- `docs/events/manual-approval.doc.ts` documents the complete participant and
  organizer journey for free and paid applications. It begins from Events
  navigation, explains that applications neither reserve nor charge, reads back
  registration/capacity/outbox state, completes a real Stripe test Checkout,
  shows the fresh, retry, and session-ready organizer states, and documents
  participant refresh, cancellation, tenant scope, and the current lack of a
  separate rejection action.
- `docs/events/organizer-signup.doc.ts` generates beginner workflows for a
  direct organizer/helper signup and a role-filtered advanced application. It
  explains prerequisites, distinct participant choices, capacity and
  exclusivity, profile/pass state, grouped event management, authorized
  approval, cancellation-driven access loss, and the protected copied-URL
  boundary while executing and screenshotting both journeys.
- Active-registration component coverage pins participant cancellation and
  self-service transfer action disabling while either write is pending or the
  transfer is unavailable.
- `specs/templates/paid-option-requires-tax-rate.spec.ts` has active
  simple-mode UI coverage for the paid-registration tax-rate requirement and a
  seeded inclusive tax-rate save path. Recovery journeys cover an inactive rate
  and a whitespace-only percentage, including the retained selection, blocked
  saving and fresh edit-page readback after replacement. Existing catalog,
  selector and form unit tests cover null, empty and whitespace percentages;
  the form matrix covers both registration options and add-ons.
  Future bulk/no-compatible-rate UI
  behavior remains uncovered without a hidden fixme placeholder. Template detail paid-option
  summaries now share the inclusive price label component with event
  registration cards, and create/edit submit helpers keep missing paid tax-rate
  selection visible to server validation while clearing hidden free-registration
  payment fields before submission. Server coverage proves the tax-rate select
  source is scoped to current-tenant active inclusive rates.
- The admin tax-rate import dialog has local unit coverage for the shared import
  action guard, keeping empty selections and pending imports from submitting
  duplicate tenant tax-rate writes.
- `docs/users/create-account.doc.ts` is integration-tagged with
  `@needs-auth0-management`; baseline list/discovery must not require those
  credentials.
- `specs/profile/create-account.spec.ts` is collected by
  `local-chrome-integration` and fails its explicit precondition without Auth0
  Management credentials. It is the functional integration path for creating a
  new Auth0-backed tenant account, verifying profile arrival, tenant assignment,
  default role assignment, and cleanup.
- The live add/refresh/remove walkthrough in `docs/profile/discounts.doc.ts`
  is collected by `docs-live-esncard`. One journey checks active and expired
  card persistence, refresh timestamps, exact owner/identifier, removal, and
  direct server-rendered profile arrival while producing the user guide.
  The same member opens two enabled organizations and sees the same active or
  expired card without adding it again. Refresh happens in the second
  organization; removal in either organization is checked after reloading the
  other. This retains four provider validation calls in the one journey.
  The account lease spans the journey and exact original-card restoration;
  the second browser context and its isolated membership/policy rows are cleaned
  up before that lease is released.
  The duplicate functional journey was removed; the complete command collects
  this journey and its seven shared setup cases. It fails its explicit
  precondition without both `E2E_LIVE_ESN_CARD_IDENTIFIER` and
  `E2E_LIVE_ESN_CARD_EXPIRED_IDENTIFIER`. Use
  `E2E_LIVE_ESN_CARD_IDENTIFIER=... E2E_LIVE_ESN_CARD_EXPIRED_IDENTIFIER=... bun run test:e2e:live-esncard`
  to run it locally. The protected release-certification environment must
  supply both approved non-production identities; the Release workflow cannot
  continue when either credential is absent or the live path fails. The
  release command disables traces and value-bearing assertions so neither
  identifier is copied into artifacts.
- `specs/finance/stripe-webhook-replay.spec.ts` resolves the running Compose
  app's file-backed webhook secret without logging or persisting it. It waits
  for that source and fails closed instead of signing with a stale static
  value; `STRIPE_WEBHOOK_SECRET` is the host-runtime fallback when no Compose
  app container is running. That credential gate is not a substitute for
  product coverage.
- `specs/permissions/override.test.ts` is active desktop coverage for the
  permission override fixture; no mobile project currently runs this spec.
- `specs/permissions/global-admin-route-guard.spec.ts` covers platform admin
  access to the audit log, Email Outbox, and tenant list, create, detail and
  edit pages. It checks denial at `/global-admin` and on direct audit, outbox,
  create, detail and edit URLs. Tenant operations use the organization's own
  pages, not additional global-admin routes.
- Page-backed local execution requires the Playwright Chromium cache installed
  by `bun run test:e2e:install`.
- The complete-run reporters reject skipped, interrupted, expected-failure,
  and retried outcomes. Vitest disallows focused tests and Playwright uses
  `forbidOnly: true`. Credential and fixture preconditions fail explicitly.
  Reporter regression tests invoke real runners to prove incomplete runs fail;
  there is no separate source scanner for test-control spelling.

## Stabilization Coverage Watchlist

The entries below are the areas to keep aligned as stabilization continues.
Most are now covered by deterministic specs, generated docs, or targeted lint rules.
This inventory supplements the release criteria in `QUALITY.md`. The external
verification gates here are the in-app review queue and the release-gated live
ESNcard provider credential path.

- Profile/account:
  - `docs/profile/user-profile.doc.ts` covers email for updates plus IBAN/PayPal
    editing with database readback and cleanup. It retains invalid-name
    recovery, signal-backed field stability, reimbursement whitespace
    normalization and the unchanged sign-in email. App helper coverage also
    proves payload trimming, blank-value normalization and visible
    profile-cache refresh after save.
  - Generated profile docs seed confirmed, pending-checkout,
    waitlisted, and checked-in registrations with free add-ons where applicable,
    then assert event link, registration status, guest quantity, purchased add-on
    summary, payment state, checkout continuation, waitlist routing,
    ticket-routing copy, checked-in copy, and that checked-in cards do not show
    ticket availability copy.
    App/server coverage already proves event-detail action copy,
    guest/status/payment labels, profile event add-on summaries,
    implemented-action notes, waitlist event-page routing, and the
    payment-continuation next-step copy. It also proves profile payment
    continuation links render only for pending Stripe Checkout HTTPS URLs.
    Checked-in profile cards block cancellation while explaining that a transfer
    preserves the existing attendee and guest check-in history.
    The generated profile docs read back the
    persisted confirmed registration, add-on purchase, pending checkout
    transaction, waitlist registration, and checked-in registration rows behind
    those seeded profile cards.
    The generated profile docs pin each
    seeded confirmed, pending-checkout, waitlisted, and checked-in card to its
    expected event-page link so the recovery route cannot silently drift. They
    also assert that only the
    pending-checkout card exposes the profile-level **Continue payment** action,
    and read back the pending registration plus checked-in add-on purchase rows
    behind those visible cards.
    Organizer overview app coverage also proves checked-in rows disable
    participant cancellation while transfer preserves existing check-in history;
    in-flight writes continue to disable conflicting actions.
  - The same profile documentation journey checks submitted receipt status,
    event context and amount, with a scoped database readback.
    `docs/profile/discounts.doc.ts` checks `/profile/discounts`, the seeded
    ESNcard, independently formatted validity date, action availability,
    invalid-save blocking and the unchanged original persisted row. These four
    profile journeys were consolidated into the documentation suite to avoid
    repeating their fixture setup and
    browser interactions in separate functional specs.
  - Live external ESNcard active-card add/refresh/remove and expired-card status
    outcomes with readable error states are represented by the live journey in
    `docs/profile/discounts.doc.ts`, an external-provider-tagged Playwright path
    with fail-closed `E2E_LIVE_ESN_CARD_IDENTIFIER` and
    `E2E_LIVE_ESN_CARD_EXPIRED_IDENTIFIER` credential preflight. It stays out of
    deterministic baseline CI, while the Release workflow calls the protected,
    fail-closed provider certification workflow. That workflow runs the Auth0
    Management/Google Maps integration projects before the ESNcard provider and
    provider-error UI coverage. The dedicated ESNcard project itself needs no
    ESNcard API key or unrelated Auth0 Management/Google Maps provider
    credentials.
    Generated discounts docs now include a credential-gated, secret-safe live
    walkthrough for the active add/refresh/remove and permanently expired
    add/refresh/remove lifecycles. The same file also includes a helper-backed baseline note for
    readable ESNcard statuses, pending save/refresh/remove labels, shared
    in-flight write guards, trimmed save payloads, and provider-unavailable
    retry copy. The seeded card journey belongs to the documentation coverage
    described above. App and server tests cover upsert payload normalization, readable mutation
    errors, readable status labels, save/refresh/remove action states,
    global per-user card reads/upserts, refresh persistence, provider-outage upsert
    rejection before inserting or updating the stored card, and scoped removal.
    Local app coverage also proves that save, refresh, and remove actions share
    an in-flight guard so profile discount-card writes do not overlap. App
    route coverage keeps the profile on child routes without fragment redirects
    or compatibility routes. Generated-doc source coverage keeps the
    discounts guide tied to the local ESNcard helper functions and provider
    outage retry semantics.
    PostgreSQL cases cover global identifier ownership, absent and all-status
    eligibility changes before registration or approval, and first-card saves
    waiting until a prepared admission price commits. They also cover current
    recipient transfer prices, disabled-provider policy, and refresh results
    arriving after replacement or removal/re-add. Actual home-organization,
    profile, and onboarding operations settle alongside those locks; provider
    calls remain outside card and admission transactions. The fixture cases
    separately prove account-lease ownership, bounded cancellation, physical
    connection closure, and exact private-state restoration.
  - Tenant onboarding, account-creation retry, and cross-tenant join behavior.
    Server and schema coverage proves policy/question normalization, verified
    identity, profile and answer validation, exact completion rules, immutable
    version/answer constraints, requirements-changed rejection, and tenant-bound
    acceptance/answer foreign keys. The request-context integration enforces
    current completion before protected tenant RPCs receive a user context. App
    helper coverage proves Auth0-data prefill, existing-profile/current-answer
    prefill, email-verification gating, payload normalization, error-message
    mapping, privacy acceptance, and the invalid/submitting/mutation-pending
    submit guard shared by the visible submit button and handler.
    `specs/profile/create-account.spec.ts` adds credential-gated functional
    coverage for a generated Auth0 user creating a current-tenant account,
    landing on profile, persisted email address for updates and name fields, tenant
    assignment, default role assignment, and DB cleanup.
    The matching integration-tagged create-account doc now reads back the
    persisted global user, tenant assignment, default role assignment, and
    cleans up the generated database rows when Auth0 Management credentials are
    available.
    `docs/users/tenant-onboarding.doc.ts` promotes the existing functional
    cross-tenant journey into a generated, page-backed member guide. It captures
    the required setup form, unchanged-home warning, and explicit home-tenant
    action; reads back the membership, default role, policy acceptance,
    question answers, and persisted home tenant; then refreshes the profile and
    cleans up every created row. The same file's administrator guide retains
    screenshots, immutable-version warnings, required question configuration,
    forced reacceptance, and persisted-record checks.
    The administrator guide also checks the original policy prefill, publishes
    a new policy/question set, proves the publishing administrator is
    immediately returned to setup, opens the choice list with one Space press
    before taking the setup screenshot, and reads back reacceptance. Keeping
    the shared-user home mutation in one Playwright project avoids a parallel
    cross-project write race.
    `docs/users/create-account.doc.ts` retains the
    credential-gated first-login guide and now includes current privacy-policy
    acceptance and first-home-tenant persistence.
    Shared RPC schema coverage proves account-creation and profile-update
    **Email for updates** format validation, matching the create-account/profile
    edit form validators.
    The integration-tagged create-account doc also asserts the editable email
    field is labeled "Email for updates" when Auth0 Management credentials are
    available.
    Root route-manifest coverage keeps `/create-account` reachable to
    authenticated users without a tenant assignment while protected feature
    routes keep assigned-account and auth guards.
    A Docker-backed docs pass also keeps the create-account baseline note and
    credential-gated integration path executable under the local runtime; the
    live Auth0 path still requires Auth0 Management credentials to satisfy its
    fail-fast precondition.
  - Submitted-receipt visibility belongs to two distinct documentation journeys:
    `docs/profile/user-profile.doc.ts` checks the seeded profile receipt card,
    while `docs/finance/receipt-submission.doc.ts` follows a newly submitted
    organizer receipt into the personal profile. Both verify status, event,
    amount and persisted database rows. Local app/server coverage proves readable
    submitted-receipt status labels, amount formatting, and
    `finance.receipts.my` profile-card row normalization.
- Finance/receipts:
  - Keep finance route-denial cases and route-manifest specs aligned as
    transaction, receipt approval, and reimbursement routes change.
  - Keep receipt review and reimbursement docs aligned with the manual
    notification and manual money-movement scope. Local component coverage,
    finance docs, and receipt flow specs now pin that the reimbursement queue
    records an Evorto transaction only, that money movement remains manual
    through the selected payout method, that reimbursement actions require a
    selected receipt plus the chosen payout detail, that selected totals sum the
    selected rows only, that receipt submission snapshots its currency, that
    approval/profile displays use that recorded value, and that reimbursement
    groups and ledger transactions cannot mix or replace recorded currencies,
    that approval/rejection actions stay disabled while the
    form is invalid, receipt details are loading, or the review mutation is
    pending, that receipt approval additionally requires the exact
    tenant/event/submitter-bound object to pass a storage existence check while
    rejection remains available without that object, that reimbursement
    recording stays disabled while the refund
    mutation is pending, and that finance receipt contact details prefer the
    submitter's email for updates with login email fallback.
    `docs/finance/receipt-review-reimbursement.doc.ts` now follows the exact
    owned receipt through a real MinIO-backed preview, approval, and
    reimbursement by id/file name, reads the approved/refunded state back, and
    removes the owned receipt, upload, recipient, and generated reimbursement
    transaction after the documentation journey. This guide also seeds a scoped
    upload row with no object and proves approval is disabled while rejection
    still succeeds. It retains the recorded purchase country after the allowed
    countries change and verifies the rejection reason on the organizer's
    receipt card, then restores the tenant's receipt settings and timestamp.
  - Keep event-organizer receipt submission action coverage aligned with the
    two-step upload-plus-submit flow. Local app coverage now pins that Add
    receipt remains disabled while the event has not loaded yet, while the
    original upload is pending, and while the submit mutation is pending. The
    receipt submit dialog now has focused local coverage for required and
    supported files, tenant-allowed countries, invalid amount/date inputs,
    attachment-name fallback, and cents normalization before submit.
    `docs/finance/receipt-submission.doc.ts` starts from visible **Events**
    navigation, opens the exact seeded event and organizer receipt section,
    demonstrates missing-file and deposit/alcohol-over-total recovery, uploads
    a PDF, and reads back the tenant/event/submitter-bound upload plus every
    persisted amount. It then proves the organizer card, personal profile card,
    absence of a submission email, and the denial/read-isolation boundary for
    a regular member of the same tenant. The shared
    `support/utils/receipt-submission.ts` navigation and dialog flow also backs
    the functional submission spec so the guide and regression path cannot
    silently diverge. The readback accepts any configured HTTP(S) S3-compatible
    endpoint while requiring the exact tenant/event/user-bound bucket-key
    suffix. Database rows are deleted in-test, while volume-less MinIO test
    objects are discarded with the Compose container instead of risking a
    cleanup request against a developer-configured remote object-storage
    endpoint.
  - Keep paid-registration webhook counter coverage aligned with buyer-plus-guest
    spot counts. Local shared coverage pins the capacity count helper used by
    webhook completion/expiry updates; Stripe replay specs remain
    credential-gated.
  - Notification or email follow-up behavior once the product path exists.
- Scanning/check-in:
  - The scanner result now has page-backed add-on fulfillment coverage. The
    functional scanner spec seeds included and optional quantities, proves
    one-unit redemption and immediate latest-redemption undo, prevents redeemed
    quantities from being cancelled, previews the optional-purchased-first
    cancellation allocation, rejects fractional quantities, forces included-only
    cancellation to a no-refund outcome, and exercises explicit with-refund and
    without-refund optional-purchase choices. It reads back distinct redemption
    and reversal events, exact source allocations/counters, refund allocations,
    and restored inventory, and verifies the free optional-purchase path reports
    that no monetary refund is required. Least-privilege coverage keeps
    redeem/undo available while explaining and hiding cancellation until its
    separate capability is granted. `docs/scanning/addon-fulfillment.doc.ts`
    follows the same
    deterministic result URL, captures the overview, undo, cancellation dialog,
    and completed counters, and leaves real-device camera review as an explicit
    manual step instead of treating synthetic camera input as proof. The paid
    Stripe cancellation and refund status are covered by
    `docs/events/registration-cancellation.doc.ts`.
  - Docker-backed system-Chrome organizer aggregate review now passes for the
    scanner spec and generated event-management docs. The page-backed scanner
    spec confirms buyer-plus-guest
    check-in, later remaining-guest arrival after the buyer was already checked
    in, persisted scanner counters, and the organizer overview checked-in
    aggregate using explicit registrations created against the seeded past event
    instead of generated filler registration state. Local app coverage also
    proves organizer overview stat aggregation reads the same `checkedInSpots`
    counter updated by scanner check-in mutations, and scanned-registration
    component coverage pins
    check-in button labels plus selected spot-count copy. Event-management docs
    now execute the generated guest-quantity check-in, assert the persisted
    registration and counter updates, restore the seeded counter, and call out
    that guest-quantity check-in increments the organizer checked-in count by
    the attendee plus selected guests.
    Generated-doc source coverage keeps the event-management docs aligned with
    the dedicated scanner flow, scanner warning states, guest-quantity count
    updates, organizer cancellation scope, and paid-transfer/refund deferrals.
    Generated event-management docs also seed a confirmed registration with
    guests, capture the scanned-registration page, assert the organizer
    checked-in aggregate after scanner writes, and restore the seeded counter,
    so docs assert guest progress and the buyer-plus-guests check-in action
    instead of only describing it in Markdown.
    Organizer overview read-model and app coverage remove direct reassignment;
    the current participant creates the private offer and the recipient reviews
    and accepts it. The retired organizer dialog and direct-transfer handlers
    have no remaining callers.
  - Flaky-network check-in coverage in the scanner spec aborts the first
    check-in request (retry succeeds, counted once) and drops the response of a
    check-in the server already committed (retry is recognized as the same
    intent, so spots are counted once, not twice); the generated guide explains
    the retry and "Check-in not confirmed" behavior.
  - Keep scanned-registration action guards aligned with the write/refetch
    lifecycle. Local app coverage now pins that the check-in action is disabled
    when scan state disallows it, no spots are selected, the write is pending,
    or the local success state is already recorded. It also pins guest-count
    input clamping before the check-in mutation payload is built, and server
    handler coverage rejects negative guest counts and counts above the
    remaining guest quantity before writes can run. The page-backed scanner spec
    also asserts that the visible check-in action stays disabled after the local
    success state is recorded for both buyer-plus-guest and later-guest-arrival
    flows, and both page-backed scanner paths now assert the organizer overview
    checked-in aggregate after scanner writes.
  - Organize-list check-in (EVO-67): the scanner spec checks in a confirmed
    attendee only from the organizer overview's row action, then the later
    guests through "Check in guests" (dialog starts at 1 guest, singular
    snackbar), asserting that the attendee check-in time stays unchanged, the
    guest count and option counter update, and the checked-in aggregate
    matches. The first guest response is lost after commit. Try again uses
    the same operation, confirms the guest, and leaves both counts unchanged.
    The active dialog shows prior arrivals, and a read-only history
    stays available after the last check-in. A scanner-only organizer
    (confirmed organizing ticket, role without `events:checkInManually`) sees
    no manual check-in action, can still reach scanner confirmation, and gets
    the manual action once the permission is granted. The
    confirm dialog still blocks check-in outside the window.
    `docs/scanning/check-in.doc.ts` documents the same flow, the "Manual
    check-in" permission and the later-guest step. App and server coverage
    pins row-action visibility (`canCheckInManually`, confirmed, not
    checked in or guests left, not the viewer's own row), the dialog's guest
    bounds (Signal Forms field, locked while the write is pending), blocking
    states (a failed or offline-paused ticket reload, a ticket transferred
    to someone else) and error copy. Server coverage refuses a manual
    check-in whose expected attendee no longer owns the ticket, before and
    under the registration lock, and decodes a payload without a method as
    a scan. The dialog sends EVO-26's operation key (kept across a retry
    whose outcome is unknown) and the expected attendee and guest state it
    showed.
  - Ticket QR deep links (EVO-26): `specs/scanning/scanner.test.ts` proves a
    signed-out visitor is redirected to sign-in with the ticket path as the
    return target and no check-in, a phone-sized signed-in helper sees the
    ticket preview with no write until Confirm is pressed, and a user without
    scanner access gets the load error and no write.
- Tenant/global admin:
  - Authenticated Browser review for the global-admin tenant list and
    tenant-create/edit flows. The global-admin tenant Playwright spec now
    functionally covers tenant list filtering, no-match state, operational row
    fields, connected Stripe-account support lookup, tenant detail review,
    create/edit form relaunch-scope copy, disabled empty create submit, and
    a temporary tenant create with initial privacy-policy and database readback,
    required create/edit reasons, atomic application-audit readback, and cleanup,
    plus seeded edit save with database readback and fixture restoration. Generated
    global-admin docs now read the seeded localhost tenant row before asserting
    list/detail/search/edit fields, create a temporary tenant with database
    readback and cleanup, then save a tenant-name edit, read it back from the
    database, then reviews the discoverable platform audit log and cleans up the
    generated records, so the guide is tied to persisted tenant state. It also
    pins list -> create -> created detail, list -> detail -> edit, edit cancel,
    edit save, audit navigation, and external tenant-domain link targets so
    page navigation cannot silently drift while authenticated Browser runtime
    review is blocked. Local server/app coverage already proves the list,
    tenant detail, tenant create, and tenant edit surfaces return, render, and
    persist operational tenant state for support review, and local app coverage
    proves the tenant list can be filtered by operational fields, including
    connected Stripe account ids, with readable load-failure messages and
    account labels. Tenant form coverage also proves create/edit payload
    shaping, mutation-pending submit disabling, and the visible relaunch
    tenant-scope notice before page-backed runtime is available.
  - Keep tenant settings docs and payload tests aligned when new editable
    tenant settings move out of the deferred-settings summary. Current local
    coverage proves the general-settings page can persist editable
    URLs/SEO/legal-text/receipt-country/ESNcard fields with database readback,
    the form trims optional editable values before sending the RPC payload,
    includes supported currency/locale/timezone selections in the update
    payload, and normalizes blank optional values before the RPC call. Server
    admin-handler coverage also pins that currency changes are rejected once
    template, event, receipt, or transaction data exists and that timezone
    changes are rejected once tenant event or transaction data exists. The
    global-admin handler applies the same fail-closed currency rule to audited
    platform edits instead of silently reinterpreting stored minor units. Tenant
    schema, admin-handler, and
    route coverage pin supported relaunch currency/locale/timezone values,
    hosted legal text fields, public legal page routes, and tenant logo/favicon
    upload storage paths while normalizing legacy context payloads.
    General-settings identity coverage also pins read-only tenant name, primary
    domain, and Stripe account support lookup labels.
    General-settings component coverage also pins that invalid, submitting, and
    mutation-pending saves stay disabled so slow settings writes cannot
    double-submit, and that brand-asset uploads stay disabled while any upload
    is active or mutation-pending.
  - Tenant operations settings now have page-backed persistence and generated
    documentation coverage for reply-to name/email, connected Stripe account
    id, and the tenant-wide active-registration limit. Both journeys use a
    unique seeded tenant, assert the stored tenant row, reload the page for UI
    readback, and restore the original settings in cleanup. The generated guide
    explains the fixed notification From address, the external Stripe-account
    verification responsibility, the meaning of a zero registration limit,
    tenant boundaries, and save recovery behavior.
  - Global Email Outbox coverage seeds uniquely identified active-sending,
    failed, delivery-unknown, and sent rows and registers their owned cleanup
    immediately after scenario acquisition. Functional and generated-doc
    journeys navigate through the guarded global-admin shell, assert global
    status summaries, organization/recipient details, plain outcome messages,
    sent history, and Check again readback. The list shows up to 100 messages,
    placing failures, unknown outcomes, and abandoned claims first, then ordering
    each group by its most recent update. Permission coverage allows platform
    admins and denies ordinary signed-in users on the direct outbox route.
    Waiting messages receive one dispatch attempt; abandoned sending claims
    become delivery-unknown without another send. Failed and unknown rows remain
    stored and read-only; Check again does not retry or resend a message.
  - Trusted tenant URL coverage derives one secure HTTPS public origin from the
    normalized primary domain and rejects credentials, non-default ports,
    paths, fragments, alternate hosts, and absolute URL overrides. Production
    notification and Stripe return links ignore request origins and global app
    origins; local development may use only an explicit loopback runtime
    origin. Platform tenant create/edit, database readback, application/API
    append-only audit snapshots, tenant detail links, and generated docs cover
    the normalized domain. Tenant administrators see the primary domain
    read-only and cannot mutate it through tenant settings.
- Roles/user management:
  - Docker-backed system-Chrome least-privilege organizer coverage exercises
    event/template role selectors through the organizer fixture. Server
    coverage proves lookup permissions and lookup-only role results;
    template/event autocomplete specs fail loudly when seeded roles are
    missing, and generated template/event-management docs document duplicate
    hiding from real browser flows.
    `specs/seed/seed-baseline.test.ts` also pins default organizer roles to
    `templates:create`, `templates:view`, and `events:create`, matching the
    organizer fixture's template/event authoring contract.
  - Keep app action icons on the Font Awesome component path. Local source
    coverage now fails if app templates or components reintroduce direct
    Material icon elements or `MatIconModule`, preserving the shared
    premium icon package path.
  - Keep template-to-event mapper coverage aligned with the event form as richer
    reusable template data is added. Local app coverage now proves event
    defaults, source registration option ids, registration-window offsets, and
    private organizer planning tips at the template-to-event boundary. The
    server snapshots template mode, questions, reusable add-ons, and every
    included/optional option mapping into event-owned rows; later template edits
    leave that snapshot unchanged.
  - Template detail component coverage pins reusable add-on purchase timing and
    registration-option labels. Server handler coverage pins event-owned add-on
    snapshots and organizer fulfillment. Create-event component coverage pins
    the visible copy notice when a template has reusable add-ons.
  - Seed baseline coverage pins free and paid reusable template add-ons attached
    to participant template options so the template detail add-on surface has
    deterministic data once Browser/runtime review is available.
  - Keep shared registration-mode labels aligned whenever stored modes are
    implemented or retired. Local shared coverage now keeps event/template
    authoring controls and template detail summaries away from raw storage ids.
  - Local shared coverage pins admin-facing permission labels and descriptions,
    including the labels used for role-form dependency copy and the generated
    permission reference.
  - Keep role create/edit submit guards aligned with the write lifecycle. Local
    app coverage now pins that invalid, submitting, and mutation-pending role
    forms stay disabled, and the component submit path shares the same guard.
  - Existing-user role assignment has page-backed functional and generated-doc
    coverage for assign, persisted readback, removal, empty readback, permission
    context, the read-only role-chip surface, and safe cleanup. Server coverage
    also proves the user list pages tenant users before joining role rows and
    applies search before pagination, so multi-role users do not collapse page
    size.
- Registrations:
  - `docs/events/registration-cancellation.doc.ts` covers ordinary free
    participant cancellation, organizer cancellation, guest-capacity release,
    zero-refund readback, cancellation and waitlist emails, deadline denial, and
    confirmation safety. The free-cancellation journey now follows the queued
    waitlist message as its authenticated recipient, proves that the email did
    not reserve capacity, leaves the old waitlist entry through its confirmation,
    creates a separate confirmed registration while capacity remains, and reads
    back the cancelled/confirmed registrations, option counters, and confirmation
    email. Live provider delivery to a real inbox remains external evidence. Its
    Stripe add-on journey settles two optional
    units beside one included unit, redeems the included and one purchased unit
    through the production service, then proves participant cancellation
    preserves redeemed units, restocks only the remaining purchased unit, and
    creates one exactly allocated refund claim. Signed local failed and
    generation-1 succeeded webhooks exercise the production handler, scanner
    and Profile projections and immutable refund
    history. The guide also documents
    permission/tenant boundaries and retry/idempotency guidance without
    claiming a new denial test or live provider settlement certification.
  - `specs/events/manual-approval.spec.ts` and
    `docs/events/manual-approval.doc.ts` now cover application creation, free
    approval, paid approval and Checkout completion, exactly-one payment/email
    readback, participant refresh, payment-setup recovery, and cancellation.
    Keep these paths aligned with the durable payment-claim invariant and the
    organizer fresh/retry/session-ready states.
  - `specs/events/negative-registration-states.spec.ts` adds active
    page-backed coverage for closed registration windows, role-ineligible direct
    links, and waitlist affordances. Server/app unit coverage already proves
    closed-window rejection, role eligibility, unsupported stored
    registration-mode rejection, unsupported-mode no-waitlist card behavior,
    waitlist joining, and leave-waitlist cancellation.
  - `docs/events/register.doc.ts` now includes generated documentation
    journeys for closed registration windows, full participant options with a
    waitlist action, and role-ineligible direct links, in addition to free and
    paid registration walkthroughs. The free and paid journeys select one guest,
    verify the two-spot capacity transition, persist `guestCount`, and prove the
    undiscounted paid transaction charges two base-price spots. Its
    **Buy add-ons after registration**
    journey starts from the ordinary event list, documents before/during sales
    windows, immediate free fulfillment, the durable paid pending state and
    same Checkout link after reload, and settled entitlement readback. The
    dedicated
    `docs/events/registration-transfer.doc.ts` owns transfer guidance.
  - `docs/events/announcement-discovery.doc.ts` replaces the retired unlisted
    guides. It selects organization roles for a published announcement, verifies
    persisted roles and list inclusion, clears the selection, and proves that
    a shared link still opens the announcement. Cleanup owns restoration before writes.
  - `docs/events/event-discovery.doc.ts` is the first source in the published
    **Find an event** guide. It uses three disposable approved events to
    explain role eligibility, main navigation, grouping by viewer day,
    labeled section time until the device zone is known,
    account sign-up state, desktop and compact navigation, empty results, and
    failed-read recovery. Signed-out checks preserve direct-link access while
    requiring sign-in for choices. Cleanup deletes its registration, options,
    and events and restores every isolated-tenant event time.
  - `specs/events/events.test.ts` verifies a traveling organizer creates and edits section times without shifting untouched sign-up windows or deadlines.
  - `specs/events/timezone-label.spec.ts` checks labeled section schedules before hydration and without JavaScript, then participant times, section equivalents and DST gaps across matching, same-offset and distant zones. Organizer checks cover title space, section time, menu bounds and keyboard activation at 320, 390 and 1440 px.
  - `specs/events/event-discovery-eligibility.test.ts` covers role eligibility
    across attendee and organizer choices, unrestricted choices, signed-out
    default-role discovery, announcement role targeting, and shared-link
    access without bypassing sign-in. Its route-scroll case is inherited from
    the separate 17A browsing layer; schedule assertions use that layer's
    public event-detail presentation.
  - `specs/resilience/core-load-recovery.spec.ts` aborts one `events.create`
    request, proves the create-from-template form retains the title and renders
    an accessible retry state, scans that state with Axe, then retries through
    successful event-detail navigation. Component and generated-doc coverage
    distinguish transient retry from stale-template restart guidance.

## Current Notes

- `tests/support/fixtures/parallel-test.ts` seeds isolated `test` profile tenants per test.
- `tests/setup/database.setup.ts` seeds a shared `docs` profile tenant and persists `.e2e-runtime.json`.
- Docker-backed authenticated checks currently need an Auth0-registered app
  origin. Use `APP_HOST_PORT=4200 bun run docker:start` on this machine unless
  the generated worktree port has been added to the Auth0 callback URLs.
- Scenario handles from `seeded.scenario.events.*` are the preferred way to address seeded entities.
- Scanner writes and organizer checked-in aggregates remain in
  `tests/specs/scanning/scanner.test.ts`. Inclusive price labels and paid
  registration ESN discounts remain in `tests/specs/events/price-labels-inclusive.spec.ts`
  and `tests/specs/discounts/esn-discounts.test.ts`. Seeded profile card display
  and invalid-save blocking are covered by `tests/docs/profile/discounts.doc.ts`.
- `tests/specs/admin/global-admin-tenants.spec.ts` and
  `tests/specs/permissions/global-admin-route-guard.spec.ts` cover the
  global-admin tenant list/create/detail/edit workflow and allow/deny route
  guards as part of the complete application baseline.
- `src/app/core/app-query-client.spec.ts` proves separate Angular application
  injectors cannot share cached permissions or data.
- `src/app/events/events.routes.spec.ts` proves organizer and edit routes
  register their functional guards directly instead of returning guard
  functions from lazy wrappers.
- `specs/seed/seed-baseline.test.ts` fails explicitly when the core scenario
  handles point at missing event or registration-option rows.
- `docs/events/register.doc.ts` fails explicitly when the regular-user fixture
  or seeded paid registration option required by the walkthrough is missing.
- Profile event-card docs/spec seeding fails explicitly when the source
  scenario registration options for confirmed or checked-in cards are missing.
- Finance receipt flow specs fail explicitly when the tenant fixture is missing
  and verify the exact seeded approval/reimbursement receipt instead of the
  first visible finance queue row.
- Finance overview docs seed visible and cancelled transaction rows before
  documenting the transaction list, so the generated guide proves cancelled
  transactions stay omitted from that surface.
- Finance-tagged specs remain the main candidates for selective CI filtering when needed.
- Event, registration, template, finance receipt, scanner, and event-discovery specs should fail loudly when deterministic fixture state is missing instead of silently passing through skips.
- The complete-run reporter fails selected Playwright runs with skipped or
  fixme outcomes. Credential-dependent projects fail their selected-run
  preflight when credentials are unavailable; they do not silently skip tests.
- Keep Playwright list/discovery titles readable during authoring and review;
  placeholder metadata is an editorial concern, not a separate CI gate.
- Credential-gated Playwright paths now include both generated docs and
  non-doc specs: `docs/users/create-account.doc.ts`,
  `specs/profile/create-account.spec.ts`, and the live section in
  `docs/profile/discounts.doc.ts`.
- Playwright `--list` discovery does not clean or write generated docs output,
  and baseline fixture imports do not require Auth0 Management credentials.
