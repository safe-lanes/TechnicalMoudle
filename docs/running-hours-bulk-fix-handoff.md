# Running Hours bulk update fix — pilot handoff

## Status and evidence

Implementation is prepared in the local fork on branch `feature/replit-work`. Nothing has been pushed to `replit_dev`, published or deployed. The pilot owner must run the real-database acceptance checks before merging.

Evidence classes:
- **Isolated fixture result:** 36 tracked tests pass against controlled in-memory state, including the real cascade method, logger, request repository and service. This proves behavior in those fixtures, not actual PostgreSQL scheduling, locks, rollback, capacity or ship/shore delivery.
- **Static check:** `npx tsc --noEmit` passed with zero errors before and after implementation; no increase over the actual fork baseline. The older documented 289-error figure was not the observed baseline here.
- **Existing isolated regressions:** 82 tests across six existing RH suites passed (vessel policy, monotonicity, mixed-vessel policy, reading dates, event comparison and audit SQL parity). The audit logger contract expectation was updated to require the newly added transaction argument while preserving its original first six arguments.
- **Rendering check:** the actual result-control component was rendered in a separate, database-free fixture. The signed-in Running Hours screen was not browser-tested; the rendering check does not prove its interaction behavior.
- **Supplied pilot report:** earlier timeouts, late commits, missing logs and process exits are the owner's reported pilot findings, not new live tests performed by this implementation.

## Important deviation: the development watcher ran the migration

The intended scope was to prepare migration SQL without executing it and not restart workflows. No migration command, database query command or workflow restart tool was invoked by the agent.

However, the already-running `tsx watch` process automatically restarted after server source changes. Its existing startup routine discovers SQL files and applied `194_rh_cascade_requests` to the fork's connected development database. The workflow log explicitly recorded:

```text
Applying SQL migration: 194_rh_cascade_requests
Migration 194_rh_cascade_requests applied successfully
Drizzle SQL migrations complete: 1 applied, 228 skipped
```

Later automatic reloads reported zero newly applied migrations and listed the new table. This is a real database side effect and a deviation from the requested no-migration boundary. It is NOT an isolated test result or proof that executing the SQL twice on a fresh pilot database has been tested.

No cleanup/drop or additional manual database operation was attempted. Review this deviation before pilot handoff. Further no-database tasks must account for watcher-triggered startup migrations before source edits.

The existing workflow resumed serving on port 5000. Its background sync-health check reported `critical`; this work did not investigate or claim to resolve that broader sync status. Existing browser logs also contained AG Grid license/configuration warnings.

## Changes by plan step

| Plan area | Change and starting reference |
| --- | --- |
| Transaction ownership | All three cascade RH-audit logger calls receive the same transaction; swallowed logger catches were removed. `server/postgresStorage.ts:9004,9052,9140`. Installed-stamp logging retains its transaction. |
| No nested pool dependency | Transaction logging resolves serial-ID metadata and instance identity using only that transaction, with transaction-local caches rather than cross-tenant process identity. `server/modules/sync/fieldLogger.ts:29–71`. |
| Explicit transaction failure | Serialization, metadata, identity and INSERT errors escape immediately. Transaction logging never records a standalone field-log loss. `server/modules/sync/fieldLogger.ts:268–324`. Standalone paths retain existing behavior. |
| Batching | Transactional field entries use bounded multi-row INSERTs, preserving skipped fields, comparisons, serialization, nulls, actor identity and sync flags. Same logger reference as above. |
| Diagnostics | Transaction log messages say fields are staged and commit is pending. The existing standalone diagnostic behavior is unchanged, as explicitly required. |
| Scheduler containment | Outer sweep errors are caught and logged, including failures before the vessel loop; the existing finally releases the in-flight flag. `server/services/shoreWoDailyScheduler.ts:112–118`. No interval or sweep-work changes. |
| Other boot schedulers | Read the job scanner, status recalculator, role watchdog, maintenance orchestrator, alert engine, approval retry and Purchasing reconciler timer paths. Their relevant async paths already contain catches. No unrelated scheduler or prohibited sync scheduler changes were made. |
| Bulk queue and outcomes | Sequential independent requests, progress, Saved/Failed/Unknown results, no overlapping submission, saved inputs cleared and partial-success refresh. `client/src/pages/pms/RunningHours.tsx:850–930`. |
| Unresolved input rules | Unknown values and replacement inputs are locked, with same-ID Retry or Discard-and-refresh; edited Failed entries get new identities. Result component: `client/src/pages/pms/RhSubmissionResult.tsx`. Queue semantics: `client/src/pages/pms/rhSubmissionQueue.ts`. |
| Single update | Single and zero-renewal confirmation submissions use request identities too. Unknown single updates lock their form and offer same-operation Retry or Discard-and-refresh without changing the normal form's fields. |
| Durable replay | UUID request identities, stable semantic payload hash, vessel/component matching, stored full response, 409 on mismatch and backward-compatible requests without IDs. `server/modules/running-hours/utils/rhCascadeOperation.ts`, `repositories/rhCascadeRequestRepository.ts` under that module. |
| Replay order | Existing route authentication/authorization path is retained with an explicit authentication guard; service vessel-policy authorization precedes replay. A committed matched replay returns before unchanged/same-day RH checks. New identified operations validate fresh parent state after the locked replay lookup. `server/modules/running-hours/services/runningHoursService.ts:139–299`. |
| Concurrent duplicates | A request-scoped transaction advisory lock precedes the existing component lock. It also handles reuse of one ID on different components without committing a second mutation. Receipt, updates, audits and logs commit together. `server/postgresStorage.ts:8937–8980`. |
| Ambiguous responses | Explicit validation/authorization/conflict rejection is Failed. Lost network/proxy responses and generic server/COMMIT connection failures remain Unknown; they are not claimed to have rolled back. `server/modules/running-hours/controllers/runningHoursController.ts:57–73`. |
| Local request table | Tenant database supplies isolation; no tenant column. Additive `NO_SYNC` registration only; no engine/applier/provisioning logic edits. `shared/syncConfig.ts:58–70`. |
| Dependency portability | Replaced 23 pre-existing internal package download URLs with corresponding public registry URLs. Versions and integrity hashes are unchanged; no installation or dependency upgrades. |

## Migration

- File: `migrations/194_rh_cascade_requests.sql`.
- The available local/integration remote snapshots had numbered SQL through 191; 192 and 193 were explicitly reserved by the owner, so 194 was selected. Recheck the integration branch for later collisions before merge.
- `CREATE TABLE IF NOT EXISTS`; text identity columns, no text CHECK/enum, no seed IDs, no table cleanup job.
- Records contain request ID, vessel, canonical parent component, semantic payload hash, committed JSON result, creator UUID and creation time.
- Every tenant has its own database, per owner confirmation. Requests use the tenant-aware database accessor; the table must never sync or appear in provisioning bundles.
- Migration SQL idempotence was inspected statically. The watcher applied it once and skipped its recorded migration on later startup. The pilot owner still needs the fresh-database and deliberate second-SQL-execution checks.
- Records grow over time. Do not simply delete old receipts: replaying a deleted operation could apply an additive update again. Retention needs a separately approved safe expiration policy.

## Tracked verification

Run only:

```sh
npx tsx --test tests/running-hours/rh-bulk-isolated.test.ts
npx tsc --noEmit
node scripts/check-tracked-filenames.cjs
git diff --check
```

The six existing regression suites were also run with the scoped configuration:

```sh
npx vitest run --config tests/helpers/office-reviewer.vitest.config.mts \
  server/modules/running-hours/__tests__/cascadeVesselPolicy.test.ts \
  server/modules/running-hours/__tests__/rhMonotonicity.test.ts \
  server/modules/running-hours/__tests__/rhValidationPolicy.test.ts \
  server/modules/running-hours/__tests__/readingDate.test.ts \
  server/modules/running-hours/__tests__/rhEventComparator.test.ts \
  server/modules/running-hours/__tests__/rhCascadeAuditDroppedComments.test.ts
```

Raw isolated output, including per-request fixture timings, is retained in the ignored `generated-artifacts/rh-bulk-isolated.tap`. The rendering snapshot is `generated-artifacts/rh-results-isolated.jpg`.

The isolated test harness does not bootstrap the application or import a database driver. It executes the actual cascade and installed-stamp methods extracted from the current storage source, the actual logger and repository, and the actual service via strict VM dependency stubs. SQL execution and locks are modeled, not PostgreSQL.

Coverage includes:
- Reproduction of separate standalone logger checkouts while five fixture connections are held.
- Pools 5/25, components 5/20/100, cold and warmed standalone caches, concurrent first use, and one controlled unrelated occupied connection. Transaction logging does not use the standalone caches.
- Complete per-audit log-field counts, inherited/structural overlap, installed-stamp delta and meter replacement/zero renewal behavior.
- Early/later log insertion failures, serialization failure, cold metadata/identity failure and later negative-child validation: staged updates, audits, stamp changes, logs and receipts are discarded in the fixture.
- Concurrent same-ID duplicates, replay via a reloaded repository, mismatched payload/vessel/component, concurrent cross-component reuse, failed-original retry, legacy requests, distinct intentional identical deltas and independent tenant fixtures.
- Actual service/storage/logger integration, committed replay before state-dependent validation, authorization before lookup and persistent no-change receipts.
- Standalone logger loss recording and representative transactional Spares/WO/Defect/rotational-item field semantics.
- Serial queue behavior, continuation after errors, Saved skipping, Unknown identity retention, Failed edit identities, UI rendering/source wiring, and ambiguous response classification.
- Scheduler pre-loop query failure contained and in-flight flag released.
- Fixture checkout timeout removes its waiter and acquired connections release exactly once.

Test output records pool size, checkout timeout, cache state, background occupancy and per-request elapsed milliseconds. These are explicitly simulated/in-memory measurements, not production benchmarks.

An optional database-free rendering fixture is available:

```sh
npx tsx tests/running-hours/rh-ui-preview.tsx
```

It serves the actual result component on port 5101. It does not submit requests. The temporary fixture was stopped after the rendering check.

## Pilot acceptance still required

Use the owner's real harness (100 parents, two children each), recording the same measurement fields:

1. Pool 5 / 40 concurrent direct requests, then pool 25 / 100. Verify no checkout timeouts, process stays alive and health endpoint is 200 during/after.
2. Verify full expected logs for every committed audit and no orphan logs.
3. Inject mid-cascade log failure; verify true PostgreSQL rollback of RH, audits, stamps, receipts and logs.
4. Exercise the scheduler during pool exhaustion and verify error containment.
5. Browser 40-row sequential progress, partial success refresh, retained failures, Unknown locks/retry/discard and double-submit prevention.
6. Sequential/concurrent same-ID retry, payload conflict, intentional new identical delta and legacy requests without IDs.
7. Fresh database creation, deliberate second migration execution and no sync/provisioning of the request table.
8. Single update, meter replacement/renewal, child membership and representative unrelated transactional logger callers.

No real-database RH updates, load tests, repairs, log backfills, end-to-end sync tests or signed-in browser save flows were performed by the agent. The automatic migration deviation above must not be confused with an authorized live test.

## Remaining risks and assumptions

- The actual incident's production pool settings, occupancy and trigger remain unverified. In-memory success cannot disprove a separate production bottleneck.
- Checkout timeouts remain possible under arbitrary load. The bounded pilot workloads must establish whether these changes are sufficient for that deployment.
- Replay preserves existing permission policy; this task does not redesign the application's broader legacy authorization system or vessel-access model.
- Requests without an identity retain legacy semantics and cannot be promised duplicate protection.
- Unknown identities are retained in the current UI session, not recovered after navigating away/reloading the client. Explicit discard refreshes but cannot cancel a request still executing on the server.
- The integration migration number may need updating if another change reserves 194 before merge.
- Workflows must not be explicitly restarted and the branch must not be merged/pushed/deployed by this task. The pilot owner controls that handoff.
