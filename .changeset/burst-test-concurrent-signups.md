---
default: patch
---

Add a weekly and manually triggered PostgreSQL 19 signup burst test. It checks
capacity and Checkout bindings for 40 concurrent requests, with single-option
and four-event scenarios. The run reports latency and lock waits for diagnosis
(EVO-21).
