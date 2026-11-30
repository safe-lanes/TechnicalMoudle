# Ship Work Order status observation

## Meaning and boundary

These columns are **the ship's last recorded status at the recorded time**.
They are neither live nor authoritative, and no existing screen, tab, badge,
filter, sorting rule, export, business report or workflow reads them.

The observer writes only when the **status band changes**, including the initial
NULL-to-value transition. It does not refresh time or basis when only an input
changes within the same band. An old sample therefore does not prove a missed run.
Read `[WOObservation] Started/Finished` logs for run health and committed totals.
Ineligible orders retain their last snapshot; the comparison labels them rather
than clearing them.

No production migration, production sync, pilot activation or observation period
is authorized by this implementation. The rollout below requires approval.

## Calculation audit

The paginated list uses `workOrderProjection`, not a separately hydrated invocation
of the richer shared calculator. The observer and comparison call that exact SQL
builder. Optional diagnostic columns and a bound source predicate do not change
the default list query or its expressions.

- Source: vessel scope, `data_scope='vessel'`, not soft deleted.
- Job: same-vessel, nondeleted vessel Job; explicit `job_id` wins. Otherwise use
  `template_code=job_no`, existing component matching/unique-job fallback and UUID
  tiebreaking. Component matching uses the existing component code/UUID lookup.
- Maintenance basis: nonblank WO basis, then Job basis.
- Calendar: WO due date parsed by the existing mixed-format SQL parser, UTC day
  comparison, vessel calendar lead chosen using the stored WO basis and matched
  Job's Critical/class-related flags. Exact grace boundary remains in grace;
  strictly after it is Overdue. Grace uses CUSTOM_DAYS or normalized company rules.
- RH: **only exact `Running Hours`** gets due RH. Job next-due RH wins, otherwise
  existing Job last-done + interval / WO next-reading precedence applies.
  Current RH comes from Component cumulative RH, then WO current reading.
  Zero values remain real values. RH lead/grace come from vessel settings/defaults.
  At due RH is Due; strictly above due is Grace; strictly beyond grace is Overdue.
- Dual Frequency retains the current calendar-only status limitation. Its RH
  evidence is recorded, but no second RH leg is added.
- Existing workflow/final-state precedence and exact case handling are unchanged.
  Reopened/wasRejected completion handling is unchanged. `Unplanned` has its own
  effective status regardless of calculated badge status.
- Observation is narrower than Due/Overdue tabs: **all executions excluded**,
  including rejected executions. Only effective Active/Due/Due (Grace P)/Overdue,
  non-Unplanned rows are written. `is_active` is not a new eligibility criterion.
- Vessel calendar/RH grace config objects are not added to the main-list path.
  Known inconsistent status spelling, Postponement Rejected routing and missing
  postponement expiry are not repaired.

`wo-main-list-sql-1` is an explicit calculation-policy version. Any later change
to list calculation, matching, defaults or tab policy must revise this version
in the same release. Verify actual build parity too; the string is not a build hash.

Basis contains UTC reference, version, matched identities, raw/parsed due date,
raw/selected RH values and exact source, maintenance bases, applied lead/grace
values, normalized company settings, and eligibility/workflow flags. No names,
free-text descriptions, comments, account identities or full rows are captured.

## Persistence, role and deployment safety

- Migration **195**, after existing 194; 192/193 remain integration-branch
  reservations. Recheck branch allocations before merging. Three nullable columns:
  text, timestamptz, jsonb. No defaults/indexes/constraints/data rewrite.
- `npm run db:generate` was run and its output reviewed. It included unrelated
  pre-existing drift (attachments, work instructions, spare constraints, etc.).
  The generated SQL/snapshot/journal entry were discarded; only the three scoped,
  idempotent ALTERs were retained in 195. No historical snapshot was rewritten.
- Normal application startup does **not** activate collection. Deployment must
  explicitly add `--work-order-status-observer-vessel=<approved-vessel-UUID>` to
  the Node server command. This is an operator startup option, not a Company/
  Vessel setting, API switch or new sync configuration. At most two UUIDs are
  allowed; normally each of the two ship deployments supplies its own one UUID.
  Do not add this option to the repository's default commands.
- The existing boot role and watchdog start/stop lifecycle manages the observer.
  A database ship identity is required **inside every batch**, fail closed on a
  missing/deleted/placeholder identity. The role row is SHARE-locked until commit:
  external re-tags wait for the current short batch, then prevent the next batch.
  Explicit stop invalidates an in-flight run and rolls back its uncommitted batch.
- Startup catch-up then 00:10 UTC daily. Failure retries after five minutes,
  retaining previous committed batches. Process overlap is rejected; a database
  advisory transaction lock prevents concurrent batch writers across processes.
- Keyset batches of at most 100, with a run ceiling, WO row locks, 15-second
  statement and 2-second lock timeouts. One transaction/connection per batch;
  sequential updates and field logs, no Promise.all fan-out or standalone logger.
  Timeout/error rolls back the current batch; retry is safe.
- Each changed band writes all three observation columns and normal `updated_at`.
  Existing transactional `logFieldChanges` receives only the three changed
  diagnostic fields. Logging errors (including zero staged logs) abort the batch.
- Business insert/update schemas omit the fields. Storage removes camelCase and
  snake_case variants from create, bulk create, fleet create/update, ordinary
  update, change-request apply and atomic postponement writes. This covers API,
  spreadsheet/import/undo and bulk business paths, including untyped whole rows.
  Existing sync receiver writes are the deliberate exception.

## Existing sync audit (unchanged)

`work_orders` stays BOTH_EDITABLE/bidirectional, identified by `wouuid` and
scoped by vessel. The field logger serializes JSON and dates. The receiver
maps camelCase field names, discovers database column types and coerces JSON.
Unknown columns may be skipped/acknowledged: **shore migration AND process restart
must precede ship activation**, because receiver metadata is cached.

Field-log gathering remains ordered and complete-row batched. Push is selected
by originating instance; shore pull excludes the requesting ship's instance.
Thus applied ship observations are not echoed back to that ship. Existing
per-field conflicts, retries and acknowledgements are unchanged; no new
event authority, table registration or receiver bypass was added.

On a failed batch, neither data nor logs commit. After a committed batch, normal
sync retries are responsible for delivery. Never infer delivery from a successful
observer run or a generic "sync successful" message. Verify actual values and
outstanding logs on both test peers.

## Read-only shore analysis

Run `node --import tsx scripts/compare-work-order-observations.ts <vessel-uuid>`
in the approved **shore company database context**, with stdout redirected to
an access-controlled JSONL file. This command does not start the app, run
migrations, initialize storage or run sync. Its transactions are READ ONLY.
It refuses ship/unknown identity, streams keyset batches, and includes retained
snapshots of deleted or no-longer-vessel rows still belonging to that vessel.
Physically deleted rows cannot be compared.

Each row shows ship sample time/status/basis, shore time/status/basis/tab and a
classification. Priority:

1. **no longer calculated**: no longer eligible, including retained tombstones;
2. **not observed yet**: eligible but missing status/sample time;
3. **different calculation version**: explicit version difference, even if bands agree;
4. **same**: bands agree (does not imply identical inputs);
5. **different Job target/date**: matched identity or target/date evidence differs;
6. **different RH input**: RH value or source evidence differs;
7. **different settings**: applied settings evidence differs;
8. **changed after the ship sample**: otherwise equal evidence and the CURRENT
   shore inputs produce the ship band at the recorded ship reference time but
   another band now;
9. **cause not established**: missing/incomplete evidence or none of the above.

Differences are evidence categories, not causal proof. More than one input group
may differ; inspect both bases, not just the first matching label. Timing does
not claim to reconstruct historical shore data or prove an edit happened later.
The observer's `updated_at` is deliberately never used as proof of timing.
Invalid/missing sample reference cannot establish a timing classification.

## `updated_at` fallback audit

Accept normal timestamp advancement on a genuine observation update. Suppressing
the ship timestamp would not help: shore also advances it on field application.
No business-report formula was changed.

Reviewed exposures:
- `anomalyDetectionService`: completion backdating uses `submittedDate ||
  updatedAt`; one-day threshold. Recent same-component Completed rows (30 days)
  use the same fallback when finding repeat patterns.
- `complianceAnomalyService`: recent completed rows use the same fallback in the
  backdating-frequency summary; its threshold is more than seven days.

An eligible open row can have its fallback timestamp advanced now and later be
completed without a submission date. Completed/ineligible rows are not directly
updated by the observer. Existing historical Completed rows still need to be
counted to explain fallback exposure and any receipt-side timestamp changes.
Whitespace is truthy in JavaScript: it is not the same as absent/empty submission.

Before a production pilot, run `scripts/sql/work-order-observation-preflight.sql`
read-only against each approved company database with the **two real pilot UUIDs**
supplied as psql variables. Save dated counts with the release record and inform
report owners. Counts are intentionally **not taken from production here**.

## Shore-first two-vessel rollout and gates

1. Obtain separate operational approval; identify the two vessels and company DBs,
   reserve migration 195 across current branches, verify matching builds/calculation
   version, confirm backup/restore readiness and record both database timezones.
2. Run/save the read-only fallback counts; have report owners accept the exposure.
3. Ship the additive migration to **every receiving shore company DB first**;
   restart shore, verify all three types/nullability and receiver metadata.
   Do not activate any ship yet.
4. Deploy the identical build and migration on the two approved ship instances
   **without the startup option**. Verify migration replay is harmless, the ship
   identity is valid and the UUID matches the intended pilot vessel.
5. On an isolated test ship/shore pair, verify collection, three initial field
   logs, atomic rollback, sync delivery, no return echo and unchanged tabs/exports.
   On disposable test copies only, test missing shore columns to demonstrate why
   skip-and-ack cannot substitute for the shore-first gate. Restart that receiver
   after migration; reset only disposable test fixtures to re-run the initial sample.
6. Approve production activation separately. Add the startup option on only the
   two pilot ship deployments and restart them. Save start/finish totals, elapsed
   time and resource/backlog measurements. First run is about three field logs per
   eligible WO; budget VSAT bandwidth accordingly.
7. With unchanged inputs/time band, repeat the run in the test environment:
   zero changed WOs, zero new logs, unchanged timestamps/bases. Production is not
   manually forced or replayed by this implementation.
8. Confirm actual values/bases/time on shore, drain outstanding field logs and
   check for logger failures/unknown-column warnings. A sync success label alone
   is not the gate.
9. Only after sign-off begin the separately approved two-to-four-week period.
   Review weekly read-only comparisons. Any correction to RH, Job tracking,
   settings, timezone, sync or status policy is a separate change.
10. Stop: remove the startup option and restart the ship processes. Leave the
    additive columns and retained evidence in place. No status repair/backfill,
    config data mutation, data clearing or schema rollback is required.

## Verification

The isolated observation tests launch a fresh Unix-socket-only PostgreSQL cluster,
with fixture tables built from schema types. They do not use a project/live
database. They exercise the actual SQL builder, database transactions and existing
transactional field logger, plus policy/scheduler/comparison behavior.

Run:
```
npx vitest run server/modules/work-orders/__tests__/workOrderObservation.test.ts
npx vitest run server/modules/work-orders/__tests__
npx tsc --noEmit --pretty false
npm run build
```

The PostgreSQL test requires `initdb` and `pg_ctl` in PATH (PostgreSQL 16+ for the
existing SQL parser). Failure to find them is a setup failure, not a skipped pass.
Test-environment peer delivery and production rollout gates remain operational
checks; isolated tests cannot prove VSAT delivery or production receiver readiness.

### Recorded development verification

- Baseline TypeScript check: passed, zero errors.
- Final TypeScript check: passed, zero errors.
- Work Order regression suite: **29 files / 391 tests passed**, including
  **38 isolated observation tests** using the disposable PostgreSQL cluster.
- Production build: passed. Existing large-chunk and mixed static/dynamic import
  warnings remain; no dependency or build configuration was changed.
- Development app restarted successfully; existing Work Orders page rendered.
  Existing AG Grid license/annotation warnings remain outside this task.
- The development watcher applied **195 only**, then later startups skipped it.
  The unrelated generated migration was not applied. A transient startup before
  195 existed reported missing observation columns; the schema-first migration
  and final restart resolved that condition. Production was not accessed.
- The observer did not run in the normal shore development startup and no pilot
  startup arguments were added.
