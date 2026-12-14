# Company Directory automation

## Safe rollout

1. Deploy the ingestion endpoint and the scheduler code together. Leave both new switches off during pre-launch. A new worker requires a receipt with the exact input length and fingerprint. An old worker cannot complete a multi-batch upload against the new endpoint without offsets.
2. Run `scripts/company-directory-health.sql` as a read-only query. It returns counts only. Queue entries and profiles overlap. The published count includes profiles that may be temporarily hidden by the public eligibility checks.
3. For an authorized pilot, enable `COMPANY_DIRECTORY_READY_SCB_ENRICHMENT_ENABLED=true` in the application with `COMPANY_DIRECTORY_READY_SCB_BATCH_SIZE=1`. The usual sync, automatic discovery mode, profile processing, automatic publication and official registry credentials must already be configured. This pilot uses the existing SCB transport independently of the global SCB switch. No credentials belong in the repository.
4. Watch the `readyScb` and `readyAutoPublish` results over several scheduled runs. Review any conflicts in the admin Directory. A refresh of old official facts, a workplace fetch and publication can take three or more runs. A batch normally attempts two candidates and never attempts more than three.
5. Enable the GitHub Actions variable `PROFFERA_DIRECTORY_DISCOVERY_SCHEDULE_ENABLED=true` only when recurring imports are authorized. The probe runs every six hours at minute 8 UTC. The daily scan runs at 03:31 UTC even if the source lacks a modification date. Manual dispatch remains available. Check the latest completed snapshot and pending queue before increasing throughput.

Disable either switch to stop its future runs. Disabling scheduled discovery leaves previously queued companies in place. Disabling the Ready pilot leaves existing publication rules and published-profile revalidation active. No database migration or bulk rewrite is required. Do not retry every failed entry or edit verification timestamps to force publication.

## Checks and recovery

- Discovery validates the official archive and batch sequence. A replay may use the same fingerprint and offsets. A missed scan day does not advance the geographical rotation. Unchanged company inputs retain their attempt count. A change to the primary SNI triggers fresh verification.
- Each automatic run has five queue slots. When there is a linked profile due for verification, up to four slots go to new companies and the remaining slot prioritizes existing work. Definite registry misses stay quarantined. Investigate the source identifier or a corrected official record before targeted recovery.
- The controlled worker scans up to 25 candidates. Three of every four 15-minute windows prefer registered locations in the pilot area. That hint never establishes eligibility. Publication requires independent category evidence, an active Swedish legal entity, a matching SCB identifier, explicit clearance of advertising restrictions and one complete physical workplace in the pilot area. The existing city or municipality rule remains in effect.
- Revalidation can start 12 hours before the seven-day SCB cutoff, up to three published profiles per run. Expired evidence takes priority. The cutoff for public visibility stays at seven days. The separate full revalidation route retains responsibility for Review recovery.
- A public map point must be at least as recent as the workplace change. Scheduled geocoding can recheck at most two previously unmatched addresses per run after 14 days, behind new addresses. Rechecks require a subsequent fresh SCB confirmation of an unchanged workplace. Ambiguous matches require a changed workplace or investigation. No postal centroid or approximate point is substituted.
- Super-admins can open `/admin/foretag/directory/search-preview/review` for unexpected shared points, missing contacts, location discrepancies and missing or expired evidence. One company can have multiple flags. Shared entrances and postal towns spanning municipalities can be genuine. Verify them before editing data.
- HTTP 207 with `ok=false` reports individual failures to callers without asking the scheduler to replay completed reminders. Alert on that status and on nonzero error counts. The run history records a failed run if any item errors. Thrown job failures still use an error status. Intentional skips and time-based deferrals are separate.

## Local verification

```sh
python3 -B -m unittest discover -s tests -p test_company_directory_discovery_worker.py
node_modules/.bin/vitest run --no-cache --maxWorkers=4 company-directory public-directory operations-scheduler-route business-profile tests/public-business neon-cost-reset-scheduler
npm run typecheck
npm run build
```

With a local Docker daemon and the PostgreSQL test images available, run the disposable integration fixtures as well.

```sh
PROFFERA_POSTGRES_INTEGRATION=1 node_modules/.bin/vitest run --maxWorkers=1 tests/company-directory-ready-scb-pipeline.integration.test.ts tests/company-directory-public-search-workplace.integration.test.ts tests/company-directory-provider-geocoding-stale-point.integration.test.ts
```
