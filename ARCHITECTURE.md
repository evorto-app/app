# Architecture Context

Evorto is an Angular SSR application with a server/runtime layer built around Effect, typed RPC contracts, Drizzle, Postgres, Stripe, Auth0, and object storage.

This file describes the runtime. [Product](PRODUCT.md) owns the agreed
behavior, including changes still to come. Use the
[feature map](docs/product/features.md) and
[permission map](docs/product/permissions.md) to trace entry points and gaps.

## System Shape

Evorto is a tenant-based app.

At a high level:

- Angular renders the app, including authenticated SSR pages.
- Cookie-based authentication allows authenticated server-side rendering.
- The server/runtime layer exposes typed Effect RPC APIs.
- Data is persisted in Postgres through Drizzle.
- Payments and refunds are handled through Stripe.
- Auth is handled through Auth0 for now.
- The `ObjectStorage` Effect service uses private Scaleway S3 in hosted
  environments, MinIO locally, and a fake in unit tests.
- The `EmailDelivery` Effect service uses Scaleway Transactional Email in
  hosted environments, Mailpit locally, and a fake in unit tests.
- Tenants are resolved from domains.
- Playwright drives regression tests and generated product documentation.

## Non-Negotiable Architecture Choices

Do not casually replace these choices:

- Angular
- Angular SSR
- cookie-based authentication
- Angular Material for components
- Taste-guided UI composition within the existing semantic theme tokens
- Tailwind for styling/layout utilities
- TanStack Query for client data/query state
- Effect v4
- Effect RPC for app/server contracts
- Effect Schema at server/API boundaries
- Drizzle as the database schema/query layer
- Postgres as the persisted relational store
- Stripe for payment and refund lifecycle
- tenant/domain-based product model

Changing one of these requires an explicit design decision, not incidental refactoring.

## Runtime and Rendering

Evorto uses server-side rendering.

Cookie-based authentication is important because authenticated pages should be renderable on the server. Agents should avoid introducing assumptions that authentication only exists client-side.

SSR-sensitive work should consider:

- tenant resolution from request domain
- authenticated user context
- cookie/session behavior
- redirects
- server/client data consistency
- whether a page must work before client hydration

## Tenant Resolution

Tenants are resolved by domain.

The current relaunch schema stores one active primary domain per tenant. That
domain may be an Evorto-provided subdomain or a manually configured custom
domain, but automated multi-domain/custom-domain verification is outside the
current runtime model. Derive the production HTTPS origin for email and Stripe
return links from the normalized primary domain; local development may use an
explicit loopback runtime origin. Never derive an external URL from
caller-controlled request headers. Only a platform administrator may change
the saved tenant host.

If no tenant matches the request domain, fail closed or show a tenant-not-found state. Do not guess a tenant.

Tenant context affects:

- visible events
- available roles
- user role assignments
- registration eligibility
- templates
- tenant settings
- branding
- legal pages
- Stripe/payment configuration where applicable

## Tenant Runtime Formatting

The product's formatting locale is fixed to `de-DE`; it does not provide UI
translation. Currency and business timezone remain tenant-specific runtime
configuration. Supported currencies are `EUR`, `CZK`, and `AUD`; the timezone
is an IANA name and defaults to `Europe/Berlin`. SSR and browser rendering must
resolve the same tenant values: use currency for money defaults and
recorded-money display, and use the tenant timezone for scheduling,
registration/check-in windows and organizer inputs. Participant displays start
with labeled section time. After hydration, format instants and regroup event
days in the reported device zone without changing business calculations.

## Angular App Boundary

The Angular app should follow the repo's app guidance:

- standalone components
- no NgModules
- no explicit `standalone: true`
- `ChangeDetectionStrategy.OnPush`
- signals for local state
- `computed()` for derived state
- `effect()` for side effects
- native control flow
- Signal Forms for new form work
- Angular Material components where suitable
- Taste app-screen guidance, adapted through the `project-design` skill
- Tailwind for styling and responsive layout
- Font Awesome Duotone icons through `<fa-duotone-icon>`
- no new `<mat-icon>` usage

Use the typed RPC Angular client for data access. Do not reintroduce legacy client patterns or bypass type errors with cast hacks.

## Server/API Boundary

The server should remain Effect-first.

Use:

- Effect services
- `Context.Service`
- composed `Layer`s
- Effect RPC
- Effect Schema for input/output validation
- typed error channels
- explicit domain error mapping

Do not introduce new Express/Hono server paths.

Unexpected runtime failures should remain defects until the boundary where they can be logged and surfaced correctly. Do not hide defects with silent fallbacks.

Permission implications must use shared evaluation semantics in the client and
server. The client may use them for navigation and affordances, but each server
read and write remains responsible for enforcing the resolved permission.

## Data Boundary

Drizzle schema is the source of truth for persisted shapes.

Agents should:

- derive types from Drizzle where possible
- avoid duplicate handwritten DB model types
- develop against the new relaunch schema without incremental migrations
- keep old-to-new data transfer in a separate TypeScript job with read-only
  access to the legacy source; validate imported values against the new
  contracts and make date/time-zone conversion policies explicit
- define real database constraints where needed
- keep relation optionality accurate
- be careful with event/registration/payment archival model changes

High-risk data areas:

- tenant isolation
- role and capability assignment
- event lifecycle state
- registration options
- registration exclusivity
- capacity and waitlist handling
- pending paid registrations
- Stripe payment/refund mapping
- guest quantities
- add-on entitlement, redemption, cancellation, and stock state
- transfer-bundle identity across registration, add-on quantities, source
  payments, and fulfillment history
- check-in state
- receipt persistence
- event archival

## Auth Boundary

Auth0 is the current auth provider.

The product does not require anonymous registration. Users need an account to
register, but people who are not signed in may discover eligible published
events through the public event view.

Auth-related changes should preserve:

- cookie-based auth
- SSR support for authenticated pages
- global users across tenants
- tenant-scoped role assignments
- home tenant support
- social login / lightweight account creation where available

For ordinary role-based access, persisted tenant-role grants must decode against
the current tenant permission schema before a request receives its user context.
Invalid or retired grants fail request resolution instead of being silently ignored. Platform authority
comes only from the explicit platform principal, never a tenant role. The
verified platform-administrator claim grants all tenant permission keys in both
request permissions and the real app user's effective permissions, regardless
of membership, tenant onboarding, or assigned role grants. Do not persist this
override as a tenant role or membership. Ordinary users still require membership,
current onboarding, and valid persisted role grants. The current tax permission is `admin:tax`; the retired `admin:manageTaxes` alias is
not accepted by role forms or request resolution.

The built-in Section Admin role is marked by `roles.sectionAdminRole`. It stores
no grants (`permissions` is `[]`) and resolves at request time to the full
tenant permission list, so new permissions apply without a data change. Custom
roles cannot store `admin:manageRoles` or `users:assignRoles`; a stored
leftover fails request resolution like any other invalid grant. The role cannot
be edited or deleted. Tenant creation adds the role without a holder. The
last-holder rule is enforced in the `users.assignRoles` transaction under the
tenant role-graph lock, which also checks again that the actor still holds the
role. There is no populated database to
convert today. Any later import of existing sections must create the role and
name at least one verified holder per section before the import counts as
complete.

For the `receipts:approveOwn` rollout, pause role edits and receipt traffic
until all older web instances have drained. Require administrators and receipt
reviewers to reload open tabs before reopening those flows. Older servers
can allow self-approval without preserving submitted totals, and older
readers cannot decode the new grant. Once written, use
forward recovery, not an older server image. Existing explicit grant lists
remain unchanged, even if they previously listed every permission.

Tenant onboarding is part of the auth boundary. A cross-tenant join records
acceptance of the tenant's current privacy policy and answers to required
tenant-wide onboarding questions before creating the tenant membership. That
first completed membership becomes the user's home tenant. A later automatic
join must not overwrite it; only an explicit profile action may do so. Every
privacy-policy change creates a new acceptance requirement and tells the tenant
administrator making the change that affected users must re-accept it. Supported
tenant-wide question types are short text and selection from a list. Resolve
the current policy/version and required answers for every
authenticated tenant user; block tenant-scoped actions with an immediate,
accessible completion flow until they are current.

Changing auth provider is possible in the future, but not an incidental task.

## Platform Administration

Platform administrators are independent platform principals. They may perform
any platform operation for any tenant at any time without a tenant membership.
Keep that authority explicit in the request context and audit trail rather than
silently impersonating another tenant user or depending on tenant roles. A
verified platform administrator's own persisted app identity may be used by
ordinary tenant APIs with every tenant capability; those requests retain their
resolved tenant boundary. The global-admin UI links to the organization's own
website for ordinary management rather than shipping parallel editors or
dedicated payment and refund recovery tools; narrowly scoped support tools are
added only when real operational cases justify them. Platform writes (currently
organization create and update) keep their explicit target, reason, and audit
requirements. Record actor, target tenant,
action, before/after data, reason, and timestamp in application/API append-only
audit entries for every cross-tenant platform action. Authorization remains in
the Effect server layer; the database schema does not install RLS policies or
privilege-revocation hooks for this boundary.

## Payment Boundary

Stripe is the source of truth for payment state.

Evorto should use local payment data only as application state derived from Stripe and app workflow needs.

New payments belong to the payment account attached to the organization.
Attaching the first account is an explicitly confirmed private operation;
changing or disconnecting it is unsupported. The same external payment account
may be attached to more than one organization, but that does not join their
members, events, settings, or records. Every payment action remains scoped to
the organization where it started. Evorto's [application fee](src/server/payments/application-fee.ts)
is rounded in minor currency units on the whole payment. The
[reduced rate](infrastructure/scaleway/README.md#provisioning-the-prague-application-fee-exception)
requires explicit provisioning. Organizations control their other payment
and cancellation settings, with narrower sign-up-option overrides where configured.

Each persisted payment and tax-rate binding retains its owning account. Every
customer, payment-page, payment, expiry, or refund call uses that account. Do
not add account rotation, remapping, disconnect, fallback, or compatibility
flows.

Event registrations and add-ons have no non-Stripe paid path. Without a
connected Stripe account, persisted and editable registration options and
add-ons must be free. Manual finance transactions used by other workflows do
not authorize cash or manually settled event payments.

A registration transfer is one atomic bundle boundary: the registration plus
all included, free, and purchased add-ons, their fixed quantities, original
source-payment allocations, guest/check-in state, and fulfillment history.
Claiming a transfer must not accept recipient-selected add-on omissions or guest
changes. Price the unchanged bundle from current base prices and the recipient's
current discounts, refund each original Stripe source for its exact remaining
refundable amount after prior successful refunds, and calculate the recipient
payment independently. Only a wholly free bundle with no refund obligation may
complete database-only.

Participant-question answers are recipient-owned data, not bundle state. Every
transfer uses the authenticated private recipient claim, which validates current
questions and atomically replaces any source answers with the recipient's own.
The current owner creates a code; its hash is persisted and the raw code is never
included in a page URL. There is no direct organizer or participant reassignment.
Today the source registration ID remains the identity throughout payment and
handoff. The [target transfer](PRODUCT.md#transfers-and-resale) issues a
linked registration and new QR on success. Preserve source evidence and
stale-owner protection across that change. The current mutation guard blocks
admission during any active offer. The [target at the door](PRODUCT.md#transfer-at-the-door)
distinguishes an unclaimed offer from pending checkout.

A recipient's existing waitlist place is a claim conflict: reject it before
changing the offer, registrations, acquisition history, payment, or refund
state.

Transfer ownership and refund provenance use an application-append-only
acquisition ledger. Production server code inserts ownership epochs,
acquisition-owned payments, priced components, refund allocations, and exact
refund-plan provenance, but does not update or delete them. Composite `NO ACTION`
foreign keys make source registration, payment, lot, transfer, and refund
evidence fail closed against cascading deletion. PostgreSQL does not currently
deny direct updates or deletes by the database owner; operational schema resets
and test cleanup may remove ledger rows. Resolve the current acquisition under
the tenant-scoped registration lock. Authorization remains in the server
Effect/RPC boundary; this design does not add PostgreSQL RLS.

High-risk payment flows:

- Stripe Checkout
- webhook processing
- pending registration cleanup
- registration confirmation after payment
- refunds
- transfer/resale flow
- tenant payment configuration
- financial reporting

Stripe webhook receipts carry a fresh `claim_id` UUID on insertion and each
stale-claim takeover. Completion and release require that token and processing
status, so a late former owner cannot acknowledge or delete a recovered claim.
A fenced-out completion or release reports lost ownership without changing the
HTTP response. Claim fencing protects receipt ownership; payment transitions
still require their own transactional idempotency guards.

Agents must not fake successful payment state locally without respecting Stripe lifecycle.
Application approval, capacity reservation, and Checkout creation must have one
durable owner and one live payment transaction per registration. Capacity and
payment transitions belong in atomic, replay-safe state changes.

## Notification Boundary

Customer-facing email is rendered from React Email components and committed to
the transactional outbox before delivery through the configured provider. Do
not bypass the outbox for template rendering, delivery, idempotency, or failure
observability. Each queued row receives at most one dispatch attempt. An abandoned
sending claim becomes delivery-unknown without another send.

Failed and delivery-unknown rows remain stored and read-only. The product does
not expose an email requeue, retry, resend, or correction mutation.

## Location and Image Provider Boundary

Google Maps is required production infrastructure for location search and place
details. Keep provider/configuration failures explicit, and require live
credential-backed verification before release.

See [required production integrations](PRODUCT.md#required-production-integrations)
for provider scope.

## Storage Boundary

Object/blob storage is used for uploaded files such as receipts.

Local development uses MinIO. Production storage may differ behind the same app-level storage boundary.

Agents should avoid tying application behavior to MinIO-specific assumptions unless working on local runtime tooling.
Authorized receipt-media preflight binds an upload to the current tenant,
event, and submitting user before object storage accepts it; submission then
consumes that authorized upload rather than trusting an arbitrary object key.

## Local Runtime and Worktrees

The local runtime should make dependencies easy to start and isolate.

Expected local dependency stack:

- Docker Compose
- pinned PostgreSQL 19 with worktree-isolated ports and volumes
- MinIO for blob storage
- Mailpit for transactional email inspection
- Stripe CLI for test-mode webhooks
- separate web and polling-worker processes built from the same image
- app server on a configurable local port where possible

The project should support multiple worktrees running in parallel. Worktree-local generated env/runtime configuration should avoid collisions in Docker project names and service ports.

The app port may remain constrained by Auth0 callback configuration, but the architecture should not make parallel worktrees harder than necessary.

## Hosted Runtime and Delivery

Scaleway staging in `fr-par` is the first hosted target. The same immutable
Linux/amd64 image starts as exactly one role:

- `web` exposes public HTTP, RPC and SSR and runs no background loops.
- `worker` runs private, bounded, idempotent email, checkout, refund and
  receipt-orphan jobs on a schedule. Its HTTP mode also handles the separately authorized
  [first payment account setup](ops/scaleway/payment-setup.md).
- `ops` is private. It can explain and apply a schema plan. In staging it
  can also initialize an empty database or perform a confirmed reset and
  reseed. The [staging deployment](.github/workflows/scaleway-staging.yml)
  selects the [reset path](src/server/ops/schema-operations.ts).

All roles reach PostgreSQL 17 over a private network with verified TLS and
bounded pools. Static infrastructure is Terraform-owned; protected GitHub
deployment workflows own immutable image revisions and synchronized
role-scoped secret values. A rollout at `staging.evorto.app` replaces
application records with seed data. [Production promotion](.github/workflows/scaleway-production.yml)
at `alpha.evorto.app` checks the schema plan against existing data. It requires
staging acceptance and a separate enablement decision. Check the
[runbook and dated status](infrastructure/scaleway/README.md#staging-availability)
before relying on an environment.

The server resolves tenants from the real `Host` header, does not accept
`X-Forwarded-Host` as tenant authority, and trusts forwarded scheme only at the
configured platform boundary. `/healthz` remains DB-free, `/readyz` performs a
behavioral SSR probe against the configured tenant host, and `/version` proves
environment, revision, and image digest. Effect OpenTelemetry exports traces to
Scaleway Cockpit; native structured container logs carry the same release
identity. Sentry is not part of the runtime.

One private, versioned, encrypted application-data bucket holds tenant assets
and receipts. Browser receipt uploads use a five-minute exact-key signed POST
policy followed by server-side authorization, object size/magic-byte
verification, and atomic finalize/consume state. Public media hosting and
rich-text media processing are deliberately outside this platform slice.

Operational details, secret boundaries, DNS records, and acceptance drills live
in `infrastructure/scaleway/README.md`.

## Common Change Areas

Agents should usually start in these areas when working on related changes:

- event discovery
- event creation/editing
- template management
- review and publishing workflow
- registration options
- registration eligibility
- registration checkout/payment
- waitlists
- transfer/resale
- guest quantities
- QR code generation/check-in
- roles and capabilities
- tenant settings/branding/legal pages
- receipts/reimbursements
- generated Playwright documentation
- local runtime/test helpers

Use module-local `AGENTS.md` files and READMEs for implementation-specific guidance.

## Browser and Playwright Relationship

The Codex in-app Browser plugin is for exploratory verification and manual
validation:

- understand page structure
- reproduce issues
- inspect console/network behavior
- check visual states
- validate that a changed UI feels correct
- explore flows before encoding them in tests

Playwright is for repeatable confidence:

- regression tests
- CI coverage
- deterministic product flows
- generated user/admin documentation
- screenshots and evidence for documented flows

A useful pattern is:

1. Use Browser to explore and validate behavior.
2. Encode the final expected behavior in Playwright.
3. Use Playwright screenshots/docs as durable evidence.

## Documentation Architecture

Playwright-generated documentation should be grouped by feature area, not by persona first.

Persona metadata or tags may be added later.

Feature-area grouping should align with test organization where practical.

## Architecture Watchpoints

### SSR and auth

Current default: authenticated pages should work with cookie-based SSR.

Raise this when: changing auth, redirects, tenant resolution, page loading, or server/client data fetching.

Do not: make authenticated pages depend only on client-side auth unless explicitly approved.

### Tenant isolation

Current default: tenant data is isolated except for global users and cross-tenant membership.

Raise this when: changing queries, caching, roles, templates, registrations, payments, files, or generated docs.

Do not: load tenant-scoped data without an explicit tenant boundary.

### Registration data model

Current default: registration options are flexible, mutually exclusive per event, role-gated, and used for both participant and organizer signup.

Templates and events own independent simple/advanced configuration modes. A
template-to-event operation copies a snapshot; it never leaves a live link that
silently mutates the event later. In simple mode, the UI projects one organizing
and one non-organizing option. In advanced mode, it uses a stable option-id list
with an explicit organizing flag. Missing organizer or participant options are
diagnostic warnings, not persistence blockers, because optionless operational
events are valid. Mode changes require explicit confirmation. Returning to
Simple requires exactly one option of each kind. That check alone cannot
guarantee that all configuration remains visible.
See the [target editor rules](PRODUCT.md#simple-and-advanced-registration-configuration)
for participant add-ons, question mappings and lossless conversion.

### Event discovery

Ordinary published events store no separate discovery audience. A signed-in
member sees an event in the normal event list when at least one sign-up choice
accepts one of their current organization roles, or has no role restriction.
Whether a choice is for participants or organizers does not create a second
audience setting.

For a person who is not signed in, the server checks whether at least one
sign-up choice is available to any role assigned by default to new members. A
choice without a role restriction is shown this way only when the organization
has at least one such default role. The public event view excludes private
management details and still requires sign-in before registration. Every
sign-up attempt checks current eligibility and all other conditions again on
the server.

Following a direct link keeps failures visible. A person who is not signed in
gets a clear sign-in state without restricted choices. A signed-in member with
no available choice gets the explicit ineligible state. Neither path may hide
the event or use a fallback audience.

Information-only announcements use a separate rule because they have no sign-up
choices. They store the organization roles selected by an organizer. A
signed-in member sees the announcement in the event list when they hold at
least one selected role. People who are not signed in never borrow default
roles for announcements, and no selected roles means link-only. This selection
does not grant access, assign roles, or send messages. Templates store neither
event discovery settings nor announcement roles.

Add-ons are reusable event/template entities with explicit many-to-many option
attachments. Each attachment must keep included entitlement quantity separate
from optional purchase quantity. [Purchase totals](src/db/schema/event-registration-addon-purchases.ts)
change with purchases, redemption, undo and cancellation. Preserve the
underlying [lots](src/db/schema/event-registration-addon-purchase-lots.ts),
payment allocations and [fulfillment events](src/db/schema/event-registration-addon-fulfillment-events.ts)
so later edits cannot rewrite settled history. Guests remain a typed registration-level
quantity because capacity, price, cancellation, QR scanning, and partial
check-in have different invariants from ordinary stock add-ons.

Registration configuration UI should keep ownership shallow: the page-level
Signal Form owns the option and attachment collections; bounded partial forms
receive their field slice through inputs and use projected slots for option
actions. Do not build an unbounded nested tree of option → add-on → purchase
forms or duplicate client/server payload models.

Scanner redemption and its immediate undo are tenant-scoped, conditional writes
that require organizer/check-in access. Staff cancellation also requires
explicit authority on every mutation. The existing per-unit path remains
until the [whole-registration change](PRODUCT.md#cancellation-and-refunds).
Refund creation remains Stripe-connected-account work and must
not refund included units or already redeemed/cancelled quantities twice.

Transfer uses the same settled entitlement graph as one inseparable bundle.
Recipient flows may collect current eligibility answers and payment, but may not
reselect add-ons, rewrite quantities, or discard fulfillment history.

Raise this when: changing schema, event setup UI, checkout, capacity, discounts, waitlists, guests, or check-in.

Do not: flatten the model in ways that block the known product workflows.

### Event archival

Current default: support archival at the data-model level for relaunch, but do not add automatic archival without explicit product direction.

Raise this when: changing event graph persistence or personal-data retention behavior.

Do not: copy personal data into archive records unless there is a clear retention reason.
