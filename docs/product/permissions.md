# Who can do what

Use this map to check access in one section. [Product](../../PRODUCT.md#roles-capabilities-and-eligibility)
defines the agreed rules. [Features](features.md) lists entry points.
The inventory below describes [main on 20 December 2026](https://github.com/evorto-app/app/tree/82cf46fd8bd86d9f410a829dbb3b154fec6cae5c)
with the [EVO-44](https://linear.app/evorto/issue/EVO-44) role update below.
**Target** marks changes still to make. Keep this map with the grants it
describes. [EVO-114](https://linear.app/evorto/issue/EVO-114)

## How access is determined

1. **Identity and section.** Resolve the domain and authenticated user.
   Ordinary section access requires membership and current onboarding.
   Profile, home selection, own tickets and transfers remain personal.
2. **Section roles.** Combine the current user's role grants in this section.
   [Onboarding](../../src/server/effect/rpc/handlers/onboarding.handlers.ts)
   assigns every role marked for new users at first join. There may be none.
   Changing that flag does not rewrite existing assignments. A default for
   organizer choices supplies eligible roles when configuring an event. It
   grants no role to a person.
3. **Derived rights.** Expand dependencies and group grants using the
   [shared permission definitions](../../src/shared/permissions/permissions.ts).
   Assigning `events:*` grants all event rights. Testing a group wildcard for
   navigation can succeed with just one right in that group. Always check
   the specific action. The other groups are `admin:*`, `finance:*`,
   `internal:*`, `templates:*` and `users:*`.
4. **Record and relationship.** Check the target section, workflow state
   and, where required, ownership or a confirmed organizing registration.
   Recheck at the server on each request. Losing a relationship ends its
   rights even if a page is still open. Separate role grants still apply.
5. **Platform authority.** The [request resolver](../../src/server/context/request-context-resolver.ts)
   gives a verified operator every section capability on the app user.
   The [request](../../src/server/context/http-request-context.ts) also carries
   `globalAdmin:manageTenants`. That key stays off the app user. Section
   roles cannot grant it or `globalAdmin:*`. The operator keeps real role
   IDs. Authority alone creates no eligibility or ticket.
   [Platform pages](../../src/app/global-admin/global-admin.routes.ts)
   use [dedicated handlers](../../src/server/effect/rpc/handlers/global-admin.handlers.ts)
   for cross-section setup, audit and delivery outcomes.

[Seed examples](../../helpers/add-roles.ts) illustrate the difference. Regular
user is a join default with no permissions. Section member and Trial member
are defaults for organizer options. Event manager has review, editing,
organization and manual check-in but lacks cancellation authority. Treasurer
has the finance group and Hub access. The seed assigns the built-in Section Admin
role. These names do not define production access.

## Section administration

Follow the [admin routes](../../src/app/admin/admin.routes.ts) to
[settings and role checks](../../src/server/effect/rpc/handlers/admin.handlers.ts)
and [user checks](../../src/server/effect/rpc/handlers/users.handlers.ts).

| Current permission           | What it allows and why                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin:changeSettings`       | Maintain section details, appearance, onboarding, legal settings and signup defaults. Only platform administration can change the primary domain.     |
| `admin:managePayments`       | Manage section payment and cancellation settings, currency, receipt countries and card discounts. See account readiness without attaching an account. |
| `admin:tax`                  | Manage tax rates. Reading active rates for pricing uses a separate template grant.                                                                    |
| `admin:manageRoles`          | Create, edit and delete custom roles. Reserved for Section Admins and platform administrators.                                                        |
| `users:viewAll`              | Read the section directory including names, emails and roles. This alone gives no cross-event attendance history.                                     |
| `users:assignRoles`          | Assign or remove roles for one member, including yourself. Implies `users:viewAll`.                                                                   |
| `internal:viewInternalPages` | Open [Members Hub](../../src/app/internal-pages/members-hub/internal.routes.ts) and see listed roles, people and resources.                           |
| `internal:manageResources`   | Edit and reorder Hub links. The same request also requires Hub viewing.                                                                               |

The limited [role lookup](../../src/server/effect/rpc/handlers/roles.handlers.ts)
returns names, IDs and default flags for authorized pickers. It does not allow
role editing. The [directory](../../src/app/admin/user-list/user-list.component.ts)
currently labels its users **Members**. A directory row does not establish
association membership.

Every section has a built-in **Section Admin** role with all current and
future section permissions. It cannot be edited, deleted or assigned by
default at signup. Only holders and platform administrators can manage or
assign roles. Custom roles cannot include `admin:manageRoles` or
`users:assignRoles`, even through `admin:*` or `users:*`.

A new section starts without a holder. A platform administrator with a
saved account can [appoint the first holder](../../tests/docs/roles/roles.doc.ts)
without joining the section. The recipient must already belong to it.
Several members can hold the role. [Assignment checks](../../src/server/roles/tenant-role-graph.ts)
prevent removal of the last holder in that section, even by the holder or
a platform administrator. Members cannot clear all their own roles.

**Target** — preserve last-holder protection in bulk changes. Keep separate
access checks for active onboarding answers and section-wide history.
[EVO-165](https://linear.app/evorto/issue/EVO-165)
· [EVO-70](https://linear.app/evorto/issue/EVO-70) · [EVO-30](https://linear.app/evorto/issue/EVO-30)

## Templates and publication

Trace [template routes](../../src/app/templates/templates.routes.ts) to the
[template](../../src/server/effect/rpc/handlers/templates.handlers.ts) and
[category](../../src/server/effect/rpc/handlers/template-categories.handlers.ts)
handlers. Trace [event routes](../../src/app/events/events.routes.ts) to
[editing](../../src/server/effect/rpc/handlers/events/events-lifecycle.handlers.ts),
[visibility](../../src/server/effect/rpc/handlers/events/events-query.handlers.ts)
and [review](../../src/server/effect/rpc/handlers/events/events-review.handlers.ts).

| Current permission                   | What it allows and why                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `templates:view`                     | Read templates and categories, and [active tax rates](../../src/server/effect/rpc/handlers/tax-rates.handlers.ts) for configuration. |
| `templates:create`                   | Create reusable event setups. Implies template viewing.                                                                              |
| `templates:editAll`                  | Edit templates across the section. Implies template viewing.                                                                         |
| `templates:manageCategories`         | Create and edit template categories. Implies template viewing.                                                                       |
| `templates:delete`                   | Defined for removing unused templates. No delete operation on the reviewed main.                                                     |
| `events:create`                      | Create an event from a template. Implies template viewing.                                                                           |
| `events:editAll`                     | Edit and submit other people's drafts. A creator can edit and submit their own draft. Editing alone grants no approval.              |
| `events:seeDrafts`                   | Inspect others' unpublished events. This does not grant publishing or editing.                                                       |
| `events:review`                      | Publish a submission or return it with feedback. Implies seeing drafts. No separate creator exclusion today.                         |
| `events:changeAnnouncementDiscovery` | Set listing roles for announcements. This changes neither assigned roles nor ordinary signup eligibility.                            |

**Gaps.** Edit all events does not imply template viewing. An editor may
open a draft yet fail to load the rates needed to save. The current editor
locks after submission.

**Finding an event and running it are separate checks.** The
[event queries](../../src/server/effect/rpc/handlers/events/events-query.handlers.ts)
look for platform inspection authority on the app user. The
[RPC context](../../src/server/effect/rpc/app-rpcs.request-handler.ts) keeps
request and user permissions separate. As a result, a published event with
only restricted choices can disappear from the list for a platform operator
without a matching role. Organize all events alone also leaves the list
filtered. Both users can still open that published event through a direct
organizer link. Organize all events alone does not grant access to someone
else's draft or supply the extra permissions for manual admission and
cancellation. A verified platform operator has those permissions.

**Target** — preserve review state for authorized edits. Restrict removal to
unused records. Keep ordinary creators limited to their own unused drafts.
[EVO-119](https://linear.app/evorto/issue/EVO-119) · [EVO-71](https://linear.app/evorto/issue/EVO-71)

## Event operations

The [Organize guard](../../src/app/events/guards/event-organizer.guard.ts) asks
the [overview handler](../../src/server/effect/rpc/handlers/events/events-query.handlers.ts)
about this event. Check each action again in the
[registration handlers](../../src/server/effect/rpc/handlers/events/events-registration.handlers.ts).

| Current permission           | What it allows and why                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `events:organizeAll`         | Run any event in the section without personally signing up to organize each one.                                    |
| `events:checkInManually`     | Confirm a named attendee or guests from the roster without a QR. Also requires organizing authority for that event. |
| `events:cancelRegistrations` | Remove another person's registration or currently cancel unused add-on units. Also requires organizing authority.   |

**Confirmed organizer grant.** A confirmed registration on an organizing
option grants operational access to that event in that section. An application,
pending checkout, participant ticket or waitlist entry cannot substitute.
Cancellation or removal ends the grant. It has no configurable permission
list today. Check the same identity before confirmation, while confirmed,
after cancellation and on a second event.

| Operation                    | Current rule and purpose                                                                                                                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview and roster          | Organizers need attendance and contact details. Receipt managers can also enter the overview for expenses.                                                                                                                                                                     |
| Application approval         | An organizer can approve a pending application for that event. Decline through cancellation has an additional permission check.                                                                                                                                                |
| Ticket scanning and handouts | Organizers can scan, admit, redeem add-ons and undo handout. Manual admission needs the additional grant above. A staff scan cannot admit the scanner's own ticket.                                                                                                            |
| Phone sharing                | [Contact lookup](../../src/server/effect/rpc/handlers/events/event-contacts.handlers.ts) gives organizers opted-in numbers of confirmed registrants. Confirmed attendees see shared organizer numbers. Receipt access alone gives neither.                                     |
| Registration answers         | The [workbook](../../src/server/http/event-registrations-export.web-handler.ts) currently uses the overview rule, including receipt managers. **Target** restrict both the answer workbook and screen to confirmed organizers of that event or holders of Organize all events. |
| Event receipts               | Organizing authority permits viewing and submitting event expenses. It confers no receipt approval or reimbursement rights.                                                                                                                                                    |

**Targets** — these changes need explicit implementation and access tests.

- A confirmed organizer can correct description, private instructions and
  location after publication. This does not grant general editing.
  [EVO-116](https://linear.app/evorto/issue/EVO-116)
- Direct team management combines Organize all events, View all members
  and a distinct Modify organizers permission. Both the picker and the
  write allow a section user regardless of signup role or personal limit.
  Retain the [option and capacity checks](../../PRODUCT.md#running-an-event)
  and reject a user from another section. [EVO-68](https://linear.app/evorto/issue/EVO-68)
- Keep the cancellation check. Add separate authority for no refund and
  overriding the promised minimum. Retire standalone add-on cancellation.
  [EVO-72](https://linear.app/evorto/issue/EVO-72) · [EVO-148](https://linear.app/evorto/issue/EVO-148)
- Deny answer access on both routes to a receipt-only user. Keep access
  to receipts. [EVO-70](https://linear.app/evorto/issue/EVO-70)
- An event QR lets a person confirm their own attendance under
  [self check-in rules](../../PRODUCT.md#check-in). It grants no staff rights.
  A photo uploader can remove their own work. Keep View all photos and
  Delete all photos separate. [EVO-43](https://linear.app/evorto/issue/EVO-43)

**Open** — whether a section may configure implicit organizer grants, which
rights would be mandatory, who could change them and how existing tickets
would be treated. A scanner-only helper is deferred.
[EVO-23](https://linear.app/evorto/issue/EVO-23)

## Finance

The [Finance routes](../../src/app/finance/finance.routes.ts) lead to
[transactions](../../src/server/effect/rpc/handlers/finance/finance-transactions.handlers.ts),
[review and reimbursement](../../src/server/effect/rpc/handlers/finance/finance-receipts.handlers.ts).
[Receipt checks](../../src/server/effect/rpc/handlers/finance/finance.shared.ts)
distinguish viewing from submission.

| Current permission           | What it allows and why                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `finance:manageReceipts`     | View and submit receipts for any event in the section. May open Organize without being able to admit or cancel people.                   |
| `finance:approveReceipts`    | Read event receipts and approve or reject submitted expenses. Rejection needs a reason.                                                  |
| `receipts:approveOwn`        | Approve one's own submission only with ordinary approval rights too. The finance wildcard excludes this separate grant.                  |
| `finance:refundReceipts`     | View receipts and record reimbursement of approved expenses, including one's own. Does not authorize a ticket refund.                    |
| `finance:viewTransactions`   | Read payments and transaction details. **Target** also required to follow the checked link to the event summary in Finance.              |
| `finance:createTransactions` | Defined for recording non-ticket money movements. No standalone entry screen on the reviewed main. Never use it to settle event tickets. |

Receipt management alone can open the Finance area without qualifying for
any of its three links. The event page remains the submission path.
Finance permissions cannot substitute for registration-answer access in the
[agreed event workflow](../../PRODUCT.md#running-an-event).

**Planned event budget.** Check [the four totals and the detailed summary](../../PRODUCT.md#event-budget-and-financial-summary)
separately. Each row assumes only the named access in the current section.

| Who is viewing the event                    | Budget in Organize | Finance link and detailed summary |
| ------------------------------------------- | ------------------ | --------------------------------- |
| Confirmed organizer of this event           | Yes                | No                                |
| Organize all events                         | Yes                | No                                |
| Manage receipts only                        | No                 | No                                |
| View transactions only                      | No                 | No                                |
| Event overview access and View transactions | Yes                | Yes                               |

Verify the same rules on direct requests. Removing a confirmed organizer
must remove their access unless another grant still qualifies them. Return
only the budget figures and their basis to the organizer. Never send
individual historical receipts or transaction rows with those totals.

## Checking a change

Exercise both the UI and the underlying request with a permitted user,
a user missing just one required grant and the same user in another section.
Recheck an open view after revocation. Include platform authority without
membership, and distinguish personal eligibility from administrative access.
Compare a [resolved operator](../../src/server/context/request-context-resolver.spec.ts)
with a user holding only Organize all events. Test a role-restricted
event before and after publication. Supplying the
platform key on both the request and its user would hide the discovery gap.

Start with [dependency tests](../../src/shared/permissions/permissions.spec.ts),
[tenant and platform cases](../../tests/specs/permissions/),
[organizer overview checks](../../src/server/effect/rpc/handlers/events/events-query.handlers.spec.ts),
[export access](../../src/server/http/event-registrations-export.web-handler.postgres.spec.ts)
and [finance navigation](../../tests/specs/finance/finance-overview-permissions.spec.ts).
Existing checks document the current paths. Add the target cases with the
implementation.
