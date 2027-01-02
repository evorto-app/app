# Product Context

Evorto helps associations run recurring events with changing volunteer teams.
A section can reuse what it learned last semester, offer places fairly, collect
payments, check people in and reimburse expenses.

## Product Goal

The goal is to replace the paid production app. Read these rules as product
requirements. Some are ahead of the implementation. The
[feature map](docs/product/features.md) shows how to reach each workflow,
what works today and what remains. The
[permission map](docs/product/permissions.md) traces access to the code.

- **For release**, cover discovery, calendar and subscriptions, event setup
  and review, registration and payment, transfers, admission, receipts, section
  and platform administration, reporting, ratings and protected photo sharing.
- **Planned** changes have an agreed direction. A planned improvement does
  not by itself set a launch deadline. [Deferred work](#out-of-scope-for-now)
  and open decisions stay separate.
- Record changes with the owning Linear issue. Where the original proposal
  differs, follow the linked decision comment. When implementation catches
  up, verify both allowed and denied paths, update the maps and publish guides
  for the delivered flow. See the [product review](https://linear.app/evorto/issue/EVO-112)
  and [verification guidance](QUALITY.md#lightweight-behavior-and-verification-model).

## Product Principles

- Explain the outcome and the next available action in the user's terms.
  Keep provider diagnostics, model names and infrastructure details out of the UI.
- Make common tasks simple and advanced options discoverable. Every new
  workflow needs a visible entry point and user guidance.
- Keep events, roles, settings, payments, legal content and data within the
  section that owns them. Check authority on the server for every action.
- Let people discover public events before signing in. Registration requires
  an account. Role eligibility, availability and staff authority are separate.
- Use Stripe as the source of truth for event payments and refunds. A section
  without a connected account can offer only free options and free add-ons.
- Preserve the full ticket bundle through transfers and the original evidence
  behind each charge, refund, admission and handout.

## Tenants and Identity

A **section** or **organization** is one tenant. An **Evorto user** has a
global account and can join several sections. The section's **Users** directory
includes everyone who joined that Evorto site. **Section member** means someone
who belongs to the association. An account, a section role and an organizing
registration establish different relationships. [EVO-30](https://linear.app/evorto/issue/EVO-30)

The first section joined becomes the home organization. Joining another never
changes it silently. Profile identifies when the current site differs from home
and lets the user explicitly choose another joined organization as home.
Send notifications across sections to the user's chosen communication email.
It may differ from the Auth0 login email.

Ordinary users finish setup with a verified sign-in identity, name, contact
email, acceptance of the section’s current privacy policy and answers to all
active required onboarding questions. Create membership only after completion.
Check the requirements again for returning users. Support text and selection
questions. Keep answers and acceptances scoped to the section. Discard
member and administrator onboarding drafts if the account or section changes.
Require a fresh load before continuing.

Adding, removing or reordering questions preserves answers to each unchanged
question, even when prompts are identical. Changing a prompt, answer type or
ordered choices retires that question and requires a new answer. Adding the
same text later creates a new question.

A privacy policy revision requires fresh acceptance. Warn the administrator
before publishing. Edits to an external site at an unchanged URL are invisible
to Evorto. Record a new version with changed text or a version-specific link.
How to signal changes behind an unchanged URL remains open.

**Planned onboarding access** — administrators with View all members can read
active answers for their section. Hide retired questions and answers immediately.
On the next successful onboarding answer save, delete only that user's
retired answers in that section.
Do not touch other users, other sections or policy acceptances.
[EVO-70](https://linear.app/evorto/issue/EVO-70#comment-5a11b652-918e-4f31-bdd7-c5fd349a1f15)

A phone number belongs to the user across sections. It is optional and
private until its owner opts in. To share it,
the owner must have a confirmed registration. Confirmed attendees can see
organizer names and shared organizer numbers for that event. Confirmed
organizers and users with **Organize all events** can see shared numbers of
confirmed attendees and organizers. That section-wide grant works without a
personal ticket. Receipt access alone never qualifies. Recheck on each load
after opt-out, cancellation or number removal. Exclude phone numbers from public
pages, the directory and roster exports.

**Planned** — Profile shows the user's own section roles and counts of events
created and organized, consistent with My events. It also offers a personal
data export and a deletion request. Removing login access and personal
identifiers is different from erasing every historical record. Provider
cleanup and retention of receipts and financial history still need review.
[EVO-81](https://linear.app/evorto/issue/EVO-81) · [EVO-29](https://linear.app/evorto/issue/EVO-29#comment-d209ecd2-d63c-498a-939c-6c0b1c28cf4b)

Resolve each section by its single active primary domain. Reject an unknown
host. Use HTTPS and the saved domain for production email and Stripe return
links, and a configured loopback origin locally. Never build outbound links
from an untrusted request header.

## Personas

- **Section administrators and board members** manage the section's settings,
  roles, templates, publishing or finances according to their permissions.
- **Organizers and helpers** prepare and run specific events. A section can
  model different duties through organizer options.
- **Participants** discover events, register, pay where necessary, manage a
  ticket and attend.

### Platform administrators

A verified platform administrator can operate across organizations and has
every section capability on ordinary section pages and APIs without joining
or completing onboarding. Use the operator's real app identity. Never create
a membership, assign a role or impersonate a user to provide that access.
Section roles cannot grant platform authority.

Global administration covers overview, organization setup, email delivery
outcomes and change history. For routine work, open the section's own site.
Avoid duplicate management screens and dedicated payment or refund recovery
tools. Add a support action only for a demonstrated need.

Dedicated platform writes must identify the target section and reason. Record
actor, target, action, time and typed before and after values in the same
transaction. Ordinary operations remain scoped to the current section.
Personal profile, membership, home selection, receipt submissions and ticket
transfers stay with the user. Management authority creates no personal ticket.

## Core Workflows

[Discover](#discovery-and-calendar) · [Register](#registration-model) · [Cancel](#cancellation-and-refunds) · [Transfer](#transfers-and-resale) · [Check in](#check-in) · [Run an event](#running-an-event) · [Finance](#receipts-and-reimbursements) · [Section settings](#tenant-customization)

Start with a template, configure registration options, submit for review and
publish. Eligible users sign up or apply, pay when required and manage their
tickets. Organizers run admission, fulfill add-ons and submit expenses.
Finance reviews receipts and records reimbursement. Keep non-personal history
where possible without implying that archival runs automatically.

## Event Lifecycle

Every event follows **Draft → Pending review → Published**. Publishing is the
approval act. Returning an event for changes restores Draft and keeps the
feedback visible. Creators can find their own drafts and submissions without
access to everyone else's. Discovery of older events belongs in event history.

- **Draft.** Start from a template and let the creator edit all inherited
  settings, including the choice list, before the first save. Preserve work
  across reopening. Dates, location and other unknown details may remain
  empty. Every option must be free or have a valid price, even in a draft.
- **Submit or resubmit.** Require a complete event including location. Identify
  missing fields and invalid options without losing edits. Show reviewers
  dates, public content, location, each option, pricing and attached add-ons.
- **Review.** Review events allows approval, an optional note or a return with
  feedback. It grants no editing rights. Keep material fields locked for
  ordinary creators after submission.
- **Correct.** Edit all events allows corrections to a submitted or published
  event in the existing editor. Validate and save without changing its state.
  A reviewer with both permissions can edit before or after approving and
  leave the creator a note. No second editor is needed.
- **Update directions.** A confirmed organizer for the published event can
  update the public description, audience-specific post-signup instructions
  and location. Keep meeting points and online joining details private until
  confirmation. This grant excludes dates, prices, capacity and signup rules.

[EVO-123](https://linear.app/evorto/issue/EVO-123) · [EVO-119](https://linear.app/evorto/issue/EVO-119) · [EVO-116](https://linear.app/evorto/issue/EVO-116)

**Planned deletion** — creators may delete their own unused drafts. Wider
event deletion requires Edit all events. Block deletion for any signup, even
a cancelled one, any payment, any receipt or an active receipt upload. Only
unused templates and empty categories can be deleted with the relevant rights.
[EVO-71](https://linear.app/evorto/issue/EVO-71)

**Called-off events** remain a manual section responsibility at release.
Admins coordinate communication, individual cancellations and refunds. There
is no one-step cancellation, automatic bulk refund, dedicated cancellation
email or required cancelled flag. [EVO-96](https://linear.app/evorto/issue/EVO-96#comment-c38daa82-621c-41fa-99b5-2d57d14ea277)

### Discovery and calendar

A published signup event has no separate audience. Signed-in section users see
it when at least one choice accepts their roles or has no role restriction.
Signed-out visitors see events available to a default new-user role. Without
a default role, even an unrestricted choice does not make an event public.
A compatible option can still be full or outside its signup window.

A direct link shows visitors public information and asks them to sign in.
Show an explicit ineligible state to a signed-in user with no usable choice.
Recheck role eligibility, capacity and every other signup condition on the
server. Never expose private directions or restricted choices through public
pages, link previews or feeds.

Information-only announcements have no signup options. Organizers with the
appropriate permission choose roles for listing. No roles means link-only.
Visitors cannot borrow default roles to discover announcements. Listing
grants no access, assigns no role and sends no message.

- The calendar is a second view of the same events as the list. Switch back
  and forth without changing visibility or the viewer's day. Show multi-day
  spans and explain the time zone where needed. [EVO-36](https://linear.app/evorto/issue/EVO-36#comment-a632dbaa-a3b3-47f2-88f2-796339e5d4c3)
- Offer two subscriptions. The section controls whether its public feed is
  available. It contains public information only. A private, revocable feed
  contains the subscriber's eligible registrations. Preserve event identity
  across changes. [EVO-37](https://linear.app/evorto/issue/EVO-37#comment-6d2a6fea-7ffc-4471-9580-8e74e402e2fa)
- **Planned** — title search and past events use the same access checks.
  Defer Hide full until waitlists, future openings and multiple choices have
  a consistent availability rule. [EVO-69](https://linear.app/evorto/issue/EVO-69#comment-1d6bc570-f1d6-4dfb-b87d-ffb0abdb91b6)
- **Planned** — show the hosting section or section-managed institution on
  event details. For external registration, link to the partner instead of
  taking internal signups. Show organizers link clicks, separately from
  registrations, attendance and capacity. Defer host filtering.
  [EVO-73](https://linear.app/evorto/issue/EVO-73#comment-7cd24d80-f7e4-4168-a189-bbb31a7531bf) · [EVO-107](https://linear.app/evorto/issue/EVO-107#comment-32bfa457-53c0-4188-8335-7e61fa5c732b)

## Registration Model

A registration option describes who may join, the signup window, available
places, price, discounts, questions, add-ons and whether the person organizes
the event. Use roles for eligibility, including restrictions for special
programs. Group organizer and helper opportunities separately from participant
tickets and describe each duty. A user has at most one active registration
per event, so they cannot be both participant and organizer.

- **First come, first served.** A free registration confirms when accepted.
  For paid options, hold places and stock until Stripe confirms the outcome.
  Uncertain payment keeps the hold. Release a failed or expired checkout
  only after confirming that it is safe to do so.
- **Application.** Record the requested party and add-ons without reserving
  capacity or stock. Before approval the applicant can withdraw at any time,
  even after the attendee cancellation deadline. Withdrawal and decline
  return nothing that was never held. Check availability at approval, then
  confirm a free place or create a real hold for payment. Random selection
  is outside relaunch scope. [EVO-140](https://linear.app/evorto/issue/EVO-140)
- **Guests.** A signed-in buyer can bring guests as an additional quantity on
  one ticket. Guests need no separate contact details or accounts. Each uses
  a place and pays the option's base price. The buyer's discount applies to
  the buyer. Support partial guest admission.
- **Planned rolling limit.** A section may cap signups at N per X days.
  At signup count the user's non-cancelled participant registrations created
  in that section in the preceding X days. Allow the next one only below N.
  Exempt events neither count nor get blocked. Exclude waitlists and organizer
  registrations. Rescheduling an event does not move a signup between windows.
  Concurrent attempts cannot exceed the limit. Explain why a signup was
  blocked. See the [current cap](docs/product/features.md#register-pay-or-withdraw)
  and [EVO-75](https://linear.app/evorto/issue/EVO-75#comment-cb16e05d-1111-405b-9f33-53f1d7cc99ea).

### Simple and advanced registration configuration

Use the same controls for templates and events, at creation and on reopening.
**Simple** is the default. It has exactly one participant option and one
organizer option. Participant questions, confirmations and add-ons fit here.
**Advanced** supports named lists, multiple helper groups, organizer questions
or add-ons, shared add-on mappings and more complex setups. Operational events
with no signups remain valid. Warn if either audience is absent in Advanced
without blocking a valid save or publication.

Open Advanced whenever Simple cannot faithfully represent the configuration.
Keep all values and stable option identities. Confirm mode changes. Allow a
return to Simple only when everything fits, including question and add-on
mappings. A user can deliberately move references and remove surplus options
in the same save. Never hide or discard existing extras. Each question
belongs to one option. Copy a question explicitly to ask it on another.
[EVO-123](https://linear.app/evorto/issue/EVO-123#comment-bca9b212-a39c-4b64-8a1c-a1bf2157efbc)

### Add-ons and fulfillment

Attach reusable add-ons to specific options. Each association defines an
included quantity and an optional purchase quantity. Included units are
automatic, priced into the option and cannot be removed. Free optional units
are still a choice. Reserve stock when the registration actually holds it.

A scan shows the quantities granted, collected and remaining. Support
quantity redemption and immediate undo for checklist items and physical
goods. A fulfillment record cannot substitute for versioned legal consent.
Stock corrections for future signups must preserve commitments and history.
Keep guest quantities separate from add-on stock and purchase windows.

### Cancellation and refunds

Sections set cancellation and transfer deadlines. Options may override them.
New sections default to transfers until the start and cancellation until 120
hours before the start, with fees refunded. Cancellation and transfer close at
the cutoff. These intervals use elapsed hours. Whole-day template offsets
preserve the local clock.

- Attendees cancel under their ticket terms. The approved scope for attendees
  and staff is the **whole registration**, including remaining add-ons. The
  separate staff action for unredeemed units remains in the current app until
  [EVO-148](https://linear.app/evorto/issue/EVO-148) removes it. Preserve
  historical cancellations, handouts, refunds and stock. Only the optional
  purchased portion can produce an add-on refund.
- Staff need event management access **and** explicit cancellation authority.
  A confirmed organizing registration alone is insufficient. Section admins
  decide whether **Full refund** and **Refund minus fees** are available.
  **No refund** requires an additional permission. Only a holder of that
  permission can override the promised minimum. Record the choice.
  [EVO-72](https://linear.app/evorto/issue/EVO-72#comment-c189df90-1d72-4bd0-97a1-9df611898feb)
- For ordinary cancellations, honor the option's fee terms or the section
  default. When deducting fees, use Stripe's final reported fee for each
  applicable registration and later add-on payment. Reconcile prior refunds
  across payments. Do not treat an estimate as final or reduce a full refund.
  [EVO-111](https://linear.app/evorto/issue/EVO-111)

## Discounts

Discounts belong to an option and normally share its capacity. Each section
can enable its own ESNcard program. A card belongs to a global user. Its
validity must cover the event start, including the start of validity and
excluding expiry. The first successfully validated claim stands. A recurring
dispute may warrant platform assistance later. [EVO-47](https://linear.app/evorto/issue/EVO-47)

Verify live active-card addition, refresh and removal, plus the permanently
expired-card state, for production release.

## Waitlists

Offer a waitlist to eligible participants when a first-come option is full
and signup is still open. Organizer and application options have no waitlist.
Joining is an explicit action. Never add someone after a failed signup
without their consent. A waitlist entry occupies the user's one active choice
for that event but holds no place, stock or signup quota. Show organizers
demand separately. People may leave at any time, including after the
confirmed-attendee cutoff.

Notify eligible waitlisted users once per genuine opening, including when a
verified checkout expiry is handled by cleanup. A notice guarantees no place.
Recheck normal eligibility, limits and capacity at signup. A waitlisted buyer
must leave before accepting a transfer. Until then reject the claim without
changing the offer, ticket, waitlist position or payments.
[EVO-134](https://linear.app/evorto/issue/EVO-134#comment-0dc5cbce-f311-4138-b45a-e637c4d70ec9)

## Transfers and Resale

A participant can transfer a whole free or paid ticket through Evorto.
[EVO-134](https://linear.app/evorto/issue/EVO-134#comment-0dc5cbce-f311-4138-b45a-e637c4d70ec9) changes the identity of the
ticket at handoff. The [current implementation](docs/product/features.md#transfer-a-ticket)
changes the owner on the same registration.

1. The confirmed holder creates a private offer before the deadline and
   before anyone on the ticket has entered. The
   recipient signs in and enters the code on the transfer page. Keep codes
   out of URLs. There is no direct reassignment path.
2. The recipient reviews a fixed bundle of places, guests and all included,
   free and purchased add-ons, including quantities already collected.
   Preserve redemption, undo and cancellation history. Do not copy the
   seller's answers. Check the recipient's eligibility and collect their own.
   The buyer cannot remove items, select fewer guests or change quantities.
3. Reprice at current base prices with the buyer's own eligible discounts.
   Exclude cancelled purchased units. Redemption alone does not lower the
   price. Of three purchased drinks, one cancelled and another collected,
   charge for two and disclose the collected one. [EVO-49](https://linear.app/evorto/issue/EVO-49#comment-bc1f5f70-26aa-44db-8a75-525e62e86c5d)
4. Use Stripe whenever money or a seller refund is involved. Only open a
   payment page if the buyer owes money. A wholly free claim with no refund
   completes after any questions are answered.
5. The seller retains the ticket while checkout is pending. On success
   close the seller's registration, invalidate its QR and issue a linked
   registration and new QR to the buyer. Preserve the place, bundle and
   history without taking a second place. A failed or expired claim leaves
   the seller's ticket usable once the payment outcome is known.
6. Queue the seller refund durably by handoff. Refund each original Stripe
   payment to its full remaining amount after previous successful refunds,
   independent of buyer price and ordinary cancellation fees. Settlement may
   still be pending after the buyer receives the ticket.

### Transfer at the door

- **Offer only.** Warn that checking in will cancel the offer. Confirming
  does both together. Scanning or backing out alone changes neither.
- **Buyer pending.** Block new admissions and competing buyers. Recheck at
  confirmation in case checkout began after the scan.
- **First admission.** Entry by the holder or any guest blocks transfer for
  the entire party. A handout alone does not. After a successful transfer the
  old QR and a stale confirmation must never affect the new ticket.

Apply these rules to admission, including staff scans and manual entry.
A retry returns the recorded outcome without admitting anyone twice.
[EVO-128](https://linear.app/evorto/issue/EVO-128#comment-5d3c6e33-016c-4b4d-81eb-ea68d9242258) · [EVO-49](https://linear.app/evorto/issue/EVO-49#comment-bc1f5f70-26aa-44db-8a75-525e62e86c5d)

## Check-in

Confirmed organizers and helpers for this event and holders of **Organize
all events** can scan personal tickets. Manual entry from the roster also
requires **Manual check-in**. Check the right event, tenant, confirmed ticket,
time window, current owner and remaining guest count. Duplicate scans report
the previous admission. Staff cannot use this route to check themselves in.

**Planned shared event QR** — a separate self check-in workflow. The section and
event must enable it. Provide an A4 sheet for organizers to print with the
code and instructions. A signed-in attendee confirms their own attendance.
Record the method. Opening a link or completing sign-in alone changes nothing.

For a walk-in without a ticket, explain their status. On an eligible free
option explicitly enabled for walk-ins, offer **Register and check in** as
one deliberate action. In Simple mode only the participant option supports
this. Check eligibility, capacity, required answers and confirmation. Never
skip approval or payment. Otherwise offer ordinary registration followed by
check-in once confirmed. [EVO-39](https://linear.app/evorto/issue/EVO-39#comment-ecc7b233-4d76-4a0c-8904-d880a6336999) ·
[EVO-28](https://linear.app/evorto/issue/EVO-28#comment-9fec0dc3-8f4b-4542-a102-8efecb4ae1e3)

## Templates

Reuse titles, descriptions, location, organizer notes, prices, discounts,
capacity, signup windows or offsets, eligibility, instructions, questions and
add-on mappings. An event starts as an editable snapshot of its template's
mode and options. Subsequent template edits never rewrite it. Listing follows
event choices. Announcement audiences belong to individual events.

Copy three independent settings from template to event. An event can be
excluded from statistics, can collect ratings and can offer photo sharing.
Changing one leaves the others alone. [EVO-99](https://linear.app/evorto/issue/EVO-99)

**Planned** — template details list the section's related events, paged newest
first with dates and links. Normal event access still applies.
[EVO-100](https://linear.app/evorto/issue/EVO-100#comment-8aef171f-59c0-4b15-8e70-d4f68ce85bb3)

## Roles, Capabilities, and Eligibility

Permissions grant actions in a scope. Roles bundle permissions and determine
signup eligibility. A persona or role label alone never authorizes an action.
Keep stable keys, clear names, descriptions and dependencies. Compute the same
effective permissions in the app and server. The server decides.

Sections define roles and can mark several as defaults. Assign those roles
when a user joins. A default for organizer choices is distinct from a grant
on joining.

**Launch target** — the protected **Section Admin** role is never a signup
default. It includes every current and future section permission. Several
people can hold it. Only holders and platform administrators may manage roles
and assignments. Platform administrators can appoint the first holder. Never
remove the last one. Custom roles cannot grant platform authority.
[EVO-44](https://linear.app/evorto/issue/EVO-44)

**Planned** — bulk role changes distinguish selected people, this page and
all matches. Show the role, section and count before applying. Preserve other
roles, individual authority checks and last-holder protection. Viewing
registration, attendance or no-show history across events requires both View
all members and authority to see all section events. Access to one event
does not suffice. [EVO-165](https://linear.app/evorto/issue/EVO-165) ·
[EVO-30](https://linear.app/evorto/issue/EVO-30)

A confirmed organizing registration grants specific powers only for its
event. They end when that relationship ends. Separate section permissions
still apply. Keep the [permission map](docs/product/permissions.md) current.
Whether sections can configure implicit grants remains open. Preserve current
defaults pending that decision. [EVO-114](https://linear.app/evorto/issue/EVO-114)

### Running an event

- Show participant places and organizer staffing separately, using real
  option names and attendance. Put contact actions and the roster next.
  Reveal pending payments on request. [EVO-117](https://linear.app/evorto/issue/EVO-117)
- **Planned** — compare expected and actual income and costs in the
  [event budget](#event-budget-and-financial-summary). Keep the roster
  and attendance controls easy to reach.
- For registration answers on screen and in the separate opt-in XLSX export,
  require a confirmed organizing registration for this event or **Organize
  all events**. Neither creation nor receipt access alone qualifies. Check
  access on every request. [EVO-70](https://linear.app/evorto/issue/EVO-70#comment-064de5c8-c140-4df1-b563-7c1bfcd1e089)
- **Planned assignment.** Require Organize all events, View all members and
  Modify organizers together for search, add and removal. Managers can add
  any user of the current section until the event ends to a free organizer
  option with no questions, even optional ones. Self-signup roles and [personal
  signup limits](https://linear.app/evorto/issue/EVO-68#comment-33249b00-e333-4585-b6b5-e87c8072bbc9)
  do not restrict a manager assignment. Keep capacity, stock and one
  registration per event. Confirm immediately and notify the person.
  Removal stops at event start or check-in and also triggers notification.
  [EVO-68](https://linear.app/evorto/issue/EVO-68#comment-e435fead-9c92-4b32-86ca-3854983d2dc6)

## Payments

Use the section's Stripe Connect account for customers, checkout, payment,
expiry and refunds. Evorto adds only the platform application fee. The section
owns its payment configuration. Use Stripe branding where possible. Several
sections may share an account, but each operation stays within its section.
Refund against the account that owns each original payment.

Stripe remains authoritative. Local records support the app and reporting.
Handle webhooks, expiry and reconciliation as payment operations. A manual
finance entry, cash or bank transfer cannot pay for an event or add-on.

Attaching a first account requires a confirmed private operation. Reject it
when there is an existing account, payment history, unfinished payment work,
paid event or template configuration, or tax configuration. Changing or
disconnecting an account is unsupported. In the app and public guides show
readiness only. Keep account identifiers and setup details private. A connected
account alone does not establish provider health or an applicable tax rate.

Only the signed-in confirmed owner or an authorized organizer can render a
ticket QR. A registration ID locates the ticket. The scanner must independently
check section, authority and ticket state.

## Receipts and Reimbursements

Organizers can submit event expenses before or after an event. Reviewers
approve or reject receipts and notify submitters. Self-approval requires
both Approve receipts and the separate Approve own receipts permission.
Reimbursement records a payment made outside Evorto. An authorized person can
record their own already approved reimbursement. Group only by recipient and
currency, using current payout details. [EVO-45](https://linear.app/evorto/issue/EVO-45)

- **Planned queue.** List ended events in **Outstanding receipts** while any
  receipt awaits review or reimbursement. Drop the event when the last one
  clears. Show it again if another receipt needs attention. No formal
  closeout or subsidy setup is required. Off-app work can remain open.
  [EVO-163](https://linear.app/evorto/issue/EVO-163#comment-85aea871-c46f-404a-ba22-ea83bdae57a2)

### Event budget and financial summary

**Planned in Organize.** Give organizers a compact [budget overview](https://linear.app/evorto/issue/EVO-76#comment-6b04edc2-393a-4e80-9c8a-6326ec7e28c3)
for this event. Show the four amounts together so the team can compare
the plan with what has happened so far.

| Budget | Expected                                                                                                                | Actual so far                                                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Income | Multiply each participant option's price by its place limit and add the results. Label this as income at full capacity. | Use amounts paid for registrations after discounts. Exclude unpaid places and pending checkouts.                                  |
| Costs  | Scale the average cost of the last three runs to the size of this event.                                                | Count submitted, approved and reimbursed receipts once each. Show how much of the total awaits review. Exclude rejected receipts. |

For the [cost estimate](https://linear.app/evorto/issue/EVO-76#comment-52510ceb-14a7-4b51-bd55-6c6bfff49256),
use the last three completed runs of the same template in this section.
Multiply their average cost by the new event's total capacity and divide
by their average confirmed headcount. Include **all options** in both
headcounts and count guests as people. Use the same runs for both averages.
For example, €300 per run for 30 confirmed people scales to €450 for 45
places, even before anyone registers.

Show how many runs informed the estimate. If only one or two exist, use
those. With no comparable history or a zero denominator, mark the estimate
unavailable. Never present missing history as a zero cost.

Show this overview to confirmed organizers of the event, people with
**Organize all events** and authorized viewers of the detailed Finance
summary. These totals grant no access to individual transactions, previous
events' receipts or registration answers.

**Planned in Finance.** Reconcile collections, fees, refunds and net before
expenses. Label pending totals provisional. Separate receipt status and
reimbursements from attendee refunds. Require event overview access and
**View transactions** for both the link from Organize and the detailed
summary. Recheck both on direct navigation and on the server.
[EVO-76](https://linear.app/evorto/issue/EVO-76#comment-e5d8dcae-8945-46a1-ac01-aa9a77803b8e)

## Reporting, ratings and photos

These are release requirements. The [feature map](docs/product/features.md#after-the-event)
tracks the missing workflows.

- Sections need statistics and platform administrators need restricted
  aggregates. Respect event exclusions. Settle date, guest, cancellation,
  transfer and attendance counting before promising charts or exports.
  [EVO-35](https://linear.app/evorto/issue/EVO-35#comment-16dabcd7-3c0f-4be7-b04a-3d0b6d05c09d)
- On an enabled, completed event, only checked-in users may rate it. Offer
  one to five stars and optional comments. A planned follow-up email links
  each star to the rating flow. Preserve the selection through sign-in and
  let the user review it. Only explicit submission saves feedback.
  [EVO-41](https://linear.app/evorto/issue/EVO-41#comment-eab2f1a2-2926-4631-a554-cb36ce8ad629) · [EVO-42](https://linear.app/evorto/issue/EVO-42)
- Participants can view and upload to an enabled event gallery. Keep files
  private with signed access. Uploaders can always delete their own photos.
  Use distinct section permissions for viewing all photos and deleting all
  photos. Viewing alone cannot authorize deletion.
  [EVO-43](https://linear.app/evorto/issue/EVO-43#comment-79e8d3c0-3190-45f7-b30b-c264ccf99d1d)

## Notifications

Use email as the first notification channel. Record each notification in a
durable outbox in the transaction that changes the business record. A stable
key prevents duplicates. Render customer emails with React Email separately
from delivery.

Attempt delivery at most once per row. Mark a provider rejection as failed
and an uncertain outcome or abandoned attempt as unconfirmed. Never resend
automatically. Platform administrators can inspect outcomes across sections,
including recipient addresses and subjects. Keep bodies and provider diagnostics
private. The overview is read-only, with no edit, requeue or resend action.

Send confirmation and an authenticated ticket link only after successful
registration. A free approval confirms the place. A paid approval invites the
applicant to pay. Notify users about genuine waitlist openings, registration
cancellation, completed transfers and receipt review. Keep transfer-started,
checkout-expiry, separate payment-result and receipt-submitted emails out of
scope.

**Planned** — in From, use the configured section sender name or section name
with a platform suffix where the provider allows it. Retain the platform
sending address and separate Reply-To. Match the app's visual style in every
message. Include the section name and available logo with a readable fallback.
Exact section colors are secondary to clarity. Preserve plain text, links,
recipients and dispatch rules. [EVO-98](https://linear.app/evorto/issue/EVO-98#comment-5d141a89-4e4e-4e93-be31-7e9a6a5e5172) ·
[EVO-158](https://linear.app/evorto/issue/EVO-158#comment-87c09396-6464-425f-82b4-5ef0a7f37474)

## Required Production Integrations

Google Maps location search and place details are required production
functionality. Production readiness therefore requires approved configuration,
live provider verification, and fail-visible empty/error behavior.

Cloudflare Images is not a supported production dependency or release gate.

## Tenant Customization

Sections configure their appearance, logo, favicon, public links, roles,
legal content, signup limits and payment and cancellation defaults. The
publishing sequence is shared. Simple and Advanced belong to templates and
events. Platform administrators alone manage the primary domain.

**Planned pages** — let authorized administrators publish as many formatted
information pages as their section needs. Each has a distinct section slug.
Link public pages in the footer and sitemap. Keep Home, legal pages and
restricted Members Hub resources separate. [EVO-79](https://linear.app/evorto/issue/EVO-79#comment-798286bd-a117-4d55-bdb6-3995c3f7f0c9)

### Website date and time

Participants see website times and event days in their device’s IANA zone.
When it differs from the section zone, label the device zone inline and show
the section equivalent on event details. Matching zones (including aliases)
need only one time. SSR, disabled JavaScript and unknown zones show explicitly
labeled section time until the device zone is known. Organizers always enter
and edit event times, sign-up windows and deadlines in the labeled section zone.

Use the same participant-day rule in the website list and calendar. Do not
carry this display rule into email, exports, static previews, calendar feeds
or business deadlines. [EVO-164](https://linear.app/evorto/issue/EVO-164)

Use English for the interface, generated guides, emails and section-authored
content. For free-text fields this is an editorial expectation. The editor
does not check the language. Use `de-DE` for date, number and amount formatting.
The section uses an IANA zone, initially `Europe/Berlin`, and
one of `EUR`, `CZK` or `AUD`. Keep recorded amounts in their original currency.
Any template, event, receipt or transaction locks currency, including for
platform administrators. Events or transactions lock section time-zone
changes by section admins. Any platform override must be explicit and audited.

### Legal pages

Require both section and platform content on Imprint and Privacy, including
when a section uses an external link. Each section maintains its part. The
platform publishes its part and processor list. Record the review of wording,
responsibilities and processors before rollout. Never substitute generic
legal text for a missing notice. [EVO-92](https://linear.app/evorto/issue/EVO-92#comment-f40dbc21-149d-4fe3-9420-1bdf2a655972)

## Documentation Expectations

Cover essential participant, organizer, finance and administration workflows
in public guides grouped by feature. Explain how to find each action, the
permissions needed and the result, including recovery paths. Use Playwright
to capture real workflows. Keep internal tests and unimplemented plans out
of published instructions.

The public guides live in the separate [Evorto Pages repository](https://github.com/heddendorp/evorto).
[Export and publication](tests/README.md) are separate operations. Verify
the live guide independently before claiming a release is available there.
[EVO-101](https://linear.app/evorto/issue/EVO-101#comment-08511579-7fdb-4f49-8991-0e72a7c47dc4)

## Out of Scope for Now

- Anonymous signup, private invite-only events, random allocation and strict
  waitlist reservation queues.
- One-step event cancellation, configurable implicit organizer grants and
  routine card disputes. Keep decisions on future exceptions in Linear.
- Push notifications, budgeting beyond the [four organizer totals](#event-budget-and-financial-summary),
  automatic archival and any undocumented personal-data retention schedule.
- Hard-coded ESN-only assumptions and rigid requirements-to-test matrices.

## Design Watchpoints

Review permission dependencies with each change in scope. Preserve
non-personal event history when designing retention. Keep the flexible
registration model behind Simple and Advanced. Resolve any changes to
eligibility, public disclosure, payments or capacity explicitly and record
them with the owning issue. The [feature map](docs/product/features.md#open-product-questions)
lists the questions that still need a decision.
