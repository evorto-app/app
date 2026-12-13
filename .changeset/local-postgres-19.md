---
default: patch
---

Upgrade local Docker and PostgreSQL integration tests to PostgreSQL 19. Store
the new local cluster in a named volume that survives database container
recreation. Update local Mailpit to v1.34.0.
