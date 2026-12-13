---
default: patch
---

# Simplify local browser tenant selection

Playwright contexts select their seeded organization using a host-scoped
session cookie in local test mode. Chromium handles requests, redirects,
popups, and downloads directly. This removes tenant request interception and
the associated teardown races.
