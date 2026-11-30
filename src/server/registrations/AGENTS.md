# Registration and Checkout

Registration orchestration lives in `../effect/rpc/handlers/events/event-registration.service.ts`.
The files here own add-on purchases, immutable price snapshots, Checkout binding,
completion and cleanup. Transfer behavior remains in the transfer modules.

- Reserve capacity and record the immutable tenant, event, registration, user,
  account, amount, currency, fee and Checkout request together. Re-read current
  membership and option eligibility under the reservation locks.
- Lock an existing registration before checking eligibility. Eligibility locks
  tenant, then event and questions, then membership/roles, then the option.
  Read answers against that locked question set. Free and waitlist paths use
  tenant key-share; paths that later lock payment configuration take tenant
  update immediately, without upgrading a shared lock. Eligibility takes the
  event update lock up front so compensation never upgrades an event share lock.
  Keep provider calls outside reservation transactions.
- After eligibility and pricing locks, registration, approval, and transfer
  claims take the shared global card-owner advisory lock before reading the
  priced participant's cards. Acquire it in a separate statement so the following
  READ COMMITTED read sees a writer that committed during the wait. Protect
  absence and every card status; a row lock alone cannot cover a first insert.
- Card save, refresh, delete, and fixture writes take the exclusive form of
  `userDiscountCardLockStatement` before card rows and unique indexes. Card
  writers do not explicitly lock tenant or global-user rows. Validate with the
  provider before the short write transaction, and retain conditional identity
  checks so a late result cannot overwrite a replacement or re-added card.
- Home-organization changes also take the destination tenant key-share lock
  before membership. The later global-user home-tenant foreign-key check must
  not reverse registration's tenant-before-membership lock order.
- A newly created claim owns one provider-create attempt. An uncertain create
  result or an interrupted attempt keeps the claim and reservation for review;
  another request must not create a second Checkout from that claim. A local UI
  attempt with no canonical server claim is a separate state.
- Resume only a usable Checkout already bound to the exact persisted claim.
  Validate the returned provider identity and hosted URL before binding. An
  ambiguous binding acknowledgement must be reconciled before expiring a
  session; never expire an exactly committed binding.
- Record a mismatched or unbound returned session as an incident when cleanup
  cannot establish a safe terminal state. Incidents are excluded from ordinary
  expiry cleanup. Preserve unexpected defects during reconciliation and cleanup.
- Paid manual approval binds Checkout and its required notification in one
  transaction. A bound replay must also confirm the exact notification record;
  it must not enqueue or dispatch a replacement notification.
- Read settled prices from the stored snapshot. Provider completion validates
  the exact payment identity and amount before transferring reserved capacity
  to confirmed capacity. Refund and acquisition records retain source-payment
  ownership.
- Canonical uncertain payment setup blocks cancellation and transfer while the
  place is held. Explain that an organizer or finance team must investigate;
  do not offer another approval or payment-create attempt. There is no manual
  recovery action: missing, ambiguous, incomplete or mismatched provider
  evidence keeps the hold; only canonical completion/expiry reconciliation
  changes it. A verified terminal webhook can attach the original unbound
  direct-registration Checkout from its metadata after matching the saved
  payment, then continue normal reconciliation. This includes delayed payments.
  Ordinary expiry cleanup still skips a claim marked as an incident while it
  remains unbound.

Unit fixtures use real Drizzle construction with explicit typed connection rows.
PostgreSQL tests prove locking, rollback, leases and replay behavior against the
owned disposable database; connection-free unit tests do not prove those properties.

## Transfer code recovery

- New transfer codes use a domain-separated HMAC of the tenant and transfer id with the server `SECRET`; persist only the code hash. Owner redisplay must enforce the same tenant, source registration, source user, open status, and expiry checks as creation.
- Keep the server key stable while offers are open. Key rotation prevents redisplay of existing codes but does not invalidate an already-shared code whose hash is stored. Never silently rotate an offer code to make recovery succeed.
