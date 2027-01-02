---
default: patch
---

# Stabilize the pending add-on payment test

Read registrations in ID order so the PostgreSQL test compares the full state
before and after blocked operations even when row order varies.
