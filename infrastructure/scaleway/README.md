# Scaleway Hosting

## Staging availability

Check the [dated staging record in EVO-90](https://linear.app/evorto/issue/EVO-90#comment-358d4a2f-0497-43d4-aaf9-dd6c22440996)
and [workflow state](https://github.com/evorto-app/app/actions/workflows/scaleway-staging.yml)
before relying on staging. The release operator records who checked, when,
what was verified and how to resume on EVO-90. Keep launch dates there.
Passing CI alone does not establish that an environment is available.

After a pause, reconcile actual resources against the reviewed plan. If the
database was removed, recreate it from seed, publish a new configuration
snapshot with its new identity and CA, and restore the staging binding and
worker schedules. Verify readiness, test-mode isolation, alerts and the email
allowlist before re-enabling automatic delivery under the release plan.
Use the [acceptance checklist](STAGING_ACCEPTANCE.md). Production requires
a separate decision.

## Staging configuration

The staging deployment loads an immutable, private configuration snapshot
from the staging metadata bucket. It does not run Terraform, edit DNS or
read Terraform state. Operators check [infrastructure drift](#drift-detection)
separately. Review the infrastructure plan, apply it explicitly, verify it
and publish an updated configuration snapshot when values change.

Bootstrap and staging use separate private state buckets and credentials.
Use each root's `backend.hcl.example` for its backend key and credentials.
Keep the old `evorto/platform.tfstate` snapshot for recovery only. Each root
must use its own state when planning and applying changes.

Set `state_operator_user_ids` in bootstrap to the existing Scaleway users
responsible for administering the state buckets. Use the staging deployer
identity for the Scaleway provider in staging and the staging state identity
for the S3 backend. The manual staging reset reads the staging state using
its protected environment's `STAGING_TERRAFORM_STATE_BUCKET` and matching
`STAGING_TERRAFORM_STATE_ACCESS_KEY_ID` and
`STAGING_TERRAFORM_STATE_SECRET_ACCESS_KEY`.

The bootstrap root defaults `enable_production` to `false`. Production
requires a separate reviewed bootstrap and production plan. After enabling
it, use the bootstrap output to set staging's
`production_deployer_application_id` before configuring artifact promotion.

The application remains the authorization boundary. PostgreSQL is private and
uses separate runtime and schema users. Stripe uses test mode; staging email
is restricted to the configured allowlist.

## GitHub environments

- `e2e-baseline`: routine browser-test credentials, restricted to `main`, without
  required reviewers or a wait timer. The workflow also checks protected-main
  provenance before starting the credential-backed job.
- `scaleway-staging` supplies deployment credentials and configuration on
  protected branches. Routine staging rollouts include a destructive data
  reset without a separate reviewer step.
- `scaleway-staging-reset` protects the separate
  [manual reset](../../.github/workflows/scaleway-staging-reset.yml).
  Verify the running images before confirming the reset.
- `esncard-release-certification`: the separate live-provider certification
  workflow and its existing credential approval boundary.

The baseline environment needs the credentials validated by
`.github/workflows/e2e-baseline.yml`, plus `ISSUER_BASE_URL` and
`STRIPE_TEST_ACCOUNT_ID`. Use the dedicated test accounts and test-mode Stripe
credentials. It does not receive Scaleway credentials or live ESNcard identifiers.

The staging environment needs these variables:

- `SCW_ORGANIZATION_ID`, `SCW_PROJECT_ID`, and `BUCKET_SUFFIX` for existing staging;
- `STAGING_CONFIGURATION_KEY`, matching
  `configuration/staging/<sha256>.json` in the private deployment metadata bucket;
- the approved `STRIPE_TEST_ACCOUNT_ID` (also available as a repository variable).

Its secrets are `SCW_ACCESS_KEY`, `SCW_SECRET_KEY`, `FONT_AWESOME_TOKEN`,
`RUNTIME_DATABASE_PASSWORD`, `SCHEMA_DATABASE_PASSWORD`, and
`ROLE_SECRET_VALUES_JSON`. Routine staging deployment does not use a Cloudflare
API token, Terraform state credentials, or production identities. Keep credentials
for separate infrastructure/reset workflows until their consumers are migrated.

Never expose deployment credentials to PRs or use `pull_request_target`.
The deployer remains scoped to the existing staging resources. Role-secret
synchronization rejects incomplete or surplus keys and non-test Stripe keys.

## Accepted deployment configuration

Publish a version-1 JSON object containing `environment: "staging"`, `platform`
(the existing Terraform `staging` output), and `database` (its `staging_database`
output). These contain resource IDs, static role environment, secret IDs and the
private database endpoint/CA certificate; they must not contain secret values or
database passwords. Keep the snapshot private.

Review those outputs against the actual staging resources. Before publication,
validate the snapshot locally:

```bash
bash ops/scaleway/read-staging-configuration.sh \
  /private/path/configuration.json SHA256 /private/path/verified-output
```

Set `SCW_DEFAULT_PROJECT_ID`, `METADATA_BUCKET` and the approved
`STRIPE_TEST_ACCOUNT_ID` for this command. Use an authenticated Scaleway CLI
profile or environment credentials with container/namespace read access. The
validator binds the metadata bucket, checks the digest and private database TLS
configuration, and verifies each container's project, role name, privacy and
endpoint against the Scaleway API before writing deployment inputs. It supplies the non-secret
Stripe fixture account to ops through ordinary environment configuration.

Upload the exact validated bytes to
`configuration/staging/<sha256>.json` in
`evorto-staging-deployment-<suffix>` using an upload that fails if the key already
exists. Set `STAGING_CONFIGURATION_KEY` to that immutable key only after review.
The workflow downloads it once and verifies its digest before using it; it
never uploads the configuration, database inputs or secret values as CI artifacts.
After an infrastructure change, publish a new snapshot/key rather than replacing
an accepted object. Do not use a stale snapshot when resource identities, the
private database endpoint, CA certificate or role-secret IDs change.

`ROLE_SECRET_VALUES_JSON` is a flat object with role/name keys and non-empty
secret values. The current staging contract includes:

```text
web/CLIENT_ID
web/CLIENT_SECRET
web/COCKPIT_TRACES_TOKEN
web/ISSUER_BASE_URL
web/PUBLIC_GOOGLE_MAPS_API_KEY
web/S3_ACCESS_KEY_ID
web/S3_SECRET_ACCESS_KEY
web/SECRET
web/STRIPE_API_KEY
web/STRIPE_WEBHOOK_SECRET
worker/COCKPIT_TRACES_TOKEN
worker/S3_ACCESS_KEY_ID
worker/S3_SECRET_ACCESS_KEY
worker/STAGING_EMAIL_ALLOWLIST
worker/STRIPE_API_KEY
worker/TEM_API_TOKEN
ops/COCKPIT_TRACES_TOKEN
```

The workflow derives the three role-specific database URLs from the accepted
private endpoint and protected passwords, and supplies the verified CA. It
requires an exact match with the snapshot's role-secret IDs. Keep credential
values out of examples, configuration snapshots, state exports and logs.

## Cockpit and Grafana

Serverless Container logs and infrastructure metrics use the native `Scaleway
Logs` and `Scaleway Metrics` data sources. In Grafana, start with the
`Serverless Containers logs` and `Serverless Containers Overview` dashboards;
for raw LogQL, select `Scaleway Logs` and filter with
`{resource_type="serverless_container"}`. Terraform does not create duplicate
custom log or metric sources.

Application traces use the Terraform-managed `evorto-<environment>-traces`
source. Each role receives a write-only trace token through its protected
secret bundle. Without both `COCKPIT_TRACES_ENDPOINT` and
`COCKPIT_TRACES_TOKEN`, the runtime intentionally starts without a trace
exporter.

Hosted roles normally sample 10% of complete parent-based traces and retain
them for the included seven-day Cockpit window. Health, readiness, and version
requests are never traced. Local development keeps 100% sampling by default.
`TRACE_SAMPLING_RATIO` accepts a value from `0` through `1` when an explicit
runtime override is needed.

For a short staging investigation, manually dispatch `Deploy Scaleway staging`
with `full_trace_debugging` enabled. That deployment samples 100% of application
traces for all three roles. Dispatch the next forward deployment without that
option to restore the Terraform-owned 10% value.

Use [LATENCY_MONITORING.md](LATENCY_MONITORING.md) for warm-path objectives,
external synthetic checks, trace dashboards, alert thresholds, and latency
incident response. Application-side improvement work is ordered in
[the latency improvement playbook](LATENCY_IMPROVEMENT.md).
The temporary `Monitor staging latency` workflow has a manual trigger only.
Successful staging deployments retain a separate
10-sample report-only baseline in their deployment evidence.

## DNS and Transactional Email

Cloudflare remains authoritative. Operators maintain the unproxied
`staging.evorto.app` CNAME and the SPF, DKIM, MX, and DMARC records for
`notifications.evorto.app` in Cloudflare. The staging and bootstrap roots
provide the desired records through `web_dns_record` and
`transactional_email_dns_records`.

When creating a staging container from scratch, provision the web container
first so the generated hostname is available. Set the unproxied CNAME to
that hostname and verify public DNS before creating the Scaleway custom-domain
binding. Scaleway uses the CNAME to validate the hostname and issue TLS.

All other existing zone records remain intentionally outside this Terraform
state and must be preserved. This includes the apex, `www`, and `docs` website
records; Microsoft 365 mail and autodiscovery records; the `messages` Mailgun
records; Productlane and Azure custom-domain records; and their verification
records. A Terraform apply in this directory neither imports nor deletes those
records.

The legacy Fly A, AAAA, and ACME records for `alpha.evorto.app` were removed
after preserving a zone export. Alpha intentionally has no DNS record until the
production root is explicitly reviewed and applied by the operator. That apply
creates only the Scaleway CNAME; export and inspect the live zone again before
cutover, and never use a bulk zone replacement.

After the email records have propagated and Scaleway reports the email domain
healthy, set `validate_tem_dns = true`. The current sender is
`Evorto <no-reply@notifications.evorto.app>` with a section-specific Reply-To
when configured. The [planned display name](../../PRODUCT.md#notifications)
keeps that sending address.

Serverless Containers currently support at most 50 custom domains per
container. The one-host-per-environment design is below that limit, but any
future move to direct per-tenant container domains requires a scaling decision
before the limit is approached.

## Deployment and recovery

When enabled, [Deploy Scaleway staging](../../.github/workflows/scaleway-staging.yml)
runs after PR Quality or E2E Baseline completes, or on manual dispatch. The
workflow lets an active deployment finish and then follows these steps.

1. Verify both release gates for the exact main commit.
2. Load and validate the accepted staging configuration.
3. Build the Linux/amd64 image once as `sha-<full-sha>` or reuse the
   recorded image. Check the runtime, schema hash and image size.
4. Generate an SBOM for a new build, scan the image digest for
   vulnerabilities and reconcile role-scoped secrets.
5. Deploy private ops, recheck the current main SHA and request a confirmed
   staging reset. The [reset operation](../../src/server/ops/schema-operations.ts)
   checks the seed prerequisites, removes application objects in the managed
   `public` schema, restores prerequisites, applies the packaged schema and
   loads the release seed. This discards records created since the previous
   rollout.
6. Deploy worker and web at the same digest.
7. Verify health, readiness, version identity, tenant resolution, Auth0/RPC
   and staging `noindex` behavior, then record a latency baseline.
8. Write an immutable deployment manifest and update the versioned latest
   pointer only after success.

If any forward-deploy check fails, the workflow remains visibly failed and does
not update the successful manifest pointer. It never redeploys an older image
after a schema release. Apply a reviewed infrastructure change explicitly or
ship a corrected forward revision, then rerun the deployment.

The staging application can be temporarily unavailable during the rebuild
and rollout. A retry that reaches step 5 resets the data again, including
when reusing an existing image.

**Before a manual reset**, verify that the running `ops`, `worker` and
`web` images all match the digest in the latest successful staging manifest.
A rollout can fail after updating `ops` and leave `web` on the previous
image. If the digests differ, complete forward recovery and verify the
new deployment before resetting data.

The manual workflow checks out the manifest revision for its tools and
calls the running `ops` container for the schema and seed. It deploys no
image and does not check the `ops` digest. It checks the `web` version only
after replacing the data and records the manifest revision and digest as
reset evidence.

Staging delivery never authorizes [production promotion](../../.github/workflows/scaleway-production.yml).
Production uses the accepted image and checks a schema plan against the
existing database. The plan must be safe and match the packaged schema hash.
The apply step must confirm the same plan digest before worker and web
deploy. Production has no staging reset step.

The production schema plan allows new non-unique indexes on existing tables.
Standard PostgreSQL index creation allows reads and blocks writes to the affected
table until the build finishes. Measure the build on representative data and
schedule a maintenance window that accounts for the write pause.

Both the managed database instance and the application database declare
`prevent_destroy`. This blocks Terraform destruction or replacement while their
resource blocks remain in the configuration; removing a resource block also
removes its protection and requires explicit data-retention review. Both
staging reset paths replace application data while leaving the Terraform
database resources in place.

## Operational drills

Record every drill in the deployment metadata bucket under a unique timestamped
key. Evidence must include actor, start/end timestamps, source revision/digest,
commands or console operation IDs, observed result, and follow-up owner.

### Restore

1. Select a staging automatic backup and restore it to a new temporary private
   PostgreSQL instance; never overwrite the active database for the drill.
2. Attach a temporary private ops container or otherwise use a private-network
   schema identity to verify TLS, required extensions, schema hash, row counts,
   and representative tenant/registration/finance records.
3. Measure and record elapsed restoration time. The current commitment is a
   tested measurement, not an unproven RTO.
4. Delete the temporary restore only after the evidence object exists.

Run this before staging acceptance, quarterly, and after material backup or
schema changes. Staging retains daily backups for seven days. The production
root declares daily backups retained 30 days and a 24-hour RPO.

### Drift detection

1. Make one harmless, documented staging-only drift change such as a container
   description/tag through the console.
2. Run an operator-side read-only Terraform plan using the staging backend
   and confirm it reports the drift.
3. Review and apply the infrastructure correction explicitly.
4. Confirm the follow-up plan is clean apart from ignored deployment fields.
   Regenerate the accepted configuration if its values changed. A staging
   redeployment replaces test records. Preserve the drill evidence before
   redeploying, then retain the plans and `/version` result.

### Forward recovery

1. Retain the failed workflow, image, schema, and smoke evidence.
2. Correct the defect in a new revision without reversing the applied schema.
3. Run the full local release gate and deploy that forward revision through the
   normal protected workflow.
4. Verify `/healthz`, `/readyz`, `/version`, SSR, and one RPC call, then record
   both the failed and corrected identities.

## Credential rotation

- Scaleway deployer, state, S3 role, and TEM API keys: every 90 days and after
  any suspected exposure or operator departure.
- application session secret: every 90 days with a planned sign-in reset;
- database passwords: every 90 days as a coordinated maintenance operation.
  Review and explicitly apply the password secret and matching incremented
  password-version variable in the environment infrastructure root, then run
  the protected forward deployment to reconcile runtime secrets and verify
  connectivity. Publish an updated configuration snapshot if its non-secret
  values changed. Never reuse or decrement a password version;
- Stripe webhook secret: whenever the endpoint is recreated or exposure is
  suspected;
- Auth0 and other provider credentials: follow provider guidance, at least
  annually, and immediately on suspected exposure.

Use overlap where the provider supports multiple active keys. Reconcile the new
value, verify the exact deployed revision/digest and a functional smoke test,
then revoke the old key. Never print current or replacement values in logs.

## Local verification

Run these in addition to the complete application gate in the root README:

```bash
bun run infra:check
bun run image:security:local
```

`infra:check` formats and validates all three Terraform roots and scans the
configuration. `image:security:local` builds the actual Linux/amd64 image,
checks its runtime contents and uncompressed size, exports private source maps,
creates an SBOM, and runs the pinned vulnerability scanner.

Staging is not accepted merely because Terraform applies. Complete
[STAGING_ACCEPTANCE.md](STAGING_ACCEPTANCE.md), including restore, drift,
forward-recovery, browser, and live-provider evidence, before considering
production enablement.

## Provisioning the Prague application fee exception

New and existing tenants default to the standard fee. After applying the schema
and before enabling Prague's payments, get its Evorto tenant ID from the
approved Charles University Prague provisioning record. Use the database's
private maintenance connection with a role authorized to provision tenants.
Pass the verified ID to `psql` with
`--set=prague_tenant_id="$PRAGUE_TENANT_ID" --set=ON_ERROR_STOP=1`.

Run one block at a time in the same interactive `psql` session. First, lock
and inspect the tenant record.

```sql
BEGIN;
SELECT id, name, reduced_application_fee_eligible
FROM tenants WHERE id = :'prague_tenant_id' FOR UPDATE;
```

Verify that exactly one row matches the approved ID and name. Otherwise,
run `ROLLBACK;` and stop. Only then enable the exception.

```sql
UPDATE tenants SET reduced_application_fee_eligible = TRUE
WHERE id = :'prague_tenant_id'
RETURNING id, name, reduced_application_fee_eligible;
```

Confirm that the update returned exactly that tenant with the flag set to
true. Otherwise, run `ROLLBACK;` and stop. If confirmed, commit and verify
the saved flag.

```sql
COMMIT;

SELECT id, name, reduced_application_fee_eligible
FROM tenants WHERE id = :'prague_tenant_id';
```

The application applies 2.5% only above 100,000 minor currency units for the
eligible tenant and 3.5% otherwise. Existing checkout and settlement amounts
are stored snapshots. For an existing local database, apply the additive
schema with `bun run db:push` against the isolated worktree database.
