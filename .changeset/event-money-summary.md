---
default: patch
---

# Show an event budget on the organize page and its money in Finance

- Show organizers a budget on the organize page of an event: expected and
  actual income, and expected and actual costs. Expected costs are scaled from
  the last three runs of the same event and marked as not available when there
  is no history, instead of showing zero.
- Show the detailed money of an event in Finance: what was collected, Stripe
  and Evorto fees, refunds, the net amount before receipts, and the receipt
  amounts. Only people who can open the organize page and view money received
  and spent can open it, and the organize page links to it for them.
