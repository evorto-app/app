# Upstream reference sources

These are pristine source snapshots for local API and implementation research.
They are not installed dependencies and must not be imported by application code.

| Directory | Evorto package versions | Upstream source |
| --- | --- | --- |
| [`effect/`](./effect/) | `effect` and its companion packages at `4.1.5` | [`e3aca1f1484e623cee09b7f3fa18d6ff5d66c0e8`](https://github.com/Effect-TS/effect/tree/e3aca1f1484e623cee09b7f3fa18d6ff5d66c0e8) |
| [`drizzle/`](./drizzle/) | `drizzle-orm` and `drizzle-kit` at `1.0.0-rc.6` | [`f163324decffcc67b47c6f3dda43ca7bb5aaec49`](https://github.com/drizzle-team/drizzle-orm/tree/f163324decffcc67b47c6f3dda43ca7bb5aaec49) |
| [`drizzle-seed/`](./drizzle-seed/) | `drizzle-seed@1.0.0-rc.5` | [`5d71fc408add08bd207f4753f4554578ec9e0640`](https://github.com/drizzle-team/drizzle-orm/tree/5d71fc408add08bd207f4753f4554578ec9e0640/drizzle-seed), the Seed package subtree |

Use `drizzle-seed/` for Seed and `drizzle/` for ORM and Kit. The complete
Drizzle snapshot also contains the unpublished Seed rc.6 sources. Evorto
retained Seed rc.5 in [EVO-125](https://linear.app/evorto/issue/EVO-125).
The [npm provenance record](https://registry.npmjs.org/-/npm/v1/attestations/drizzle-seed@1.0.0-rc.5)
identifies the rc.5 commit above as the source of the installed Seed release.

These snapshots come from the official GitHub source archives. Use the
resolutions in `bun.lock` to select upstream revisions when refreshing them.
Preserve upstream contents and file modes. Run the app formatter and
dependency installer only outside these directories. Keep snapshot refreshes
in separate commits from application dependency and compatibility changes.
