# Events Module Guidelines

- Follow the shared website time rule in ../AGENTS.md. Group participant events by viewer day across pages. On event details, evaluate day boundaries separately in each displayed zone. Keep operational check-in history for attendees and guests in section time. Personal check-in timestamps in profiles and transfer claims follow the participant rule.

- Public event details contain the schedule and public description, never meeting points or online joining details. These belong beside a confirmed ticket and must be withheld in public and unconfirmed-registration RPC responses. Keep exact meeting information out of public seed descriptions as well.

- Keep event and registration form flows Signal Forms-first.
- Normalize optional API-bound strings (for example optional descriptions/tax ids) to `null` at submit boundaries.
- Preserve typed mapping between form models, RPC contracts, and UI display models.
- Keep registration lifecycle calls aligned with typed `AppRpc.injectClient()` helpers.
- Link previews are public. Put event details into the server-rendered document head (title, description, `og:` tags) only when `events.findOne` returns `linkPreview`; the server sets it only for events in the signed-out event list.
