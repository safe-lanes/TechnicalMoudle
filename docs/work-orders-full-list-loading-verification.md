# Work Orders full-list restoration: verification before restart

## Status and approval gate

Implemented for the **main Work Orders list only**. The application was stopped
before the first source/test edit and remains stopped. Restart, signed-in browser
verification, publishing and task completion have not been performed.

Owner approval is required before the restart/verification/completion stage.
This report is not a claim that the external shore or ship installation has been
tested, nor a guarantee of zero regressions.

## Changed behavior

- The list calls the existing no-page `/technical/api/work-orders` endpoint with
  the existing selected-vessel/My Vessels parameters.
- Tab changes, toolbar filters, search, sorting and page changes derive their
  results locally rather than issuing another Work Orders list request.
- Badges/rank options use the complete loaded scope. Tier cards use all filtered
  rows and the existing per-vessel effective approval-tier policy. Pagination is
  last.
- A page-local adapter preserves the approved SQL default/explicit ordering,
  including empty/invalid dates, submitted dates and stable ties. It does not
  change the independent shared legacy comparator.
- The existing grid loading support is connected. Failed requests show an error;
  disabled scopes have explanatory empty states.
- Account/vessel cache identities, cancellation, mount refresh and existing
  invalidation prefixes remain supported. No previous-scope placeholder rows are
  used.

## Deliberately unchanged

No production backend/shared file, shared grid, VesselContext, auth/permission
code, database schema/data, migration, sync code or package/configuration changed.
No assignment-table check was added/restored.

Exports/downloads, Review Queue, Component Jobs availability, form/action
handlers, page-size/list-state persistence and grid header-filter scope remain
unchanged. Stores, Spares and other modules remain unchanged.

The observer and shore comparison retain their shared SQL implementation. The
UI does **not** read `current_status` or `current_status_at`.

**Existing export scope matters:** ordinary Work Order exports intentionally
export the full scope in default order, not the selected tab/toolbar/sort.
Postponed and Unplanned retain their existing filtered scope. The export
identifier/order comparison uses those existing semantics; it does not impose
new grid/export behavior. Review Queue still uses its existing filtered order.

## Verification completed

| Check | Result |
| --- | --- |
| TypeScript baseline | Passed, zero errors |
| TypeScript after application changes | Passed, zero errors |
| Focused Vitest suites | 4 files, 112 tests passed |
| Isolated PostgreSQL integration | 13 groups passed; writes confined to connection-local temporary fixtures |
| Development hydration baseline | 682 legacy/projected rows; no differences in checked hydrated fields |
| Read-only My Vessels comparison | 221 rows; complete membership, Pending Approval order/totals, badges and empty sentinel passed |
| Production build | Passed; large-bundle warnings remain |

Focused coverage includes seven tabs, metadata before paging, literal search,
combined filters, browser-local periods across eastern/western timezones and DST,
fixed-clock calendar/leap/year/RH boundaries, every supported sort/direction,
malformed/missing/submitted dates, effective tiers, page boundaries, complete
queues beyond 200 rows, XLSX/PDF and Component Jobs export compatibility.

Query-observer tests cover local-navigation request counts, compatibility with
the existing mutation invalidation prefix, disabled scopes, account/vessel cache
separation, aborted obsolete requests, malformed responses and API failures.
These mock refresh calls do not execute live workflow mutations.

An existing integration expectation still required assignment-table filtering
that the owner had already removed before this task. The baseline reproduced
that failure. Only the test expectation was corrected; no access check or
production resolver was changed.

Reproduce with:

```sh
npx tsc --noEmit --pretty false
npx vitest run server/modules/work-orders/__tests__/workOrdersFullList.test.ts server/modules/work-orders/__tests__/workOrderPagingBaseline.test.ts server/modules/work-orders/__tests__/workOrderObservation.test.ts server/modules/work-orders/__tests__/workOrderPagingContract.test.ts
node --import tsx tests/db/work-orders-pagination.test.ts
node --import tsx tests/db/work-orders-pagination-parity.ts --profile
node --import tsx tests/db/work-orders-full-list-profile.ts
npm run build
```

Do not start the application as part of these commands before owner approval.

## Measured performance and tradeoff

Development snapshot measured on 2026-12-02, with the application stopped.
These are paired **service/enrichment medians of three runs**, not HTTP,
network-transfer or browser-render timings. The paged service remains unchanged.
Scheduled tab, page size 10:

| Dataset | Full rows | Paged service | Full-list service | Local metadata/filter/order/slice | Paged bytes | Full-list bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Smallest populated vessel | 1 | 52.66 ms | 11.17 ms | 0.04 ms | 4,209 | 3,888 |
| Largest populated vessel | 220 | 545.04 ms | 73.40 ms | 0.30 ms | 16,718 | 1,063,202 |
| All vessels | 682 | 1,450.37 ms | 196.51 ms | 0.87 ms | 42,047 | 3,337,660 |

Payload sizes are uncompressed JSON. The restored method was faster at the
service layer in this snapshot, but transfers substantially more data for larger
scopes. A slow ship connection may offset or reverse the initial-load benefit.
There is no new cap, partial download or silent fallback.

A synthetic **10,000 eligible Scheduled rows** stress case performed 20 local
filter/sort/slice operations: median 192 ms, maximum 232.03 ms in Node. This is
not a browser benchmark; it identifies a risk of noticeable pauses for much
larger scopes. Memory use and signed-in browser rendering still require browser
measurement after approved startup.

## Remaining verification

After owner approval, restart once and inspect startup/browser logs, then verify
the signed-in Work Orders screen, loading/error/empty states, navigation,
off-page actions and network request counts without live business mutations.
Authentication must remain intact; no fabricated identity or temporary bypass
is authorized. External-server performance and offline transport behavior have
not been measured here.
