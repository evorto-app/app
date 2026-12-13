---
default: patch
---

Defer full PR Quality checks while an Evorto PR is in draft. Run the required
GitHub gate when it is marked ready for review, with targeted local verification
during development. Production provider certification stays unchanged.
