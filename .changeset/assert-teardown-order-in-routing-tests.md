---
default: patch
---

# Stabilize the tenant request teardown tests

Chromium can dispose of a page before it reports that page's aborted request, and
then never emits `requestfailed`. The teardown tests now assert the order that
cleanup owns, request abort before page close, together with their existing
upstream delivery checks.
