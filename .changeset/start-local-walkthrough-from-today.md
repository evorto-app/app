---
default: patch
---

Seed dates relative to today on a fresh `bun run docker:start` so the local
demo shows upcoming events and attendees can register. Playwright retains
its fixed clock and starts a separate stack (EVO-20).
