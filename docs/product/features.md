# Feature map

Start with the task and follow its entry point. [Product](../../PRODUCT.md)
defines the agreed outcome. The [permission map](permissions.md) lists the
required grants and where they are checked. This is the companion to
[EVO-113](https://linear.app/evorto/issue/EVO-113).

**Current** describes the [reviewed source](https://github.com/evorto-app/app/tree/82cf46fd8bd86d9f410a829dbb3b154fec6cae5c)
on 20 December 2026. **Gap** identifies an existing workflow that still
differs from Product. **Planned** describes an entry or action that is
missing on that revision. Use the linked scenarios to verify behavior.
Availability in a deployed environment needs a separate check.

[Discover](#find-an-event) · [Join](#join-and-manage-an-account) ·
[Book](#register-pay-or-withdraw) · [Transfer](#transfer-a-ticket) ·
[Prepare](#prepare-and-publish) · [Run](#run-an-event) ·
[Finance](#manage-expenses) · [Afterwards](#after-the-event) ·
[Administer](#administer-the-section-and-platform) · [Questions](#open-product-questions)

On mobile, open **More** for the available administration, finance and Hub
links. [Navigation](../../src/app/core/navigation/navigation.component.html)
and [routes](../../src/app/app.routes.ts) show the current names. Check
direct links as well as visible actions, including as a different user or
in a different section.

## Find an event

**Current** — open Events, then an event. Visitors see public choices.
Signed-in users see events matching their roles. Full or closed options can
still match. Check a restricted direct link, a user with no suitable role and
a section without default roles. Private meeting details must be absent
before confirmation. A link-only announcement can open without being listed.

- Compare a near-midnight event in two time zones. The participant list
  regroups by device day. Details show the section equivalent when different.
  Before hydration or without a known device zone, expect labeled section time.
- **Gap** — the list drops ended events, including older drafts a creator may
  still open by link. **Planned** — title search and past-event navigation,
  then a calendar with the same audience and day boundaries. A multi-day
  event must survive switching views. Defer host and Hide full filters.
- **Planned** — enable a public calendar feed per section and offer a
  separate private subscription. Change an event's start and verify one
  updated entry. A disabled public feed and revoked private link must stop
  disclosing events.
- **Planned** — show the host on details. For partner signup, follow the
  external link and verify a click in Organize without creating a ticket.

[Discovery rules](../../PRODUCT.md#discovery-and-calendar) ·
[Visibility tests](../../tests/specs/events/event-discovery-eligibility.test.ts) ·
[Time tests](../../tests/specs/events/timezone-label.spec.ts) ·
[Private location](../../tests/specs/events/private-location.spec.ts)

## Join and manage an account

**Current** — Sign in → Finish setup. Verify the current policy and required
answers before section access. A second section must ask for its own data.
Changing policy text or URL triggers acceptance again. Changing external text
at the same URL is undetectable. Editing or reordering the question set can
retire the old question IDs and require new answers.

- **Profile** shows contact and home settings. Visit a different section
  and check the warning on Profile. Changing home requires an explicit action.
  Opt into phone sharing, check the two audiences and withdraw consent.
- **Profile → Events** opens the user's registrations. **Discounts** appears
  when the section enables the program. Check card validity at event start
  and that a second account cannot take the first validated claim.
  **Receipts** appears once the user has submitted expenses.
- **Planned** — show section-specific roles and event counts. Compare those
  counts with the person's events. Offer a personal data export and a deletion
  request. No self-service deletion, section departure or automatic historical
  anonymization is implied by today's profile.

[Identity rules](../../PRODUCT.md#tenants-and-identity) ·
[Onboarding](../../tests/docs/users/tenant-onboarding.doc.ts) ·
[Profile](../../src/app/profile/profile.routes.ts) ·
[Contact tests](../../tests/specs/events/event-contacts.spec.ts) ·
[Discounts](../../tests/docs/profile/discounts.doc.ts)

## Register, pay or withdraw

**Current** — Events → event details → choose an eligible option. Check the
signup window, price, guests, included items and optional extras. A user
cannot hold both participant and organizer registrations. Free signup can
confirm immediately. For paid signup, return from checkout and check the
server-confirmed ticket. Never infer payment from a redirect.

- **Apply** records a request. Approve a free and a paid application from
  Organize. The paid applicant still has to pay. Uncertain payment keeps a
  real hold. **Gap** — the attendee cutoff can prevent withdrawal before
  approval, and ending an unapproved application can restore add-on stock
  it never reserved. Check both withdrawal and decline against the original
  capacity and stock. [EVO-140](https://linear.app/evorto/issue/EVO-140)
- **Waitlist** — compare a full first-come participant option during signup
  with an application, a helper option and a closed window. Only the first
  offers a [waitlist](../../src/server/effect/rpc/handlers/events/event-registration.service.ts).
  **Gaps** — leaving is subject to the cancellation cutoff, organizer demand
  is missing and expiry cleanup can free a place without alerting the list.
  Compare ordinary cancellation, webhook expiry and
  [cleanup](../../src/server/registrations/expired-checkout-cleanup.ts).
  A notification must never create a reservation.
- **Gap** — the current limit under Admin Tools → Sign-up rules counts
  pending and confirmed registrations for events that have yet to start,
  including organizer bookings. To test the [rolling quota](../../PRODUCT.md#registration-model),
  book two participant tickets on the same day for events in different
  months. Both count by booking time. Cancel one and verify that one remains.
  An exempt event and an organizer signup leave the count unchanged. With
  one slot left, two simultaneous requests must yield just one new signup.
- **Cancel** on the attendee's ticket uses ticket terms. Staff can cancel
  from Organize with the additional permission. **Gap** — today's whole-ticket
  dialog uses configured fee terms with no staff amount selector. Test a
  promised full refund with and without override authority and reconcile
  later purchases, prior refunds and final fees across payments.

[Registration rules](../../PRODUCT.md#registration-model) ·
[Application tests](../../tests/specs/events/manual-approval.spec.ts) ·
[Payment completion](../../src/server/registrations/registration-checkout-completion.postgres.spec.ts) ·
[Cancellation tests](../../tests/specs/events/seeded-registration-cancellation.spec.ts)

## Transfer a ticket

**Current** — the owner opens a confirmed ticket and selects **Create transfer
link**. Send the code privately. The recipient signs in to the same section,
opens the shared transfer page (`/registration-transfers`), enters the code
and reviews the bundle. Verify their own answers and discounts. A waitlisted
recipient must leave first. Pending payment preserves the seller's ticket.

**Gaps** — the current handoff retains the registration ID, so a saved QR
can still locate the buyer. Cancelled purchased units can remain in the
price. An offer may be created after entry. A scanner can show a confirmation
that the server rejects during a live offer.

Check the [target handoff](../../PRODUCT.md#transfers-and-resale) on a full
event. An unclaimed offer can be cancelled by confirmed admission after a
warning. Pending checkout blocks new entry and competing buyers. A handout
is visible to the buyer. The first admission ends resale. On success only
the new QR works, the place count is unchanged and retries cannot admit twice.

[Transfer tests](../../tests/specs/events/registration-transfer.spec.ts) ·
[Pricing](../../src/server/registrations/registration-transfer-pricing.ts) ·
[Mutation guard](../../src/server/registrations/registration-transfer-mutation-guard.ts) ·
[Finalization](../../src/server/registrations/registration-transfer-finalization.ts)

## Prepare and publish

**Current** — Templates → category → template → Create event. Template
administrators also maintain categories, reusable options, questions and
add-ons here. Verify the event keeps its snapshot after a template edit.
Create event starts from a template, even for an announcement. The
[permission description](../../src/shared/permissions/permissions.ts)
also mentions a blank event, but that path is unavailable.

- **Current** — count copied questions across all options. A template or
  event can contain up to [25 questions](../../src/shared/registration-question-limits.ts)
  and [20 add-on types](../../src/shared/registration-quantity-limits.ts).
  These limits apply to the whole setup, even in Advanced.
- **Gaps** — first save needs dates, description and the inherited choice
  list. A participant add-on can be shown at creation and hidden on reopening
  in Simple. Try changing the options before saving, reopening an incomplete
  draft and returning from Advanced without dropping an option or mapping.
- **Current** — submit from the event, then have a reviewer use Admin Tools
  → Event reviews. Return it, edit it and resubmit. Approval publishes.
  **Gaps** — location can be missing. Reviewers cannot inspect the full
  setup, feedback is missing in the editor and approval lacks a note control.
  Neither an editor with Edit all events nor a confirmed organizer can yet
  make the agreed post-submission corrections.
- **Planned** — from a template browse its earlier runs. From each eligible
  record remove only unused events, unused templates or empty categories.
  A cancelled registration or an unfinished receipt upload must block event
  deletion. A called-off event with registrations needs manual handling.

[Event rules](../../PRODUCT.md#event-lifecycle) ·
[Template routes](../../src/app/templates/templates.routes.ts) ·
[Editor tests](../../src/server/effect/rpc/handlers/events/events-lifecycle.handlers.spec.ts) ·
[Approval walkthrough](../../tests/docs/events/event-approval.doc.ts)

## Run an event

**Current** — event details → Organize this event (**Manage** on mobile).
Confirm a helper signup and repeat after cancellation. Check that users
without event or receipt access cannot open the roster.
The [permission map](permissions.md#event-operations) distinguishes event
management from receipt access.

- **Gaps** — overview totals combine attendees and organizers, and pending
  payment visibility depends on the signup mode. With one organizer and no
  participants the target should show zero participants and one organizer.
  Confirm real option names, arrivals, contact groups and deliberate reveal
  of payment holds.
- **Planned** — compare expected and actual income and costs in the
  [organizer budget](#check-the-event-budget). A confirmed organizer can see
  those totals without being able to open the detailed Finance summary.
- **Current** — the roster has separate XLSX downloads with and without
  answers. Check-in times in the [workbook](../../src/server/exports/event-registrations-spreadsheet.ts)
  use section time in `YYYY-MM-DD HH:mm` format. The column heading omits
  the zone. **Gap** — receipt managers alone can still get the answer workbook.
  The planned screen and answer export must both reject that user.
- **Current** — assign a section user who lacks an eligible signup role and
  has reached their personal limit. The manager can still add them to a free
  organizer option with no questions. Verify the notification. A full option,
  a duplicate registration or even one optional question must block assignment.
  **Add organizer** refreshes choices on open. Release a place in another
  session and use **Refresh** in the full dialog to make it available.
- **Current** — On a confirmed free organizer row, managers with both
  permissions see **Cancel ticket** for themselves and **Remove organizer**
  for others. While identity is pending neither appears. If lookup fails
  without a known identity, only **Cancel ticket** is available to those
  with cancellation rights. Paid organizer choices require **Cancel ticket**.
  On a free choice, a positive registration or add-on transaction that
  has not been cancelled requires cancellation rights for **Remove organizer**
  on that row. The usual start and check-in restrictions apply.
- **Current** — Scanner → personal QR, or manual entry from Organize with
  the extra grant. Admission runs from one hour before start to two hours
  after end. The first action includes the buyer. Admit remaining guests
  later, rescan, hand out a unit and undo it. **Gaps** — the section-day
  scanner gate can hide the camera within that window. Staff can still
  cancel individual unused units while [EVO-148](https://linear.app/evorto/issue/EVO-148)
  is pending.
- **Planned** — print the shared event QR on A4. Test self check-in as
  a confirmed attendee and a free walk-in. Disable each setting separately.
  Opening the link must never register anyone or mark attendance.

[Organize](../../src/app/events/event-organize/event-organize.html) ·
[Export tests](../../tests/specs/events/organizer-registration-export.spec.ts) ·
[Scanner tests](../../tests/specs/scanning/scanner.test.ts) ·
[Check-in window](../../src/shared/event-check-in.ts) ·
[Handout tests](../../src/server/registrations/addon-fulfillment.postgres.spec.ts)

## Manage expenses

**Current** — Organize → Add receipt. After an event, an organizer with a
ticket can reopen it from Profile → Events. Check the upload, event and amount,
then inspect the submission in Profile → Receipts. The regular event list
does not give staff without a booking an equivalent route to an ended event.

**Current** — Finances → Receipt approvals → review. Verify both approval
and rejection, including the extra grant for self-approval. In Receipt
reimbursements, group approved expenses by recipient and currency. Recording
payment must not issue an attendee refund. Compare with Transactions.

**Planned** — in Outstanding receipts, clear the final receipt of one of two
ended events. Only that event leaves the queue. Today's lists group review
and reimbursement work separately.

[Expense rules](../../PRODUCT.md#receipts-and-reimbursements) ·
[Finance routes](../../src/app/finance/finance.routes.ts) ·
[Receipt tests](../../tests/specs/finance/receipts-flows.spec.ts)

### Check the event budget

**Planned** — open Organize as a confirmed organizer. Compare the four
[budget amounts](../../PRODUCT.md#event-budget-and-financial-summary)
using an event with 30 participant places at €10, 10 at €20 and five
free helper places.

| What to check   | Example                                                                                             | Expected result                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Expected income | All participant places sell at the listed prices.                                                   | €500 at full capacity. The free helpers add no income.                                                                           |
| Expected costs  | The last three runs cost €260, €300 and €340 for 20, 30 and 40 confirmed people across all options. | €300 × 45 ÷ 30 = €450. All 45 places count, including helpers.                                                                   |
| Actual income   | Eight €10 places and two €20 places have been paid. Another checkout is pending.                    | €120 received. The pending checkout contributes nothing.                                                                         |
| Actual costs    | €120 approved, €60 reimbursed, €40 awaiting review and €15 rejected.                                | €220 including €40 awaiting review. Approval or reimbursement of that €40 keeps the total at €220. Rejection reduces it to €180. |

Repeat with no history, one previous run and no confirmed people. Check
that a guest counts as a person and that another section's runs cannot
affect the estimate. A new signup changes paid income only once payment
succeeds. It leaves the capacity-based estimates unchanged.

With [the required Finance access](permissions.md#finance), follow the link
to the same event in Finance. Reconcile collections, fees, refunds and
provisional amounts with transaction history. Verify the denied direct
link separately as an organizer without View transactions.

## After the event

**Planned for release.** Start with the template and change one copied
setting on the event. Confirm the other settings and existing events do not
change. The following workflows are absent from the reviewed app.

- Compare section statistics with authorized platform aggregates. Excluded
  events must not contribute. A section user sees only their own section's
  data. Counting and export details still need decisions.
- Open an enabled event as a checked-in user, then as someone who only
  registered. Only the former qualifies to rate. A planned email star link
  prefills feedback without submitting it.
- In an enabled gallery, test a participant upload, owner deletion, another
  participant's denied deletion and the two separate moderator rights.
  Public access to a private original must fail.

[Reporting, ratings and photos](../../PRODUCT.md#reporting-ratings-and-photos) ·
[Independent event settings](https://linear.app/evorto/issue/EVO-99)

## Administer the section and platform

**Current** — Admin Tools opens the section's settings and membership tools.
Check each with the appropriate [section permissions](permissions.md#section-administration).

- **Members and Member roles** — search users, inspect roles and assign
  them. **Gap** — custom roles can still carry powerful management grants.
  The protected Section Admin and last-holder checks, bulk assignment,
  visible onboarding answers and cross-event history are pending. Test
  retained administration, a changed filter and overlapping sections.
- **Appearance** controls public branding, Home and footer links. Members
  Hub has a separate audience and editable resources. **Planned** — section
  pages should accept an eleventh slug, reject a duplicate within one
  section and appear in the footer and sitemap.
- **New member setup and Legal pages** configure questions, text or links.
  **Planned** — retire a question, verify that its answers disappear from
  view immediately, then save onboarding answers as one user. Only that
  user's retired answers in the current section should be deleted.
  **Gap** — the current public pages use the section's link or text. Check
  that the required platform notice remains reachable with either choice.
- **Payments and Tax rates** show readiness and configure paid options.
  Verify currency and time-zone locks separately. Account setup is private.
  A section with no connected account must still be able to run free events.
- **Evorto admin** opens organization setup, change history and email
  delivery. Test an operator without membership, an explicit write reason
  and an audit entry. Changing a domain record alone cannot provision DNS
  or sign-in. Routine operations use the section site.
- **Time zones** — setup offers [Berlin, Prague and Brisbane](../../src/app/core/geography-labels.ts).
  [Section settings](../../src/app/admin/settings/organization-settings.component.ts)
  also retain a valid stored zone outside that list.
- **Email** — trigger registration, approval, cancellation, transfer and
  receipt notifications. Inspect the recipient and delivery outcome.
  **Gap** — From still uses Evorto while the reply identity can reflect the
  section. Check planned sender and body changes separately, including the
  plain text version and missing-logo fallback.
- **Public guides** — verify the [Pages consumer](https://github.com/heddendorp/evorto)
  and the live guide separately from [local generation](../../tests/README.md).
  The app has no general Help link on the reviewed revision.

[Admin routes](../../src/app/admin/admin.routes.ts) ·
[Section tests](../../tests/specs/admin/) ·
[Hub](../../tests/docs/roles/hub-resources.doc.ts) ·
[Platform tests](../../tests/specs/permissions/global-admin-tenant-override.spec.ts) ·
[Email delivery](../../src/server/notifications/email-delivery.spec.ts)

## Open product questions

These are decisions to make before changing the corresponding behavior.
The current observation does not settle the policy.

- Should publication require an independent reviewer? Today a creator with
  Review events can approve their own submission.
- How should an editor confirm unrestricted access when removing the final
  eligible role? Templates require a role, whereas an empty event option
  allows any signed-in section user.
- Can a guest arrive before the buyer? How many guests can someone request
  on a full application? Today first entry includes the buyer and the form
  limits guests to free places.
- How should staff locate events hidden by their own signup roles? Which
  event information may appear in an old public link preview after the end?
- What limits and audit trail apply to corrections of uncommitted stock
  after publication? The current editor saves only drafts.
- Who can configure implicit organizer grants, if anyone? How should a
  revised privacy policy at an unchanged external URL trigger acceptance?
  Which records survive account deletion and for how long?
