---
default: minor
---

# Check in attendees from the organize list

Organizers can now check in a confirmed attendee and their guests from the organize page, without scanning the ticket. This needs the new **Manual check-in** permission on top of access to check in at the event; the seed grants it to Event managers and Section members. In existing tenants, organizers need an explicit grant or a role with all event permissions. Scanning stays open to event organizers. A confirmation dialog shows how many guests can still check in and explains when check-in is not open, already done or not possible. Guests who arrive after the attendee can be checked in later with **Check in guests**, and the attendee's original check-in time is kept. The existing check-in rules still apply, including no self check-in. Retrying an unconfirmed check-in from the same dialog records a single arrival. If a ticket transfers to someone else before confirmation, the dialog stops the check-in. The dialog shows when the attendee and guests were checked in, and the history remains available from the row after everyone is checked in. Every sign-up row on the organize page now shows its actions on a line below the name, so rows line up.
