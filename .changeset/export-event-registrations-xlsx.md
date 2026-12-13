---
default: patch
---

# Export event registrations as an XLSX workbook

- let organizers download an event's registrations as an XLSX workbook from the organize page,
- serve it on demand from an authenticated download URL with the same access rule as the organize overview,
- include name, email, registration option, organizer flag, status, attendee check-in state and time, and counts of guests booked and checked in, with a separate download option that includes registration answers,
- write attendee information, custom labels, and answers as literal text cells, and guest counts as numeric cells.
