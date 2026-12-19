---
default: patch
---

# Show event timezone only when needed

Show event times in the section’s time zone. Add its label only when the browser reports a different canonical zone. Leave it hidden during server rendering and when the device zone is unknown. Refresh detection when returning to the page.
